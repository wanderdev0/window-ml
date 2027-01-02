// files-edit-delete.test.mjs — a run's own delete of an attached file: the worker's judged delete (sw-files-manage.ts `deleteAttachedForRun`), the ask on the step of the code that wants it, and its way through the reader, `ml.fs` and the exec's result.
// Spec: docs/spec/FILE_MANAGE.md, "The `files-edit` consumer". The judge alone is tests/files-edit-judge.test.mjs.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { deletedSaid, fileId } from "../src/pointers/file-pointer.ts";
import { ValueStore } from "../src/pointers/value-store.ts";
import { policyNow } from "../src/readonly-exec/policy-time.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { fsServer } from "../src/session/fs-serve.ts";
import { mlFs } from "../src/ml/ml-fs.ts";
import { deletedLine } from "../src/session/deleted-slot.ts";

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
globalThis.indexedDB = new IDBFactory();   // before the worker modules open the value store

const T = { timeout: 20000 };
const local = {}, session = { ml_sessions_browser_seen: true, ml_browser_token: "0123456789abcdef0123456789abcdef" };
/** `journal`: run just before a journal write is asked of storage, in the write's own task. `secrets`: a read of the secret settings rejects. */
const at = { journal: null, fail: false, secrets: false };
/** The worker's listeners for a storage change, and the privacy switch set as a person's press sets it: stored, then told. */
const changed = [];
const privacy = async (v) => {
    const oldValue = local.privacyMode;
    if (v) local.privacyMode = v; else delete local.privacyMode;
    for (const fn of changed) fn({ privacyMode: { oldValue, ...(v ? { newValue: v } : {}) } }, "local");
    await new Promise((r) => setTimeout(r, 0));
};
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        if (at.secrets && "apiKey" in defaults) throw new Error("storage.sync unavailable");
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => {
        if ("ml_file_deletes" in o) { at.journal?.(o.ml_file_deletes); if (at.fail) throw new Error("quota"); }
        Object.assign(store, structuredClone(o));
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
/** Every Python cell the worker sent to the sandbox, in order. */
const cells = [];
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: { addListener: (fn) => { changed.push(fn); } } },
    runtime: {
        id: "x", getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}`, onMessage: { addListener() {} },
        // A Python cell stays in flight until the test ends it by its code.
        sendMessage: async (m) => (m.type === "PY_RUN" ? new Promise((end) => { cells.push({ code: m.code, cell: m.cell, client: m.wire?.client, end: () => end({ ok: true, stdout: "" }) }); }) : m.type === "PY_HAS_RUN" ? { held: true } : { ok: true }),
    },
    offscreen: { hasDocument: async () => true }, tabs: {},
};

const runs = await import("../src/sw/sw-runs.ts");
const policies = await import("../src/sw/sw-policies.ts");
const manage = await import("../src/sw/sw-files-manage.ts");
const { fsCallFor, withRefusalSaid } = await import("../src/sw/sw-fs-call.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { hostAsks, hostTaskAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { holdDeleteCaller } = await import("../src/sw/run-delete-caller.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { pythonStarted } = await import("../src/sw/sw-python.ts");
const { openTasks, endTasks } = await import("../src/sw/sw-tasks.ts");
const { PY_LEASE_MS } = await import("../src/python/py-lease.ts");
await policies.policiesReady;
const values = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB });

let hashN = 0;
/** A held run with `n` attached text files, and its messages. */
async function run(n = 1, messages = []) {
    const hash = `fe${String(++hashN).padStart(6, "0")}`, files = [];
    for (let i = 1; i <= n; i++) {
        const text = `${hash} ${i}`;
        const data = await values.put(new Blob([text]), { format: "bytes", session: hash, held: true });
        files.push({ id: fileId(hash, i), name: `f${i}.txt`, type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: data.key, doc: data.key });
    }
    const p = { runId: hash, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files };
    runs.bgRuns.set(hash, { p, tabId: 1, messages });
    return { hash, files, path: (f, name = f.name) => `attached/${f.id}/${name}` };
}
const rule = (hash, source = '(c) => c.op === "delete"', effect = "allow") => policies.addRunPolicy(hash, { consumer: "files-edit", effect, source, label: "the rule", origin: "person" });
const del = (r, f, deleted = 0) => manage.deleteAttachedForRun(r.hash, r.path(f), { deleted });
/** What a refused delete answers: `why` ends its first sentence. */
const refusal = (r, f, why = "needs the person's approval, and this code has no step to ask on", more = "") => ({ fail: "forbidden", message: `Deleting '/files/${r.path(f)}' ${why}.${more}` });
const DENIED = "is refused by a policy (the rule)";
const held = (r) => runs.bgRuns.get(r.hash).p.files.map((f) => f.id);
const stored = async (f) => (await values.rows()).some((r) => r.key === f.data);
const said = async (hash) => (await runLog.forRun(hash)).filter((e) => e.subsystem === "policy").map((e) => [e.kind, e.detail.moment, e.reason]);
/** The browser's facts for a message from the offscreen document. */
const OFFSCREEN = { id: "x", url: "chrome-extension://x/offscreen.html" };
const OK = { ok: { files: 1, folders: 0, hidden: 0 } };

// --- the judged delete ---

test("with no rule and no step to ask on nothing goes; with an allow the file, its bytes and its place in the run go, recorded as the run's own delete", T, async () => {
    const r = await run(2), [a, b] = r.files;
    assert.deepEqual(await del(r, a), refusal(r, a));
    assert.deepEqual(held(r), [a.id, b.id]);
    rule(r.hash);
    assert.deepEqual(await del(r, a), OK);
    assert.deepEqual(held(r), [b.id]);
    assert.equal(await stored(a), false);
    assert.equal(await stored(b), true);
    const [d] = runs.bgRuns.get(r.hash).p.deletedFiles;
    assert.equal(d.by, "run");
    assert.match(deletedSaid(d, d.name), / UTC by this run; its contents are gone\.$/);
    assert.match(deletedLine(d), / by this run\.$/);
    assert.deepEqual(local.ml_file_deletes, [], "the journal entry is closed");
    assert.deepEqual(await said(r.hash), [["ask", "call", "no-policy"], ["allow", "call", undefined], ["allow", "commit", undefined]]);
    assert.deepEqual(await del(r, a), { fail: "not-found", message: S.missing });
});

test("a refusal says how many files the same call had deleted already", T, async () => {
    const r = await run(1), [a] = r.files;
    assert.deepEqual(await del(r, a, 1), refusal(r, a, undefined, " This call had already deleted 1 attached file."));
    assert.deepEqual(await del(r, a, 3), refusal(r, a, undefined, " This call had already deleted 3 attached files."));
});

/** Run `gap` between a run's two judgements: the context is asked for once by each, and the second asking is after the first judged. */
function between(r, gap, messages = () => []) {
    let asked = 0, wrote = 0;
    runs.contextByRun.set(r.hash, () => { if (++asked === 2) gap(); return { messages: messages(asked) }; });
    at.journal = (list) => { if (list.some((e) => e.session === r.hash)) wrote++; };
    return { wrote: () => wrote, end: () => { runs.contextByRun.delete(r.hash); at.journal = null; } };
}

test("the second judgement reads the rules, the facts and the clock again: a change since the first asks or refuses, with no journal entry", T, async (t) => {
    const cases = {
        "the rule was removed": (r, p) => [() => policies.removePolicy(p.id)],
        "a deny was added": (r) => [() => rule(r.hash, '(c) => c.op === "delete"', "deny"), undefined, "deny"],
        "a message names the file now": (r) => [() => {}, (n) => (n === 2 ? [{ role: "user", content: `see @file:${r.files[0].id}` }] : [])],
        "the bound passed": () => [() => t.mock.timers.setTime(Date.parse("2027-01-01T00:00:01Z"))],
    };
    for (const [name, make] of Object.entries(cases)) {
        const r = await run(1), [a] = r.files;
        const clock = name === "the bound passed";
        if (clock) t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T23:59:59Z") });
        const p = rule(r.hash, `(c) => c.op === "delete" && ${clock ? 'c.now < "2027-01-01T00:00:00Z"' : "!c.referenced"}`);
        const [gap, messages, second = "ask"] = make(r, p), g = between(r, gap, messages);
        try {
            assert.deepEqual(await del(r, a), refusal(r, a, second === "deny" ? DENIED : undefined), name);
            assert.equal(g.wrote(), 0, name);
            assert.deepEqual(held(r), [a.id], name);
            assert.equal(await stored(a), true, name);
            assert.deepEqual((await said(r.hash)).map((e) => e.slice(0, 2)), [["allow", "call"], [second, "commit"]], name);
        } finally { g.end(); if (clock) t.mock.timers.reset(); }
    }
});

test("a journal that cannot be written answers unavailable and changes nothing", T, async () => {
    const r = await run(1), [a] = r.files;
    rule(r.hash);
    at.fail = true;
    try { assert.deepEqual(await del(r, a), { fail: "unavailable", message: S.unavailable }); } finally { at.fail = false; }
    assert.deepEqual(held(r), [a.id]);
    assert.deepEqual(await del(r, a), OK);
});

test("a hidden file answers as one that is not there, under an allow for everything, and a path that is no attached file too", T, async () => {
    const r = await run(1), [a] = r.files;
    rule(r.hash);
    const hide = policies.addRunPolicy(r.hash, { consumer: "files", effect: "hide", source: `/files/${r.path(a)}`, label: "h", origin: "person" });
    const absent = { fail: "not-found", message: S.missing };
    assert.deepEqual(await del(r, a), absent);
    assert.deepEqual(await said(r.hash), [], "nothing was judged");
    policies.removePolicy(hide.id);
    for (const p of [`attached/${a.id}`, "attached", `attached/${a.id}/`, `attached//${a.id}/f1.txt`, `attached/${a.id}/../${a.id}/f1.txt`, `attached/${a.id}/other.txt`, "agent/f1.txt", `/files/${r.path(a)}`])
        assert.deepEqual(await manage.deleteAttachedForRun(r.hash, p, { deleted: 0 }), absent, p);
    assert.deepEqual(held(r), [a.id]);
    assert.deepEqual(await del(r, a), OK);
});

test("a file is referenced when a message names its id, and never by the call that is running", T, async () => {
    const r = await run(3), [a, b, c] = r.files;
    const call = (id, f) => ({ id, name: "exec", arguments: { js: `ml.fs.rm("/files/${r.path(f)}")` } });
    runs.bgRuns.get(r.hash).messages = [
        { role: "user", content: `read @file:${a.id}` },
        { role: "assistant", content: null, tool_calls: [call("1", b)] }, { role: "tool", tool_call_id: "1", content: "done" },
        { role: "assistant", content: null, tool_calls: [call("2", c)] },
    ];
    assert.deepEqual([a, b, c].map((f) => runs.contextNamesFile(r.hash, f.id)), [true, true, false]);
    assert.equal(runs.contextNamesFile("no-such-run", a.id), null);
    rule(r.hash, "(c) => c.referenced === false");
    assert.deepEqual(await del(r, a), refusal(r, a));
    assert.deepEqual(await del(r, c), OK);
});

test("the times a rule compares are the value row's own, and judging a file does not read it", T, async () => {
    const r = await run(1), [a] = r.files;
    const row = (await values.rows()).find((x) => x.key === a.data);
    rule(r.hash, `(c) => c.attachedAt !== "${policyNow(row.createdAt)}" || c.lastRead !== "${policyNow(row.lastReadAt)}" || c.size !== ${a.bytes} || c.path !== "${r.path(a)}" || c.exists !== true`);
    assert.deepEqual(await del(r, a), refusal(r, a), "every fact is as the rule says, so it allows nothing");
    assert.equal((await values.rows()).find((x) => x.key === a.data).lastReadAt, row.lastReadAt);
});

test("a PDF whose page text was read after its data was last read then, so a rule on an old last read does not delete it", T, async () => {
    const r = await run(2), [a, b] = r.files, later = Date.now() + 3600_000;
    for (const f of r.files) f.doc = (await values.put(new Blob([`pages of ${f.id}`]), { format: "json", session: r.hash, held: true })).key;
    const reader = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB, now: () => later });
    await reader.get(a.doc);
    rule(r.hash, `(c) => c.lastRead < "${policyNow(later - 1800_000)}"`);
    assert.deepEqual((await manage.filesEditFiles(r.hash)).map((f) => f.facts.lastRead === policyNow(later)), [true, false]);
    assert.deepEqual(await del(r, a), refusal(r, a));
    assert.deepEqual(await del(r, b), OK, "the one whose pages nobody read since goes");
    assert.deepEqual(held(r), [a.id]);
});

test("only the offscreen document may ask for a run's delete", T, async () => {
    const r = await run(1), [a] = r.files;
    rule(r.hash);
    const msg = { session: r.hash, path: r.path(a), deleted: 0 }, no = { fail: "unavailable", message: S.unavailable };
        assert.deepEqual(await manage.filesRunDelete(msg, { tab: { id: 1 }, url: "https://a.example/" }), no);
    for (const bad of [{ ...msg, deleted: -1 }, { ...msg, deleted: "1" }, { ...msg, session: "" }, { ...msg, path: 1 }, undefined]) assert.deepEqual(await manage.filesRunDelete(bad, OFFSCREEN), no);
    assert.deepEqual(held(r), [a.id]);
    assert.deepEqual(await manage.filesRunDelete(msg, OFFSCREEN), OK);
});

// --- what a proposal is measured on ---

test("a proposal reads every attached file that is not hidden, with the facts a delete of it is judged on, and a session whose files are all hidden is offered nothing", T, async () => {
    const r = await run(2), [a, b] = r.files;
    assert.equal(manage.runHoldsFile(r.hash), true);
    const all = await manage.filesEditFiles(r.hash);
    assert.deepEqual(all.map((f) => [f.id, f.name, f.facts.op, f.facts.path, f.facts.size]), [a, b].map((f) => [f.id, f.name, "delete", r.path(f), f.bytes]));
    const hide = (f) => policies.addRunPolicy(r.hash, { consumer: "files", effect: "hide", source: `/files/${r.path(f)}`, label: "hidden", origin: "person" });
    hide(a);
    assert.deepEqual((await manage.filesEditFiles(r.hash)).map((f) => f.id), [b.id]);
    assert.equal(manage.runHoldsFile(r.hash), true);
    hide(b);
    assert.deepEqual(await manage.filesEditFiles(r.hash), []);
    assert.equal(manage.runHoldsFile(r.hash), false);
    assert.equal(manage.runHoldsFile((await run(0)).hash), false);
    assert.equal(manage.runHoldsFile("nobody"), false);
});

test("when the names the model is shown cannot be told, a proposal reads no list at all, not a shorter one", T, async () => {
    const r = await run(2);
    at.secrets = true;
    try { assert.equal(await manage.filesEditFiles(r.hash), null); } finally { at.secrets = false; }
    assert.equal((await manage.filesEditFiles(r.hash)).length, 2);
});

test("ml.current lists a files-edit rule by its code whatever the time is, as it lists every rule", T, async (t) => {
    const { hash } = await run(0);
    const p = rule(hash, '(c) => c.op === "delete" && c.now < "2027-03-01T11:00:00Z"');
    t.mock.timers.enable({ apis: ["Date"] });
    for (const iso of ["2027-03-01T10:30:00Z", "2027-03-01T11:00:00Z"]) {
        t.mock.timers.setTime(Date.parse(iso));
        assert.deepEqual(policies.policiesForModel(hash), [{ scope: "run", effect: "allow", label: "the rule", source: p.source }], iso);
    }
    t.mock.timers.reset();
});

// --- through the reader and ml.fs ---

/** `ml.fs` for a run over a reader whose deletes go to the worker, as the offscreen document wires it. */
function fsFor(r) {
    const files = () => runs.bgRuns.get(r.hash).p.files;
    const reader = new RangedReader({
        source: {
            attached: async () => files().map((f) => ({ handle: f.id, name: f.name, key: f.data, bytes: f.bytes, sha256: f.sha256, attachedMs: 1, turn: 1 })),
            blob: async (key) => (await values.get(key)).blob, secretForms: async () => [],
            deleted: async () => runs.bgRuns.get(r.hash).p.deletedFiles ?? [],
        },
        agent: new AgentFiles({ idb: new IDBFactory(), dbName: "t" }), hidden: () => false, hiddenAt: async () => () => false,
        runDelete: (session, path, call) => manage.filesRunDelete({ session, path, ...call }, OFFSCREEN),
    });
    const serve = fsServer(() => reader.openChannel("files"));
    /** One exec: its `ml.fs`, and what its result says after `fn` failed. */
    return async (fn, caller) => {
        const call = fsCallFor(r.hash, { send: (m) => serve.call(m.key, m.session, m.op, m.args) }, caller);
        const fs = mlFs(async (op, args) => { const a = await call.fs(op, args); if ("error" in a) throw Object.assign(new Error(a.error), { code: a.code }); return a.ok; }, { writes: true });
        let result = "ok", code;
        try { await fn(fs); } catch (e) { code = e.code; result = `The exec threw: Error: ${e.message}`; }
        call.end();
        return { code, result: withRefusalSaid(result, call.refusalSaid()) };
    };
}

test("ml.fs deletes one file at a time as it goes: once the rule no longer holds the rest stay, and the exec's result says why and how many went", T, async () => {
    const r = await run(3), [a, b, c] = r.files, exec = fsFor(r);
    rule(r.hash, `(c) => c.path !== "${r.path(c)}"`);
    const out = await exec(async (fs) => { for (const f of [a, b, c]) await fs.rm(`/files/${r.path(f)}`); });
    assert.equal(out.code, "EROFS");
    assert.ok(out.result.endsWith(`\n${refusal(r, c, undefined, " This call had already deleted 2 attached files.").message}`), out.result);
    assert.deepEqual(held(r), [c.id]);
    const next = await exec((fs) => fs.unlink(`/files/${r.path(c)}`));
    assert.ok(next.result.endsWith(`\n${refusal(r, c).message}`), "another exec counts its own deletes");
    assert.equal((await exec((fs) => fs.unlink(`/files/${r.path(a)}`))).code, "ENOENT");
    assert.deepEqual(await exec(async (fs) => { await fs.unlink(`/files/${r.path(c)}`).catch(() => {}); }), { code: undefined, result: "ok" }, "a script that caught it is told nothing");
});

test("a folder is never deleted, and names none of its files first; no other change under attached/ is made, and each says so", T, async () => {
    const r = await run(1), [a] = r.files, exec = fsFor(r), f = `/files/${r.path(a)}`;
    rule(r.hash, "(c) => true");
    const only = (op) => `\n${op} is not available under attached/; only deleting a file is.`;
    const rows = [
        ["rmdir", (fs) => fs.rm(`/files/attached/${a.id}`, { recursive: true })], ["rmdir", (fs) => fs.rmdir(`/files/attached/${a.id}`, { recursive: true })],
        ["rmdir", (fs) => fs.rmdir(`/files/attached/${a.id}`)], ["write", (fs) => fs.writeFile(f, "x")], ["write", (fs) => fs.appendFile(f, "x")],
        ["write", (fs) => fs.writeFile(`/files/attached/${a.id}/new.txt`, "x")], ["rename", (fs) => fs.rename(f, "/files/agent/x.txt")], ["mkdir", (fs) => fs.mkdir("/files/attached/d")],
        ["write", async (fs) => { await fs.writeFile("/files/agent/x", "x"); await fs.copyFile("/files/agent/x", f); }],
    ];
    for (const [op, call] of rows) {
        const out = await exec(call);
        assert.equal(out.code, "EROFS", `${op}: ${call}`);
        assert.ok(out.result.endsWith(only(op)), `${call}: ${out.result}`);
    }
    assert.equal((await exec((fs) => fs.rm("/files/attached", { recursive: true }))).code, "EROFS");
    assert.deepEqual(held(r), [a.id]);
    // A later failure outside attached/ is not explained by an earlier sentence.
    const other = await exec(async (fs) => { await fs.unlink(`/files/attached/${a.id}`).catch(() => {}); await fs.writeFile(f, "x").catch(() => {}); await fs.mkdir("/files/other"); });
    assert.doesNotMatch(other.result, /attached/);
});

// --- the ask, on the step of the code that wants the delete ---

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((x) => setTimeout(x, 0)); };
const cards = (hash) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${hash}:`));
/** Wait for this run's `n`th waiting card and return its key. */
async function card(hash) {
    for (let i = 0; i < 500; i++) { const [k] = cards(hash); if (k) return k; await new Promise((x) => setTimeout(x, 2)); }
    throw new Error("no card came");
}
/** A run whose step 3 can ask, and an exec of that step holding a delete's caller. `over`: over the caller. */
async function asking(n = 1, { host = {}, over = {} } = {}) {
    const r = await run(n), ctl = new AbortController(), state = { task: undefined, stopped: false };
    const unhost = hostAsks({ runId: r.hash, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 3, running: () => true, waitMs: 5000, ...host });
    const caller = { seq: 3, task: () => state.task, stopped: () => state.stopped, ...over };
    const letGo = holdDeleteCaller(`exec-${r.hash}`, r.hash, caller);
    const ask = (f, deleted = 0, id = `exec-${r.hash}`) => manage.filesRunDelete({ session: r.hash, path: r.path(f), deleted, caller: id }, OFFSCREEN);
    return { ...r, r, caller, state, ask, letGo, asks: () => stepAsks(r.hash, 3) ?? [], end: () => { letGo(); unhost(); ctl.abort(); } };
}
const answer = async (hash, approved) => resolveApproval(await card(hash), { approved, source: "user" });

test("ask: a delete no rule decides waits on a card of its step with the file's facts, an allow deletes it, and a decline leaves it", T, async () => {
    const w = await asking(2), [a, b] = w.files;
    const p = w.ask(a);
    const key = await card(w.hash);
    assert.deepEqual(held(w), [a.id, b.id], "nothing goes while it waits");
    const [shown] = w.asks();
    assert.deepEqual([shown.kind, shown.state, shown.facts.path, shown.facts.size, shown.facts.op], ["files-edit", "pending", w.path(a), a.bytes, "delete"]);
    resolveApproval(key, { approved: true, source: "user" });
    assert.deepEqual(await p, OK);
    assert.deepEqual(held(w), [b.id]);
    const q = w.ask(b, 1);
    await answer(w.hash, false);
    assert.deepEqual(await q, refusal(w, b, "was declined", " This call had already deleted 1 attached file."));
    assert.deepEqual(held(w), [b.id]);
    assert.equal(await stored(b), true);
    assert.deepEqual(w.asks().map((x) => x.state), ["allowed", "denied"]);
    assert.deepEqual(await said(w.hash), [["ask", "call", "no-policy"], ["allow", "call", "answered"], ["allow", "commit", "answered"], ["ask", "call", "no-policy"]]);
    w.end();
});

test("ask: a rule with the effect ask puts the card up over an allow", T, async () => {
    const w = await asking(1), [a] = w.files;
    rule(w.hash); rule(w.hash, "(c) => true", "ask");
    const p = w.ask(a);
    await answer(w.hash, true);
    assert.deepEqual(await p, OK);
    w.end();
});

test("ask: nobody answering, and a run nobody watches, leave the file and say why", T, async () => {
    const w = await asking(1, { host: { waitMs: 20 } }), [a] = w.files;
    const late = await w.ask(a);
    assert.equal(late.fail, "forbidden");
    assert.match(late.message, /^Deleting '[^']+' was not approved \(.+\)\.$/);
    w.end();
    const u = await asking(1, { host: { unattended: true } }), alone = await u.ask(u.files[0]);
    assert.equal(alone.fail, "forbidden");
    assert.match(alone.message, /^Deleting '[^']+' was /);
    assert.deepEqual([held(w).length, held(u).length], [1, 1]);
    u.end();
});

test("second judging: allowed by a rule that is gone at the removal, the delete asks then; the answer decides", T, async () => {
    for (const yes of [true, false]) {
        const w = await asking(1), [a] = w.files, p = rule(w.hash), g = between(w, () => policies.removePolicy(p.id));
        const done = w.ask(a);
        await card(w.hash);
        assert.deepEqual(held(w), [a.id]);
        g.end();
        await answer(w.hash, yes);
        assert.deepEqual(await done, yes ? OK : refusal(w, a, "was declined"));
        assert.deepEqual((await said(w.hash)).slice(0, 2).map((e) => e.slice(0, 2)), [["allow", "call"], ["ask", "commit"]]);
        w.end();
    }
});

test("second judging: after the person's yes an ask rule does not ask again, and a deny stops the delete", T, async () => {
    for (const [effect, want] of [["ask", () => OK], ["deny", (w, a) => refusal(w, a, DENIED)]]) {
        const w = await asking(1), [a] = w.files;
        const done = w.ask(a), key = await card(w.hash);
        // The context is read by both judgings after the answer; the rule comes between them.
        const g = between(w, () => rule(w.hash, "(c) => true", effect));
        resolveApproval(key, { approved: true, source: "user" });
        assert.deepEqual(await done, want(w, a), effect);
        assert.equal(cards(w.hash).length, 0);
        assert.equal(held(w).length, effect === "deny" ? 1 : 0);
        g.end(); w.end();
    }
});

test("ask: a policy saved while the card waits answers it: an allow deletes, a deny refuses", T, async () => {
    for (const effect of ["allow", "deny"]) {
        const w = await asking(1), [a] = w.files, done = w.ask(a);
        await card(w.hash);
        rule(w.hash, "(c) => true", effect);
        const r = await done;
        if (effect === "allow") assert.deepEqual(r, OK); else assert.equal(r.fail, "forbidden");
        assert.equal(held(w).length, effect === "allow" ? 0 : 1);
        assert.equal(cards(w.hash).length, 0);
        const [shown] = w.asks();
        // What the answered line says: "allowed by the policy", or the refusal's note.
        assert.deepEqual([shown.state, shown.by], [effect === "allow" ? "allowed" : "denied", { policy: "the rule" }]);
        if (effect === "deny") assert.equal(shown.note, 'the policy "the rule" refuses it');
        w.end();
    }
});

test("ask: a policy with the effect ask, or one that does not match, saved while the card waits leaves it up for the person", T, async () => {
    for (const [source, effect] of [["(c) => true", "ask"], ["(c) => c.size > 1e12", "allow"], ["(c) => c.size > 1e12", "deny"]]) {
        const w = await asking(1), [a] = w.files, done = w.ask(a), key = await card(w.hash);
        rule(w.hash, source, effect);
        await flush();
        assert.deepEqual(cards(w.hash), [key], `${effect}: ${source}`);
        assert.deepEqual([w.asks().length, w.asks()[0].state, held(w).length], [1, "pending", 1]);
        await answer(w.hash, true);
        assert.deepEqual(await done, OK);
        w.end();
    }
});

test("ask: the person deletes the file while its card waits, and the call then finds nothing there", T, async () => {
    const w = await asking(1), [a] = w.files, done = w.ask(a);
    await card(w.hash);
    rule(w.hash);   // answers the card too; the first of the two to land takes the file
    await done;
    assert.deepEqual(held(w), []);
    const v = await asking(1), [b] = v.files, waiting = v.ask(b), key = await card(v.hash);
    runs.bgRuns.get(v.hash).p.files = [];
    resolveApproval(key, { approved: true, source: "user" });
    assert.deepEqual(await waiting, { fail: "not-found", message: S.missing });
    w.end(); v.end();
});

test("ask: the code's turn stopped after the yes and before the removal deletes nothing", T, async () => {
    const w = await asking(1), [a] = w.files, done = w.ask(a), key = await card(w.hash);
    w.state.stopped = true;
    resolveApproval(key, { approved: true, source: "user" });
    const r = await done;
    assert.equal(r.fail, "forbidden");
    assert.match(r.message, /^Deleting '[^']+' was not approved \(the run is not running here\)\.$/);
    assert.deepEqual(held(w), [a.id]);
    w.end();
});

test("ask: code stopped before its card is up gets no card, and an answer sent for one does nothing", T, async () => {
    const w = await asking(1), [a] = w.files;
    w.state.stopped = true;
    const r = await w.ask(a);
    assert.match(r.message, /was not approved \(the run is not running here\)\.$/);
    assert.deepEqual([w.asks().length, cards(w.hash).length], [0, 0]);
    assert.equal(resolveApproval(`${w.hash}:3#a${"0".repeat(24)}`, { approved: true, source: "user" }), false);
    assert.deepEqual(held(w), [a.id]);
    w.end();
});

test("ask: an id nobody holds, one let go of, and one of another run have no step: no card, and the delete is refused", T, async () => {
    const w = await asking(1), other = await asking(1), [a] = w.files;
    const cell = openWireClient({ from: { kind: "offscreen" }, run: other.hash, realm: "readonly", step: { seq: 3, local: {} } });
    for (const id of ["nobody", `exec-${other.hash}`, cell.handle, undefined, 7, ""]) assert.deepEqual(await w.ask(a, 0, id ?? null), refusal(w, a), String(id));
    w.letGo();
    assert.deepEqual(await w.ask(a), refusal(w, a));
    assert.equal(cards(w.hash).length + cards(other.hash).length, 0);
    cell.close(); w.end(); other.end();
});

test("ask: a cell that waited in the queue is judged when it asks: a rule removed while it waited allows nothing, one still there does", T, async () => {
    for (const gone of [true, false]) {
        const w = await asking(1), [a] = w.files, ctl = new AbortController(), p = rule(w.hash);
        const sent = (code) => cells.find((c) => c.code === `${code} # ${w.hash}`);
        const sentOne = async (code) => { for (let i = 0; i < 500 && !sent(code); i++) await new Promise((x) => setTimeout(x, 2)); assert.ok(sent(code), `${code} was not sent`); return sent(code); };
        runs.workerRunsStarting.add(w.hash); runs.runControllers.set(w.hash, ctl); runs.runInboxes.set(w.hash, { tabId: 7, queue: [] });
        openTasks(w.hash, () => {});
        const asked = [], unhost = hostTaskAsks({ runId: w.hash, routing: "ui", emit: (ev) => asked.push(ev.ask.status) });
        const python = buildWorkerTools(w.hash, 7, () => "https://x.example/", ["python_exec"]).find((t) => t.name === "python_exec");
        const call = (code, args = {}) => {
            grantRunPython(w.hash, { sheets: [], code: `${code} # ${w.hash}`, turn: ctl.signal, approved: true, step: { seq: 3, local: {} } });
            return Promise.resolve(python.run({ code: `${code} # ${w.hash}`, ...args })).then((x) => (typeof x === "string" ? x : x.content));
        };
        try {
            const first = call("hold()", { expect_ms: 20 }), holder = await sentOne("hold()");
            pythonStarted({ type: "PY_STARTED", cell: holder.cell }, OFFSCREEN);
            assert.match(await first, /^Detached: /);
            mock.timers.enable({ apis: ["setTimeout"] });
            let second;
            try { second = call("remove()"); for (let i = 0; i < 30; i++) await new Promise((x) => setImmediate(x)); mock.timers.tick(PY_LEASE_MS); } finally { mock.timers.reset(); }
            assert.match(await second, /^Queued: /);
            assert.equal(sent("remove()"), undefined, "it waits");
            if (gone) policies.removePolicy(p.id);
            holder.end();
            const cell = await sentOne("remove()"), d = w.ask(a, 0, cell.client);
            if (gone) {
                await card(w.hash);
                assert.deepEqual(held(w), [a.id], "nothing went before the answer");
                await answer(w.hash, true);
            }
            assert.deepEqual(await d, OK);
            assert.deepEqual(held(w), []);
            assert.deepEqual((await said(w.hash)).map((e) => e.slice(0, 2))[0], [gone ? "ask" : "allow", "call"]);
            assert.equal(asked.length > 0, gone, "the card is the detached cell's own");
            cell.end();
        } finally {
            for (const c of cells) c.end();
            await endTasks(w.hash); grantRunPython(w.hash, null);
            runs.runControllers.delete(w.hash); runs.runInboxes.delete(w.hash); runs.workerRunsStarting.delete(w.hash); unhost(); w.end();
        }
    }
});

test("ask: a Python cell's open handle asks on the cell's step, and none once it is closed", T, async () => {
    const w = await asking(2), [a, b] = w.files;
    const cell = openWireClient({ from: { kind: "offscreen" }, run: w.hash, realm: "readonly", step: { seq: 3, local: {} } });
    const done = w.ask(a, 0, cell.handle);
    await answer(w.hash, true);
    assert.deepEqual(await done, OK);
    cell.close();
    assert.deepEqual(await w.ask(b, 0, cell.handle), refusal(w, b));
    w.end();
});

test("ask: the wait runs off the code's own clock", T, async () => {
    let inside = 0;
    const w = await asking(1, { over: { waiting: async (f) => { inside++; const x = await f(); inside++; return x; } } });
    const done = w.ask(w.files[0]);
    await card(w.hash);
    assert.equal(inside, 1);
    await answer(w.hash, true);
    assert.deepEqual(await done, OK);
    assert.equal(inside, 2);
    w.end();
});

test("ask: a hidden file and a missing one get one answer by the same steps, with no card and no judgement, from code with a step too", T, async () => {
    const w = await asking(1), [a] = w.files;
    policies.addRunPolicy(w.hash, { consumer: "files", effect: "hide", source: `/files/${w.path(a)}`, label: "h", origin: "person" });
    const reads = [], get = chrome.storage.sync.get, gone = fileId(w.hash, 9);
    chrome.storage.sync.get = async (k) => { reads.push(1); return get(k); };
    const count = async (f) => { reads.length = 0; const x = await w.ask(f); return [x, reads.length]; };
    try {
        await count(a);   // warm
        const hidden = await count(a), missing = await count({ id: gone, name: a.name });
        assert.deepEqual(hidden, missing);
        assert.deepEqual(hidden[0], { fail: "not-found", message: S.missing });
    } finally { chrome.storage.sync.get = get; }
    assert.equal(w.asks().length, 0);
    assert.deepEqual(await said(w.hash), []);
    w.end();
});

test("ask: a covered run is refused with the cover's own sentence and no card, under an allow too", T, async () => {
    const w = await asking(1), [a] = w.files;
    await privacy({ all: true, tabs: [], urls: {}, pending: [] });
    try {
        for (const allowed of [false, true]) {
            if (allowed) rule(w.hash);
            const r = await w.ask(a);
            assert.equal(r.fail, "forbidden");
            assert.ok(r.message.startsWith(PRIVACY_REFUSAL), r.message);
            assert.doesNotMatch(r.message, /attached|f1/);
        }
    } finally { await privacy(); }
    assert.equal(w.asks().length, 0);
    assert.deepEqual(held(w), [a.id]);
    w.end();
});

test("ask: ml.fs waits for the card and goes on: one card a file, and the exec's result says what was declined", T, async () => {
    const w = await asking(3), [a, b, c] = w.files, exec = fsFor(w);
    const out = exec(async (fs) => { for (const f of [a, b, c]) await fs.rm(`/files/${w.path(f)}`); }, w.caller);
    await answer(w.hash, true);
    await flush();
    await answer(w.hash, false);
    const { code, result } = await out;
    assert.equal(code, "EROFS");
    assert.ok(result.endsWith(`\n${refusal(w, b, "was declined", " This call had already deleted 1 attached file.").message}`), result);
    assert.deepEqual(held(w), [b.id, c.id]);
    assert.equal(w.asks().length, 2);
    w.end();
});

// --- a rule stored by the build that ended them ---

test("upgrade: a stored files-edit rule past its time decides nothing and its delete asks; one still in its time allows", T, async () => {
    const past = await asking(1), live = await asking(1);
    rule(past.hash, '(c) => c.op === "delete" && c.now < "2026-01-01T00:00:00Z"');
    rule(live.hash, '(c) => c.op === "delete" && c.now < "2999-01-01T00:00:00Z"');
    const done = past.ask(past.files[0]);
    await answer(past.hash, false);
    assert.deepEqual(await done, refusal(past, past.files[0], "was declined"));
    assert.deepEqual(await live.ask(live.files[0]), OK);
    past.end(); live.end();
});
