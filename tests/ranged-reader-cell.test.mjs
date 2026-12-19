// RANGED READER, A CELL'S EDIT SCOPE (src/session/ranged-reader.ts `cellOpen` / `cellClose`; FILE_ATTACHMENTS.md, "A cell's
// edits as diffs"): the files channel opens a scope, its commits keep what they replace, and the close reads both sides within
// BEFORE_CELL_MAX, builds the edits and ALWAYS drops the rows. Over the real reader and the real store on fake-indexeddb
// (ml-fs-harness.mjs), the store's reads counted.
import test from "node:test";
import assert from "node:assert/strict";
import { fsOver } from "./ml-fs-harness.mjs";
import { BEFORE_CELL_MAX, BEFORE_FILE_MAX } from "../src/session/agent-files.ts";

const T = { timeout: 15000 };
const enc = new TextEncoder();
const S = "s1";

/** A reader over a fresh store; `counted.bytes` is every byte a cell's close reads out of a stored Blob. */
function rig(o = {}) {
    const h = fsOver({ agent: true, sessions: { [S]: [] }, ...o });
    const { store } = h;
    const counted = { bytes: 0, blobCalls: 0, drops: [] };
    const wrap = (b) => new Proxy(b, {
        get(t, k) {
            const v = t[k];
            if (typeof v !== "function") return v;
            return (...a) => {
                const r = v.apply(t, a);
                if (k === "arrayBuffer" || k === "bytes" || k === "text" || k === "stream") counted.bytes += t.size;
                return k === "slice" ? wrap(r) : r;
            };
        },
    });
    const wrapSide = (x) => (x.blob ? { ...x, blob: wrap(x.blob) } : x);
    const cellRead = store.cellRead.bind(store);
    store.cellRead = async (s, sc) => (await cellRead(s, sc)).map((r) => ({ ...r, before: wrapSide(r.before), after: wrapSide(r.after) }));
    const blob = store.blob.bind(store);
    store.blob = async (k) => { counted.blobCalls++; const b = await blob(k); counted.bytes += b.size; return b; };
    const drop = store.cellDrop.bind(store);
    store.cellDrop = async (s, sc) => { counted.drops.push(sc); return drop(s, sc); };
    store.rawRead = cellRead;   // the unwrapped read, for asserting what is left
    // Every close is bounded: a stub that never settles fails the row in 3 s instead of hanging the run (test.mjs has no timeout).
    const chan = () => {
        const ch = h.reader.openChannel("files");
        ch.setSession(S);
        const close = ch.cellClose.bind(ch);
        ch.cellClose = (sc) => Promise.race([close(sc), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("timed out: cellClose")), 3000); t.unref?.(); })]);
        return ch;
    };
    return { ...h, store, counted, chan };
}

/** One transaction on `ch` writing each `[path, text|bytes]`. */
async function write(ch, files) {
    const t = await ch.begin();
    for (const [path, data] of files) {
        const { wfd } = await ch.openWrite(`agent/${path}`, "w", t);
        const bytes = typeof data === "string" ? enc.encode(data) : data;
        for (let at = 0; at < bytes.length; at += 256 * 1024) await ch.write(wfd, at, bytes.subarray(at, at + 256 * 1024));
        await ch.closeWrite(wfd);
    }
    await ch.commitTx(t);
}
async function unlink(ch, path) { const t = await ch.begin(); await ch.unlink(`agent/${path}`, t); await ch.commitTx(t); }
const rowsLeft = (r, scope) => r.store.rawRead(S, scope);
const byPath = (edits) => Object.fromEntries(edits.files.map((f) => [f.path, f]));
const until = async (f) => { for (let i = 0; i < 50; i++) { if (await f()) return true; await new Promise((r) => setTimeout(r, 10)); } return false; };

// --- a cell's edits, end to end ---

test("a cell that edits, creates and deletes: cellClose reports each as edited, new and deleted, and drops its rows", T, async () => {
    const r = rig();
    await r.put(S, "agent/e.txt", "one\ntwo\n");
    await r.put(S, "agent/d.txt", "doomed\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["e.txt", "one\n2\n"], ["n.txt", "fresh\n"]]);
    await unlink(ch, "d.txt");
    const edits = await ch.cellClose(scope);
    const m = byPath(edits);
    assert.deepEqual(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.change])), { "agent/e.txt": "edited", "agent/n.txt": "new", "agent/d.txt": "deleted" });
    assert.deepEqual(m["agent/e.txt"].model, { added: 1, removed: 1 });
    assert.deepEqual(await rowsLeft(r, scope), [], "the rows are dropped");
    ch.dispose();
});

test("a cell that writes the same bytes back leaves no entry", T, async () => {
    const r = rig();
    await r.put(S, "agent/same.txt", "stay\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["same.txt", "stay\n"]]);
    const edits = await ch.cellClose(scope);
    assert.ok(edits, "a scope that touched something answers, even when nothing changed");
    assert.deepEqual(edits.files, []);
    ch.dispose();
});

test("commits after cellClose are no part of any scope: a second cell on the channel sees only its own writes", T, async () => {
    const r = rig();
    const ch = r.chan();
    const a = ch.cellOpen();
    await write(ch, [["one.txt", "1\n"]]);
    assert.deepEqual((await ch.cellClose(a)).files.map((f) => f.path), ["agent/one.txt"]);
    await write(ch, [["between.txt", "x\n"]]);
    const b = ch.cellOpen();
    await write(ch, [["two.txt", "2\n"]]);
    assert.deepEqual((await ch.cellClose(b)).files.map((f) => f.path), ["agent/two.txt"]);
    ch.dispose();
});

test("a hidden file a cell wrote is not in its edits: no name, no size", T, async () => {
    const r = rig({ hidden: (_s, p) => p.endsWith(".hidden") });
    const ch = r.chan();
    // The hide rule refuses a write of a hidden path itself; a file already hidden-by-rule that the cell edited around is the row below.
    const scope = ch.cellOpen();
    await write(ch, [["shown.txt", "x\n"]]);
    const edits = await ch.cellClose(scope);
    assert.ok(edits);
    assert.ok(!JSON.stringify(edits).includes(".hidden"));
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/shown.txt"]);
    ch.dispose();
});

test("a value the session holds is not in the edits the close builds", T, async () => {
    const VALUE = "sk-live-0123456789abcdef";
    const r = rig({ forms: [{ find: VALUE, put: "[REDACTED:K]" }] });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["k.txt", `key=${VALUE}\nmore\n`]]);
    const edits = await ch.cellClose(scope);
    assert.equal(edits.files.length, 1);
    assert.ok(!JSON.stringify(edits).includes(VALUE));
    ch.dispose();
});

test("a file hidden after the cell wrote it, while the scope was open, is left out whole at the close", T, async () => {
    let hide = false;
    const r = rig({ hidden: (_s, p) => hide && p.includes("x") });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["x", "one\n"], ["y", "two\n"]]);
    hide = true;
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/y"]);
    assert.ok(!JSON.stringify(edits).includes("agent/x"), "no field names the hidden path");
    ch.dispose();
});

// --- bounds: BEFORE_CELL_MAX across both sides ---

test("a cell writing 9 MiB over many small files: cellClose returns, reads at most BEFORE_CELL_MAX from the store, and the surplus files are stat-only 'budget'", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    const piece = "y".repeat(512 * 1024 - 1) + "\n";
    const n = 18;   // 18 x 512 KiB = 9 MiB over many files, written in the cell's several commits
    for (let i = 0; i < n; i += 3) await write(ch, Array.from({ length: 3 }, (_, j) => [`f${String(i + j).padStart(3, "0")}.txt`, piece]));
    const edits = await ch.cellClose(scope);
    assert.ok(edits, "cellClose returned its edits");
    assert.equal(edits.files.length, n);
    assert.ok(r.counted.bytes <= BEFORE_CELL_MAX, `read ${r.counted.bytes} bytes of the store, over ${BEFORE_CELL_MAX}`);
    const budget = edits.files.filter((f) => f.stat === "budget");
    assert.ok(budget.length > 0, "the surplus is stat-only");
    assert.ok(edits.files.length - budget.length >= (BEFORE_CELL_MAX / piece.length) - 2, "the files within the budget still diff");
    assert.ok(edits.files.every((f) => f.stat === "budget" || f.model), "every other file has its diff");
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("the budget counts both sides: a cell that edits files whose before and after together pass BEFORE_CELL_MAX reads no more than it", T, async () => {
    const r = rig();
    const ch = r.chan();
    const old = "o".repeat(500 * 1024 - 1) + "\n";
    const names = Array.from({ length: 12 }, (_, i) => `g${i}.txt`);
    for (const nm of names) await r.put(S, `agent/${nm}`, old);   // 12 files, ~500 KiB each, under the per-file keep
    const scope = ch.cellOpen();
    for (const nm of names) await write(ch, [[nm, "n".repeat(500 * 1024 - 1) + "\n"]]);   // 6 MB before + 6 MB after
    const edits = await ch.cellClose(scope);
    assert.ok(edits);
    assert.ok(r.counted.bytes <= BEFORE_CELL_MAX, `read ${r.counted.bytes}`);
    assert.ok(edits.files.some((f) => f.stat === "budget"));
    ch.dispose();
});

test("a small file grown to 2 MiB in one cell is stat-only 'large' and its after side is never read", T, async () => {
    const r = rig();
    await r.put(S, "agent/grow.txt", "small\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["grow.txt", "g".repeat(2 * 1024 * 1024 - 1) + "\n"]]);
    const edits = await ch.cellClose(scope);
    const f = byPath(edits)["agent/grow.txt"];
    assert.equal(f.stat, "large");
    assert.equal(f.model, undefined);
    assert.ok(r.counted.bytes < BEFORE_FILE_MAX, `read ${r.counted.bytes} bytes, the cap is ${BEFORE_FILE_MAX}`);
    ch.dispose();
});

test("nine existing 1 MiB files overwritten in one cell: the ones past the 8 MiB budget are stat 'budget', never a diff from empty", T, async () => {
    const r = rig();
    const names = Array.from({ length: 9 }, (_, i) => `h${i}.txt`);
    const line = (c) => c.repeat(BEFORE_FILE_MAX - 1) + "\n";
    const ch = r.chan();
    for (const nm of names) await write(ch, [[nm, line("o")]]);   // outside any scope; r.put writes one chunk, over FILES_CHUNK
    const scope = ch.cellOpen();
    // Small after sides, so the budget left when the ninth file (whose before copy was not kept) comes would still cover its after side.
    for (const nm of names) await write(ch, [[nm, "n\n"]]);
    const edits = await ch.cellClose(scope);
    assert.equal(edits.files.length, 9);
    assert.ok(edits.files.some((f) => f.stat === "budget"), "some file is over the budget");
    for (const f of edits.files) {
        if (f.stat) continue;
        assert.ok(f.model.removed > 0, `${f.path} diffs from an empty before side: ${JSON.stringify(f.model)}`);
    }
    ch.dispose();
});

// --- shared ---

test("two scopes open on one channel: every path the cells touch is shared", T, async () => {
    const r = rig();
    await r.put(S, "agent/p1.txt", "was\n");
    const ch = r.chan();
    const a = ch.cellOpen(), b = ch.cellOpen();
    await write(ch, [["p1.txt", "now\n"], ["p2.txt", "new\n"]]);
    for (const sc of [a, b]) {
        const edits = await ch.cellClose(sc);
        assert.deepEqual(edits.files.map((f) => f.path).sort(), ["agent/p1.txt", "agent/p2.txt"], sc);
        assert.ok(edits.files.every((f) => f.stat === "shared"), sc);
        assert.ok(edits.files.every((f) => f.rows === undefined && f.model === undefined), sc);
    }
    ch.dispose();
});

test("two open cells on two channels with one shared path and one unshared path each: the shared path is stat-only in both, the unshared ones diff in each", T, async () => {
    const r = rig();
    await r.put(S, "agent/shared.txt", "0\n");
    const c1 = r.chan(), c2 = r.chan();
    const a = c1.cellOpen(), b = c2.cellOpen();
    await write(c1, [["shared.txt", "from A\n"], ["a-only.txt", "a\n"]]);
    await write(c2, [["shared.txt", "from B\n"], ["b-only.txt", "b\n"]]);
    const ea = byPath(await c1.cellClose(a)), eb = byPath(await c2.cellClose(b));
    assert.equal(ea["agent/shared.txt"].stat, "shared");
    assert.equal(eb["agent/shared.txt"].stat, "shared");
    assert.equal(ea["agent/a-only.txt"].stat, undefined);
    assert.deepEqual(ea["agent/a-only.txt"].model, { added: 1, removed: 0 });
    assert.equal(eb["agent/b-only.txt"].stat, undefined);
    assert.deepEqual(eb["agent/b-only.txt"].model, { added: 1, removed: 0 });
    assert.equal(ea["agent/b-only.txt"], undefined);
    c1.dispose(); c2.dispose();
});

test("a write to a cell's path by a channel with no cell open marks it shared in the cell that was open", T, async () => {
    const r = rig();
    const c1 = r.chan(), c2 = r.chan();
    const a = c1.cellOpen();
    await write(c1, [["x.txt", "A\n"]]);
    await write(c2, [["x.txt", "outsider\n"]]);
    const e = byPath(await c1.cellClose(a));
    assert.equal(e["agent/x.txt"].stat, "shared");
    c1.dispose(); c2.dispose();
});

// --- the scope always ends, and its rows with it ---

test("dispose drops the open scopes' rows", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["w.txt", "x\n"]]);
    assert.equal((await rowsLeft(r, scope)).length, 1, "the row is there while the scope is open");
    ch.dispose();
    assert.ok(await until(async () => (await rowsLeft(r, scope)).length === 0), "dispose dropped the rows");
});

test("a session change drops the open scopes' rows", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["w.txt", "x\n"]]);
    assert.equal((await rowsLeft(r, scope)).length, 1);
    ch.setSession("s2");
    assert.ok(await until(async () => (await rowsLeft(r, scope)).length === 0), "the session change dropped the rows");
    ch.dispose();
});

test("a cell that was stopped (closed with no error) closes and drops its one row", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["half.txt", "partial\n"]]);
    const edits = await ch.cellClose(scope);
    assert.equal(edits.files.length, 1);
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("a cell whose later commit is refused closes with the earlier commit's one row and drops it", T, async () => {
    const r = rig({ hidden: (_s, p) => p === "agent/locked.txt" });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["ok.txt", "fine\n"]]);
    await assert.rejects(write(ch, [["locked.txt", "no\n"]]));
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/ok.txt"]);
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("a cell that dies mid-commit (the store's commit throws): the scope still closes, with the earlier row only, and drops it", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["before-death.txt", "ok\n"]]);
    const commit = r.store.commit.bind(r.store);
    r.store.commit = async () => { throw new Error("storage died"); };
    await assert.rejects(write(ch, [["during-death.txt", "lost\n"]]));
    r.store.commit = commit;
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/before-death.txt"]);
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("cellClose drops the rows even when the store's cellRead throws", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["a.txt", "x\n"]]);
    assert.equal((await rowsLeft(r, scope)).length, 1);
    const read = r.store.cellRead;
    r.store.cellRead = async () => { throw new Error("read failed"); };
    await ch.cellClose(scope).catch(() => {});
    r.store.cellRead = read;
    assert.ok(r.counted.drops.includes(scope), "cellDrop was called for the scope");
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("cellClose drops the rows even when reading a side's bytes throws", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["a.txt", "x\n"]]);
    assert.equal((await rowsLeft(r, scope)).length, 1);
    const read = r.store.cellRead;
    r.store.cellRead = async (s, sc) => (await read(s, sc)).map((x) => ({ ...x, after: { ...x.after, blob: { size: x.after.size, arrayBuffer: async () => { throw new Error("blob gone"); }, text: async () => { throw new Error("blob gone"); }, slice() { return this; }, stream() { throw new Error("blob gone"); } } } }));
    await ch.cellClose(scope).catch(() => {});
    r.store.cellRead = read;
    assert.ok(r.counted.drops.includes(scope), "cellDrop was called for the scope");
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("cellClose drops the rows even when building the edits throws (the session's forms cannot be read)", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["a.txt", "x\n"]]);
    assert.equal((await rowsLeft(r, scope)).length, 1);
    r.reader.source.secretForms = async () => { throw new Error("forms down"); };
    await ch.cellClose(scope).catch(() => {});
    assert.ok(r.counted.drops.includes(scope), "cellDrop was called for the scope");
    assert.deepEqual(await rowsLeft(r, scope), []);
    ch.dispose();
});

test("a scope id the channel never opened closes to nothing and drops nothing it does not own", T, async () => {
    const r = rig();
    const c1 = r.chan(), c2 = r.chan();
    const scope = c1.cellOpen();
    await write(c1, [["mine.txt", "x\n"]]);
    const other = await c2.cellClose(scope).catch(() => null);
    assert.ok(other === null || other.files.length === 0, "a channel closes only scopes it opened");
    assert.equal((await rowsLeft(r, scope)).length, 1, "the owner's rows stand");
    assert.equal((await c1.cellClose(scope)).files.length, 1);
    c1.dispose(); c2.dispose();
});

// --- line numbers under a masked value that spans lines ---

/** A file as the model reads it through the channel: every byte of it, as the fake form shows it. */
async function readAll(ch, path) {
    const { fd, size } = await ch.open(path);
    const out = new Uint8Array(size);
    for (let at = 0; at < size;) { const n = await ch.read(fd, at, Math.min(256 * 1024, size - at), out.subarray(at)); if (!n) break; at += n; }
    await ch.close(fd);
    return new TextDecoder().decode(out);
}
/** The 1-based line of `text` in `read`'s lines, found by looking. A masked line reads differently in the two forms (the model's
 *  fake, the person's `*`s) with the same length: it is found by what precedes the first `*` and its length. */
function lineOf(read, text) {
    const ls = read.split("\n");
    let i = ls.indexOf(text);
    if (i < 0 && text.includes("*")) { const head = text.slice(0, text.indexOf("*")); i = ls.findIndex((l) => l.startsWith(head) && l.length === text.length); }
    return i < 0 ? null : i + 1;
}

test("a masked value spanning lines: each row's number is the line in the file as the model reads it", T, async () => {
    const { sessionFakeKey, deriveFakes } = await import("../src/secret-fake.ts");
    const BIG = "-----BEGIN KEY-----\nabc123secret\n-----END KEY-----";   // long enough for a fake
    const SMALL = "x\ny";   // under FAKE_MIN: filled `*`
    const key = await sessionFakeKey(new Uint8Array(32).fill(3), "sess");
    const forms = await deriveFakes(key, [{ name: "BIG", index: 0, find: BIG, marker: "[REDACTED:BIG]", put: "[REDACTED:BIG]" }, { name: "SMALL", index: 0, find: SMALL, marker: "[REDACTED:SMALL]", put: "[REDACTED:SMALL]" }]);
    assert.ok(forms[0].fake && !forms[1].fake, "one value has a fake, the other reads `*`");
    const r = rig({ forms });
    const before = ["head 1", "head 2", "pre=1", "above", `cert=${BIG}`, "between", `small=${SMALL}`, "below", "post=1", "tail"].join("\n") + "\n";
    const after = ["head 1", "head 2", "pre=2", "added before", "above", `cert=${BIG}`, "between", `small=${SMALL}`, "below", "post=2", "added after", "tail"].join("\n") + "\n";
    await r.put(S, "agent/k.txt", before);
    const ch = r.chan();
    const seenBefore = await readAll(ch, "agent/k.txt");
    assert.ok(!seenBefore.includes("abc123secret") && !seenBefore.includes(BIG), "the model's read holds neither value");
    const scope = ch.cellOpen();
    await write(ch, [["k.txt", after]]);
    const seenAfter = await readAll(ch, "agent/k.txt");
    const edits = await ch.cellClose(scope);
    const f = byPath(edits)["agent/k.txt"];
    assert.ok(f && Array.isArray(f.rows) && f.rows.length > 0, "a diff with rows");
    const out = JSON.stringify(edits);
    for (const piece of [...BIG.split("\n"), "abc123secret"]) assert.ok(!out.includes(piece), `no ${piece}`);
    const real = f.rows.filter((x) => x.kind !== "gap");
    assert.ok(real.some((x) => x.kind === "del") && real.some((x) => x.kind === "add"));
    assert.ok(real.some((x) => x.text.startsWith("cert=")), "a line holding a masked value is among the rows, so its number is checked below");
    for (const x of real) {
        if (x.kind === "add" || x.kind === "same") assert.equal(x.b, lineOf(seenAfter, x.text), `b of ${x.kind} ${JSON.stringify(x.text)}`);
        if (x.kind === "del" || x.kind === "same") assert.equal(x.a, lineOf(seenBefore, x.text), `a of ${x.kind} ${JSON.stringify(x.text)}`);
    }
    // The lines below the masked values moved by the two added lines: a count over the real bytes would be off by the values' newlines.
    const post = real.find((x) => x.kind === "add" && x.text === "post=2");
    assert.ok(post, "the edit after the values is in the rows");
    assert.equal(post.b, lineOf(seenAfter, "post=2"));
    ch.dispose();
});
