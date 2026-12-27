// FILES MOUNT, REAL READER: Python's `/files` mount over the product's own stack: the real RangedReader and the real
// store of run-made files (agent-files.ts, on fake-indexeddb), served by tests/fixtures/files-server-real.mjs. The
// mount's behaviour in detail is files-mount-py.test.mjs, over the in-memory fake. These rows hold that a file a cell
// writes and closes is a stored Blob, that it reads back, and that the quota and a discard behave the same end to end.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { allocFilesShared } from "../src/python/files-wire.ts";

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
// The boot's wheels beside the core are a precondition (python-bench-stop.test.mjs says why): skip, naming what is missing.
const missing = (() => {
    if (!hasPyodide) return ["dist/pyodide"];
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(DIST, "pyodide", "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.map((n) => pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])
            .map((p, i) => (p?.file_name && fs.existsSync(path.join(DIST, "pyodide", p.file_name)) ? null : PY_PACKAGE_LOADS[i])).filter(Boolean);
    } catch { return ["pyodide-lock.json"]; }
})();
const skip = missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false;
const T = { skip, timeout: 120000 };

const QUOTA = 4 * 1024 * 1024;
/** A registered value and its session fake (same length), for the splice rows. */
const VALUE = "s3cr3t-value-0001";
const FAKE = "RDCTabcdefghijklm";
/** What the server refuses a delete of keep.csv with. */
const REFUSED = "keep.csv may not be deleted: no rule allows it.";
let shim = null, server = null, handler = null, nextId = 1, cid = 0;
const posted = [];
const flag = new Int32Array(new SharedArrayBuffer(4));
const replies = new Map();

/** Ask the server thread something (only while no cell is running: the main thread must be free to hear the answer). */
function ctl(op, ...args) {
    const id = ++cid;
    return new Promise((resolve, reject) => {
        replies.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
        server.postMessage({ ctl: { cid: id, op, args } });
    });
}
const text = (bytes) => (bytes ? Buffer.from(bytes).toString("utf8") : undefined);

before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-files-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    server = new Worker(new URL("./fixtures/files-server-real.mjs", import.meta.url), { workerData: { deleted: [{ id: "aaaaaaa", name: "a.csv", size: 3, turn: 1, at: Date.UTC(2026, 11, 25, 14, 3), by: "person" }], attached: ["keep.csv", "drop.csv"].map((name, i) => ({ handle: `ccccccc${i}`.slice(1), name, key: `k${i}`, bytes: 3, sha256: "s", attachedMs: 1, turn: 1 })), refuseDelete: REFUSED, quotaBytes: QUOTA, session: "s1", forms: [{ find: "tok3n-abc", ci: true, put: "[REDACTED:K]" }, { name: "K2", index: 0, find: VALUE, put: "[REDACTED:K2]", fake: FAKE, marker: "[REDACTED:K2]" }] } });
    server.unref();
    const ready = new Promise((r) => server.on("message", (m) => { if (m?.ready) r(); else if (m?.cid) { replies.get(m.cid)?.(m); replies.delete(m.cid); } }));
    const shared = allocFilesShared();
    server.postMessage({ shared });
    await ready;
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        // The worker's `post`: a `/files` request goes straight to the server thread, synchronously, as the offscreen
        // document's `onmessage` would take it; the main thread then blocks in the mount's wait.
        postMessage: (m, transfer) => {
            if (m?.filesReq || typeof m?.filesAbandon === "number") server.postMessage(m, transfer ?? []);
            else posted.push(m);
        },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: flag } });
    // As files-host posts it: the channel's memory and where the run writes, the reader's `home` (ruling 86).
    handler({ data: { filesShared: shared, filesHome: "/files/agent" } });
}, { timeout: 180000 });

after(() => {
    server?.terminate();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
});

/** Run one cell the way a worker-hosted run's outside cell is posted (`run` keeps its namespace), and wait for its answer. */
async function cell(code, run) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...(run ? { run } : {}) } });
    for (let i = 0; i < 12000; i++) {
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending);
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}
/** A cell that must succeed; its printed output. */
async function ok(code, run) {
    const r = await cell(code, run);
    assert.equal(r.ok, true, `${r.error ?? ""}\n${r.stdout ?? ""}`);
    return String(r.stdout ?? "").trim();
}

// --- a closed file is stored, and reads back ---

test("real reader: a file written and closed in agent/ is stored and reads back in the next cell", T, async () => {
    const out = await ok([
        "f = open('/files/agent/out.txt', 'w')",
        "f.write('first line\\n')",
        "try: open('/files/agent/out.txt').read(); print('seen before close')",
        "except FileNotFoundError: print('not yet')",
        "f.close()",
    ].join("\n"));
    assert.equal(out, "not yet");
    assert.equal(text(await ctl("committed", "s1", "agent/out.txt")), "first line\n");
    assert.equal(await ok("print(open('/files/agent/out.txt').read(), end='')"), "first line");
});

test("real reader: append, overwrite in place, truncate, folders and a rename all land in the store", T, async () => {
    const out = await ok([
        "import os",
        "os.makedirs('/files/agent/d/e')",
        "p = '/files/agent/d/e/edit.txt'",
        "open(p, 'w').write('0123456789')",
        "with open(p, 'a') as f: f.write('ab')",
        "with open(p, 'r+') as f: f.seek(2); f.write('XY')",
        "with open(p, 'r+') as f: f.truncate(9)",
        "os.rename(p, '/files/agent/d/moved.txt')",
        "print(sorted(os.listdir('/files/agent/d')), open('/files/agent/d/moved.txt').read())",
    ].join("\n"));
    assert.equal(out, "['e', 'moved.txt'] 01XY45678");
    assert.equal(text(await ctl("committed", "s1", "agent/d/moved.txt")), "01XY45678");
    assert.equal(await ctl("committed", "s1", "agent/d/e/edit.txt"), undefined);
});

test("real reader: a zip (headers patched after the data) and a pandas CSV round-trip through the store", T, async () => {
    const out = await ok([
        "import zipfile, pandas as pd",
        "with zipfile.ZipFile('/files/agent/a.zip', 'w', zipfile.ZIP_DEFLATED) as z:",
        "    z.writestr('a.txt', 'alpha' * 1000)",
        "with zipfile.ZipFile('/files/agent/a.zip') as z: print(len(z.read('a.txt')), z.testzip())",
        "pd.DataFrame({'a': [1, 2]}).to_csv('/files/agent/t.csv', index=False)",
        "print(pd.read_csv('/files/agent/t.csv').to_dict('list'))",
    ].join("\n"));
    assert.deepEqual(out.split("\n"), ["5000 None", "{'a': [1, 2]}"]);
});

test("real reader: a file another front end committed between cells is seen by the next cell", T, async () => {
    await ctl("seed", "s1", "agent/later.txt", "from ml.fs");
    assert.equal(await ok("print(open('/files/agent/later.txt').read())"), "from ml.fs");
});

// --- the quota ---

test("real reader: a write past the session's quota fails ENOSPC, lands nothing, and says what to do", T, async () => {
    const before = await ctl("usage", "s1");
    const out = await ok([
        "import errno",
        "try:",
        "    with open('/files/agent/huge.bin', 'wb') as f: f.write(b'\\0' * (5 * 1024 * 1024))",
        "    print('written')",
        "except OSError as e: print(errno.errorcode.get(e.errno))",
    ].join("\n"));
    assert.equal(out, "ENOSPC");
    assert.equal(await ctl("committed", "s1", "agent/huge.bin"), undefined);
    assert.equal(await ctl("usage", "s1"), before);
    // What to do: the same write uncaught, and the cell's error ends with the reader's line, once (before this, the
    // model got "OSError: [Errno 51] No space left on device", Pyodide's ENOSPC, and nothing else).
    const r = await cell("with open('/files/agent/huge.bin', 'wb') as f: f.write(b'\\0' * (5 * 1024 * 1024))");
    assert.equal(r.ok, false);
    const lines = String(r.error).trimEnd().split("\n");
    assert.match(lines.at(-2), /^OSError: \[Errno \d+\] No space left on device/);
    assert.equal(lines.at(-1), `ENOSPC: '/files/agent/huge.bin' would take this session's files past their quota of 4 MiB. os.statvfs("/files") in Python or ml.fs.statfs("/files") in exec reads what is left. Remove files under /files/agent/ (os.remove in Python), or ask the person to raise filesQuotaMB (change_setting).`);
    assert.equal(String(r.error).split("would take this session's files").length, 2, "the line once");
    assert.equal(await ctl("usage", "s1"), before);
});

test("real reader: the quota line is not added when the cell failed on something else, or only says ENOSPC's errno", T, async () => {
    // Caught the ENOSPC, then failed on another error whose text holds ENOSPC's errno line.
    const caught = await cell([
        "try:",
        "    with open('/files/agent/huge.bin', 'wb') as f: f.write(b'\\0' * (5 * 1024 * 1024))",
        "except OSError: pass",
        "import errno",
        "raise ValueError(f'OSError: [Errno {errno.ENOSPC}] No space left on device')",
    ].join("\n"));
    assert.equal(caught.ok, false);
    assert.doesNotMatch(String(caught.error), /filesQuotaMB/);
    // A cell's own OSError 28 with no ENOSPC from the reader in it.
    const own = await cell("import errno\nraise OSError(errno.ENOSPC, 'No space left on device')");
    assert.equal(own.ok, false);
    assert.match(String(own.error), /OSError: \[Errno \d+\] No space left on device/);
    assert.doesNotMatch(String(own.error), /filesQuotaMB/);
});

test("real reader: a cell after one that failed on the quota does not show the older line", T, async () => {
    const full = await cell("with open('/files/agent/huge.bin', 'wb') as f: f.write(b'\\0' * (5 * 1024 * 1024))", "run-nospace");
    assert.match(String(full.error), /filesQuotaMB/);
    const next = await cell("import errno\nraise OSError(errno.ENOSPC, 'No space left on device')", "run-nospace");
    assert.equal(next.ok, false);
    assert.doesNotMatch(String(next.error), /filesQuotaMB/);
});

// --- os.statvfs on /files: the figures ml.fs.statfs gives ---

test("real reader: os.statvfs and shutil.disk_usage on /files give the quota and what is left, in bytes", T, async () => {
    const used = await ctl("usage", "s1");
    const out = await ok([
        "import os, shutil",
        "v = os.statvfs('/files/agent')",
        "print(v.f_bsize, v.f_frsize, v.f_blocks, v.f_bfree, v.f_bavail, v.f_files, v.f_ffree)",
        "print(tuple(shutil.disk_usage('/files')) == (v.f_blocks, v.f_blocks - v.f_bfree, v.f_bavail))",
        "print(tuple(os.statvfs('/files/attached'))[:5] == tuple(v)[:5])",
    ].join("\n"));
    assert.deepEqual(out.split("\n"), [`1 1 ${QUOTA} ${QUOTA - used} ${QUOTA - used} 0 0`, "True", "True"]);
});

// --- a fake written back to its own file (SECRET_HANDLES.md, rulings 100 and 101) ---

test("real reader: a fake written to the file that holds its value lands as the value; written elsewhere it stays a fake", T, async () => {
    await ctl("seed", "s1", "agent/cfg.env", `KEY=${VALUE}\nX=1\n`);
    await ok([
        `open('/files/agent/cfg.env', 'w').write('KEY=${FAKE}\\nX=2\\n')`,
        `open('/files/agent/copy.env', 'w').write('KEY=${FAKE}\\n')`,
    ].join("\n"));
    assert.equal(text(await ctl("committed", "s1", "agent/cfg.env")), `KEY=${VALUE}\nX=2\n`);
    assert.equal(text(await ctl("committed", "s1", "agent/copy.env")), `KEY=${FAKE}\n`);
});

test("real reader: a file that changes under the splice twice: close raises BlockingIOError (EAGAIN) and the file is not written", T, async () => {
    await ctl("seed", "s1", "agent/busy.env", `KEY=${VALUE}\n`);
    await ctl("churn", "agent/busy.env", `KEY=${VALUE}\nBY=other\n`);
    let out;
    try {
        out = await ok([
            "import errno",
            "try:",
            `    with open('/files/agent/busy.env', 'w') as f: f.write('KEY=${FAKE}\\nX=3\\n')`,
            "    print('written')",
            "except OSError as e: print(type(e).__name__, errno.errorcode.get(e.errno))",
        ].join("\n"));
    } finally { await ctl("churn", null); }
    assert.equal(out, "BlockingIOError EAGAIN");
    assert.equal(text(await ctl("committed", "s1", "agent/busy.env")), `KEY=${VALUE}\nBY=other\n`, "the other front end's content stands");
});

// --- an open that truncates replaces the file at its close (ruling 75) ---

test("real reader: open 'w' or 'w+' closed with nothing written leaves the file empty; os.truncate commits at once; r+ with f.truncate() commits at the close", T, async () => {
    for (const p of ["agent/tw.txt", "agent/twp.txt", "agent/tt.txt", "agent/tr.txt"]) await ctl("seed", "s1", p, "0123456789");
    await ok([
        "import os",
        "open('/files/agent/tw.txt', 'w').close()",
        "open('/files/agent/twp.txt', 'w+').close()",
        "os.truncate('/files/agent/tt.txt', 4)",
        "with open('/files/agent/tr.txt', 'r+') as f:",
        "    f.write('ab')",
        "    f.truncate()",
    ].join("\n"));
    assert.equal(text(await ctl("committed", "s1", "agent/tw.txt")), "");
    assert.equal(text(await ctl("committed", "s1", "agent/twp.txt")), "");
    assert.equal(text(await ctl("committed", "s1", "agent/tt.txt")), "0123");
    assert.equal(text(await ctl("committed", "s1", "agent/tr.txt")), "ab");
});

test("real reader: an O_RDONLY|O_TRUNC open commits its truncate before it reads, and leaves no mark: the next r+ open keeps what is there", T, async () => {
    await ctl("seed", "s1", "agent/ro.txt", "0123456789");
    assert.equal(await ok([
        "import os",
        "fd = os.open('/files/agent/ro.txt', os.O_RDONLY | os.O_TRUNC)",
        "print(repr(os.read(fd, 100)))",
        "os.close(fd)",
    ].join("\n")), "b''");
    assert.equal(text(await ctl("committed", "s1", "agent/ro.txt")), "");
    await ctl("seed", "s1", "agent/ro.txt", "0123456789");
    await ok("with open('/files/agent/ro.txt', 'r+') as f: f.write('ab')");
    assert.equal(text(await ctl("committed", "s1", "agent/ro.txt")), "ab23456789", "r+, not w");
});

test("real reader: an open 'w' refused after its truncate leaves no mark behind; os.truncate then r+ in one cell commits the truncate at once and opens r+", T, async () => {
    await ctl("seed", "s1", "agent/refused.txt", "0123456789");
    await ctl("seed", "s1", "agent/tr2.txt", "0123456789");
    await ctl("refuseNextW", "agent/refused.txt");
    const out = await ok([
        "import os, errno",
        "try:",
        "    open('/files/agent/refused.txt', 'w')",
        "except OSError as e: print(errno.errorcode.get(e.errno))",
        "with open('/files/agent/refused.txt', 'r+') as g: g.write('Z')",
        "os.truncate('/files/agent/tr2.txt', 0)",
        "with open('/files/agent/tr2.txt', 'r+') as h: h.write('ab')",
    ].join("\n"));
    assert.equal(out, "EACCES");
    // The refused open's truncate is committed when its FS.open returns (POSIX truncates before the open can fail), so
    // the r+ that follows writes into an empty file, and as r+: a leaked mark would have made it a "w" writer too, so
    // the row that tells the two apart is the next one, where the file is seeded again first.
    assert.equal(text(await ctl("committed", "s1", "agent/refused.txt")), "Z");
    await ctl("seed", "s1", "agent/refused.txt", "0123456789");
    await ok("with open('/files/agent/refused.txt', 'r+') as g: g.write('Z')");
    assert.equal(text(await ctl("committed", "s1", "agent/refused.txt")), "Z123456789", "r+, not w: no mark outlived the refused open");
    assert.equal(text(await ctl("committed", "s1", "agent/tr2.txt")), "ab");
});

// --- names under /files: two files one shown name (FILE_ATTACHMENTS.md, "Names under `/files`", rule 4) ---

test("real reader: two files whose names mask to one shown name are both listed, and a stat or open by that name is EACCES", T, async () => {
    await ctl("seed", "s1", "agent/x-tok3n-abc.txt", "lower");
    await ctl("seed", "s1", "agent/x-TOK3N-ABC.txt", "upper");
    const out = await ok([
        "import os, errno",
        "names = os.listdir('/files/agent')",
        "print(names.count('x-[REDACTED:K].txt'), any('tok3n' in n.lower() for n in names))",
        "for f in (os.stat, open):",
        "    try: f('/files/agent/x-[REDACTED:K].txt'); print('opened')",
        "    except OSError as e: print(errno.errorcode.get(e.errno))",
    ].join("\n"));
    assert.deepEqual(out.split("\n"), ["2 False", "EACCES", "EACCES"]);
});

// --- a rename moves a folder with what is under it: a hidden file there refuses it (e3's escape, FILE_ATTACHMENTS.md) ---

const hideOn = (...sources) => sources.map((source, i) => ({ id: `h${i}`, effect: "hide", source, layer: "session" }));
/** Make folder `dir` with a hidden-to-be `key.txt` and a visible `open.md`, then hide what `entries` say. */
async function seedHidden(dir, entries) {
    await ok(`import os\nos.makedirs('/files/agent/${dir}')\nopen('/files/agent/${dir}/key.txt', 'w').write('SECRET')\nopen('/files/agent/${dir}/open.md', 'w').write('v')`);
    await ctl("hide", entries);
}
/** Run `move` in a cell and then read `readBack`: each line is the result, or the exception's class name. */
const tryCell = (move, readBack) => ok([
    "import os, shutil",
    `try: ${move}; print('moved')`,
    "except Exception as e: print(type(e).__name__)",
    `try: print(open('${readBack}').read())`,
    "except Exception as e: print(type(e).__name__)",
].join("\n"));

test("e3's escape, os.rename: a folder holding a file the browser's Hide holds is not renamed, and the file is read nowhere", T, async () => {
    try {
        await seedHidden("ra", hideOn("/files/agent/ra/key.txt"));
        assert.equal(await tryCell("os.rename('/files/agent/ra', '/files/agent/ra2')", "/files/agent/ra2/key.txt"), "PermissionError\nFileNotFoundError");
        assert.equal(text(await ctl("committed", "s1", "agent/ra/key.txt")), "SECRET");
        assert.equal(await ctl("committed", "s1", "agent/ra2/key.txt"), undefined);
    } finally { await ctl("hide", null); }
});

test("e3's escape, os.replace: a folder holding a hidden folder is not renamed", T, async () => {
    try {
        await ok("import os\nos.makedirs('/files/agent/rb/keys')\nopen('/files/agent/rb/keys/k', 'w').write('SECRET')");
        await ctl("hide", hideOn("/files/agent/rb/keys"));
        assert.equal(await tryCell("os.replace('/files/agent/rb', '/files/agent/rb2')", "/files/agent/rb2/keys/k"), "PermissionError\nFileNotFoundError");
        assert.equal(text(await ctl("committed", "s1", "agent/rb/keys/k")), "SECRET");
    } finally { await ctl("hide", null); }
});

test("e3's escape, shutil.move inside agent/: the rename is refused, its copy fallback stops at the hidden file, and it is read nowhere", T, async () => {
    try {
        await seedHidden("rc", hideOn("/files/agent/rc/*.txt"));
        const out = await tryCell("shutil.move('/files/agent/rc', '/files/agent/rc2')", "/files/agent/rc2/key.txt");
        assert.notEqual(out.split("\n")[0], "moved", out);
        assert.notEqual(out.split("\n")[1], "SECRET", out);
        assert.equal(text(await ctl("committed", "s1", "agent/rc/key.txt")), "SECRET");
        assert.equal(await ctl("committed", "s1", "agent/rc2/key.txt"), undefined);
    } finally { await ctl("hide", null); }
});

test("the reverse, os.rename: a folder whose file would land on a hidden path is not renamed", T, async () => {
    try {
        await seedHidden("rd", hideOn("/files/agent/rd2/key.txt"));
        assert.equal((await tryCell("os.rename('/files/agent/rd', '/files/agent/rd2')", "/files/agent/rd/key.txt")).split("\n")[0], "PermissionError");
        assert.equal(await ctl("committed", "s1", "agent/rd2/key.txt"), undefined);
    } finally { await ctl("hide", null); }
});

test("the reverse, os.replace: a folder whose file would land on a hidden path is not renamed", T, async () => {
    try {
        await seedHidden("rf", hideOn("/files/agent/rf2/key.txt"));
        assert.equal((await tryCell("os.replace('/files/agent/rf', '/files/agent/rf2')", "/files/agent/rf/key.txt")).split("\n")[0], "PermissionError");
        assert.equal(await ctl("committed", "s1", "agent/rf2/key.txt"), undefined);
        assert.equal(text(await ctl("committed", "s1", "agent/rf/key.txt")), "SECRET");
    } finally { await ctl("hide", null); }
});

test("the reverse, shutil.move inside agent/: the rename is refused and its copy fallback does not write the hidden path", T, async () => {
    try {
        await seedHidden("rg", hideOn("/files/agent/rg2/key.txt"));
        const out = await tryCell("shutil.move('/files/agent/rg', '/files/agent/rg2')", "/files/agent/rg/key.txt");
        assert.notEqual(out.split("\n")[0], "moved", out);
        assert.equal(await ctl("committed", "s1", "agent/rg2/key.txt"), undefined);
        assert.equal(text(await ctl("committed", "s1", "agent/rg/key.txt")), "SECRET");
    } finally { await ctl("hide", null); }
});

test("e3's escape, os.rename two levels down: a folder whose hidden file sits two folders below it is not renamed", T, async () => {
    try {
        await ok("import os\nos.makedirs('/files/agent/rh/a/b')\nopen('/files/agent/rh/a/b/key.txt', 'w').write('SECRET')");
        await ctl("hide", hideOn("/files/agent/rh/a/b/key.txt"));
        assert.equal(await tryCell("os.rename('/files/agent/rh', '/files/agent/rh2')", "/files/agent/rh2/a/b/key.txt"), "PermissionError\nFileNotFoundError");
        assert.equal(text(await ctl("committed", "s1", "agent/rh/a/b/key.txt")), "SECRET");
    } finally { await ctl("hide", null); }
});

test("already held, shutil.move out of the mount: the copy across stops at the hidden file, which never reaches /tmp", T, async () => {
    try {
        await seedHidden("re", hideOn("/files/agent/re/key.txt"));
        const out = await tryCell("shutil.move('/files/agent/re', '/tmp/re')", "/tmp/re/key.txt");
        assert.notEqual(out.split("\n")[0], "moved", out);
        assert.equal(out.split("\n")[1], "FileNotFoundError", out);
        assert.equal(text(await ctl("committed", "s1", "agent/re/key.txt")), "SECRET");
    } finally { await ctl("hide", null); }
});

// --- a file the person deleted ---

const GONE = "'/files/attached/aaaaaaa/a.csv' was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.";

test("real reader: open of a deleted file is a FileNotFoundError whose text says it was deleted, caught or not", T, async () => {
    const out = await ok("try: open('/files/attached/aaaaaaa/a.csv')\nexcept FileNotFoundError as e: print(e.strerror)");
    assert.equal(out, GONE);
    const r = await cell("open('/files/attached/aaaaaaa/a.csv')");
    assert.equal(r.ok, false);
    assert.equal(r.error.split(GONE).length, 2, r.error);
    // A call that no wrapped open sees: the cell's own error text says it.
    const st = await cell("import os\nos.stat('/files/attached/aaaaaaa/a.csv')");
    assert.equal(st.error.split(GONE).length, 2, st.error);
    assert.match(st.error.trimEnd().split("\n").at(-1), /^FileNotFoundError: /);
});

test("real reader: a wrong name beside a deleted file, and a file that never was, keep Python's own words", T, async () => {
    for (const path of ["/files/attached/aaaaaaa/b.csv", "/files/attached/bbbbbbb/a.csv", "/files/agent/a.csv"]) {
        const r = await cell(`import os\ntry: os.stat('/files/attached/aaaaaaa/a.csv')\nexcept OSError: pass\nopen('${path}')`);
        assert.equal(r.ok, false);
        assert.match(r.error, /No such file or directory/, path);
        assert.ok(!r.error.includes("was deleted"), r.error);
    }
});

test("real reader: a later cell's error says nothing of a deleted file an earlier cell asked for", T, async () => {
    await cell("open('/files/attached/aaaaaaa/a.csv')", "run-gone");
    const r = await cell("raise FileNotFoundError(44, 'No such file or directory', '/files/attached/aaaaaaa/a.csv')", "run-gone");
    assert.ok(!r.error.includes("was deleted"), r.error);
});

// --- a change under attached/ that no grant allows ---

const KEEP = "/files/attached/cccccc0/keep.csv";

test("real reader: a refused delete of an attached file is an OSError, and a cell that fails on it ends with the reader's sentence, once", T, async () => {
    const r = await cell(`import os\nos.remove('${KEEP}')`);
    assert.equal(r.ok, false);
    assert.match(r.error, /OSError: \[Errno \d+\] /);
    assert.ok(r.error.endsWith(`\n${REFUSED}`), r.error);
    assert.equal(r.error.split(REFUSED).length, 2, r.error);
    const w = await cell(`open('${KEEP}', 'w')`);
    assert.ok(w.error.endsWith("\nwrite is not available under attached/; only a delete can be granted there."), w.error);
    assert.equal(await ok("import os\nos.remove('/files/attached/cccccc1/drop.csv')\nprint('gone')"), "gone", "one that is allowed says nothing");
});

test("real reader: the refusal's sentence is not added when the cell caught it and failed on something else, nor to a later cell", T, async () => {
    const other = await cell(`import os\ntry: os.remove('${KEEP}')\nexcept OSError: pass\nraise ValueError('mine')`, "run-refused");
    assert.ok(!other.error.includes(REFUSED), other.error);
    const root = await cell(`import os\ntry: os.remove('${KEEP}')\nexcept OSError: pass\nopen('/files/top.txt', 'w')`, "run-refused");
    assert.match(root.error, /OSError: /);
    assert.ok(!root.error.includes(REFUSED), root.error);
    const later = await cell("import errno\nraise OSError(errno.EROFS, 'Read-only file system')", "run-refused");
    assert.ok(!later.error.includes(REFUSED), later.error);
});

// --- a file open when the channel ends is discarded and noted (last: it ends the channel) ---

test("real reader: a file still open when the channel ends is discarded, never half-stored, and noted once; an existing file it truncated on open is as it was", T, async () => {
    // A run's cells share a namespace, so the file object outlives the cell and stays open: a stateless cell's would be
    // collected at its end, which closes, and so commits, it.
    // An existing file opened 'w' or 'w+' (each truncates before its stream opens) is as it was: the cell died with it open.
    await ctl("seed", "s1", "agent/was-w.txt", "kept w");
    await ctl("seed", "s1", "agent/was-wp.txt", "kept w+");
    await ok([
        "keep = open('/files/agent/open.txt', 'w')\nkeep.write('pending')",
        "keep_w = open('/files/agent/was-w.txt', 'w')\nkeep_w.write('pending')",
        "keep_wp = open('/files/agent/was-wp.txt', 'w+')\nkeep_wp.write('pending')",
    ].join("\n"), "run-keep");
    await ctl("dispose");
    assert.equal(await ctl("committed", "s1", "agent/open.txt"), undefined);
    assert.equal(text(await ctl("committed", "s1", "agent/was-w.txt")), "kept w", "never emptied by the open");
    assert.equal(text(await ctl("committed", "s1", "agent/was-wp.txt")), "kept w+", "never emptied by the open");
    const lost = await ctl("lost");
    assert.deepEqual(lost.map((l) => [l.session, l.path, l.reason]).sort(), [["s1", "agent/open.txt", "channel-ended"], ["s1", "agent/was-w.txt", "channel-ended"], ["s1", "agent/was-wp.txt", "channel-ended"]]);
});
