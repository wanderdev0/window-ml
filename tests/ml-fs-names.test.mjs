// ml-fs-names.test.mjs — `ml.fs`'s name changes with writes ON (ml-fs-harness.mjs, `writes: true`): mkdir, rmdir, rm,
// unlink, rename, copyFile, cp and mkdtemp against Node's fs/promises on a temp directory; each call one transaction,
// so a failure lands nothing; where they may act (agent/ only). With writes off each is EROFS (ml-fs.test.mjs). Spec:
// docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`: Node's `fs/promises`, with a session's files as its disk" and "Writes".
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import nodeFsp from "node:fs/promises";
import nodeFs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fsOver } from "./ml-fs-harness.mjs";
import { deriveFakes, sessionFakeKey } from "../src/secret-fake.ts";

const T = { timeout: 10000 };

/** A writable session: one attachment, `agent/` empty. */
const writable = (over = {}) => fsOver({ writes: true, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] }, ...over });

/** The code, syscall and path of a rejection. */
const fails = async (p) => { try { await p; } catch (e) { return { code: e.code, syscall: e.syscall, path: e.path }; } assert.fail("did not reject"); };

let tmp;
before(async () => { tmp = await nodeFsp.mkdtemp(path.join(os.tmpdir(), "mlfs-n-")); });
after(async () => { if (tmp) await nodeFsp.rm(tmp, { recursive: true, force: true }); });

/** A value reduced to what is compared: the temp prefix as `/files/agent`. */
function norm(v, root) {
    if (typeof v === "string") return v.split(root).join("/files/agent");
    if (Array.isArray(v)) return v.map((x) => norm(x, root));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x, root)]));
    return v;
}

/** What a script came to: its value, or its error's code, syscall and path (an `ERR_*` error's code alone: Node's message is its own). */
async function outcome(script, fs, P, root) {
    try { return { ok: norm(await script(fs, P), root) }; }
    catch (e) { return { err: String(e.code).startsWith("ERR_") ? { code: e.code } : { code: e.code, syscall: e.syscall, path: norm(e.path, root) } }; }
}

/** Every path under the folder, sorted, folders marked with a slash: what a change left. */
const tree = async (fs, P) => {
    const out = [];
    for (const e of await fs.readdir(P(""), { recursive: true, withFileTypes: true })) {
        const rel = path.posix.join(path.relative(P(""), e.parentPath ?? e.path).split(path.sep).join("/"), e.name);
        out.push(e.isDirectory() ? `${rel}/` : rel);
    }
    return out.sort();
};

/** A file of `text`, its folders made first. */
const put = async (fs, P, rel, text = rel) => { const d = rel.split("/").slice(0, -1).join("/"); if (d) await fs.mkdir(P(d), { recursive: true }); await fs.writeFile(P(rel), text); };

// --- Node parity: one corpus of name-change scripts, run on Node's fs/promises and on ml.fs ---

/** Each script gets a fresh folder on each side, so the rows are independent. */
const NAMES_CORPUS = {
    "mkdir, then it is a folder": async (fs, P) => { await fs.mkdir(P("d")); return [(await fs.stat(P("d"))).isDirectory(), await tree(fs, P)]; },
    "mkdir on an existing folder is EEXIST": async (fs, P) => { await fs.mkdir(P("d")); await fs.mkdir(P("d")); },
    "mkdir on an existing file is EEXIST": async (fs, P) => { await put(fs, P, "f"); await fs.mkdir(P("f")); },
    "mkdir under a missing folder is ENOENT": async (fs, P) => { await fs.mkdir(P("a/b")); },
    "mkdir recursive resolves to the first folder made": async (fs, P) => { await fs.mkdir(P("a")); return [await fs.mkdir(P("a/b/c"), { recursive: true }), await tree(fs, P)]; },
    "mkdir recursive on an existing folder resolves to undefined": async (fs, P) => { await fs.mkdir(P("a")); return [await fs.mkdir(P("a"), { recursive: true }) ?? "undefined"]; },
    "mkdir recursive through a file is ENOTDIR": async (fs, P) => { await put(fs, P, "f"); await fs.mkdir(P("f/x/y"), { recursive: true }); },
    "rmdir an empty folder": async (fs, P) => { await fs.mkdir(P("d")); await fs.rmdir(P("d")); return tree(fs, P); },
    "rmdir a folder with a file is ENOTEMPTY": async (fs, P) => { await put(fs, P, "d/f"); await fs.rmdir(P("d")); },
    "rmdir a file is ENOTDIR": async (fs, P) => { await put(fs, P, "f"); await fs.rmdir(P("f")); },
    "rmdir a missing folder is ENOENT": async (fs, P) => { await fs.rmdir(P("d")); },
    "unlink a file": async (fs, P) => { await put(fs, P, "f"); await fs.unlink(P("f")); return tree(fs, P); },
    "unlink a missing file is ENOENT": async (fs, P) => { await fs.unlink(P("f")); },
    "rm a file": async (fs, P) => { await put(fs, P, "f"); await fs.rm(P("f")); return tree(fs, P); },
    "rm a missing path is ENOENT": async (fs, P) => { await fs.rm(P("f")); },
    "rm a missing path with force is nothing": async (fs, P) => { await fs.rm(P("f"), { force: true }); return tree(fs, P); },
    "rm a folder without recursive is ERR_FS_EISDIR": async (fs, P) => { await fs.mkdir(P("d")); await fs.rm(P("d")); },
    "rm recursive takes the tree": async (fs, P) => { await put(fs, P, "d/a"); await put(fs, P, "d/e/b"); await put(fs, P, "keep"); await fs.rm(P("d"), { recursive: true }); return tree(fs, P); },
    "rename a file": async (fs, P) => { await put(fs, P, "a", "A"); await fs.rename(P("a"), P("b")); return [await tree(fs, P), await fs.readFile(P("b"), "utf8")]; },
    "rename onto an existing file replaces it": async (fs, P) => { await put(fs, P, "a", "A"); await put(fs, P, "b", "B"); await fs.rename(P("a"), P("b")); return [await tree(fs, P), await fs.readFile(P("b"), "utf8")]; },
    "rename a folder moves what is under it": async (fs, P) => { await put(fs, P, "d/e/f"); await fs.rename(P("d"), P("m")); return tree(fs, P); },
    "rename onto itself is nothing": async (fs, P) => { await put(fs, P, "a"); await fs.rename(P("a"), P("a")); return tree(fs, P); },
    "rename a folder into itself is EINVAL": async (fs, P) => { await fs.mkdir(P("d")); await fs.rename(P("d"), P("d/in")); },
    "rename a missing path is ENOENT": async (fs, P) => { await fs.rename(P("a"), P("b")); },
    "rename a folder onto a file is ENOTDIR": async (fs, P) => { await fs.mkdir(P("d")); await put(fs, P, "f"); await fs.rename(P("d"), P("f")); },
    "copyFile": async (fs, P) => { await put(fs, P, "a", "A"); await fs.copyFile(P("a"), P("b")); return [await tree(fs, P), await fs.readFile(P("b"), "utf8")]; },
    "copyFile over an existing file replaces it": async (fs, P) => { await put(fs, P, "a", "A"); await put(fs, P, "b", "B"); await fs.copyFile(P("a"), P("b")); return fs.readFile(P("b"), "utf8"); },
    "copyFile with COPYFILE_EXCL onto an existing file is EEXIST": async (fs, P) => { await put(fs, P, "a"); await put(fs, P, "b"); await fs.copyFile(P("a"), P("b"), fs.constants.COPYFILE_EXCL); },
    "copyFile of a missing file is ENOENT": async (fs, P) => { await fs.copyFile(P("a"), P("b")); },
    "cp a file": async (fs, P) => { await put(fs, P, "a", "A"); await fs.cp(P("a"), P("b")); return [await tree(fs, P), await fs.readFile(P("b"), "utf8")]; },
    "cp a file makes the folders on the way": async (fs, P) => { await put(fs, P, "a", "A"); await fs.cp(P("a"), P("x/y/b")); return tree(fs, P); },
    "cp a folder recursive": async (fs, P) => { await put(fs, P, "d/a"); await put(fs, P, "d/e/b"); await fs.cp(P("d"), P("c"), { recursive: true }); return tree(fs, P); },
    "cp a folder onto a folder merges": async (fs, P) => { await put(fs, P, "d/a", "new"); await put(fs, P, "c/a", "old"); await put(fs, P, "c/z"); await fs.cp(P("d"), P("c"), { recursive: true }); return [await tree(fs, P), await fs.readFile(P("c/a"), "utf8")]; },
    "cp a folder without recursive is ERR_FS_EISDIR": async (fs, P) => { await fs.mkdir(P("d")); await fs.cp(P("d"), P("c")); },
    "cp with force off keeps the file there": async (fs, P) => { await put(fs, P, "a", "A"); await put(fs, P, "b", "B"); await fs.cp(P("a"), P("b"), { force: false }); return fs.readFile(P("b"), "utf8"); },
    "cp with errorOnExist is ERR_FS_CP_EEXIST": async (fs, P) => { await put(fs, P, "a"); await put(fs, P, "b"); await fs.cp(P("a"), P("b"), { force: false, errorOnExist: true }); },
    "cp a folder into itself is ERR_FS_CP_EINVAL": async (fs, P) => { await put(fs, P, "d/a"); await fs.cp(P("d"), P("d/in"), { recursive: true }); },
    "cp onto itself is ERR_FS_CP_EINVAL": async (fs, P) => { await put(fs, P, "a"); await fs.cp(P("a"), P("a")); },
    "cp a file onto a folder is ERR_FS_CP_NON_DIR_TO_DIR": async (fs, P) => { await put(fs, P, "a"); await fs.mkdir(P("d")); await fs.cp(P("a"), P("d")); },
    "cp a folder onto a file is ERR_FS_CP_DIR_TO_NON_DIR": async (fs, P) => { await fs.mkdir(P("d")); await put(fs, P, "f"); await fs.cp(P("d"), P("f"), { recursive: true }); },
    "cp a missing path is ENOENT": async (fs, P) => { await fs.cp(P("a"), P("b")); },
    "mkdtemp makes a folder: the prefix and six characters": async (fs, P) => {
        const made = await fs.mkdtemp(P("t-"));
        return [made.startsWith(P("t-")), made.length - P("t-").length, (await fs.stat(made)).isDirectory()];
    },
};

/**
 * The rows where Linux and macOS answer differently: what Linux says, which the mount follows. Run on Node only on Linux.
 * Unlinking a folder is EISDIR on Linux (EPERM on macOS); a file renamed onto a folder is EISDIR on Linux; a folder onto a
 * non-empty folder is ENOTEMPTY on both, but macOS's is EEXIST under some volumes.
 */
const LINUX_ROWS = {
    "unlink a folder is EISDIR": [async (fs, P) => { await fs.mkdir(P("d")); await fs.unlink(P("d")); }, { err: { code: "EISDIR", syscall: "unlink", path: "/files/agent/d" } }],
    "rename a file onto a folder is EISDIR": [async (fs, P) => { await put(fs, P, "f"); await fs.mkdir(P("d")); await fs.rename(P("f"), P("d")); }, { err: { code: "EISDIR", syscall: "rename", path: "/files/agent/f" } }],
    "rename a folder onto a non-empty folder is ENOTEMPTY": [async (fs, P) => { await fs.mkdir(P("a")); await put(fs, P, "b/x"); await fs.rename(P("a"), P("b")); }, { err: { code: "ENOTEMPTY", syscall: "rename", path: "/files/agent/a" } }],
};

let n = 0;
for (const [name, script] of Object.entries(NAMES_CORPUS)) {
    test(`parity: ${name}`, T, async () => {
        const dir = path.join(tmp, `case${n++}`);
        await nodeFsp.mkdir(dir);
        const NODE_P = (rel) => (rel ? path.join(dir, rel) : dir);
        const ML_P = (rel) => (rel ? `/files/agent/${rel}` : "/files/agent");
        const node = await outcome(script, nodeFsp, NODE_P, dir);
        const mine = await outcome(script, writable().fs, ML_P, dir);
        assert.deepEqual(mine, node);
    });
}

for (const [name, [script, linux]] of Object.entries(LINUX_ROWS)) {
    test(`parity (Linux's answer): ${name}`, T, async () => {
        const dir = path.join(tmp, `case${n++}`);
        await nodeFsp.mkdir(dir);
        assert.deepEqual(await outcome(script, writable().fs, (rel) => (rel ? `/files/agent/${rel}` : "/files/agent"), dir), linux);
        if (process.platform === "linux") assert.deepEqual(await outcome(script, nodeFsp, (rel) => (rel ? path.join(dir, rel) : dir), dir), linux);
    });
}

// --- where a name change may act: agent/ only, each call whole or not at all ---

test("a name change outside agent/ is EROFS and changes nothing: attached/, the root, /files/agent itself", T, async () => {
    const { fs, committed } = writable();
    const f = "/files/attached/h1/notes.txt";
    const rows = [
        [() => fs.mkdir("/files/attached/d"), "mkdir"], [() => fs.unlink(f), "unlink"], [() => fs.rm(f), "rm"],
        [() => fs.rmdir("/files/attached/h1"), "rmdir"], [() => fs.rename(f, "/files/agent/x"), "rename"], [() => fs.rename("/files/agent", "/files/agent2"), "rename"],
        [() => fs.copyFile("/files/agent/none", f), "copyfile"], [() => fs.rmdir("/files/agent"), "rmdir"], [() => fs.mkdir("/files/d"), "mkdir"],
    ];
    await fs.writeFile("/files/agent/none", "x");
    for (const [call, syscall] of rows) {
        const e = await fails(call());
        assert.equal(e.code, "EROFS", `${syscall} ${JSON.stringify(e)}`);
    }
    assert.equal(await fs.readFile(f, "utf8"), "attached text");
    assert.equal(committed.length, 1, "only the writeFile landed");
});

test("copyFile and cp read from attached/ into agent/: the person's file stays, the copy is code's", T, async () => {
    const { fs } = writable();
    await fs.copyFile("/files/attached/h1/notes.txt", "/files/agent/copy.txt");
    await fs.cp("/files/attached/h1", "/files/agent/h1", { recursive: true });
    assert.equal(await fs.readFile("/files/agent/copy.txt", "utf8"), "attached text");
    assert.deepEqual(await fs.readdir("/files/agent/h1"), ["notes.txt"]);
    assert.equal((await fs.stat("/files/agent/copy.txt")).mode, 0o100644);
    assert.equal((await fs.stat("/files/attached/h1/notes.txt")).mode, 0o100444);
});

test("a cp that fails part-way lands nothing: one transaction", T, async () => {
    const { fs } = writable();
    await fs.mkdir("/files/agent/src/z", { recursive: true });
    await fs.writeFile("/files/agent/src/a", "a");
    await fs.writeFile("/files/agent/src/z/b", "b");
    // The destination holds a file where the tree has a folder: refused after a's copy was queued.
    await fs.mkdir("/files/agent/dst");
    await fs.writeFile("/files/agent/dst/z", "file");
    assert.equal((await fails(fs.cp("/files/agent/src", "/files/agent/dst", { recursive: true }))).code, "ERR_FS_CP_DIR_TO_NON_DIR");
    assert.deepEqual((await fs.readdir("/files/agent/dst")).sort(), ["z"]);
});

test("a cp that fails after its first file gives that file's room back: statfs is as before, and a write that fits only then lands", T, async () => {
    let quota = 1_000_000;
    const { fs, usage } = writable({ quotaBytes: async () => quota });
    await fs.mkdir("/files/agent/src/z", { recursive: true });
    await fs.writeFile("/files/agent/src/a", "a".repeat(100));
    await fs.writeFile("/files/agent/src/z/b", "b");
    await fs.mkdir("/files/agent/dst");
    await fs.writeFile("/files/agent/dst/z", "file");
    // Room for a's 100 bytes once, never twice: the failed cp's copy of a must not still count.
    quota = (await usage("s1")) + 100;
    const before = await fs.statfs("/files/agent");
    assert.equal((await fails(fs.cp("/files/agent/src", "/files/agent/dst", { recursive: true }))).code, "ERR_FS_CP_DIR_TO_NON_DIR");
    assert.deepEqual(await fs.statfs("/files/agent"), before, "the space the cp queued is released by its abort");
    await fs.writeFile("/files/agent/new", "n".repeat(100));
    assert.equal((await fs.stat("/files/agent/new")).size, 100);
});

// --- a copy is the store's: the source's own bytes, never passed through code ---

const VALUE = "sk-live-abcdefghij0123456789";
const [FAKED] = await deriveFakes(await sessionFakeKey(new Uint8Array(32).map((_, i) => i * 7 + 3), "s1"), [{ name: "TOK", index: 0, find: VALUE, marker: "[REDACTED:TOK]" }]);

/** The text the store holds at `p` under agent/, read around the reader (which masks what it serves). */
async function stored(store, p) {
    const node = await store.node("s1", p);
    return node?.kind === "file" ? new TextDecoder().decode(new Uint8Array(await (await store.blob(node.blob)).arrayBuffer())) : null;
}

test("copyFile and cp to a new name store the source's own bytes, the value included, and code reading the copy sees the fake", T, async () => {
    const held = `key=${VALUE}\n`;
    const { fs, put, store } = fsOver({ writes: true, forms: [FAKED], sessions: { s1: [{ handle: "h1", name: "env.txt", bytes: held }] } });
    await put("s1", "agent/cfg.txt", held);
    await fs.mkdir("/files/agent/d");
    await put("s1", "agent/d/in.txt", held);
    await fs.copyFile("/files/agent/cfg.txt", "/files/agent/copy.txt");
    await fs.cp("/files/agent/cfg.txt", "/files/agent/cp.txt");
    await fs.cp("/files/agent/d", "/files/agent/d2", { recursive: true });
    await fs.copyFile("/files/attached/h1/env.txt", "/files/agent/att.txt");
    await fs.cp("/files/attached/h1/env.txt", "/files/agent/att-cp.txt");
    for (const p of ["copy.txt", "cp.txt", "d2/in.txt", "att.txt", "att-cp.txt"]) {
        assert.equal(await stored(store, p), held, `${p}: the store holds the source's bytes`);
        assert.equal(await fs.readFile(`/files/agent/${p}`, "utf8"), `key=${FAKED.fake}\n`, `${p}: code reads the fake`);
    }
    // The source's bytes as they are, never a write's restore: a fake code wrote as text stays text when copied onto a
    // file that holds the value.
    await fs.writeFile("/files/agent/literal.txt", `key=${FAKED.fake}\n`);
    assert.equal(await stored(store, "literal.txt"), `key=${FAKED.fake}\n`);
    await fs.copyFile("/files/agent/literal.txt", "/files/agent/cfg.txt");
    await fs.cp("/files/agent/literal.txt", "/files/agent/copy.txt", { force: true });
    for (const p of ["cfg.txt", "copy.txt"]) assert.equal(await stored(store, p), `key=${FAKED.fake}\n`, `${p}: the copy is the source's bytes`);
});

test("a copy from a hidden source is EACCES at the call, and one hidden between the call and the commit is EACCES at the commit; neither lands", T, async () => {
    let hide = false;
    const { fs, put, reader, store } = fsOver({ writes: true, hidden: (_s, p) => hide && p === "agent/src.txt" });
    await put("s1", "agent/src.txt", "x");
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    const t = await ch.begin();
    await ch.copyFile("agent/src.txt", "agent/late.txt", "w", t);
    hide = true;
    await assert.rejects(ch.commitTx(t), { code: "EACCES" });
    ch.dispose();
    assert.equal((await fails(fs.copyFile("/files/agent/src.txt", "/files/agent/now.txt"))).code, "EACCES");
    assert.equal((await fails(fs.cp("/files/agent/src.txt", "/files/agent/now.txt"))).code, "EACCES");
    for (const p of ["late.txt", "now.txt"]) assert.equal(await store.node("s1", p), null, p);
});

test("a copy over an existing file that is ENOSPC gives back what it held: the room left plus one byte is still ENOSPC, and statfs is unchanged", T, async () => {
    let quota = 1_000_000;
    const { fs, put, reader, store, usage } = fsOver({ writes: true, quotaBytes: async () => quota });
    await put("s1", "agent/big.txt", "b".repeat(100));
    await put("s1", "agent/dst.txt", "d".repeat(50));
    quota = (await usage("s1")) + 20;
    const before = await fs.statfs("/files/agent");
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    const t = await ch.begin();
    // Over the 50-byte destination: 100 bytes take 50 more than the room's 20.
    await assert.rejects(ch.copyFile("agent/big.txt", "agent/dst.txt", "w", t), { code: "ENOSPC" });
    // The refused copy's writer held the destination's 50 bytes as given back; were it still counted, 21 would fit.
    assert.equal((await fails(fs.writeFile("/files/agent/new.txt", "n".repeat(21)))).code, "ENOSPC");
    assert.deepEqual(await fs.statfs("/files/agent"), before);
    await fs.writeFile("/files/agent/new.txt", "n".repeat(20));
    ch.dispose();
    assert.equal(await stored(store, "dst.txt"), "d".repeat(50));
});

test("a copy queued while it fits is ENOSPC at its commit once another channel of the session took the room: it does not land, and the refusal is the quota's", T, async () => {
    let quota = 1_000_000;
    const { put, reader, store, usage } = fsOver({ writes: true, quotaBytes: async () => quota });
    await put("s1", "agent/src.txt", "s".repeat(100));
    quota = (await usage("s1")) + 150;
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    const t = await ch.begin();
    await ch.copyFile("agent/src.txt", "agent/copy.txt", "w", t);
    // A second channel of the same session commits 100 bytes. It may: the quota was raised for it (a pending copy
    // already counts against the room, so under the copy's quota that write is itself ENOSPC). The copy keeps the quota
    // it was queued under, where 100 + 100 + its 100 is past the 250 it had.
    quota = 1_000_000;
    await put("s1", "agent/other.txt", "o".repeat(100));
    const after = await usage("s1");
    // Pinned: a copy that no longer fits at its commit does not land, the error is the quota's ENOSPC, and what is stored
    // is the second channel's alone. Two layers enforce it: the reader's recheck at the commit, and the store's
    // `maxBytes` (the same quota) mapped to the same text and syscall; removing one alone changes nothing seen here.
    await assert.rejects(ch.commitTx(t), (e) => e.code === "ENOSPC" && e.syscall === "commit" && /past their quota/.test(e.message));
    ch.dispose();
    assert.equal(await store.node("s1", "copy.txt"), null);
    assert.equal(await usage("s1"), after, "what is stored is the second channel's alone");
});

test("an rm -r that fails at its last step lands nothing: rm of /files/agent is EROFS and keeps every file", T, async () => {
    const { fs } = writable();
    await fs.writeFile("/files/agent/a", "a");
    await fs.mkdir("/files/agent/d");
    assert.equal((await fails(fs.rm("/files/agent", { recursive: true }))).code, "EROFS");
    assert.deepEqual((await fs.readdir("/files/agent")).sort(), ["a", "d"]);
});

test("cp from a @tool: pointer, a value, or with filter is ERR_ML_FS_UNSUPPORTED, and reaches the reader with nothing", T, async () => {
    const { fs, sent } = writable();
    const before = sent.length;
    for (const [src, o] of [["@tool:abc", undefined], [{ token: "@tool:abc" }, undefined], ["/files/agent/a", { filter: () => true }]]) {
        assert.equal((await fails(fs.cp(src, "/files/agent/b", o))).code, "ERR_ML_FS_UNSUPPORTED", JSON.stringify(src));
    }
    assert.equal(sent.length, before);
});

test("mkdtemp, mkdir and cp make no name holding a marker a masked name is shown with: EACCES, reserved", T, async () => {
    const { fs } = writable();
    await fs.writeFile("/files/agent/a", "a");
    for (const [call, p] of [[() => fs.mkdir("/files/agent/[REDACTED]"), "mkdir"], [() => fs.mkdtemp("/files/agent/[REDACTED]-"), "mkdtemp"], [() => fs.cp("/files/agent/a", "/files/agent/[REDACTED]/a"), "cp"], [() => fs.rename("/files/agent/a", "/files/agent/x[REDACTED:TOK]"), "rename"], [() => fs.copyFile("/files/agent/a", "/files/agent/[REDACTED].txt"), "copyfile"]]) {
        assert.equal((await fails(call())).code, "EACCES", p);
    }
    assert.deepEqual(await fs.readdir("/files/agent"), ["a"]);
});

test("the mode bit of copyFile is fs.constants.COPYFILE_EXCL, as Node's", () => {
    assert.equal(writable().fs.constants.COPYFILE_EXCL, nodeFs.constants.COPYFILE_EXCL);
});

// --- what the model reads about ml.fs is the switch PR's accepted text, byte for byte ---

/** The sha256 of each piece of model-facing ml.fs text, as the coordinator accepted it for the PR that turns both write
 *  switches on (texts A to E: the MlApi `fs` line, `open`, `access`, `writeFile`, `rename`). A model never reads of a
 *  write it cannot make, so this text and the switches (sw-current-mounts.ts `EXEC_FS_WRITES`) change together. Only the
 *  ml.fs pieces are pinned, so another lane's doc edit elsewhere does not trip this row. */
const MAIN_ML_FS_TEXT = Object.freeze({
    contractIface: "4b862fd8569ec4774b7a95dee84420f8e2cfd5867bdcb10eade8ea217e9d4608",
    contractMember: "acc01203bc988ed68b5dc720321fbc3fd2ef6b5d460497b0cfd2475b2ebdac0f",
    docsMember: "7fc4c5095035ab3e9e710122c310e6c2c4e33d672c0e248795efa50a19850645",
    docsType: "c2266fed62420f6bbd64514eb4740f1783ea923d88f31b8de1e98458d67b6a3a",
});

test("the MlFs contract text and its agent_api_docs pages are the accepted text, and name every write member with the switches on", async () => {
    const { createHash } = await import("node:crypto");
    const { ML_API_DOCS, ML_API_PARTS } = await import("../src/api-docs.gen.ts");
    const sha = (s) => createHash("sha256").update(s).digest("hex");
    const between = (s, a, b) => {
        const i = s.indexOf(a);
        const j = s.indexOf(b, i);
        assert.ok(i >= 0 && j >= 0, `no ${JSON.stringify(a)}`);
        return s.slice(i, j + b.length);
    };
    const fsMember = (s) => {
        const j = s.indexOf("readonly fs?: MlFs;");
        assert.ok(j >= 0, "no ml.fs member");
        return s.slice(s.lastIndexOf("/**", j), j + "readonly fs?: MlFs;".length);
    };
    const contract = nodeFs.readFileSync(new URL("../src/contract.ts", import.meta.url), "utf8");
    assert.equal(sha(between(contract, "/** `ml.fs`: Node's", "\n}\n")), MAIN_ML_FS_TEXT.contractIface);
    assert.equal(sha(fsMember(contract)), MAIN_ML_FS_TEXT.contractMember);
    assert.equal(sha(fsMember(ML_API_DOCS)), MAIN_ML_FS_TEXT.docsMember);
    assert.equal(sha(fsMember(ML_API_PARTS.mlApi)), MAIN_ML_FS_TEXT.docsMember);
    assert.equal(sha(between(ML_API_DOCS, "### MlFs\n", "\n```\n")), MAIN_ML_FS_TEXT.docsType);
    assert.equal(sha(ML_API_PARTS.types.MlFs), MAIN_ML_FS_TEXT.docsType);
    const { EXEC_FS_WRITES } = await import("../src/sw/sw-current-mounts.ts");
    assert.equal(EXEC_FS_WRITES, true, "the text names writes, so the switches are on");
    for (const name of ["writeFile", "rename"]) assert.ok(new RegExp(`\\b${name}\\(`).test(ML_API_PARTS.types.MlFs), `${name} is a member`);
    for (const name of ["appendFile", "truncate", "mkdir", "mkdtemp", "rmdir", "rm", "unlink", "copyFile", "cp"]) {
        assert.ok(ML_API_PARTS.types.MlFs.includes(`\`${name}\``), `${name} is named`);
    }
});
