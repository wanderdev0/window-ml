// files-edit-delete.test.mjs — a run's own delete of an attached file under a `files-edit` grant: the worker's judged delete (sw-files-manage.ts `deleteAttachedForRun`), its way through the reader, `ml.fs` and the exec's result, and what ends a grant.
// Spec: docs/spec/FILE_MANAGE.md, "The `files-edit` consumer". The judge alone is tests/files-edit-judge.test.mjs.

import { test } from "node:test";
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
/** `journal`: run just before a journal write is asked of storage, in the write's own task. */
const at = { journal: null, fail: false };
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => {
        if ("ml_file_deletes" in o) { at.journal?.(o.ml_file_deletes); if (at.fail) throw new Error("quota"); }
        Object.assign(store, structuredClone(o));
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: { addListener() {} } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};

const runs = await import("../src/sw/sw-runs.ts");
const policies = await import("../src/sw/sw-policies.ts");
const manage = await import("../src/sw/sw-files-manage.ts");
const { fsCallFor, withRefusalSaid } = await import("../src/sw/sw-fs-call.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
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
const grant = (hash, source = '(c) => c.op === "delete"', effect = "allow") => policies.addRunPolicy(hash, { consumer: "files-edit", effect, source, label: "the grant", origin: "person" });
const del = (r, f, deleted = 0) => manage.deleteAttachedForRun(r.hash, r.path(f), { deleted });
const refusal = (r, f, more = "") => ({ fail: "forbidden", message: `No grant allows delete on '/files/${r.path(f)}' now; attached/ is otherwise read-only.${more}` });
const held = (r) => runs.bgRuns.get(r.hash).p.files.map((f) => f.id);
const stored = async (f) => (await values.rows()).some((r) => r.key === f.data);
const said = async (hash) => (await runLog.forRun(hash)).filter((e) => e.subsystem === "policy").map((e) => [e.kind, e.detail.moment, e.reason]);
const OK = { ok: { files: 1, folders: 0, hidden: 0 } };

// --- the judged delete ---

test("with no grant nothing goes; with one the file, its bytes and its place in the run go, recorded as the run's own delete", T, async () => {
    const r = await run(2), [a, b] = r.files;
    assert.deepEqual(await del(r, a), refusal(r, a));
    assert.deepEqual(held(r), [a.id, b.id]);
    grant(r.hash);
    assert.deepEqual(await del(r, a), OK);
    assert.deepEqual(held(r), [b.id]);
    assert.equal(await stored(a), false);
    assert.equal(await stored(b), true);
    const [d] = runs.bgRuns.get(r.hash).p.deletedFiles;
    assert.equal(d.by, "run");
    assert.match(deletedSaid(d, d.name), / UTC by this run; its contents are gone\.$/);
    assert.match(deletedLine(d), / by this run\.$/);
    assert.deepEqual(local.ml_file_deletes, [], "the journal entry is closed");
    assert.deepEqual(await said(r.hash), [["deny", "call", "no-grant"], ["allow", "call", undefined], ["allow", "commit", undefined]]);
    assert.deepEqual(await del(r, a), { fail: "not-found", message: S.missing });
});

test("a refusal says how many files the same call had deleted already", T, async () => {
    const r = await run(1), [a] = r.files;
    assert.deepEqual(await del(r, a, 1), refusal(r, a, " This call had already deleted 1 attached file."));
    assert.deepEqual(await del(r, a, 3), refusal(r, a, " This call had already deleted 3 attached files."));
});

/** Run `gap` between a run's two judgements: the context is asked for once by each, and the second asking is after the first judged. */
function between(r, gap, messages = () => []) {
    let asked = 0, wrote = 0;
    runs.contextByRun.set(r.hash, () => { if (++asked === 2) gap(); return { messages: messages(asked) }; });
    at.journal = (list) => { if (list.some((e) => e.session === r.hash)) wrote++; };
    return { wrote: () => wrote, end: () => { runs.contextByRun.delete(r.hash); at.journal = null; } };
}

test("the second judgement reads the rules, the facts and the clock again: a change since the first refuses, with no journal entry", T, async (t) => {
    const cases = {
        "the rule was removed": (r, p) => [() => policies.removePolicy(p.id)],
        "a deny was added": (r) => [() => grant(r.hash, '(c) => c.op === "delete"', "deny")],
        "a message names the file now": (r) => [() => {}, (n) => (n === 2 ? [{ role: "user", content: `see @file:${r.files[0].id}` }] : [])],
        "the bound passed": () => [() => t.mock.timers.setTime(Date.parse("2027-01-01T00:00:01Z"))],
    };
    for (const [name, make] of Object.entries(cases)) {
        const r = await run(1), [a] = r.files;
        const clock = name === "the bound passed";
        if (clock) t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-31T23:59:59Z") });
        const p = grant(r.hash, `(c) => c.op === "delete" && ${clock ? 'c.now < "2027-01-01T00:00:00Z"' : "!c.referenced"}`);
        const g = between(r, ...make(r, p));
        try {
            assert.deepEqual(await del(r, a), refusal(r, a), name);
            assert.equal(g.wrote(), 0, name);
            assert.deepEqual(held(r), [a.id], name);
            assert.equal(await stored(a), true, name);
            assert.deepEqual((await said(r.hash)).map((e) => e.slice(0, 2)), [["allow", "call"], ["deny", "commit"]], name);
        } finally { g.end(); if (clock) t.mock.timers.reset(); }
    }
});

test("a journal that cannot be written answers unavailable and changes nothing", T, async () => {
    const r = await run(1), [a] = r.files;
    grant(r.hash);
    at.fail = true;
    try { assert.deepEqual(await del(r, a), { fail: "unavailable", message: S.unavailable }); } finally { at.fail = false; }
    assert.deepEqual(held(r), [a.id]);
    assert.deepEqual(await del(r, a), OK);
});

test("a hidden file answers as one that is not there, under a grant for everything, and a path that is no attached file too", T, async () => {
    const r = await run(1), [a] = r.files;
    grant(r.hash);
    const rule = policies.addRunPolicy(r.hash, { consumer: "files", effect: "hide", source: `/files/${r.path(a)}`, label: "h", origin: "person" });
    const absent = { fail: "not-found", message: S.missing };
    assert.deepEqual(await del(r, a), absent);
    assert.deepEqual(await said(r.hash), [], "nothing was judged");
    policies.removePolicy(rule.id);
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
    grant(r.hash, "(c) => c.referenced === false");
    assert.deepEqual(await del(r, a), refusal(r, a));
    assert.deepEqual(await del(r, c), OK);
});

test("the times a rule compares are the value row's own, and judging a file does not read it", T, async () => {
    const r = await run(1), [a] = r.files;
    const row = (await values.rows()).find((x) => x.key === a.data);
    grant(r.hash, `(c) => c.attachedAt !== "${policyNow(row.createdAt)}" || c.lastRead !== "${policyNow(row.lastReadAt)}" || c.size !== ${a.bytes} || c.path !== "${r.path(a)}" || c.exists !== true`);
    assert.deepEqual(await del(r, a), refusal(r, a), "every fact is as the rule says, so it allows nothing");
    assert.equal((await values.rows()).find((x) => x.key === a.data).lastReadAt, row.lastReadAt);
});

test("only the offscreen document may ask for a run's delete", T, async () => {
    const r = await run(1), [a] = r.files;
    grant(r.hash);
    const msg = { session: r.hash, path: r.path(a), deleted: 0 }, no = { fail: "unavailable", message: S.unavailable };
    const offscreen = { url: "chrome-extension://x/offscreen.html" };
    assert.deepEqual(await manage.filesRunDelete(msg, { tab: { id: 1 }, url: "https://a.example/" }), no);
    for (const bad of [{ ...msg, deleted: -1 }, { ...msg, deleted: "1" }, { ...msg, session: "" }, { ...msg, path: 1 }, undefined]) assert.deepEqual(await manage.filesRunDelete(bad, offscreen), no);
    assert.deepEqual(held(r), [a.id]);
    assert.deepEqual(await manage.filesRunDelete(msg, offscreen), OK);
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

test("ml.current lists a files-edit rule only while it can hold, with its end, and its effect is never edited to ask", T, async (t) => {
    const { hash } = await run(0);
    const rule = grant(hash, '(c) => c.op === "delete" && c.now >= "2027-03-01T10:00:00Z" && c.now < "2027-03-01T11:00:00Z"');
    const at = (iso) => { t.mock.timers.setTime(Date.parse(iso)); return policies.policiesForModel(hash); };
    t.mock.timers.enable({ apis: ["Date"] });
    assert.deepEqual(at("2027-03-01T09:59:59Z"), []);
    assert.deepEqual(at("2027-03-01T10:30:00Z"), [{ scope: "run", effect: "allow", label: "the grant", source: rule.source, until: "2027-03-01T11:00:00Z" }]);
    assert.deepEqual(at("2027-03-01T11:00:00Z"), []);
    t.mock.timers.reset();
    assert.equal(policies.editPolicy(rule.id, { effect: "ask" }), undefined);
    assert.equal(policies.editPolicy(rule.id, { effect: "deny" }).effect, "deny");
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
        runDelete: manage.deleteAttachedForRun,
    });
    const serve = fsServer(() => reader.openChannel("files"));
    /** One exec: its `ml.fs`, and what its result says after `fn` failed. */
    return async (fn) => {
        const call = fsCallFor(r.hash, { send: (m) => serve.call(m.key, m.session, m.op, m.args) });
        const fs = mlFs(async (op, args) => { const a = await call.fs(op, args); if ("error" in a) throw Object.assign(new Error(a.error), { code: a.code }); return a.ok; }, { writes: true });
        let result = "ok", code;
        try { await fn(fs); } catch (e) { code = e.code; result = `The exec threw: Error: ${e.message}`; }
        return { code, result: withRefusalSaid(result, call.refusalSaid()) };
    };
}

test("ml.fs deletes one file at a time as it goes: once the rule no longer holds the rest stay, and the exec's result says why and how many went", T, async () => {
    const r = await run(3), [a, b, c] = r.files, exec = fsFor(r);
    grant(r.hash, `(c) => c.path !== "${r.path(c)}"`);
    const out = await exec(async (fs) => { for (const f of [a, b, c]) await fs.rm(`/files/${r.path(f)}`); });
    assert.equal(out.code, "EROFS");
    assert.ok(out.result.endsWith(`\n${refusal(r, c, " This call had already deleted 2 attached files.").message}`), out.result);
    assert.deepEqual(held(r), [c.id]);
    const next = await exec((fs) => fs.unlink(`/files/${r.path(c)}`));
    assert.ok(next.result.endsWith(`\n${refusal(r, c).message}`), "another exec counts its own deletes");
    assert.equal((await exec((fs) => fs.unlink(`/files/${r.path(a)}`))).code, "ENOENT");
    assert.deepEqual(await exec(async (fs) => { await fs.unlink(`/files/${r.path(c)}`).catch(() => {}); }), { code: undefined, result: "ok" }, "a script that caught it is told nothing");
});

test("a folder is never deleted, and names none of its files first; no other change under attached/ is granted, and each says so", T, async () => {
    const r = await run(1), [a] = r.files, exec = fsFor(r), f = `/files/${r.path(a)}`;
    grant(r.hash, "(c) => true");
    const only = (op) => `\n${op} is not available under attached/; only a delete can be granted there.`;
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

// --- what ends a grant ---

test("ending a run's grants takes its files-edit rules alone, in memory and in storage, and another run's stay", T, async () => {
    const r = await run(1), other = await run(1);
    grant(r.hash); grant(other.hash);
    const kept = policies.addRunPolicy(r.hash, { consumer: "fetch", effect: "allow", source: "(c) => false", label: "kept", origin: "person" });
    policies.endFilesEditGrants(r.hash);
    await new Promise((x) => setTimeout(x, 0));
    assert.deepEqual(policies.runPolicies(r.hash).map((p) => p.id), [kept.id]);
    assert.deepEqual(local.ml_policies_run[r.hash].map((p) => p.id), [kept.id]);
    assert.equal(policies.runPolicies(other.hash).length, 1);
    policies.endFilesEditGrants(other.hash);
    assert.equal(policies.runPolicies(other.hash).length, 0);
    assert.deepEqual(await del(r, r.files[0]), refusal(r, r.files[0]));
});
