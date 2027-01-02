// snapshot-runs.test.mjs — when a run's Python state is saved, when it is restored, and what the run is told (src/python/snapshot-runs.ts).

// The worker is a function here. tests/snapshot-worker.test.mjs is the real one, tests/snapshot-host.test.mjs the files.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { AgentFiles } from "../src/session/agent-files.ts";
import { SnapshotStore } from "../src/python/snapshot-host.ts";
import { SnapshotRuns, restoredLine } from "../src/python/snapshot-runs.ts";

const image = (loads = []) => ({ state: { heap: 1 }, seed: 5, loads, notes: { ns: "run-1", cells: 2, dialect: true, completer: false } });
const SAVED = { ok: true, saved: { image: image(), packed: new Blob([new Uint8Array(64)]) } }, RESTORED = { ok: true, restore: { restored: true } };
const WISH = { on: true, libraries: [], installs: [] };
let files, notes, posts, answer, store, doc, runs;
/** A new offscreen document over the same disk. */
function open(over = {}) {
    store = new SnapshotStore({ files, build: async () => ({ core: "a" }), browser: async () => ({ version: "1", os: "m", arch: "a" }), note: (_s, n) => notes.push([n.kind, n.reason]), now: () => 0 });
    doc = { started: false, marks: { outside: false, bridged: false }, set: null, ended: 0 };
    return runs = new SnapshotRuns({
        store, limits: { bytes: 1e6, heap: 1e9 },
        ask: async (_run, msg) => { posts.push(Object.keys(msg)[0]); if (msg.restore) doc.started = true; return typeof answer === "function" ? answer(msg) : answer; },
        marks: () => doc.marks, setMarks: (_r, m) => { posts.push("marks"); doc.set = m; doc.started = true; },
        wheels: async (_r, loads) => loads.map(() => ({ bytes: new ArrayBuffer(4) })), end: () => { doc.ended++; doc.started = false; }, ...over,
    });
}
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); files = new AgentFiles({ now: () => 0 }); notes = []; posts = []; open(); });
const there = async () => (await files.system("r")).length === 1;
const save = async () => { answer = SAVED; (await runs.take("r"))?.(); doc.started = false; };
const before = (wish = WISH) => { answer = RESTORED; return runs.before("r", wish, () => doc.started); };

// --- a save and its restore ---

test("the next worker gets the state, its marks before anything is posted, and the restore waits for the write", async () => {
    doc.marks = { outside: true, bridged: true };
    await save();   // the write is still going
    posts = [];
    assert.deepEqual(await before(), { at: 0, clean: true, cells: 0, bridged: true });
    assert.deepEqual(posts, ["marks", "restore"]);
    assert.deepEqual(doc.set, { outside: true, bridged: true, libraries: false });
    assert.deepEqual(notes, []);
});

test("messages that come together wait for one restore, and a worker that has started gets none", async () => {
    await save();
    posts = [];
    const [a, b] = await Promise.all([before(), before()]);
    assert.ok(a); assert.equal(b, null);
    assert.equal(await before(), null);
    assert.deepEqual(posts, ["marks", "restore"]);
});

test("cells after the save are counted, a refused try is not, and a document that did not see the save does not know", async () => {
    await save(); await before();
    for (let i = 0; i < 3; i++) await runs.cell("r");
    runs.uncount("r");
    doc.started = false;
    assert.deepEqual(await before(), { at: 0, clean: false, cells: 2, bridged: false });
    open();
    assert.deepEqual(await before(), { at: 0, clean: false, cells: null, bridged: false });
});

test("UPGRADE: an image stored under other limits is restored: they are read at a save only", async () => {
    const at = { lower: { bytes: 1, heap: 1 }, higher: { bytes: 1e9, heap: 1e12 } };
    for (const [stored, now] of [["lower", "higher"], ["higher", "lower"]]) {
        open({ limits: at[stored] });
        await save(); await before();   // the restore waits for the write
        open({ limits: at[now] });
        assert.deepEqual(await before(), { at: 0, clean: true, cells: 0, bridged: false }, `${stored}, then ${now}`);
    }
    assert.deepEqual(notes, []);
});

// --- nothing restored ---

test("with the setting off an image found is deleted, with a record, and nothing is posted", async () => {
    await save();
    posts = [];
    assert.equal(await before({ ...WISH, on: false }), null);
    assert.deepEqual([posts, notes, await there()], [[], [["snapshot-refused", "setting-off"]], false]);
});

for (const [what, reply, reason] of [
    ["a worker that dies or does not answer", null, "restore-unfinished"],
    ["a worker that failed partway", { ok: false }, "restore-unfinished"],
    ["another layout", { ok: true, restore: { refused: "layout", why: "x" } }, "layout"],
    ["other loads", { ok: true, restore: { refused: "loads", why: "x" } }, "loads"],
]) test(`${what}: the image is deleted, the worker ended, and the one after it starts fresh`, async () => {
    await save();
    answer = reply;
    assert.equal(await runs.before("r", WISH, () => doc.started), null);
    assert.deepEqual([await there(), doc.ended, notes], [false, 1, [["snapshot-refused", reason]]]);
    assert.equal(await before(), null);
});

test("a document that closed during a restore: the next one deletes the image and starts fresh", async () => {
    await save();
    answer = () => new Promise(() => {});   // never answered
    void runs.before("r", WISH, () => doc.started);
    while (!posts.includes("restore")) await new Promise((r) => setTimeout(r, 1));
    open();
    assert.equal(await before(), null);
    assert.deepEqual([await there(), notes], [false, [["snapshot-refused", "restore-unfinished"]]]);
});

test("a wheel of the image that cannot be read refuses it before a worker is started", async () => {
    answer = { ok: true, saved: { image: image([{ kind: "wheel", name: "w", sha256: "1" }]), packed: new Blob(["x"]) } };
    open({ wheels: async () => null });
    (await runs.take("r"))();
    posts = [];
    assert.equal(await before(), null);
    assert.deepEqual([posts, notes], [[], [["snapshot-refused", "loads"]]]);
});

test("a library removed while the restore waited refuses an image that holds one, and no other", async () => {
    const lib = { kind: "library", name: "l", sha256: "1", names: ["f"] }, libraries = [{ name: "l", sha256: "1", names: ["f"], source: "" }];
    answer = { ok: true, saved: { image: image([lib]), packed: new Blob(["x"]) } };
    (await runs.take("r"))();
    posts = [];
    assert.equal(await before({ ...WISH, libraries, stale: () => true }), null);
    assert.deepEqual([posts, notes], [[], [["snapshot-refused", "loads"]]]);
    await save();
    assert.ok(await before({ ...WISH, stale: () => true }));
});

// --- nothing saved ---

test("a worker that gives no image leaves the one before it, with a record unless a cell came", async () => {
    await save(); await before();
    for (const notSaved of ["pending-task", "stopped"]) { answer = { ok: true, saved: { notSaved } }; assert.equal(await runs.take("r"), null); }
    answer = null;
    assert.equal(await runs.take("r"), null);
    assert.deepEqual(notes, [["snapshot-skip", "pending-task"]]);
    assert.equal(await there(), true);
});

test("a session that goes away during the write leaves no file behind it", async () => {
    await save();
    await runs.drop("r");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await there(), false);
});

// --- the line ---

test("the line after a restore: clean, one cell, several, and a number not known", () => {
    const at = Date.parse("2027-01-01T09:30:00Z"), head = "Python names restored as of 2027-01-01T09:30:00.000Z", tail = "Files outside /files and open file handles are not restored.";
    const line = (clean, cells) => restoredLine({ at, clean, cells });
    assert.equal(line(true, 0), `${head}. ${tail}`);
    assert.equal(line(false, 1), `${head}, before your last cell: names it bound or changed are missing or have their old values. ${tail}`);
    assert.equal(line(false, 3), `${head}, before your last 3 cells: names they bound or changed are missing or have their old values. ${tail}`);
    assert.equal(line(false, null), `${head}, before your latest cells: names they bound or changed are missing or have their old values. ${tail}`);
    for (const l of [line(true, 0), line(false, 1), line(false, 3), line(false, null)]) assert.doesNotMatch(l, /\s{2}/);
});
