// files-attachments.test.mjs — `attachments` on the root answer of `files.list`: which attached files a session holds and which were deleted, from the reader to the command's answer, for this browser and for a hub client.
// Spec: docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows"; SESSION_CONTRACT.md, `files.list`.

import test from "node:test";
import assert from "node:assert/strict";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { filesListServer } from "../src/session/files-list-serve.ts";
import { ATTACHMENTS_MAX } from "../src/session/session-host.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { listSessionFiles } from "../src/sw/sw-files-list.ts";

const SECRET = "hunter2-secret";
const FORMS = [{ find: SECRET, put: "[REDACTED:KEY]", name: "KEY", index: 0 }];
const held = (handle, over = {}) => ({ handle, name: `${handle}.txt`, key: `k-${handle}`, bytes: 10, sha256: `sha-${handle}`, attachedMs: 5000, turn: 1, ...over });
const gone = (id, over = {}) => ({ id, name: `${id}.txt`, size: 7, turn: 1, at: 1000, by: "person", ...over });

/** The listing server over the real reader. */
function setup({ files = [held("a000001")], deleted = [gone("b000001")], hidden = () => false, forms = async () => FORMS } = {}) {
    const source = { attached: async () => files, deleted: async () => deleted, secretForms: forms, blob: async () => { throw new Error("a listing reads no bytes"); } };
    const reader = new RangedReader({ source, hidden, now: () => 1 });
    return filesListServer({ open: () => reader.openChannel("files"), attachedCount: async () => files.length, attachments: (s, d) => reader.attachments(s, d) });
}
const both = async (o, detail) => (await setup(o).list("s1", "", { detail })).ok.attachments;

// --- what the lists hold ---

test("the root lists the held and the deleted files, with id, name, size and turn, and when and by whom: nothing else", async () => {
    assert.deepEqual(await both({}, true), {
        held: [{ id: "a000001", name: "a000001.txt", size: 10, turn: 1 }],
        deleted: [{ id: "b000001", name: "b000001.txt", size: 7, turn: 1, at: 1000, by: "person" }],
    });
});

test("absent with nothing deleted, on another directory, and on a later page", async () => {
    assert.equal(await both({ deleted: [] }, true), undefined);
    const s = setup();
    assert.equal((await s.list("s1", "attached")).ok.attachments, undefined);
    const first = await s.list("s1", "", { limit: 1 });
    assert.equal((await s.list("s1", "", { limit: 1, cursor: first.ok.next })).ok.attachments, undefined);
});

test("past the bound the newest are kept and the lists say they are not whole", async () => {
    const many = Array.from({ length: ATTACHMENTS_MAX + 1 }, (_, i) => gone(`c${String(i).padStart(6, "0")}`, { at: i }));
    const r = await both({ deleted: many }, true);
    assert.equal(r.deleted.length, ATTACHMENTS_MAX);
    assert.equal(r.deleted.some((d) => d.at === 0), false);
    assert.equal(r.partial, true);
    assert.equal((await both({ deleted: many.slice(1) }, true)).partial, undefined, "exactly the bound is whole");
});

// --- a client that is not this browser ---

test("without detail a name is the shown one; with it, the stored one", async () => {
    const o = { files: [held("a000001", { name: `${SECRET}.csv` })], deleted: [gone("b000001", { name: `old-${SECRET}.csv` })] };
    const r = await both(o, false);
    assert.deepEqual([r.held[0].name, r.deleted[0].name], ["[REDACTED:KEY].csv", "old-[REDACTED:KEY].csv"]);
    assert.equal(JSON.stringify(r).includes(SECRET), false);
    assert.equal((await both(o, true)).deleted[0].name, `old-${SECRET}.csv`);
    // Secrets that cannot be read: no lists, whatever the rest of the listing does.
    const page = (attachments) => filesListServer({ open: () => ({ setSession() {}, dispose() {}, opendir: async () => ({ entries: [] }) }), attachedCount: async () => 1, attachments }).list("s1", "");
    const unread = new RangedReader({ source: { attached: async () => o.files, deleted: async () => o.deleted, blob: async () => null, secretForms: async () => { throw new Error("no registry"); } }, now: () => 1 });
    assert.deepEqual((await page((s, d) => unread.attachments(s, d))).ok, { entries: [], count: { attached: 1 } });
});

test("without detail a hidden file is in neither list, by a rule on it, on its folder, or one that cannot be read", async () => {
    const o = { files: [held("a000001"), held("a000002")], deleted: [gone("b000001"), gone("b000002")] };
    for (const hidden of [
        (_s, p) => p === "attached/a000001/a000001.txt" || p === "attached/b000001/b000001.txt",
        (_s, p) => p === "attached/a000001" || p === "attached/b000001",
        (_s, p) => { if (p.includes("000001")) throw new Error("rules"); return false; },
    ]) {
        const r = await both({ ...o, hidden }, false);
        assert.deepEqual([r.held.map((f) => f.id), r.deleted.map((f) => f.id), r.partial], [["a000002"], ["b000002"], true]);
        assert.equal((await both({ ...o, hidden }, true)).held.length, 2, "this browser's own pages list hidden files");
    }
    assert.equal(await both({ ...o, hidden: () => true }, false), undefined);
});

// --- the worker's rebuild ---

test("the worker rebuilds the lists field by field, drops what is not of the shape, and passes them at the root alone", async () => {
    const entry = { name: "attached", kind: "dir", size: 0, mtimeMs: 1, hidden: false, readonly: true };
    const answer = (attachments) => ({ send: async () => ({ ok: { entries: [entry], attachments } }) });
    const file = { id: "a000001", name: "a", size: 1, turn: 1 }, del = { id: "b000001", name: "b", size: 1, turn: 1, at: 5, by: "person" };
    const at = async (path, a) => (await listSessionFiles("h", path, {}, answer(a))).ok.attachments;
    assert.deepEqual(await at("", { held: [{ ...file, key: "k", sha256: "s" }], deleted: [{ ...del, path: "/x", device: "phone" }], extra: 1 }), { held: [file], deleted: [del] });
    assert.deepEqual(await at("", { held: [file], deleted: [del, { ...del, by: "Shane's phone" }, { ...del, at: "yesterday" }, null] }), { held: [file], deleted: [del], partial: true });
    assert.equal(await at("", { held: [file], deleted: [] }), undefined);
    assert.equal(await at("", { held: "x", deleted: [del] }), undefined);
    assert.equal(await at("attached", { held: [file], deleted: [del] }), undefined);
});

// --- privacy mode ---

test("a hub client gets no lists for a session privacy mode covers, or when that cannot be told; this browser does", async () => {
    const hash = "c0de0001", session = { runtime: "local", hash };
    const page = { entries: [], count: { attached: 1 }, attachments: { held: [], deleted: [gone("b000001")] } };
    const ask = async (sessionCovered, from) => {
        const index = new SessionIndex({ runtime: "local", spawn: "w1" });
        index.ingest({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
        return (await createCommandHandler({ runtime: "local", index, listFiles: async () => ({ ok: page }), ...(sessionCovered ? { sessionCovered } : {}) })({ type: "files.list", session, path: "" }, from)).data;
    };
    const hub = { via: "hub", scopes: ["view"] };
    const { attachments, ...rest } = page;
    assert.deepEqual(await ask(async () => false, hub), page);
    for (const covered of [async () => true, async () => { throw new Error("x"); }, undefined]) assert.deepEqual(await ask(covered, hub), rest);
    assert.deepEqual(await ask(async () => true, undefined), page);
});
