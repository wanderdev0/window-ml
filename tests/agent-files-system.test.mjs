// agent-files-system.test.mjs — what window.ml keeps for a session under `/files/system/` (src/session/agent-files.ts, files-volume.ts; docs/spec/PYTHON_SNAPSHOT.md): the store, who is told it exists, and what removes it. Run: node scripts/test.mjs --files tests/agent-files-system.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
const { AgentFiles, PYTHON_STATE } = await import("../src/session/agent-files.ts");
const { RangedReader } = await import("../src/session/ranged-reader.ts");
const { filesListServer } = await import("../src/session/files-list-serve.ts");
const { sweepAgentFiles, SWEEP_MIN_AGE_MS } = await import("../src/sw/sw-agent-files.ts");

const T = { timeout: 10000 };
let dbn = 0;
/** A store, a reader over it and the ways in: a run's channel and the person's listing. */
function setup(now = () => 1000) {
    const idb = new IDBFactory(), dbName = `system${dbn++}`, files = new AgentFiles({ idb, dbName, now });
    const source = { attached: async () => [], secretForms: async () => [], blob: async () => { throw new Error("none"); } };
    const reader = new RangedReader({ source, hidden: () => false, hiddenAt: async () => () => false, agent: files, now });
    const person = filesListServer({ open: () => reader.openChannel("files", { formsOnce: true, person: true }), attachedCount: async () => 0 });
    const run = (session = "s") => { const ch = reader.openChannel("files"); ch.setSession(session); return ch; };
    return { idb, dbName, files, reader, person, run };
}
const text = async (files, n) => (await files.blob(n.blob)).text();
const names = (r) => r.ok.entries.map((e) => e.name).sort();

// --- the store ---

test("a put replaces the one before it and frees its bytes, and a delete leaves neither", T, async () => {
    const { files } = setup();
    const a = await files.systemPut("s", PYTHON_STATE, new Blob(["one"]), null);
    const b = await files.systemPut("s", PYTHON_STATE, new Blob(["second"]), a.version);
    assert.deepEqual(await files.system("s"), [b]);
    assert.equal(await text(files, b), "second");
    await assert.rejects(files.blob(a.blob), /gone/);
    assert.equal((await files.systemDelete("s", PYTHON_STATE)).version, b.version);
    await assert.rejects(files.blob(b.blob), /gone/);
    assert.deepEqual([await files.system(), await files.systemDelete("s", PYTHON_STATE)], [[], null]);
});

test("a save that began before the person deleted the file, or before another save, writes nothing", T, async () => {
    const { files } = setup();
    const a = await files.systemPut("s", PYTHON_STATE, new Blob(["one"]), null);
    await files.systemDelete("s", PYTHON_STATE);
    assert.equal(await files.systemPut("s", PYTHON_STATE, new Blob(["late"]), a.version), null);
    assert.deepEqual(await files.system("s"), []);
    const b = await files.systemPut("s", PYTHON_STATE, new Blob(["two"]), null);
    assert.equal(await files.systemPut("s", PYTHON_STATE, new Blob(["late"]), null), null);
    assert.equal(await text(files, b), "two");
});

test("a delete that names an older version leaves the newer file", T, async () => {
    const { files } = setup();
    const a = await files.systemPut("s", PYTHON_STATE, new Blob(["one"]), null);
    const b = await files.systemPut("s", PYTHON_STATE, new Blob(["two"]), a.version);
    assert.equal(await files.systemDelete("s", PYTHON_STATE, a.version), null);
    assert.deepEqual(await files.system("s"), [b]);
});

test("it is in none of the figures or lists of a run's files", T, async () => {
    const { files } = setup();
    await files.commit("s", [{ op: "put", path: "a.txt", data: new Blob(["abc"]) }], { hidden: () => false });
    const read = async () => JSON.stringify([await files.usage("s"), await files.stats("s"), await files.all("s"), await files.children("s", "")]);
    const before = await read();
    await files.systemPut("s", PYTHON_STATE, new Blob(["x".repeat(5000)]), null);
    assert.equal(await read(), before);
});

// --- who is told it exists ---

test("the person's listing shows it, for the session that has one and while it has one", T, async () => {
    const { files, person } = setup();
    assert.deepEqual(names(await person.list("s", "")), ["agent", "attached"]);
    await files.systemPut("s", PYTHON_STATE, new Blob(["12345"]), null);
    assert.deepEqual(names(await person.list("s", "")), ["agent", "attached", "system"]);
    assert.deepEqual(names(await person.list("other", "")), ["agent", "attached"]);
    const [row] = (await person.list("s", "system")).ok.entries;
    assert.deepEqual([row.name, row.kind, row.size, row.mtimeMs, row.readonly], [PYTHON_STATE, "file", 5, 1000, true]);
    await files.systemDelete("s", PYTHON_STATE);
    assert.deepEqual(names(await person.list("s", "")), ["agent", "attached"]);
    assert.ok((await person.list("s", "system")).fail);
});

test("the person's own channel lists it but gives none of its bytes", T, async () => {
    const { files, reader } = setup();
    await files.systemPut("s", PYTHON_STATE, new Blob(["12345"]), null);
    const ch = reader.openChannel("files", { person: true });
    ch.setSession("s");
    await assert.rejects(ch.open(`system/${PYTHON_STATE}`), (e) => e.code === "EACCES");
});

test("to a run it is a name that does not exist, whatever it asks", T, async () => {
    const { files, run } = setup();
    const answer = async (call, top) => {
        try { return JSON.stringify(await call(run(), top)) ?? "undefined"; }
        catch (e) { return JSON.stringify([e.code, e.syscall, e.path, e.message]).replaceAll("nosuch", "system"); }
    };
    const calls = {
        stat: (c, t) => c.stat(t), openWrite: async (c, t) => c.openWrite(`${t}/${PYTHON_STATE}`, "w", await c.begin()),
        unlink: async (c, t) => c.unlink(`${t}/${PYTHON_STATE}`, await c.begin()), mkdir: async (c, t) => c.mkdir(`${t}/d`, await c.begin()), rmdir: async (c, t) => c.rmdir(t, await c.begin()),
        renameFrom: async (c, t) => c.rename(`${t}/${PYTHON_STATE}`, "agent/x", await c.begin()), renameTo: async (c, t) => c.rename("agent/a.txt", `${t}/${PYTHON_STATE}`, await c.begin()),
         statFile: (c, t) => c.stat(`${t}/${PYTHON_STATE}`),
        opendir: (c, t) => c.opendir(t, { limit: 9 }), opendirFile: (c, t) => c.opendir(`${t}/${PYTHON_STATE}`, { limit: 9 }),
        read: (c, t) => c.open(`${t}/${PYTHON_STATE}`), openDir: (c, t) => c.open(t),
    };
    await files.systemPut("s", PYTHON_STATE, new Blob(["12345"]), null);
    for (const [name, call] of Object.entries(calls)) {
        const got = await answer(call, "system");
        assert.match(got, /^\["E[A-Z]+"/, `${name} is refused`);
        assert.equal(got, await answer(call, "nosuch"), name);
    }
    assert.deepEqual((await run().opendir("", { limit: 9 })).entries.map((e) => e.name).sort(), ["agent", "attached"]);
});

// --- what removes it ---

test("deleting a session's files takes it, and says how much of the bytes it was", T, async () => {
    const { files } = setup();
    await files.commit("s", [{ op: "put", path: "a.txt", data: new Blob(["abc"]) }], { hidden: () => false });
    const n = await files.systemPut("s", PYTHON_STATE, new Blob(["12345"]), null), kept = await files.systemPut("t", PYTHON_STATE, new Blob(["t"]), null);
    assert.deepEqual(await files.forgetSessionSized("s"), { nodes: 1, bytes: 8, system: 5 });
    await assert.rejects(files.blob(n.blob), /gone/);
    assert.deepEqual(await files.system(), [kept]);
});

test("the sweep of unheld files finds a session that has only a saved state, once it is old enough", T, async () => {
    let t = 10 * SWEEP_MIN_AGE_MS;
    const { files } = setup(() => t), records = [];
    await files.systemPut("s", PYTHON_STATE, new Blob(["12345"]), null);
    const pass = () => sweepAgentFiles({ files, now: () => t, lastAt: async () => undefined, stampAt: async () => {}, ready: async () => true, live: async () => () => false, indexed: () => false, tasks: async () => [], archived: async () => [], pyRuns: async () => [], record: (e) => records.push(e), askMs: 50 });
    await pass();
    assert.equal((await files.system("s")).length, 1, "too young");
    t += SWEEP_MIN_AGE_MS;
    await pass();
    assert.deepEqual(await files.system(), []);
    assert.deepEqual(records.filter((r) => r.kind === "swept"), [{ subsystem: "files", kind: "swept", key: "s", bytes: 5, detail: { nodes: 0, stateBytes: 5 } }]);
});
