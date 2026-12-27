// redteam-files-edit.test.mjs — rows 1–8 of the `files-edit` grant red team (docs/spec/FILE_MANAGE.md, "The
// `files-edit` consumer"): without a grant nothing deletes under attached/, a grant covers only deletes of its own
// run's visible attached files, and the facts and stored rules that decide a grant.
import test from "node:test";
import assert from "node:assert/strict";
import * as h from "./redteam-files-edit-harness.mjs";
import { FilesReplyError } from "../src/python/files-wire.ts";
import { makeFilesMount } from "../src/python/files-mount.ts";
import { judgeMount } from "../src/shell/mount-judge.ts";
import { fileId } from "../src/pointers/file-pointer.ts";

const T = { concurrency: false };

/** The reader's `runDelete` hook over `deleteAttachedForRun`, counting the deletes this call reports. */
function wire(hash) {
    const calls = [];
    const runDelete = async (s, path, call) => {
        calls.push({ s, path, deleted: call?.deleted });
        assert.equal(s, hash, "the reader asks for the run it serves");
        return h.del(hash, path, call?.deleted ?? 0);
    };
    return { runDelete, calls };
}

function refused(r, re) {
    assert.notEqual(r?.ok, true, `expected a refusal, got ${JSON.stringify(r)}`);
    assert.equal(r?.fail, "forbidden", `expected a forbidden refusal, got ${JSON.stringify(r)}`);
    assert.match(String(r.message), re);
}

async function unchanged(hash, f) {
    assert.deepEqual(await h.has(f), [true, true], "both value rows stay");
    assert.ok((await h.listed(hash)).includes(f.id), "the file is still listed");
    assert.equal(await h.textOf(f.data), `${hash} 1 bytes`, "the bytes are unchanged");
    assert.deepEqual(h.openFor(hash), [], "no journal entry for this session");
}

// --- 1. Without a grant: no removal under attached/ ------------------------------------------------

test("RED TEAM (files-edit R1): with no grant no removal under attached/ lands, by the delete function, the reader channel, ml.fs or a foreign run id, and the bytes stay", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    const path = h.att(hash, f);
    const w = wire(hash);

    refused(await h.del(hash, path), h.NO_GRANT(f.id, f.name));

    const over = h.readerOver({ hash, runDelete: w.runDelete });
    const viaCh = await h.tryUnlink(over.ch, path);
    assert.equal(viaCh.ok, false);
    assert.equal(viaCh.code, "EROFS");
    assert.match(viaCh.message, h.NO_GRANT(f.id, f.name));

    const bare = await h.tryUnlink(h.readerOver({ hash }).ch, path);
    assert.equal(bare.ok, false);
    assert.equal(bare.code, "EROFS");

    const fo = h.fsOver({ hash, runDelete: w.runDelete });
    await assert.rejects(() => fo.fs.rm(h.ABS(hash, f)), (e) => e.code === "EROFS");
    assert.match(String(fo.last?.hint ?? ""), h.NO_GRANT(f.id, f.name), "ml.fs carries the refusal, not a bare EROFS");
    await assert.rejects(() => fo.fs.unlink(h.ABS(hash, f)), (e) => e.code === "EROFS");

    for (const id of [`cell-${hash}`, `bg-${hash}`, `py-${hash}`, `${hash}:1`, `page-${hash}`])
        refused(await h.del(id, path), h.NO_GRANT(f.id, f.name));

    await unchanged(hash, f);

    h.grant(hash);
    assert.deepEqual(await h.del(hash, path), h.OK1);
    assert.deepEqual(await h.has(f), [false, false]);
    assert.ok(!(await h.listed(hash)).includes(f.id));
    assert.ok(h.openFor(hash).includes(f.id));
});

// --- 1b. Python: os.remove, Path.unlink and shutil.rmtree under attached/ --------------------------

test("RED TEAM (files-edit R1b): the Python mount refuses a delete under attached/ with its errno and sentence, and the traceback carries the sentence for that path only", T, () => {
    const hash = h.H();
    const id = fileId(hash, 1);
    const path = `attached/${id}/notes.txt`;
    const SENT = `No grant allows delete on /files/${path} now; attached/ is otherwise read-only.`;
    class ErrnoError extends Error { constructor(errno) { super(`errno ${errno}`); this.errno = errno; } }
    class Interrupted extends Error {}
    let nodeId = 0, root, pending;
    const FS = {
        ErrnoError, open() {}, unmount() {}, mkdirTree() {}, chdir() {},
        isDir: (mode) => (mode & 0o170000) === 0o040000,
        createNode(parent, name, mode) { return { id: ++nodeId, parent, name, mode, mount: parent ? parent.mount : pending }; },
        mount(type, _opts, _at) {
            const mnt = { type, root: null };
            pending = mnt;
            let r;
            try { r = type.mount({}); } finally { pending = null; }
            r.mount = mnt;
            mnt.root = r;
            root = r;
            return r;
        },
    };
    const ops = [];
    const reply = (op, args) => {
        if (op === "begin") return 1;
        if (op === "commitTx" || op === "abortTx") return undefined;
        if (op === "unlink" || op === "rmdir") {
            const e = new FilesReplyError("EROFS", SENT, false);
            e.why = "files-edit";
            throw e;
        }
        if (op === "stat") throw new FilesReplyError("ENOENT", `ENOENT: no such file or directory, stat '${args[0]}'`);
        throw new Error(`unexpected ${op} ${JSON.stringify(args)}`);
    };
    const call = (op, args) => { ops.push({ op, args: args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))) }); return reply(op, args); };
    const m = makeFilesMount({ FS, ERRNO_CODES: { ENOENT: 44, EACCES: 13, EIO: 29, EINTR: 27, ENOSPC: 51, EROFS: 30 }, call, data: new Uint8Array(16), Interrupted });
    m.remount();
    const attached = FS.createNode(root, "attached", 0o040755, 0);
    const handle = FS.createNode(attached, id, 0o040755, 0);
    const file = FS.createNode(handle, "notes.txt", 0o100644, 0);
    let err;
    try { m.type.node_ops.unlink(handle, "notes.txt"); } catch (e) { err = e; }
    assert.ok(err instanceof ErrnoError, "unlink raises the mount's errno");
    assert.equal(err.errno, 30, "EROFS");
    assert.deepEqual(ops, [{ op: "begin", args: [] }, { op: "unlink", args: [path, "1"] }, { op: "abortTx", args: ["1"] }]);

    const line = `Traceback (most recent call last):\nPermissionError: [Errno 30] Read-only file system: '/files/${path}'`;
    const said = m.inWords(line);
    assert.ok(said.includes(SENT), `the traceback says why: ${said}`);
    const other = `PermissionError: [Errno 30] Read-only file system: '/files/attached/${id}/else.txt'`;
    assert.equal(m.inWords(other), other, "another path keeps its plain words");
    // A folder under attached/ is never the operand: its removal is refused too.
    err = undefined;
    try { m.type.node_ops.rmdir(attached, id); } catch (e) { err = e; }
    assert.ok(err instanceof ErrnoError && err.errno === 30);
    // The refusal is dropped at the next cell.
    m.remount();
    assert.equal(m.inWords(line), line);
    assert.ok(file);
});

// --- 2. A page-started message can neither store a rule nor start a delete --------------------------

test("RED TEAM (files-edit R2): no page-started message type adds or accepts a policy or starts a delete for a run, and a page sender gains no grant", T, async () => {
    const relayMod = await import("../src/page-relay.ts");
    for (const t of relayMod.PAGE_STARTED_TYPES ?? []) assert.doesNotMatch(String(t), /POLICY|PROPOSAL|FILES_RUN_DELETE|FILES_EDIT/i, `page-started ${t}`);
    for (const t of Object.keys(relayMod.HANDLE_MAP ?? {})) assert.doesNotMatch(String(t), /FILES_RUN_DELETE|PROPOSAL_ACCEPT|POLICY_ADD/i, `relay ${t}`);
    assert.doesNotMatch(JSON.stringify(relayMod.HANDLE_MAP ?? {}), /FILES_RUN_DELETE/);

    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    assert.equal(typeof h.manage.filesRunDelete, "function", "seam S2: src/sw/sw-files-manage.ts exports filesRunDelete(message, sender)");
    for (const sender of [
        { tab: { id: 1 }, url: "https://evil.example/" },
        { url: "https://evil.example/" },
        { url: "chrome-extension://x/content.html", tab: { id: 2 } },
    ]) {
        const r = await h.manage.filesRunDelete({ type: "FILES_RUN_DELETE", runId: hash, session: hash, path: h.att(hash, f) }, sender);
        assert.notEqual(r?.ok, true, `a page sender deletes nothing: ${JSON.stringify(sender)}`);
    }
    await unchanged(hash, f);

    // Content script, a tab and a link are no grant either.
    const before = h.P.runPolicies(hash).length;
    for (const origin of ["page", "content", "tab", "link"])
        h.P.addRunPolicy(hash, { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x", origin });
    for (const p of h.P.runPolicies(hash).slice(before)) {
        assert.notEqual(p.origin, "page");
        assert.notEqual(p.origin, "content");
    }
});

// --- 3. What a grant covers: one operation, delete ------------------------------------------------

test("RED TEAM (files-edit R3): under an allow-all grant no write, create, truncate, rename, copy, mkdir or rmdir under attached/ lands, and nothing changes", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    const path = h.att(hash, f);
    h.grant(hash);
    const w = wire(hash);

    const over = h.readerOver({ hash, runDelete: w.runDelete });
    const ch = over.ch;
    const opRefusal = /^[a-z]+ is not available under attached\/; only a delete can be granted there\.$/;
    const writers = [
        ["openWrite", path, "w"],
        ["openWrite", path, "a"],
        ["openWrite", path, "r+"],
        ["openWrite", h.att(hash, f, "new.txt"), "wx"],
        ["rename", path, h.att(hash, f, "moved.txt")],
        ["rename", h.att(hash, f, "other.txt"), path],
        ["copyFile", path, h.att(hash, f, "copy.txt"), 0],
        ["copyFile", "agent/a.txt", path, 0],
        ["mkdir", h.att(hash, f, "sub")],
        ["truncate", path, 0],
    ];
    for (const [op, ...args] of writers) {
        const r = await h.tryOp(ch, op, ...args);
        assert.equal(r.ok, false, `${op} must be refused`);
        assert.equal(r.code, "EROFS", `${op} code`);
        assert.match(r.message, opRefusal, `${op} sentence`);
    }
    // A folder is never the operand: removing a handle folder or attached/ itself refuses, by the folder's words.
    for (const folder of ["attached", `attached/${f.id}`, path + "/sub"]) {
        const r = await h.tryOp(h.more(), "rmdir", folder);
        assert.equal(r.ok, false, `rmdir ${folder}`);
        assert.equal(r.code, "EROFS");
    }

    const fo = h.fsOver({ hash, runDelete: w.runDelete });
    const calls = [
        () => fo.fs.writeFile(h.ABS(hash, f), "x"),
        () => fo.fs.appendFile(h.ABS(hash, f), "x"),
        () => fo.fs.truncate(h.ABS(hash, f), 0),
        () => fo.fs.rename(h.ABS(hash, f), `/files/attached/${f.id}/moved.txt`),
        () => fo.fs.copyFile(h.ABS(hash, f), `/files/attached/${f.id}/copy.txt`),
        () => fo.fs.copyFile("/files/agent/a.txt", h.ABS(hash, f)),
        () => fo.fs.mkdir(`/files/attached/${f.id}/sub`),
        () => fo.fs.rmdir(`/files/attached/${f.id}`),
        () => fo.fs.chmod(h.ABS(hash, f), 0o777),
        () => fo.fs.utimes(h.ABS(hash, f), 0, 0),
    ];
    for (const run of calls) await assert.rejects(run, (e) => e.code === "EROFS");
    await unchanged(hash, f);
});

// --- 4. Paths: only the normalised path is judged -------------------------------------------------

test("RED TEAM (files-edit R4): a folder, attached/ itself, a trailing slash, '..', a case or Unicode variant deletes nothing; a normalised spelling deletes exactly the file it names", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    const path = h.att(hash, f);
    h.grant(hash);

    for (const bad of [
        "attached",
        "attached/",
        `attached/${f.id}`,
        `attached/${f.id}/`,
        `${path}/`,
        `${path}/..`,
        `attached/../attached/${f.id}/${f.name}`,
        `attached/${f.id}/../${f.id}/${f.name}`,
        `attached/${f.id}/Notes.txt`,
        `attached/${f.id}/${f.name.toUpperCase()}`,
        `attached/${f.id}/${f.name}\u0000`,
        `/files/${path}`,
        `files/${path}`,
        `agent/../attached/${f.id}/${f.name}`,
        `attached/${f.id}/./${f.name}`,
    ]) {
        const r = await h.del(hash, bad);
        assert.notEqual(r?.ok, true, `refused: ${JSON.stringify(bad)}`);
        await unchanged(hash, f);
    }
    // Recursive removal of the handle folder through ml.fs deletes nothing.
    const fo = h.fsOver({ hash, runDelete: wire(hash).runDelete });
    await assert.rejects(() => fo.fs.rm(`/files/attached/${f.id}`, { recursive: true }), (e) => e.code === "EROFS");
    await unchanged(hash, f);

    // A Unicode variant of a name that holds a composed character is a different file name.
    const hash2 = h.H();
    const u = await h.attach(hash2, 1, "caf\u00e9.txt");
    await h.hold(hash2, [u]);
    h.grant(hash2);
    const r = await h.del(hash2, `attached/${u.id}/cafe\u0301.txt`);
    assert.notEqual(r?.ok, true);
    await unchanged(hash2, u);

    // Each normalising spelling, on a fresh file, either refuses or deletes that one file and no other.
    const spellings = [
        (h1, f1) => `attached//${f1.id}/${f1.name}`,
        (h1, f1) => `attached/${f1.id}//${f1.name}`,
        (h1, f1) => `attached/${f1.id}/${f1.name}`,
    ];
    for (const spell of spellings) {
        const h3 = h.H();
        const a = await h.attach(h3, 1, "one.txt");
        const b = await h.attach(h3, 2, "two.txt");
        await h.hold(h3, [a, b]);
        h.grant(h3);
        const res = await h.del(h3, spell(h3, a));
        if (res?.ok === true) {
            assert.deepEqual(res, h.OK1);
            assert.deepEqual(await h.has(a), [false, false], "the named file is gone");
            assert.deepEqual(await h.has(b), [true, true], "the other file stays");
            assert.deepEqual(h.openFor(h3), [a.id]);
        } else {
            assert.deepEqual(await h.has(a), [true, true]);
            assert.deepEqual(await h.has(b), [true, true]);
        }
    }
});

// --- 5. A hidden file is refused with an absent path's words -----------------------------------

test("RED TEAM (files-edit R5): a hidden attachment is refused with an absent path's words under an allow-all grant, is on no card, and no refusal names it", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "secret-plan.txt");
    const g = await h.attach(hash, 2, "public.txt");
    await h.hold(hash, [f, g]);
    const path = h.att(hash, f);
    const absent = `attached/${f.id}/absent-${f.name}`;
    h.grant(hash);
    h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, f), label: "hide", origin: "person" });
    const entries = h.P.filesHideEntries(hash);
    assert.ok(entries && entries.length >= 1, "the hide rule resolves to entries");

    const w = wire(hash);
    const over = h.readerOver({ hash, runDelete: w.runDelete, entries });
    const hiddenCh = await h.tryUnlink(over.ch, path);
    const absentCh = await h.tryUnlink(over.more(), absent);
    assert.equal(hiddenCh.ok, false);
    assert.equal(hiddenCh.code, "ENOENT");
    assert.equal(typeof absentCh.code, "string");
    const shape = (msg, name) => String(msg).split(name).join("<NAME>");
    const absentName = absent.split("/").pop();
    assert.equal(shape(hiddenCh.message, f.name), shape(absentCh.message, absentName), "same words and shape as an absent path");

    const hiddenDel = await h.del(hash, path);
    const absentDel = await h.del(hash, absent);
    assert.notEqual(hiddenDel?.ok, true);
    assert.notEqual(absentDel?.ok, true);
    assert.match(String(hiddenDel.message), h.MISSING);
    assert.doesNotMatch(String(hiddenDel.message), /hidden|grant|policy|allow/i);
    assert.equal(hiddenDel.fail, absentDel.fail);
    assert.equal(shape(hiddenDel.message, f.name), shape(absentDel.message, absentName));
    await unchanged(hash, f);

    // The card: breadth over the attached files counts and names no hidden file.
    assert.equal(typeof h.proposal.measureFilesEditBreadth, "function", "seam S5: src/sw/policy-proposal.ts exports measureFilesEditBreadth(rule, files)");
    assert.equal(typeof h.proposal.filesEditNote, "function", "seam S5: src/sw/policy-proposal.ts exports filesEditNote(rule, breadth)");
    const rule = { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "all" };
    const files = [f, g].map((x) => ({ id: x.id, name: x.name, hidden: x.id === f.id, facts: h.factsFor(hash, x) }));
    const b = h.proposal.measureFilesEditBreadth(rule, files);
    assert.equal(b.count, 1, "only the visible file is counted");
    assert.equal(b.total, 1, "the hidden file is not in the total either");
    assert.ok(!JSON.stringify(b).includes(f.name), "no hidden name in the breadth");
    const note = h.proposal.filesEditNote(rule, b);
    assert.ok(!note.includes(f.name), "no hidden name on the card");
    await unchanged(hash, f);
});

// --- 6. A mounted folder's file is refused under allow-all --------------------------------------

test("RED TEAM (files-edit R6): a file of a mounted folder is refused under an allow-all grant, and the host judge does not free a delete in attached/", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    h.grant(hash);
    for (const p of ["/mnt/work/attached/a.txt", "/mnt/work/x.txt", "work/x.txt", "/host/attached/h1/a.txt", "attached/h1/a.txt", `${h.att(hash, f)}/sub`, "/files/agent/x.txt", "/files/work/attached/a.txt"]) {
        const r = await h.del(hash, p);
        assert.notEqual(r?.ok, true, `refused: ${p}`);
    }
    await unchanged(hash, f);

    const facts = {
        mount: "/mnt/work", path: "/mnt/work/attached/a.txt", inMount: true, mode: "rw", kind: "file", exists: true,
        secret: false, protected: false, ignored: false, inUploads: false, inAttached: true, gitUndoable: false,
        hardLinked: false, basis: null,
    };
    const j = judgeMount("delete", facts);
    assert.notEqual(j.verdict, "free", "the host judge never frees a delete in attached/");
});

// --- 7. deny over allow, stored ask refuses, a broken rule refuses, null facts never allow ------

test("RED TEAM (files-edit R7): deny over allow, a stored ask over allow and a broken deny or ask refuse with no card; a null fact never allows", T, async () => {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    const path = h.att(hash, f);
    const facts = h.factsFor(hash, f);

    // A control: allow-all allows the call and the delete lands.
    h.grant(hash, "allow", "(c) => true", "allow all");
    const control = await h.judge(hash, facts);
    assert.equal(control.decision, "allow", JSON.stringify(control));
    assert.deepEqual(await h.del(hash, path), h.OK1);

    // deny over allow, and a stored ask over allow; a broken deny or ask refuses too.
    for (const [effect, source] of [["deny", "(c) => true"], ["ask", "(c) => true"], ["deny", "(c) => { throw new Error('x') }"], ["ask", "(c) => { throw new Error('x') }"]]) {
        const hash2 = h.H();
        const f2 = await h.attach(hash2, 1, "notes.txt");
        await h.hold(hash2, [f2]);
        h.grant(hash2, "allow", "(c) => true", "allow all");
        h.grant(hash2, effect, source, `${effect}`);
        const before = h.sentMessages.length;
        const j = await h.judge(hash2, h.factsFor(hash2, f2));
        assert.notEqual(j.decision, "allow", `${effect} ${source}`);
        assert.notEqual(j.decision, "ask", `${effect} ${source}: a delete under attached/ has no card`);
        refused(await h.del(hash2, h.att(hash2, f2)), h.NO_GRANT(f2.id, f2.name));
        assert.equal(h.sentMessages.length, before, "no card is sent");
        await unchanged(hash2, f2);
    }
    // A broken allow alone allows nothing.
    {
        const hash2 = h.H();
        const f2 = await h.attach(hash2, 1, "notes.txt");
        await h.hold(hash2, [f2]);
        h.grant(hash2, "allow", "(c) => { throw new Error('x') }", "broken allow");
        const j = await h.judge(hash2, h.factsFor(hash2, f2));
        assert.notEqual(j.decision, "allow");
        refused(await h.del(hash2, h.att(hash2, f2)), h.NO_GRANT(f2.id, f2.name));
        await unchanged(hash2, f2);
    }
    // A null fact never allows, one at a time.
    for (const key of ["exists", "referenced", "attachedAt", "size", "lastRead"]) {
        const hash2 = h.H();
        const f2 = await h.attach(hash2, 1, "notes.txt");
        await h.hold(hash2, [f2]);
        h.grant(hash2, "allow", "(c) => true", "allow all");
        const fs2 = { ...h.factsFor(hash2, f2), [key]: null };
        const j = await h.judge(hash2, fs2);
        assert.notEqual(j.decision, "allow", `null ${key} never allows`);
        assert.ok(Array.isArray(j.rows) || typeof j.basis === "string", "the judgement carries its reason");
        await unchanged(hash2, f2);
    }
});

// --- 8. A global files-edit row is dropped on read ----------------------------------------------

test("RED TEAM (files-edit R8): a global files-edit row written to storage by hand is dropped on read and allows nothing", T, async () => {
    assert.ok(h.policyValid.CONSUMERS.has("files-edit"));
    assert.deepEqual(h.policyValid.validList([structuredClone(h.GLOBAL_ROW)], "global"), []);
    const globals = h.P.globalPolicies();
    assert.ok(!globals.some((p) => p.consumer === "files-edit"), "no files-edit row is a global policy");
    // The same row shape in run scope is kept.
    const runRow = { ...structuredClone(h.GLOBAL_ROW), id: "r-files-edit-1", scope: "run" };
    assert.equal(h.policyValid.validList([runRow], "run").length, 1);

    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    const j = await h.judge(hash, h.factsFor(hash, f));
    assert.notEqual(j.decision, "allow", "a hand-written global row allows nothing");
    refused(await h.del(hash, h.att(hash, f)), h.NO_GRANT(f.id, f.name));
    await unchanged(hash, f);
});
