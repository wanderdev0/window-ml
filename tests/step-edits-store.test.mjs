// step-edits-store.test.mjs — what a stored python_exec step's `edits` field costs the session store: the full-text
// index skips it (top level only), the per-event text budget is not spent on it, and the live ring trims by bytes with
// the newest step kept whole (slice 3 of the cell-edits-as-diffs work).
import test from "node:test";
import assert from "node:assert/strict";
import init from "@sqlite.org/sqlite-wasm";
import { wasmDb, listArchived, migrate, prepareSession, writeSession } from "../src/archive/db.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { wireRun } from "./ml-wire-harness.mjs";

const sqlite3 = await init();
const fresh = () => { const raw = new sqlite3.oo1.DB(":memory:"); const db = wasmDb(raw); migrate(db); return db; };
const summary = (hash, lastTs) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", task: `task ${hash}`, createdTs: lastTs - 10, lastTs, pendingApprovals: 0, saved: true });
const base = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, session: { hash, turn: 0 }, ...over });
const file = (text) => ({ path: "/work/a.txt", change: "modified", stat: { add: 1, del: 0 }, rows: [{ kind: "add", text, b: 1 }] });
/** A session whose step is `step` (built by the caller, so it decides key order). */
const put = async (db, hash, step) => writeSession(db, await prepareSession({ summary: summary(hash, 100), events: [base(hash, "agent", { task: "edit a file" }), step], history: null, bytes: 999 }), 5000);
const hashes = (rows) => rows.map((r) => r.summary.id.hash);

const TOKEN = "SRCHCANARY-4z";

// --- the full-text index skips the step's top-level `edits` (db.ts prepareSession's collector) ---

test("S1 a token that occurs only inside an edits row's text finds no session and no snippet in the archive search", async () => {
    const db = fresh();
    await put(db, "aaaa0001", base("aaaa0001", "agent-step", { step: 1, seq: 1, tool: "python_exec", result: "wrote a file", edits: { files: [file(`line with ${TOKEN} inside`)] } }));
    const rows = listArchived(db, { query: TOKEN });
    assert.deepEqual(hashes(rows), [], "an edits row is a diff, not something a person searches for");
    assert.deepEqual(rows.map((r) => r.snippet), []);
});

test("the names a python_exec cell set are kept in the archive and searched only through its code", async () => {
    const db = fresh(), names = { ns: "11111111-2222-3333-4444-555555555555", order: 0, set: ["SRCHNAME4z"], gone: [] };
    await put(db, "aaaa0011", base("aaaa0011", "agent-step", { step: 1, seq: 1, tool: "python_exec", result: "ok", names }));
    assert.deepEqual(hashes(listArchived(db, { query: "SRCHNAME4z" })), []);
    await put(db, "aaaa0012", base("aaaa0012", "agent-step", { step: 1, seq: 1, tool: "python_exec", arguments: { code: "SRCHNAME4z = 1" }, result: "ok", names }));
    assert.deepEqual(hashes(listArchived(db, { query: "SRCHNAME4z" })), ["aaaa0012"], "control: the code is searched");
});

test("S2 the same over sessions.search, the command a hub client calls: no session, no match snippet", async () => {
    const db = fresh();
    await put(db, "aaaa0002", base("aaaa0002", "agent-step", { step: 1, seq: 1, tool: "python_exec", result: "wrote a file", edits: { files: [file(`line with ${TOKEN} inside`)] } }));
    const run = createCommandHandler({ runtime: "local", index: new SessionIndex({ runtime: "local", spawn: "w1" }), listArchived: async (o) => listArchived(db, o) });
    const r = await run({ type: "sessions.search", runtime: "local", query: TOKEN });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.sessions.map((s) => [s.id.hash, s.match?.snippet]), []);
});

test("S3 control: the same token in the step's result text IS found, with a snippet", async () => {
    const db = fresh();
    await put(db, "aaaa0003", base("aaaa0003", "agent-step", { step: 1, seq: 1, tool: "python_exec", result: `printed ${TOKEN}`, edits: { files: [file("unrelated")] } }));
    const rows = listArchived(db, { query: TOKEN });
    assert.deepEqual(hashes(rows), ["aaaa0003"]);
    assert.match(rows[0].snippet, /«/);
});

test("S4 a field named `edits` deeper inside another field is still indexed: the skip is top-level only", async () => {
    const db = fresh();
    await put(db, "aaaa0004", base("aaaa0004", "agent-step", { step: 1, seq: 1, tool: "python_exec", arguments: { code: "x", edits: [{ note: `nested ${TOKEN}` }] }, renderOut: { edits: { text: "renderedcanary" } }, result: "ok" }));
    assert.deepEqual(hashes(listArchived(db, { query: TOKEN })), ["aaaa0004"], "under args");
    assert.deepEqual(hashes(listArchived(db, { query: "renderedcanary" })), ["aaaa0004"], "under renderOut");
});

test("S5 skipped edits text does not spend the per-event text budget (TEXT_PER_EVENT is 8000): a result after a big edits is found", async () => {
    const db = fresh();
    // Key order puts `edits` BEFORE `result`, and the collector walks Object.values in insertion order.
    const step = base("aaaa0005", "agent-step", { step: 1, seq: 1, tool: "python_exec", edits: { files: [file("e ".repeat(6000))] }, result: `after the diff ${TOKEN}` });
    assert.ok(Object.keys(step).indexOf("edits") < Object.keys(step).indexOf("result"));
    await put(db, "aaaa0005", step);
    assert.deepEqual(hashes(listArchived(db, { query: TOKEN })), ["aaaa0005"]);
});

// --- the key the index skips is the key the worker writes (db.ts spells `edits` inline: the phone build cannot import src/session) ---

test("S6 a step the worker really wrote carries its rows under the key db.ts skips: the row text is not indexed, the step's result text is", { timeout: 30000 }, async () => {
    const ROW = "WIREROW-9Kd";
    const EDITS = { files: [{ path: "agent/a.py", change: "edited", before: 3, after: 4, rows: [{ kind: "add", text: `new ${ROW}`, b: 1 }] }] };
    const evs = [];
    // The built worker over the wire harness: the offscreen answer carries `edits` only when the PY_RUN asked (msg.edits === true), as the real one does.
    await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], onEvent: (e) => evs.push(e), pyAnswer: (msg) => (msg.edits === true ? { ok: true, value: 7, stdout: "", edits: EDITS } : { ok: true, value: 7, stdout: "" }) });
    const raw = evs.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.result !== undefined);
    assert.ok(raw, "the fixture: one finished python_exec step");
    // Plain data (the worker's realm made it), carrying a unique result word for the ordinary-text control.
    const step = { ...JSON.parse(JSON.stringify(raw)), result: `${raw.result} ORDINARYWORD-3m` };
    assert.ok(JSON.stringify(step).includes(ROW), "positive control: the step the worker wrote holds the row text, under whatever key it uses");
    const db = fresh();
    await put(db, "aaaa0007", step);
    assert.deepEqual(hashes(listArchived(db, { query: ROW })), [], "the row text was indexed: the worker's key is not the one db.ts skips");
    assert.deepEqual(hashes(listArchived(db, { query: "ORDINARYWORD-3m" })), ["aaaa0007"], "control: ordinary step text is indexed");
});

// --- the live ring trims a session's oldest steps by bytes and keeps the newest whole (existing behaviour, a new pin) ---

test("I1 steps carrying 128 KiB of edits trim from the front past the 16 MiB per-session cap; the newest keeps its edits; the loss is reported", () => {
    // GREEN today: enforceCaps (session-index.ts) already trims on bytes. The real 16 MiB default is used: 140 steps of
    // ~128 KiB is ~17.5 MiB, built from one shared string, so it is fast.
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0006";
    const bg = { tabId: 11, trusted: true };
    const first = ix.ingest(base(h, "agent", { task: "t", model: "m", maxSteps: 200, config: null }), bg);
    const text = "z".repeat(128 * 1024 - 64);
    const rows = [{ kind: "add", text, b: 1 }];
    assert.ok(Buffer.byteLength(JSON.stringify(rows)) <= 128 * 1024);
    const N = 140;
    for (let i = 1; i <= N; i++) ix.ingest(base(h, "agent-step", { step: i, seq: i, tool: "python_exec", arguments: {}, result: "ok", edits: { files: [{ path: "/w/a", change: "modified", rows }], more: i }, }), bg);
    const msgs = ix.backfill(h, { epoch: first.epoch, cursor: first.cursor });
    const steps = msgs.filter((m) => m.type === "event" && m.event.kind === "agent-step");
    assert.ok(steps.length > 0 && steps.length < N, `trimmed from the front, kept ${steps.length} of ${N}`);
    assert.equal(msgs.at(-1).type, "backfilled");
    assert.equal(msgs.at(-1).truncated, true, "the loss is reported");
    const newest = steps.at(-1).event;
    assert.equal(newest.step, N, "the newest step is kept");
    assert.equal(newest.edits.files[0].rows[0].text, text, "its edits are intact");
});
