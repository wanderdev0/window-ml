// ml-fs-writes.test.mjs — `ml.fs`'s write members with writes ON (ml-fs-harness.mjs, `writes: true`): Node parity on a
// temp directory, the modes and access(W_OK) per folder, each of the two switches holding alone (`workerWrites`,
// `bindingWrites`), a chunk that does not decode, where a write may land, an open file aborted at the exec's
// end, at the idle limit and by the LRU bound, the splice, the quota, and what a commit reports. Production builds
// these with writes off until the red-team pass; the writes-off rows are in ml-fs.test.mjs. Spec:
// docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`: Node's `fs/promises`, with a session's files as its disk" and "Writes".
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import nodeFsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fsOver } from "./ml-fs-harness.mjs";
import { FS_IDLE_MS, FS_CHANNELS_MAX } from "../src/session/fs-serve.ts";
import { deriveFakes, sessionFakeKey } from "../src/secret-fake.ts";
import { ML_FS_NAME_WRITES, FS_WRITE_OPS } from "../src/ml/ml-fs.ts";

const T = { timeout: 10000 };
const enc = new TextEncoder();
const dec = (u) => new TextDecoder().decode(u);

/** A writable session: one attachment, `agent/` empty. */
const writable = (over = {}) => fsOver({ writes: true, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] }, ...over });

/** The code, syscall and path of a rejection. */
const fails = async (p) => { try { await p; } catch (e) { return { code: e.code, syscall: e.syscall, path: e.path }; } assert.fail("did not reject"); };

// --- Node parity: one corpus of write scripts, run on Node's fs/promises and on ml.fs ---

let tmp;
before(async () => { tmp = await nodeFsp.mkdtemp(path.join(os.tmpdir(), "mlfs-w-")); });
after(async () => { if (tmp) await nodeFsp.rm(tmp, { recursive: true, force: true }); });

/** A value reduced to what is compared: bytes as arrays, the temp prefix as `/files/agent`. */
function norm(v, root) {
    if (typeof v === "string") return v.split(root).join("/files/agent");
    if (v instanceof Uint8Array) return { bytes: Array.from(v) };
    if (Array.isArray(v)) return v.map((x) => norm(x, root));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x, root)]));
    return v;
}

/** What a script came to on one side: its value, or its error's code, syscall and path. */
async function outcome(script, fs, P, root) {
    try { return { ok: norm(await script(fs, P), root) }; }
    catch (e) { return { err: { code: e.code, syscall: e.syscall, path: norm(e.path, root) } }; }
}

/** Each script gets a fresh folder on each side, so the rows are independent. `noPath`: Node's error carries none. */
const WRITE_CORPUS = {
    "writeFile a string, then readFile": async (fs, P) => { await fs.writeFile(P("a.txt"), "héllo ✓\n"); return fs.readFile(P("a.txt"), "utf8"); },
    "writeFile bytes over a longer file truncates it": async (fs, P) => { await fs.writeFile(P("a.bin"), Uint8Array.from([1, 2, 3, 4, 5])); await fs.writeFile(P("a.bin"), Uint8Array.from([9, 8])); return fs.readFile(P("a.bin")); },
    "writeFile with each encoding": async (fs, P) => {
        const out = [];
        for (const [e, s] of [["hex", "00ff10"], ["base64", "AAEC/w=="], ["latin1", "çéÿ"], ["utf8", "日本"]]) { await fs.writeFile(P("e"), s, e); out.push(await fs.readFile(P("e"))); }
        return out;
    },
    "appendFile twice": async (fs, P) => { await fs.appendFile(P("log"), "one\n"); await fs.appendFile(P("log"), "two\n"); return fs.readFile(P("log"), "utf8"); },
    "writeFile with flag a appends": async (fs, P) => { await fs.writeFile(P("f"), "x"); await fs.writeFile(P("f"), "y", { flag: "a" }); return fs.readFile(P("f"), "utf8"); },
    "writeFile wx on an existing file is EEXIST": async (fs, P) => { await fs.writeFile(P("f"), "x"); await fs.writeFile(P("f"), "y", { flag: "wx" }); },
    "writeFile wx on a new file makes it": async (fs, P) => { await fs.writeFile(P("n"), "y", { flag: "wx" }); return fs.readFile(P("n"), "utf8"); },
    "open r+ on a missing file is ENOENT": async (fs, P) => { await fs.open(P("missing"), "r+"); },
    "open r+ and write in the middle": async (fs, P) => {
        await fs.writeFile(P("m"), "abcdef");
        const h = await fs.open(P("m"), "r+");
        const r = await h.write("XY", 2);
        await h.close();
        return [r.bytesWritten, await fs.readFile(P("m"), "utf8")];
    },
    "handle.write: buffer, offset, length, position": async (fs, P) => {
        const h = await fs.open(P("h"), "w");
        const a = await h.write(enc.encode("0123456789"), 2, 5, 0);
        const b = await h.write("--", 1);
        await h.close();
        return [a.bytesWritten, b.bytesWritten, await fs.readFile(P("h"), "utf8")];
    },
    "handle.write with no position follows the last write": async (fs, P) => {
        const h = await fs.open(P("s"), "w");
        await h.write("abc"); await h.write("def"); await h.write(enc.encode("gh"));
        await h.close();
        return fs.readFile(P("s"), "utf8");
    },
    "a w+ handle reads what it wrote": async (fs, P) => {
        const h = await fs.open(P("wp"), "w+");
        await h.write("readback");
        const buf = new Uint8Array(8);
        const r = await h.read(buf, 0, 8, 0);
        const st = await h.stat();
        await h.close();
        return [r.bytesRead, dec(buf), st.size];
    },
    "handle.writeFile and handle.truncate": async (fs, P) => {
        const h = await fs.open(P("t"), "w");
        await h.writeFile("0123456789");
        await h.truncate(4);
        await h.close();
        return fs.readFile(P("t"), "utf8");
    },
    "an a-handle truncates, then writes at the new end": async (fs, P) => {
        await fs.writeFile(P("at"), "abcdef");
        const h = await fs.open(P("at"), "a");
        await h.truncate(2);
        await h.write("Z");
        await h.close();
        return fs.readFile(P("at"), "utf8");
    },
    "truncate a path, then to zero": async (fs, P) => {
        await fs.writeFile(P("tr"), "abcdef");
        await fs.truncate(P("tr"), 3);
        const a = await fs.readFile(P("tr"), "utf8");
        await fs.truncate(P("tr"));
        return [a, (await fs.stat(P("tr"))).size];
    },
    "truncate a missing file is ENOENT": async (fs, P) => { await fs.truncate(P("nope"), 1); },
    "writeFile on a folder is EISDIR": async (fs, P) => { await fs.writeFile(P(""), "x"); },
    "open a folder for writing is EISDIR": async (fs, P) => { await fs.open(P(""), "r+"); },
    "writeFile under a missing folder is ENOENT": async (fs, P) => { await fs.writeFile(P("no/such/x"), "x"); },
    "writeFile through a file is ENOTDIR": async (fs, P) => { await fs.writeFile(P("f"), "x"); await fs.writeFile(P("f/g"), "x"); },
    "readFile with flag w+ empties the file": async (fs, P) => { await fs.writeFile(P("rf"), "gone"); return [await fs.readFile(P("rf"), { flag: "w+", encoding: "utf8" }), await fs.readFile(P("rf"), "utf8")]; },
};
const WRITE_NO_PATH = {
    "a write on a read-only handle is EBADF": async (fs, P) => { await fs.writeFile(P("ro"), "x"); const h = await fs.open(P("ro"), "r"); try { await h.write("y"); } finally { await h.close(); } },
    "a read on a write-only handle is EBADF": async (fs, P) => { const h = await fs.open(P("wo"), "w"); try { await h.read(new Uint8Array(2), 0, 2, 0); } finally { await h.close(); } },
    "a write on a closed handle is EBADF": async (fs, P) => { const h = await fs.open(P("c"), "w"); await h.close(); await h.write("y"); },
};

/**
 * Where Node's answer depends on the OS, ml.fs gives Linux's (the system Pyodide's file system models and CI runs on):
 * compared with Node on Linux, pinned elsewhere. On macOS a positional write to an `a` handle lands at the position, and
 * a trailing slash on a new name is ENOENT.
 */
const LINUX_ROWS = {
    "an a-handle writes at the end whatever the position": [async (fs, P) => {
        await fs.writeFile(P("ap"), "start");
        const h = await fs.open(P("ap"), "a");
        await h.write("!", 0);
        await h.close();
        return fs.readFile(P("ap"), "utf8");
    }, { ok: "start!" }],
    "writeFile with a trailing slash on a new name is EISDIR": [async (fs, P) => { await fs.writeFile(P("new/"), "x"); }, { err: { code: "EISDIR", syscall: "open", path: "/files/agent/new/" } }],
};

let n = 0;
for (const [name, [script, linux]] of Object.entries(LINUX_ROWS)) {
    test(`parity (Linux's answer): ${name}`, T, async () => {
        const dir = path.join(tmp, `case${n++}`);
        await nodeFsp.mkdir(dir);
        const mine = await outcome(script, writable().fs, (rel) => `/files/agent/${rel}`, dir);
        assert.deepEqual(mine, linux);
        if (process.platform === "linux") assert.deepEqual(await outcome(script, nodeFsp, (rel) => path.join(dir, rel), dir), linux);
    });
}

for (const [name, script] of Object.entries({ ...WRITE_CORPUS, ...WRITE_NO_PATH })) {
    test(`parity: ${name}`, T, async () => {
        const dir = path.join(tmp, `case${n++}`);
        await nodeFsp.mkdir(dir);
        const NODE_P = (rel) => (rel ? path.join(dir, rel) : dir);
        const ML_P = (rel) => (rel ? `/files/agent/${rel}` : "/files/agent");
        const node = await outcome(script, nodeFsp, NODE_P, dir);
        const mine = await outcome(script, writable().fs, ML_P, dir);
        if (name in WRITE_NO_PATH) { delete node.err?.path; delete mine.err?.path; }
        assert.deepEqual(mine, node);
    });
}

// --- modes and access(W_OK): what a listing says is what a write does ---

test("with writes on, agent/ is 0644/0755 and W_OK; attached/ and the root stay 0444/0555 and EROFS", T, async () => {
    const { fs } = writable();
    await fs.writeFile("/files/agent/a.txt", "x");
    assert.equal((await fs.stat("/files/agent/a.txt")).mode, 0o100644);
    assert.equal((await fs.stat("/files/agent")).mode, 0o40755);
    assert.equal((await fs.stat("/files/attached/h1/notes.txt")).mode, 0o100444);
    assert.equal((await fs.stat("/files/attached")).mode, 0o40555);
    assert.equal((await fs.stat("/files")).mode, 0o40555);
    await fs.access("/files/agent/a.txt", fs.constants.W_OK);
    await fs.access("/files/agent", fs.constants.W_OK);
    for (const p of ["/files/attached/h1/notes.txt", "/files/attached", "/files", "/"]) {
        assert.deepEqual(await fails(fs.access(p, fs.constants.W_OK)), { code: "EROFS", syscall: "access", path: p });
    }
});

test("a write outside agent/ is EROFS with the path, and nothing changes there", T, async () => {
    const { fs, committed } = writable();
    for (const p of ["/files/attached/h1/notes.txt", "/files/attached/h1/new.txt", "/files/new.txt", "/files/attached/x"]) {
        assert.deepEqual(await fails(fs.writeFile(p, "y")), { code: "EROFS", syscall: "open", path: p }, p);
        assert.deepEqual(await fails(fs.appendFile(p, "y")), { code: "EROFS", syscall: "open", path: p }, p);
    }
    assert.deepEqual(await fails(fs.writeFile("/", "y")), { code: "EISDIR", syscall: "open", path: "/" });
    for (const p of ["/files", "/files/attached", "/files/attached/h1"]) assert.deepEqual(await fails(fs.writeFile(p, "y")), { code: "EISDIR", syscall: "open", path: p }, p);
    assert.equal(await fs.readFile("/files/attached/h1/notes.txt", "utf8"), "attached text");
    assert.deepEqual(committed, []);
});

test("a name holding a marker a masked name is shown with is EACCES, reserved, and is not made", T, async () => {
    const { fs, get } = writable();
    for (const name of ["[REDACTED].txt", "x[REDACTED:TOK]"]) {
        const p = `/files/agent/${name}`;
        assert.deepEqual(await fails(fs.writeFile(p, "y")), { code: "EACCES", syscall: "open", path: p });
        assert.equal(await get("s1", `agent/${name}`), null);
    }
});

test("a folder holding a marker takes no new name under it, at any depth; a file already stored there is written as any other", T, async () => {
    // How such a folder exists: a put added to the forms after it was named, a file stored before the reservation, a restore.
    // Stored straight into the store, as a restore would: the reader itself no longer makes it.
    const { fs, store, get } = writable({ agent: true, forms: [PUT_FORM] });
    await store.commit("s1", [{ op: "mkdir", path: "[REDACTED]d" }, { op: "put", path: "[REDACTED]d/old.txt", data: new Blob(["kept"]) }, { op: "mkdir", path: `${PUT_FORM.put}d` }], { hidden: () => false });
    for (const p of ["/files/agent/[REDACTED]d/new.txt", "/files/agent/[REDACTED]d/sub/new.txt", "/files/agent/x[REDACTED:TOK]/new.txt", `/files/agent/${PUT_FORM.put}d/new.txt`]) {
        assert.deepEqual(await fails(fs.writeFile(p, "y")), { code: "EACCES", syscall: "open", path: p }, p);
        assert.equal(await get("s1", p.slice("/files/".length)), null, p);
    }
    // A form's own put, not a static marker, in a segment that is not the last: a folder named before the secret was set.
    for (const p of [`/files/agent/${PUT_FORM.put}d/sub`, `/files/agent/${PUT_FORM.put}d/sub/deeper`]) {
        assert.deepEqual(await fails(fs.mkdir(p, { recursive: true })), { code: "EACCES", syscall: "mkdir", path: p }, p);
    }
    assert.deepEqual(await fs.readdir(`/files/agent/${PUT_FORM.put}d`), []);
    // Writing it makes no second name: the reservation is about making names (FILE_ATTACHMENTS.md, "Writes").
    await fs.writeFile("/files/agent/[REDACTED]d/old.txt", "new");
    assert.equal(await fs.readFile("/files/agent/[REDACTED]d/old.txt", "utf8"), "new");
});

test("a relative path writes under the working directory, /files/agent/", T, async () => {
    const { fs } = writable();
    await fs.writeFile("rel.txt", "here");
    assert.equal(await fs.readFile("/files/agent/rel.txt", "utf8"), "here");
});

// --- the two switches: each holds alone ---

/** The worker's switch and the binding's, each setting, and what `agent/` reads under it. */
const SWITCHES = [
    { workerWrites: false, bindingWrites: false, ro: true },
    { workerWrites: true, bindingWrites: false, ro: true },
    { workerWrites: false, bindingWrites: true, ro: false },
    { workerWrites: true, bindingWrites: true, ro: false },
];

test("access(agent/x, W_OK) and the mode follow the binding's switch under each of the four settings", T, async () => {
    for (const { ro, ...sw } of SWITCHES) {
        const { fs, put } = fsOver({ agent: true, ...sw, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] } });
        await put("s1", "agent/x.txt", "kept");
        const at = JSON.stringify(sw);
        for (const [p, file] of [["/files/agent/x.txt", true], ["/files/agent", false]]) {
            assert.equal((await fs.stat(p)).mode, file ? (ro ? 0o100444 : 0o100644) : (ro ? 0o40555 : 0o40755), `${at} ${p}`);
            if (ro) assert.deepEqual(await fails(fs.access(p, fs.constants.W_OK)), { code: "EROFS", syscall: "access", path: p }, `${at} ${p}`);
            else await fs.access(p, fs.constants.W_OK);
        }
        await fs.access("/files/agent/x.txt", fs.constants.R_OK);
    }
});

test("the binding's switch off holds alone, with the worker's on: every write member is EROFS and sends no write op", T, async () => {
    const { fs, sent, get, committed } = fsOver({ workerWrites: true, bindingWrites: false, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] } });
    const p = "/files/agent/x.txt";
    for (const flag of ["w", "wx", "w+", "a", "ax", "a+", "r+"]) assert.deepEqual(await fails(fs.open(p, flag)), { code: "EROFS", syscall: "open", path: p }, flag);
    assert.deepEqual(await fails(fs.writeFile(p, "y")), { code: "EROFS", syscall: "open", path: p });
    assert.deepEqual(await fails(fs.appendFile(p, "y")), { code: "EROFS", syscall: "open", path: p });
    assert.deepEqual(await fails(fs.truncate(p)), { code: "EROFS", syscall: "open", path: p });
    // EROFS before an argument is read, as before the write side: the write members are replaced, not only refused at the open.
    assert.equal((await fails(fs.writeFile(p, "y", { encoding: "nope" }))).code, "EROFS");
    assert.equal((await fails(fs.appendFile(p, "y", { signal: AbortSignal.abort() }))).code, "EROFS");
    assert.equal((await fails(fs.truncate(7))).code, "EROFS");
    assert.deepEqual(sent.filter((m) => m.type === "FS_CALL" && !["stat", "open", "opendir", "read", "fstat", "close"].includes(m.op)).map((m) => m.op), [], "no write op reached the relay");
    assert.equal(await get("s1", "agent/x.txt"), null);
    assert.deepEqual(committed, []);
});

test("the binding's switch off holds alone for every name member, enumerated from ML_FS_NAME_WRITES: EROFS, and no name op sent", T, async () => {
    const { fs, sent, put, store } = fsOver({ workerWrites: true, bindingWrites: false, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] } });
    // Each call would land with the binding's switch on: only the switch refuses it.
    await put("s1", "agent/f.txt", "f");
    await store.commit("s1", [{ op: "mkdir", path: "empty" }], { hidden: () => false });
    const A = "/files/agent", att = "/files/attached/h1/notes.txt";
    const calls = {
        mkdir: () => fs.mkdir(`${A}/new`), rmdir: () => fs.rmdir(`${A}/empty`), rm: () => fs.rm(`${A}/f.txt`), unlink: () => fs.unlink(`${A}/f.txt`),
        rename: () => fs.rename(`${A}/f.txt`, `${A}/g.txt`), copyFile: () => fs.copyFile(att, `${A}/c.txt`), cp: () => fs.cp(att, `${A}/c2.txt`), mkdtemp: () => fs.mkdtemp(`${A}/t-`),
    };
    assert.deepEqual(Object.keys(calls).sort(), Object.keys(ML_FS_NAME_WRITES).sort(), "a call for every name member");
    const before = sent.length;
    for (const [name, call] of Object.entries(calls)) {
        const e = await fails(call());
        assert.deepEqual([e.code, e.syscall], ["EROFS", ML_FS_NAME_WRITES[name]], name);
    }
    assert.deepEqual(sent.slice(before).filter((m) => m.type === "FS_CALL" && FS_WRITE_OPS.includes(m.op)).map((m) => m.op), [], "no write op reached the relay");
    assert.deepEqual((await store.all("s1")).map((n) => n.path).sort(), ["empty", "f.txt"]);
});

test("the worker's switch off holds alone, with the binding's on: every write is EROFS and nothing lands", T, async () => {
    const { fs, sent, get, committed } = fsOver({ workerWrites: false, bindingWrites: true, sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] } });
    const p = "/files/agent/x.txt";
    const before = sent.length;
    for (const flag of ["w", "wx", "w+", "a", "ax", "a+", "r+"]) assert.equal((await fails(fs.open(p, flag))).code, "EROFS", flag);
    assert.equal((await fails(fs.writeFile(p, "y"))).code, "EROFS");
    assert.equal((await fails(fs.appendFile(p, "y"))).code, "EROFS");
    assert.equal(sent.slice(before).filter((m) => m.type === "FS_CALL" && !["stat", "open", "opendir", "read", "fstat", "close"].includes(m.op)).length, 0, "no write op reached the relay");
    assert.equal(await get("s1", "agent/x.txt"), null);
    assert.deepEqual(committed, []);
});

// --- a handle's write lands at its close ---

test("a handle's write lands at its close: another read sees the file as it was until then, and the write after", T, async () => {
    const { fs } = writable();
    await fs.writeFile("/files/agent/lc.txt", "old");
    const h = await fs.open("/files/agent/lc.txt", "w");
    await h.write("new text");
    assert.equal(await fs.readFile("/files/agent/lc.txt", "utf8"), "old", "before close, another read sees the stored file");
    assert.equal((await fs.stat("/files/agent/lc.txt")).size, 3);
    await h.close();
    assert.equal(await fs.readFile("/files/agent/lc.txt", "utf8"), "new text", "after close, the write has landed");
});

// --- a chunk the reader cannot decode ---

test("a write chunk that passes the channel's base64 shape but does not decode (\"A\") is EINVAL, and nothing is stored", T, async () => {
    const { ask, get, committed } = writable();
    const txn = await ask({ op: "fs", call: "begin", args: [] });
    const { wfd } = await ask({ op: "fs", call: "openWrite", args: ["agent/x.txt", "w", txn] });
    for (const b64 of ["A", "AAAAA", "A=", "AAAAA=="]) {
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) continue;
        await assert.rejects(ask({ op: "fs", call: "write", args: [wfd, 0, b64] }), { code: "EINVAL" }, b64);
    }
    await ask({ op: "fs", call: "write", args: [wfd, 0, "eA=="] });
    await ask({ op: "fs", call: "closeWrite", args: [wfd] });
    await ask({ op: "fs", call: "commitTx", args: [txn] });
    assert.equal(dec(await get("s1", "agent/x.txt")), "x", "only the chunk that decoded");
    assert.deepEqual(committed, ["s1"]);
});

// --- an open file that never closes: no partial file, usage unchanged ---

/** Open `agent/p.txt` for writing and write into it, without closing. */
async function halfWritten(fs) {
    const h = await fs.open("/files/agent/p.txt", "w");
    await h.write("partial");
    return h;
}

test("an open file at the exec's end is aborted: no file, no usage, no commit reported", T, async () => {
    const { fs, end, get, usage, committed } = writable();
    await halfWritten(fs);
    end();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(await get("s1", "agent/p.txt"), null);
    assert.equal(await usage("s1"), 0);
    assert.deepEqual(committed, []);
});

test("an open file past the idle limit is aborted, and its close is an error that names the path", T, async () => {
    const { fs, clock, get, usage, committed } = writable();
    const h = await halfWritten(fs);
    clock.t += FS_IDLE_MS + 1;
    const e = await fails(h.close());
    assert.equal(e.path, "/files/agent/p.txt");
    assert.equal(await get("s1", "agent/p.txt"), null);
    assert.equal(await usage("s1"), 0);
    assert.deepEqual(committed, []);
});

test("an open file whose channel the LRU bound drops is aborted", T, async () => {
    const { fs, server, get, usage, committed } = writable();
    const h = await halfWritten(fs);
    for (let i = 0; i < FS_CHANNELS_MAX + 1; i++) await server.call(`other-${i}`, "s1", "begin", []);
    const e = await fails(h.close());
    assert.equal(e.path, "/files/agent/p.txt");
    assert.equal(await get("s1", "agent/p.txt"), null);
    assert.equal(await usage("s1"), 0);
    assert.deepEqual(committed, []);
});

test("a writeFile its signal aborts leaves the file as it was", T, async () => {
    const { fs, put, get } = writable();
    await put("s1", "agent/keep.txt", "original");
    const before = new AbortController();
    before.abort();
    assert.equal((await fails(fs.writeFile("/files/agent/keep.txt", "new", { signal: before.signal }))).code, "ABORT_ERR");
    const mid = new AbortController();
    async function* chunks() { yield "first "; mid.abort(); yield "second"; }
    assert.equal((await fails(fs.writeFile("/files/agent/keep.txt", chunks(), { signal: mid.signal }))).code, "ABORT_ERR");
    assert.equal(dec(await get("s1", "agent/keep.txt")), "original");
});

// --- the splice: a write meets the secrets write-back rule exactly as Python's does ---

const VALUE = "sk-live-abcdefghij0123456789";
const FORM = { name: "TOK", index: 0, find: VALUE, marker: "[REDACTED:TOK]" };
const [FAKED] = await deriveFakes(await sessionFakeKey(new Uint8Array(32).map((_, i) => i * 7 + 3), "s1"), [FORM]);
/** A form whose put is its own word, not a static marker: a name holding it is reserved as a marker is. */
const [PUT_FORM] = await deriveFakes(await sessionFakeKey(new Uint8Array(32).fill(9), "s1"), [{ name: "PW", index: 0, find: "pw-value-0123456789", put: "PWPUT" }]);

/** The bytes the store holds, read around the reader (which masks what it serves). */
async function stored(store, p) {
    const node = await store.node("s1", p);
    return node?.kind === "file" ? dec(new Uint8Array(await (await store.blob(node.blob)).arrayBuffer())) : null;
}

test("the fake written back to the file that holds the value is restored; written anywhere else it stays text", T, async () => {
    const { fs, put, store } = writable({ forms: [FAKED] });
    await put("s1", "agent/cfg.txt", `key=${VALUE}\n`);
    const shown = await fs.readFile("/files/agent/cfg.txt", "utf8");
    assert.equal(shown, `key=${FAKED.fake}\n`, "ml.fs reads the fake, never the value");
    await fs.writeFile("/files/agent/cfg.txt", shown.replace("\n", "\nmore=1\n"));
    assert.equal(await stored(store, "cfg.txt"), `key=${VALUE}\nmore=1\n`);
    await fs.writeFile("/files/agent/copy.txt", shown);
    assert.equal(await stored(store, "copy.txt"), `key=${FAKED.fake}\n`);
    assert.ok(!(await fs.readFile("/files/agent/cfg.txt", "utf8")).includes(VALUE));
});

test("a marker written back to the file that holds the value is restored, through a handle too", T, async () => {
    const { fs, put, store } = writable({ forms: [FAKED] });
    await put("s1", "agent/cfg.txt", `key=${VALUE}\n`);
    const h = await fs.open("/files/agent/cfg.txt", "w");
    await h.write("key=[REDACTED:TOK]\n");
    await h.close();
    assert.equal(await stored(store, "cfg.txt"), `key=${VALUE}\n`);
});

// --- the quota ---

test("a write past the quota is ENOSPC with the path, and nothing lands", T, async () => {
    const { fs, get, usage, committed } = writable({ quotaBytes: 10 });
    const e = await fails(fs.writeFile("/files/agent/big.txt", "x".repeat(11)));
    assert.deepEqual(e, { code: "ENOSPC", syscall: "write", path: "/files/agent/big.txt" });
    assert.equal(await get("s1", "agent/big.txt"), null);
    assert.equal(await usage("s1"), 0);
    assert.deepEqual(committed, []);
});

test("the quota counts what open files hold: a second open file's write past it is ENOSPC, and that file stays empty, as an opened file on a full disk does", T, async () => {
    const { fs, get, usage } = writable({ quotaBytes: 10 });
    const a = await fs.open("/files/agent/a.txt", "w");
    const b = await fs.open("/files/agent/b.txt", "w");
    await a.write("123456");
    assert.deepEqual(await fails(b.write("123456")), { code: "ENOSPC", syscall: "write", path: "/files/agent/b.txt" });
    await b.close();
    await a.close();
    assert.equal(dec(await get("s1", "agent/a.txt")), "123456");
    assert.deepEqual([...await get("s1", "agent/b.txt")], []);
    assert.equal(await usage("s1"), 6);
});

test("the quota is read when a file opens: one lowered while it is open applies from the next open", T, async () => {
    const q = { bytes: 10 };
    const { fs, get, usage } = writable({ quotaBytes: async () => q.bytes });
    const a = await fs.open("/files/agent/a.txt", "w");
    await a.write("12345678");
    q.bytes = 4;
    await a.close();
    assert.equal(dec(await get("s1", "agent/a.txt")), "12345678");
    assert.deepEqual(await fails(fs.writeFile("/files/agent/b.txt", "x")), { code: "ENOSPC", syscall: "write", path: "/files/agent/b.txt" });
    assert.equal(await usage("s1"), 8);
});

test("a write within the quota lands, and a rewrite counts the file once", T, async () => {
    const { fs, usage } = writable({ quotaBytes: 10 });
    await fs.writeFile("/files/agent/a.txt", "12345678");
    await fs.writeFile("/files/agent/a.txt", "abcdefgh");
    assert.equal(await usage("s1"), 8);
});

// --- what a commit reports ---

test("each commit is reported once, and a refused one is not", T, async () => {
    const { fs, committed } = writable({ quotaBytes: 10 });
    await fs.writeFile("/files/agent/a.txt", "1");
    await fs.appendFile("/files/agent/a.txt", "2");
    await fails(fs.writeFile("/files/agent/b.txt", "x".repeat(20)));
    await fails(fs.writeFile("/files/attached/h1/notes.txt", "x"));
    assert.deepEqual(committed, ["s1", "s1"]);
});

// --- the upgrade: a session's files from before the switch, written through ml.fs after it ---

test("a session whose agent/ files earlier runs wrote (Python's route, the only writer before the switch) is written through ml.fs with production's switch: each file is writable, a value it holds is restored, and a folder renames and removes whole", T, async () => {
    const { EXEC_FS_WRITES } = await import("../src/sw/sw-current-mounts.ts");
    assert.equal(EXEC_FS_WRITES, true, "this row reads production's switch");
    const { fs, put, store, usage, reader } = fsOver({ agent: true, writes: EXEC_FS_WRITES, forms: [FAKED], sessions: { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] } });
    // What an earlier run left, through the files channel Python's mount writes by: its folders as its mkdir makes them.
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    for (const d of ["agent/data", "agent/data/deep"]) { const t = await ch.begin(); await ch.mkdir(d, t); await ch.commitTx(t); }
    ch.dispose();
    await put("s1", "agent/cfg.txt", `key=${VALUE}\n`);
    await put("s1", "agent/data/a.csv", "a,b\n1,2\n");
    await put("s1", "agent/data/deep/b.txt", "deep");
    assert.equal((await fs.stat("/files/agent/cfg.txt")).mode, 0o100644);
    await fs.access("/files/agent/cfg.txt", fs.constants.W_OK);
    const shown = await fs.readFile("/files/agent/cfg.txt", "utf8");
    assert.equal(shown, `key=${FAKED.fake}\n`);
    await fs.writeFile("/files/agent/cfg.txt", `${shown}more=1\n`);
    assert.equal(await stored(store, "cfg.txt"), `key=${VALUE}\nmore=1\n`);
    await fs.rename("/files/agent/data", "/files/agent/moved");
    assert.equal(await fs.readFile("/files/agent/moved/a.csv", "utf8"), "a,b\n1,2\n");
    assert.equal(await fs.readFile("/files/agent/moved/deep/b.txt", "utf8"), "deep");
    assert.equal((await fails(fs.stat("/files/agent/data"))).code, "ENOENT");
    await fs.rm("/files/agent/moved", { recursive: true });
    assert.deepEqual(await fs.readdir("/files/agent"), ["cfg.txt"]);
    assert.equal(await usage("s1"), `key=${VALUE}\nmore=1\n`.length);
});

// --- what ml.fs writes is what Python's route reads: one store behind both ---

// Text A's "Python sees the same files at `/files`" is a chain of two rows: this one, which reads what ml.fs wrote
// through the files channel, and files-mount-real.test.mjs's "real reader: a file another front end committed between
// cells is seen by the next cell", where Python's mount reads through that same channel. A value written back is
// stored as the value, not its fake: the upgrade row above.
test("what ml.fs writes, makes and renames under agent/ is what the files channel (Python's mount's route) reads: the same bytes and the same listing", T, async () => {
    const { fs, get, reader } = writable();
    await fs.mkdir("/files/agent/out/deep", { recursive: true });
    await fs.writeFile("/files/agent/out/a.csv", "a,b\n1,2\n");
    await fs.writeFile("/files/agent/out/deep/b.bin", Uint8Array.from([0, 255, 7]));
    await fs.writeFile("/files/agent/tmp.txt", "moved");
    await fs.rename("/files/agent/tmp.txt", "/files/agent/out/c.txt");
    assert.equal(dec(await get("s1", "agent/out/a.csv")), "a,b\n1,2\n");
    assert.deepEqual(Array.from(await get("s1", "agent/out/deep/b.bin")), [0, 255, 7]);
    assert.equal(dec(await get("s1", "agent/out/c.txt")), "moved");
    assert.equal(await get("s1", "agent/tmp.txt"), null);
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    try {
        const list = async (p) => (await ch.opendir(p, { limit: 100 })).entries.map((e) => [e.name, e.kind, e.size]);
        assert.deepEqual(await list("agent"), [["out", "dir", 0]]);
        assert.deepEqual(await list("agent/out"), [["a.csv", "file", 8], ["c.txt", "file", 5], ["deep", "dir", 0]]);
        assert.deepEqual(await list("agent/out/deep"), [["b.bin", "file", 3]]);
        for (const p of ["agent", "agent/out", "agent/out/deep"]) assert.deepEqual((await list(p)).map((e) => e[0]), await fs.readdir(`/files/${p}`), p);
    } finally { ch.dispose(); }
});
