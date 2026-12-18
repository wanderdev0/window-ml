// files-sweep.test.mjs — the sweep of unheld agent files (src/sw/sw-agent-files.ts `sweepAgentFiles`,
// docs/spec/FILE_ATTACHMENTS.md "The sweep of unheld files"): which sessions' files go, which stay, what a pass
// records, and every way a pass skips. The pass takes what it asks as arguments, so these rows run on fake-indexeddb
// with no worker: a real AgentFiles store, a clock the test moves, and each held term a function the row sets.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
const { AgentFiles } = await import("../src/session/agent-files.ts");
const { sweepAgentFiles, SWEEP_EVERY_MS, SWEEP_MIN_AGE_MS } = await import("../src/sw/sw-agent-files.ts");

const T = { timeout: 10000 };
const DAY = 24 * 60 * 60 * 1000;
let dbn = 0;

/**
 * A store, a clock and a pass's arguments, each held term holding nothing and each source answering at once. A row
 * overrides what it is about. `calls` counts each source asked.
 */
function setup(over = {}) {
    const clock = { t: 100 * DAY };
    const files = new AgentFiles({ idb: new IDBFactory(), dbName: `sweep${dbn++}`, now: () => clock.t });
    const records = [];
    const calls = { archived: 0, pyRuns: 0, live: 0, tasks: 0, ready: 0 };
    const stamp = { at: undefined };
    const deps = {
        files,
        now: () => clock.t,
        lastAt: async () => stamp.at,
        stampAt: async (t) => { stamp.at = t; },
        ready: async () => { calls.ready++; return true; },
        live: async () => { calls.live++; return () => false; },
        indexed: () => false,
        tasks: async () => { calls.tasks++; return []; },
        archived: async () => { calls.archived++; return []; },
        pyRuns: async () => { calls.pyRuns++; return []; },
        record: (e) => records.push(e),
        askMs: 50,
        ...over,
    };
    return { files, clock, records, calls, stamp, deps };
}
const put = (path, s) => ({ op: "put", path, data: new Blob([s]) });
const write = (files, session, ops) => files.commit(session, ops, { hidden: () => false });
const kinds = (records) => records.map((r) => r.kind);
const swept = (records) => records.filter((r) => r.kind === "swept").map((r) => r.key).sort();
const has = async (files, s) => (await files.all(s)).length > 0 || (await files.lost(s)).length > 0;

/** Write `s`'s files at the clock's time, then move the clock past the age belt. */
async function orphan(env, s, ops = [put("f.txt", "abc")]) {
    await write(env.files, s, ops);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
}

// --- what goes ---

test("an unheld session older than the belt is swept, nodes, blobs and lost notes, with ONE files/swept naming it", T, async () => {
    const env = setup();
    await write(env.files, "gone", [{ op: "mkdir", path: "d" }, put("d/a.txt", "hello"), put("b.txt", "xy")]);
    await env.files.noteLost({ session: "gone", path: "agent/c.txt", at: env.clock.t, reason: "channel-ended" });
    const blob = (await env.files.node("gone", "d/a.txt")).blob;
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.equal(await has(env.files, "gone"), false);
    await assert.rejects(env.files.blob(blob), /gone/);
    assert.deepEqual(kinds(env.records), ["sweep", "swept", "sweep-done"]);
    const s = env.records[1];
    assert.equal(s.subsystem, "files");
    assert.equal(s.key, "gone");
    assert.equal(s.bytes, 7);
    assert.equal(s.detail.nodes, 3);
    assert.deepEqual(env.records[2].detail, { swept: 1, failed: 0 });
    assert.ok(env.records.every((r) => r.subsystem === "files"));
});

test("a session with only lost notes is swept, aging from the newest note's time of loss", T, async () => {
    const env = setup();
    await env.files.noteLost({ session: "lostonly", path: "agent/x", at: env.clock.t - SWEEP_MIN_AGE_MS - 1, reason: "channel-ended" });
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.deepEqual(swept(env.records), ["lostonly"]);
    assert.deepEqual(await env.files.lost("lostonly"), []);
});

test("a 128-character run id is the key verbatim, and no record carries a path, a file name or error text", T, async () => {
    const env = setup();
    const id = "A".repeat(60) + "_-." + "z".repeat(65);
    assert.equal(id.length, 128);
    await orphan(env, id, [{ op: "mkdir", path: "secret-folder" }, put("secret-folder/name.env", "v")]);
    // A discard note with a path too, so a lost path carried into the swept record fails the row.
    await env.files.noteLost({ session: id, path: "agent/secret-folder/x", at: env.clock.t - SWEEP_MIN_AGE_MS - 1, reason: "channel-ended" });
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), [id]);
    assert.equal(await has(env.files, id), false, "the note went with the files");
    const text = JSON.stringify(env.records);
    assert.equal(/secret-folder|name\.env|agent\//.test(text), false, text);
});

// --- the age belt ---

test("a session whose newest change is inside the belt is kept; one exactly at the belt goes", T, async () => {
    const env = setup();
    await write(env.files, "young", [put("f", "1")]);
    await write(env.files, "edge", [put("f", "1")]);
    env.clock.t += SWEEP_MIN_AGE_MS - 1;
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), []);
    env.stamp.at = undefined; env.records.length = 0;
    env.clock.t += 1;
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), ["edge", "young"]);
});

test("a recent lost note keeps a session whose files are old", T, async () => {
    const env = setup();
    await orphan(env, "s");
    await env.files.noteLost({ session: "s", path: "agent/late", at: env.clock.t - 10, reason: "channel-ended" });
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), []);
    assert.equal(await has(env.files, "s"), true);
});

test("renaming a file moves the session's newest time", T, async () => {
    const env = setup();
    await orphan(env, "s", [put("a", "1")]);
    await write(env.files, "s", [{ op: "rename", from: "a", to: "b" }]);
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), []);
});

test("renaming a folder moves the session's newest time, though what is under it keeps its own", T, async () => {
    const env = setup();
    await orphan(env, "s", [{ op: "mkdir", path: "d" }, put("d/a", "1")]);
    await write(env.files, "s", [{ op: "rename", from: "d", to: "e" }]);
    assert.ok((await env.files.node("s", "e/a")).mtimeMs < env.clock.t - SWEEP_MIN_AGE_MS);
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), []);
});

// --- what is held ---

test("each held term keeps a session: the live predicate, an index row, a detached task, a Python worker", T, async () => {
    const env = setup({
        live: async () => (s) => s === "live",
        indexed: (s) => s === "indexed",
        tasks: async () => ["tasked"],
        pyRuns: async () => ["py"],
    });
    for (const s of ["live", "indexed", "tasked", "py", "free"]) await write(env.files, s, [put("f", s)]);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), ["free"]);
    for (const s of ["live", "indexed", "tasked", "py"]) assert.equal(await has(env.files, s), true, s);
});

test("an archived session is kept: the archive answers its id", T, async () => {
    const env = setup({ archived: async () => ["arch"] });
    await write(env.files, "arch", [put("f", "1")]);
    await write(env.files, "free", [put("f", "1")]);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), ["free"]);
});

test("a session a restore adds to the archive between the two reads is kept", T, async () => {
    let n = 0;
    const env = setup({ archived: async () => (++n === 1 ? [] : ["restored"]) });
    await orphan(env, "restored");
    await sweepAgentFiles(env.deps);
    assert.equal(n, 2);
    assert.deepEqual(swept(env.records), []);
    assert.equal(await has(env.files, "restored"), true);
});

test("a session that becomes held between two deletes of one pass keeps its files", T, async () => {
    // Candidates are taken in the store's order (a, b); a's delete makes b held, as a run starting under b would.
    let bHeld = false;
    const env = setup({ live: async () => (s) => s === "b" && bHeld });
    await write(env.files, "a", [put("f", "1")]);
    await write(env.files, "b", [put("f", "1")]);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    const forget = env.files.forgetSessionSized.bind(env.files);
    env.files.forgetSessionSized = async (s) => { const r = await forget(s); bHeld = true; return r; };
    await sweepAgentFiles(env.deps);
    assert.deepEqual(swept(env.records), ["a"]);
    assert.equal(await has(env.files, "b"), true);
});

test("an index row or a task that appears between two deletes keeps the session too", T, async () => {
    for (const term of ["indexed", "tasks"]) {
        let bHeld = false;
        const env = setup(term === "indexed" ? { indexed: (s) => s === "b" && bHeld } : { tasks: async () => (bHeld ? ["b"] : []) });
        await write(env.files, "a", [put("f", "1")]);
        await write(env.files, "b", [put("f", "1")]);
        env.clock.t += SWEEP_MIN_AGE_MS + 1;
        const forget = env.files.forgetSessionSized.bind(env.files);
        env.files.forgetSessionSized = async (s) => { const r = await forget(s); bHeld = true; return r; };
        await sweepAgentFiles(env.deps);
        assert.deepEqual(swept(env.records), ["a"], term);
    }
});

// --- what is not asked ---

test("a pass with no candidates reads no archive and asks no Python worker, and still stamps the day", T, async () => {
    const env = setup({ live: async () => (s) => s === "held" });
    await orphan(env, "held");
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.equal(env.calls.archived, 0);
    assert.equal(env.calls.pyRuns, 0);
    assert.equal(env.stamp.at, env.clock.t);
    assert.deepEqual(kinds(env.records), ["sweep", "sweep-done"]);
});

test("the archive is read twice and the Python workers asked once, after both reads", T, async () => {
    const order = [];
    const env = setup({
        archived: async () => { order.push("archive"); return []; },
        pyRuns: async () => { order.push("py"); return []; },
    });
    await orphan(env, "s");
    await sweepAgentFiles(env.deps);
    assert.deepEqual(order, ["archive", "archive", "py"]);
});

test("a pass whose every candidate the first read finds archived reads the archive once and asks no Python worker", T, async () => {
    const env = setup({ archived: async () => { env.calls.archived++; return ["arch"]; } });
    await orphan(env, "arch");
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.equal(env.calls.archived, 1);
    assert.equal(env.calls.pyRuns, 0);
    assert.ok(await has(env.files, "arch"));
    assert.deepEqual(kinds(env.records), ["sweep", "sweep-done"]);
});

// --- every skip sweeps nothing ---

for (const [name, over, slug] of [
    ["the worker has not loaded what it knows", { ready: async () => false }, "not-hydrated"],
    ["the load itself fails", { ready: async () => { throw new Error("x"); } }, "not-hydrated"],
    ["there is no session store", { live: async () => { throw new Error("no session store"); } }, "no-store"],
    ["the task tables cannot be read", { tasks: async () => { throw new Error("x"); } }, "tasks-unknown"],
    ["the archive fails", { archived: async () => { throw new Error("no OPFS"); } }, "archive-unavailable"],
    ["the archive never answers", { archived: () => new Promise(() => {}) }, "archive-late"],
    ["the archive's answer is not a list of ids", { archived: async () => ["ok", 7] }, "archive-unavailable"],
    ["the archive's answer is not a list", { archived: async () => ({ hashes: [] }) }, "archive-unavailable"],
    ["the Python workers cannot be asked", { pyRuns: async () => { throw new Error("Receiving end does not exist"); } }, "py-unknown"],
    ["the Python workers never answer", { pyRuns: () => new Promise(() => {}) }, "py-unknown"],
    ["the Python workers' answer is not a list of ids", { pyRuns: async () => [null] }, "py-unknown"],
]) {
    test(`when ${name}, nothing is swept and one sweep-skipped says ${slug}`, T, async () => {
        const env = setup(over);
        await orphan(env, "s");
        assert.equal(await sweepAgentFiles(env.deps), slug);
        assert.equal(await has(env.files, "s"), true);
        assert.deepEqual(kinds(env.records), ["sweep", "sweep-skipped"]);
        assert.equal(env.records[1].reason, slug);
        assert.equal(env.records[1].detail, undefined);
    });
}

test("the second archive read failing sweeps nothing", T, async () => {
    let n = 0;
    const env = setup({ archived: async () => { if (++n === 2) throw new Error("x"); return []; } });
    await orphan(env, "s");
    assert.equal(await sweepAgentFiles(env.deps), "archive-unavailable");
    assert.equal(await has(env.files, "s"), true);
});

test("a held term that fails between two deletes stops the pass there", T, async () => {
    let n = 0;
    const env = setup({ tasks: async () => { if (++n === 3) throw new Error("x"); return []; } });
    await write(env.files, "a", [put("f", "1")]);
    await write(env.files, "b", [put("f", "1")]);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    // Asked once to choose candidates, once before a's delete, and the third (before b's) fails.
    assert.equal(await sweepAgentFiles(env.deps), "tasks-unknown");
    assert.deepEqual(swept(env.records), ["a"]);
    assert.equal(await has(env.files, "b"), true);
    assert.deepEqual(kinds(env.records), ["sweep", "swept", "sweep-skipped"]);
});

test("a delete that fails is counted in sweep-done, with no swept record and no error text", T, async () => {
    const env = setup();
    await write(env.files, "a", [put("f", "1")]);
    await write(env.files, "b", [put("f", "1")]);
    env.clock.t += SWEEP_MIN_AGE_MS + 1;
    const forget = env.files.forgetSessionSized.bind(env.files);
    env.files.forgetSessionSized = async (s) => { if (s === "a") throw new Error("disk on fire at agent/f"); return forget(s); };
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.deepEqual(swept(env.records), ["b"]);
    assert.deepEqual(env.records.at(-1).detail, { swept: 1, failed: 1 });
    assert.equal(/fire|agent\//.test(JSON.stringify(env.records)), false);
});

// --- once a day ---

test("a pass runs at most once a day: a second the same day does nothing and asks nothing; one a day later runs", T, async () => {
    const env = setup();
    await orphan(env, "s");
    env.stamp.at = env.clock.t - SWEEP_EVERY_MS + 1;
    assert.equal(await sweepAgentFiles(env.deps), "not-due");
    assert.deepEqual(env.records, []);
    assert.equal(env.calls.ready + env.calls.live + env.calls.archived, 0);
    env.clock.t += 1;
    assert.equal(await sweepAgentFiles(env.deps), "done");
    assert.deepEqual(swept(env.records), ["s"]);
});

test("the stamp is written when a pass starts: a skipped pass, then a second start that day, opens no archive", T, async () => {
    const env = setup({ archived: async () => { env.calls.archived++; throw new Error("no OPFS"); } });
    await orphan(env, "s");
    assert.equal(await sweepAgentFiles(env.deps), "archive-unavailable");
    assert.equal(env.calls.archived, 1);
    assert.equal(env.stamp.at, env.clock.t);
    env.clock.t += 60 * 60 * 1000;
    assert.equal(await sweepAgentFiles(env.deps), "not-due");
    assert.equal(env.calls.archived, 1);
});

test("a stamp that cannot be read starts no pass and records nothing", T, async () => {
    const env = setup({ lastAt: async () => { throw new Error("no storage"); } });
    await orphan(env, "s");
    assert.equal(await sweepAgentFiles(env.deps), "not-due");
    assert.deepEqual(env.records, []);
    assert.equal(await has(env.files, "s"), true);
});

test("the belt and the cadence are a week and a day", () => {
    assert.equal(SWEEP_MIN_AGE_MS, 7 * DAY);
    assert.equal(SWEEP_EVERY_MS, DAY);
});
