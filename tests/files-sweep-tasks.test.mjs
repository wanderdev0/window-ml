// files-sweep-tasks.test.mjs — the sweep of unheld agent files asks the REAL task tables which runs a detached task holds
// (docs/spec/FILE_ATTACHMENTS.md, "The sweep of unheld files"): a task table it could not read skips the whole pass with
// `tasks-unknown` and deletes nothing, and a task an evicted worker left only in session storage keeps its run's files.
//
// The real sw-tasks.ts under a mocked `chrome` whose session store can reject, and a real AgentFiles store on
// fake-indexeddb. The pass's `tasks` term is `taskRunIdsStrict`, as background.ts wires it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const session = {};
/** `failList`: reads of the whole store reject; `failRun`: a read of that one run's table rejects. */
const ctl = { failList: false, failRun: null };
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => {
                if (k == null && ctl.failList) throw new Error("storage unavailable");
                if (typeof k === "string" && k === ctl.failRun) throw new Error("storage unavailable");
                const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session);
                return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])));
            },
            set: async (o) => { Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
const { AgentFiles } = await import("../src/session/agent-files.ts");
const { sweepAgentFiles, SWEEP_MIN_AGE_MS } = await import("../src/sw/sw-agent-files.ts");
const { dropAllTaskMemory, taskRunIdsStrict } = await import("../src/sw/sw-tasks.ts");

const T = { timeout: 10000 };
const DAY = 24 * 60 * 60 * 1000;
let dbn = 0;

/** A stored task row as sw-tasks writes it: ended, its result not yet read, so the table still holds it. */
const row = (id) => ({ v: 1, id, tool: "ml.sh", startedMs: 1, leaseMs: 1, expectMs: null, status: "done", result: null, text: "ok", delivered: false, code: null });

/** A store with `ids`' files written a belt ago, every other held term holding nothing, and the real task term. */
async function setup(ids) {
    const clock = { t: 100 * DAY };
    const files = new AgentFiles({ idb: new IDBFactory(), dbName: `sweeptasks${dbn++}`, now: () => clock.t });
    for (const s of ids) await files.commit(s, [{ op: "put", path: "f.txt", data: new Blob(["abc"]) }], { hidden: () => false });
    clock.t += SWEEP_MIN_AGE_MS + 1;
    const records = [];
    const deletes = [];
    const stamp = { at: undefined };
    const counted = Object.create(files);
    counted.forgetSessionSized = (s) => { deletes.push(s); return files.forgetSessionSized(s); };
    const deps = {
        files: counted,
        now: () => clock.t,
        lastAt: async () => stamp.at,
        stampAt: async (t) => { stamp.at = t; },
        ready: async () => true,
        live: async () => () => false,
        indexed: () => false,
        tasks: taskRunIdsStrict,
        archived: async () => [],
        pyRuns: async () => [],
        record: (e) => records.push(e),
        askMs: 50,
    };
    return { files, clock, records, deletes, stamp, deps };
}
/** A worker restart: what it held of the task tables is gone, what session storage holds is not. */
function restart() { dropAllTaskMemory(); ctl.failList = false; ctl.failRun = null; }

// --- a task table the pass could not read ---

test("a rejected read of session storage skips the pass with tasks-unknown: no delete, one sweep-skipped, and the day is stamped", T, async () => {
    restart();
    const env = await setup(["free"]);
    ctl.failList = true;
    assert.equal(await sweepAgentFiles(env.deps), "tasks-unknown");
    assert.deepEqual(env.deletes, []);
    assert.deepEqual(env.records.map((r) => r.kind), ["sweep", "sweep-skipped"]);
    assert.equal(env.records[1].reason, "tasks-unknown");
    assert.equal(env.stamp.at, env.clock.t, "a skipped pass still stamps: the next is a day later");
    assert.equal((await env.files.all("free")).length, 1);
});

test("one run's table that cannot be read skips the pass too, though the list of tables was read", T, async () => {
    restart();
    session["ml_tasks:held"] = [row("t1")];
    const env = await setup(["held", "free"]);
    ctl.failRun = "ml_tasks:held";
    assert.equal(await sweepAgentFiles(env.deps), "tasks-unknown");
    assert.deepEqual(env.deletes, []);
    assert.deepEqual(env.records.map((r) => r.kind), ["sweep", "sweep-skipped"]);
    delete session["ml_tasks:held"];
});

// --- a task table the pass read ---

test("a task an evicted worker left only in session storage keeps its run's files; an unheld run beside it goes", T, async () => {
    restart();
    session["ml_tasks:held"] = [row("t1")];
    const env = await setup(["held", "free"]);
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.deepEqual(env.deletes, ["free"]);
    assert.equal((await env.files.all("held")).length, 1);
    delete session["ml_tasks:held"];
});

// --- the wiring ---

test("background.ts hands the sweep the strict task term, never the lenient one", () => {
    const src = readFileSync(new URL("../src/background.ts", import.meta.url), "utf8");
    const call = src.slice(src.indexOf("startFilesSweep({"), src.indexOf("});", src.indexOf("startFilesSweep({")));
    assert.match(call, /tasks: taskRunIdsStrict,/);
});
