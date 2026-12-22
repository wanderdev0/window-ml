// RANGED READER, A CELL'S EDIT SCOPE (src/session/ranged-reader.ts `cellOpen` / `cellClose`; FILE_ATTACHMENTS.md, "A cell's
// edits as diffs"): the files channel opens a scope, its commits keep what they replace, and the close reads both sides within
// BEFORE_CELL_MAX, builds the edits and ALWAYS drops the rows. Over the real reader and the real store on fake-indexeddb
// (ml-fs-harness.mjs), the store's reads counted.
import test from "node:test";
import assert from "node:assert/strict";
import { fsOver } from "./ml-fs-harness.mjs";
import { BEFORE_CELL_MAX, BEFORE_FILE_MAX } from "../src/session/agent-files.ts";
import { cellEditsLine } from "../src/sw/sw-cell-edits-line.ts";
import { quotedPath } from "../src/python/files-reader.ts";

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

// --- the rule and the secrets as they stand at the END of the close, not its start ---

test("a file hidden WHILE its own bytes are being read at the close has no entry: the rule that decides is the one after the reads", T, async () => {
    let hide = false;
    const r = rig({ hidden: (_s, p) => hide && p.includes("x") });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["x", "one\n"], ["y", "two\n"]]);
    // The rule flips inside the first side read (agent/x sorts first), after every check made before that read.
    const read = r.store.cellRead;
    r.store.cellRead = async (s, sc) => (await read(s, sc)).map((row) => ({ ...row, after: row.after.blob ? { ...row.after, blob: new Proxy(row.after.blob, {
        get(t, k) { const v = t[k]; return k === "arrayBuffer" ? async () => { hide = true; return v.call(t); } : typeof v === "function" ? v.bind(t) : v; },
    }) } : row.after }));
    const edits = await ch.cellClose(scope);
    assert.ok(hide, "the rule flipped during a side read");
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/y"]);
    assert.ok(!JSON.stringify(edits).includes("agent/x"), "no field names the path hidden mid-read");
    ch.dispose();
});

/** The budget shape: seven 1 MiB new files (f0..f6) spend 7 of BEFORE_CELL_MAX's 8 MiB, then `h.txt` and `z.txt`, 1 MiB
 *  each. `z.txt` fits only if `h.txt` spent nothing. `flip` runs inside the first side read (f0's), after every check the
 *  close makes before its reads; `atClose` runs after the cell's writes, before the close; `hidden` is the hide rule's
 *  state, read by the rig. */
async function budgetShape(hidden, flip, atClose = () => {}) {
    const r = rig({ hidden: (_s, p) => hidden.h && p.endsWith("h.txt") });
    const ch = r.chan();
    const scope = ch.cellOpen();
    const mib = (c) => c.repeat(BEFORE_FILE_MAX - 1) + "\n";
    for (let i = 0; i < 7; i++) await write(ch, [[`f${i}.txt`, mib(String(i))]]);
    await write(ch, [["h.txt", mib("h")]]);
    await write(ch, [["z.txt", mib("z")]]);
    assert.equal(7 * BEFORE_FILE_MAX + BEFORE_FILE_MAX, BEFORE_CELL_MAX, "the fixture: z fits exactly when h spends nothing");
    let flipped = false;
    const read = r.store.cellRead;
    r.store.cellRead = async (s, sc) => (await read(s, sc)).map((row) => ({ ...row, after: row.after.blob ? { ...row.after, blob: new Proxy(row.after.blob, {
        get(t, k) { const v = t[k]; return k === "arrayBuffer" ? async () => { if (!flipped) { flipped = true; flip(); } return v.call(t); } : typeof v === "function" ? v.bind(t) : v; },
    }) } : row.after }));
    atClose();
    const edits = await ch.cellClose(scope);
    ch.dispose();
    assert.ok(flipped, "the fixture: the rule changed during a side read");
    return byPath(edits);
}

test("a file hidden while EARLIER files are read spends none of the budget: the file after it still fits and keeps its rows", T, async () => {
    const hidden = { h: false };
    const got = await budgetShape(hidden, () => { hidden.h = true; });
    assert.equal(got["agent/h.txt"], undefined, "the file hidden during the reads has no entry");
    assert.equal(got["agent/z.txt"]?.stat, undefined, `the file after it was cut to its sizes: ${JSON.stringify(got["agent/z.txt"]?.stat)}`);
    assert.ok(got["agent/z.txt"]?.rows?.length, "the file after it keeps its rows");
});

test("a file hidden when the close BEGINS and shown again during the reads has no entry and spends none of the budget", T, async () => {
    // Hidden at any point up to the end of the close's reads: no entry. The begin-of-close filter is what leaves it out
    // here; the later checks see it visible again.
    const hidden = { h: false };
    const got = await budgetShape(hidden, () => { hidden.h = false; }, () => { hidden.h = true; });
    assert.equal(got["agent/h.txt"], undefined, "the file hidden when the close began has an entry");
    assert.equal(got["agent/z.txt"]?.stat, undefined, `the file after it was cut to its sizes: ${JSON.stringify(got["agent/z.txt"]?.stat)}`);
    assert.ok(got["agent/z.txt"]?.rows?.length, "the file after it keeps its rows");
});

test("a secret registered while the close reads the sides is masked in the rows it builds", T, async () => {
    const VALUE = "sk-live-0123456789abcdef";
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["k.txt", `key=${VALUE}\nmore\n`]]);
    // The close has read the forms (none) by the time it asks the store for the scope's rows; the value is registered
    // then, before any side's bytes are read.
    const read = r.store.cellRead;
    r.store.cellRead = async (s, sc) => { const rows = await read(s, sc); r.reader.source.secretForms = async () => [{ find: VALUE, put: "[REDACTED:K]" }]; return rows; };
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/k.txt"]);
    assert.ok(edits.files[0].rows?.length, "the file keeps its rows");
    assert.ok(!JSON.stringify(edits).includes(VALUE), "the value registered mid-close is masked");
    ch.dispose();
});

test("a secret removed while the close reads the sides is still masked in the rows it builds", T, async () => {
    const VALUE = "sk-live-0123456789abcdef";
    const r = rig({ forms: [{ find: VALUE, put: "[REDACTED:K]" }] });
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["k.txt", `key=${VALUE}\nmore\n`]]);
    const read = r.store.cellRead;
    r.store.cellRead = async (s, sc) => { const rows = await read(s, sc); r.reader.source.secretForms = async () => []; return rows; };
    const edits = await ch.cellClose(scope);
    assert.equal(edits.files.length, 1);
    assert.ok(!JSON.stringify(edits).includes(VALUE), "the value removed mid-close is still masked");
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

// --- a hidden path spends no budget ---
// A path hidden at the commit that replaces it (the store asks its snapshot once more for the file it drops) keeps no before
// copy and adds nothing to the cell's bytes; a path hidden only at the close is left out before the close reads anything.
// The channel refuses to WRITE a hidden path, so "hidden at the drop" is modelled by a snapshot that answers false to the guard
// (the first ask of a path in a commit) and true to every later ask in that commit: the planned drop-time check.

const VIS_SIZE = BEFORE_FILE_MAX - 1024;
const body = (size) => "o".repeat(size - 1) + "\n";

/**
 * A rig whose path `hid` is hidden at the drop (`armed`, from the second ask in a commit) and, once `st.closing`, at the close.
 * @param hid the hidden file's name under `agent/`
 */
function hideRig(hid, { atDrop = true } = {}) {
    const st = { armed: false, closing: false };
    const r = rig({ hidden: (_s, p) => st.closing && p.includes(hid) });
    r.reader.deps.hiddenAt = async () => {
        const asked = new Map();
        return (p) => { if (!atDrop || !st.armed || !p.includes(hid)) return false; const n = (asked.get(p) ?? 0) + 1; asked.set(p, n); return n > 1; };
    };
    return { r, st };
}

/**
 * One cell over a hidden file (written before the visible file at `at`, FIRST by default, whatever its name sorts as) and
 * eight visible files just under BEFORE_FILE_MAX, all overwritten with small bytes; the hidden one is hidden at the drop
 * and at the close.
 * @returns the rig, the scope, and a `close` that hides the file and closes the scope
 */
async function bigCell(hid, hiddenSize, { withHidden = true, atDrop = true, at = 0 } = {}) {
    const { r, st } = hideRig(hid, { atDrop });
    const ch = r.chan();
    const vis = Array.from({ length: 8 }, (_, i) => `m${i}`);
    // The hidden file is written (and so first touched) before the visible file at index `at`: 0 is first.
    const order = withHidden ? [...vis.slice(0, at), hid, ...vis.slice(at)] : vis;
    for (const p of order) await write(ch, [[p, body(p === hid ? hiddenSize : VIS_SIZE)]]);
    const scope = ch.cellOpen();
    st.armed = true;
    for (const p of order) await write(ch, [[p, "n\n"]]);
    st.armed = false;
    return { r, ch, scope, vis, close: async () => { st.closing = true; return ch.cellClose(scope); } };
}

for (const [where, hid] of [["FIRST", "a-hidden"], ["LAST", "z-hidden"]]) {
    test(`a 1 MiB file hidden at the drop that sorts ${where} by real path spends none of the budget: eight visible files just under BEFORE_FILE_MAX all keep their diffs`, { timeout: 30000 }, async () => {
        const c = await bigCell(hid, BEFORE_FILE_MAX);
        const edits = await c.close();
        assert.ok(!JSON.stringify(edits).includes(hid), "no field names the hidden path");
        assert.equal(edits.files.length, 8);
        for (const f of edits.files) { assert.equal(f.stat, undefined, `${f.path}: ${f.stat}`); assert.ok(f.model, f.path); }
        c.ch.dispose();
    });
}

test("at the drop the store keeps no before copy of a path hidden at that moment, and its neighbours keep theirs", { timeout: 30000 }, async () => {
    const c = await bigCell("a-hidden", BEFORE_FILE_MAX);
    const rows = await rowsLeft(c.r, c.scope);
    const row = rows.find((x) => x.path === "a-hidden");
    assert.ok(!row || !row.before.blob, "the hidden path has no kept before copy");
    for (const v of c.vis) assert.ok(rows.find((x) => x.path === v)?.before.blob, `${v} keeps its before copy: the hidden file's bytes were not counted`);
    await c.close();
    c.ch.dispose();
});

test("a file hidden at the drop and visible at the close has stat 'nocopy', and its line says there is no earlier copy", T, async () => {
    const { r, st } = hideRig("h.txt");
    const ch = r.chan();
    await write(ch, [["h.txt", "old\n"]]);
    const scope = ch.cellOpen();
    st.armed = true;
    await write(ch, [["h.txt", "new\n"]]);
    st.armed = false;
    const edits = await ch.cellClose(scope);
    const f = byPath(edits)["agent/h.txt"];
    assert.equal(f.stat, "nocopy");
    assert.equal(f.model, undefined);
    assert.equal(cellEditsLine(edits), `[files: changed ${quotedPath("/files/agent/h.txt")} (no line counts: no earlier copy)]`);
    ch.dispose();
});

test("CONTROL (passes before the change): a file visible at the drop and hidden at the close has no entry", T, async () => {
    const { r, st } = hideRig("h.txt", { atDrop: false });
    const ch = r.chan();
    await write(ch, [["h.txt", "old\n"], ["v.txt", "old\n"]]);
    const scope = ch.cellOpen();
    await write(ch, [["h.txt", "new\n"], ["v.txt", "new\n"]]);
    st.closing = true;
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files.map((f) => f.path), ["agent/v.txt"]);
    ch.dispose();
});

test("a file visible at the drop and hidden at the close is no part of the line (red on the stub)", T, async () => {
    const { r, st } = hideRig("h.txt", { atDrop: false });
    const ch = r.chan();
    await write(ch, [["h.txt", "old\n"], ["v.txt", "old\n"]]);
    const scope = ch.cellOpen();
    await write(ch, [["h.txt", "new\n"], ["v.txt", "new\n"]]);
    st.closing = true;
    assert.equal(cellEditsLine(await ch.cellClose(scope)), `[files: edited ${quotedPath("/files/agent/v.txt")} (+1 -1)]`);
    ch.dispose();
});

// The property: a hidden file touched alongside changes nothing the line says.
let baseline, baseFiles;
for (const [size, sizeName] of [[BEFORE_FILE_MAX, "1 MiB"], [8, "small"]]) {
    // "between": its name sorts among the visible ones (m3 < m3-hidden < m4) and the cell touches it between them, so the
    // visible entries' relative order must not move.
    for (const [hid, where, at] of [["a-hidden", "before", 0], ["m3-hidden", "between", 4], ["z-hidden", "after", 8]]) {
        test(`the line is byte-identical with and without a ${sizeName} hidden file touched alongside (it sorts and is touched ${where} the visible ones)`, { timeout: 30000 }, async () => {
            if (baseline === undefined) { const w = await bigCell("a-hidden", 8, { withHidden: false }); const e = await w.close(); baseFiles = e.files; baseline = cellEditsLine(e); w.ch.dispose(); }
            const c = await bigCell(hid, size, { at });
            const edits = await c.close();
            assert.deepEqual(edits.files, baseFiles, "the same entries, stats and counts for the visible files");
            const line = cellEditsLine(edits);
            assert.ok(line.startsWith("[files: edited "), line);
            assert.equal(line, baseline);
            c.ch.dispose();
        });
    }
}

// --- a file's life inside one cell ---

const quotedAt = (p) => quotedPath(`/files/agent/${p}`);

test("a file created and deleted inside one cell has no entry, and the line is empty", T, async () => {
    const r = rig();
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["tmp.txt", "x\n"]]);
    await unlink(ch, "tmp.txt");
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files, []);
    assert.equal(cellEditsLine(edits), "");
    ch.dispose();
});

test("an existing file edited and then deleted in one cell is `deleted`, and the line says so", T, async () => {
    const r = rig();
    await r.put(S, "agent/p.txt", "one\ntwo\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [["p.txt", "one\n2\n"]]);
    await unlink(ch, "p.txt");
    const edits = await ch.cellClose(scope);
    assert.equal(edits.files.length, 1);
    assert.equal(edits.files[0].change, "deleted");
    assert.equal(cellEditsLine(edits), `[files: deleted ${quotedAt("p.txt")}]`);
    ch.dispose();
});

test("an existing file deleted and written again with different bytes is `edited` with counts, and the line carries them", T, async () => {
    const r = rig();
    await r.put(S, "agent/p.txt", "one\ntwo\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await unlink(ch, "p.txt");
    await write(ch, [["p.txt", "one\n2\nthree\n"]]);
    const edits = await ch.cellClose(scope);
    const f = byPath(edits)["agent/p.txt"];
    assert.equal(f.change, "edited");
    assert.deepEqual(f.model, { added: 2, removed: 1 });
    assert.equal(cellEditsLine(edits), `[files: edited ${quotedAt("p.txt")} (+${f.model.added} -${f.model.removed})]`);
    ch.dispose();
});

test("an existing file deleted and written again with identical bytes has no entry, and the line is empty", T, async () => {
    const r = rig();
    await r.put(S, "agent/p.txt", "same\n");
    const ch = r.chan();
    const scope = ch.cellOpen();
    await unlink(ch, "p.txt");
    await write(ch, [["p.txt", "same\n"]]);
    const edits = await ch.cellClose(scope);
    assert.deepEqual(edits.files, []);
    assert.equal(cellEditsLine(edits), "");
    ch.dispose();
});

// --- the close reads files in MASKED path order ---

test("when the budget runs out partway, the file that pays is the later one in MASKED order, though it sorts earlier by real path", { timeout: 30000 }, async () => {
    const VALUE = "sk-live-0123456789abcdef";
    const MASKED = "[REDACTED:K]";
    const r = rig({ forms: [{ find: VALUE, put: MASKED }] });
    const ch = r.chan();
    const sec = `${VALUE}.txt`, plain = "m.txt";   // real order: "m.txt" < "sk-live…"; masked: "[REDACTED:K].txt" < "m.txt"
    assert.ok(plain < sec && `${MASKED}.txt` < plain, "the fixture: the two orders differ");
    const filler = Array.from({ length: 7 }, (_, i) => `f${i}.txt`);
    // Each file is about half a MiB on each side: the store keeps every before copy (about 4.5 MiB), and the close's
    // BEFORE_CELL_MAX across both sides (about 1 MiB a file) runs out at the ninth file it reads, so only the close decides.
    const half = BEFORE_FILE_MAX / 2 - 1024;
    assert.ok(9 * half <= BEFORE_CELL_MAX && 8 * 2 * half <= BEFORE_CELL_MAX && 9 * 2 * half > BEFORE_CELL_MAX, "the fixture: only the close's budget binds, at the ninth file");
    for (const nm of [sec, plain, ...filler]) await write(ch, [[nm, body(half)]]);
    const scope = ch.cellOpen();
    for (const nm of [sec, plain, ...filler]) await write(ch, [[nm, "x".repeat(half - 1) + "\n"]]);
    const edits = await ch.cellClose(scope);
    const m = byPath(edits);
    const stat = (name) => m[`agent/${name}`]?.stat;
    assert.equal(edits.files.filter((f) => f.stat === "budget").length, 1, JSON.stringify(edits.files.map((f) => [f.path, f.stat])));
    assert.equal(stat(plain), "budget", "masked order: the secret-named file is read first, so the later one pays");
    ch.dispose();
});

test("two files whose names mask to one form: entries come in the order the cell first touched them, and the second one touched pays the budget, whatever the real paths sort as", { timeout: 30000 }, async () => {
    const LOW = "sk-live-aaaaaaaaaaaaaaaa", HIGH = "sk-live-zzzzzzzzzzzzzzzz", MASKED = "[REDACTED:K]";
    const r = rig({ forms: [{ find: LOW, put: MASKED }, { find: HIGH, put: MASKED }] });
    const ch = r.chan();
    const low = `${LOW}.txt`, high = `${HIGH}.txt`;
    assert.ok(low < high, "the fixture: the real order is low, high");
    // Fillers sort before the masked form (`A` < `[`), so the pair is read last: the eighth file fits, the ninth pays.
    const filler = Array.from({ length: 7 }, (_, i) => `A${i}.txt`);
    const half = BEFORE_FILE_MAX / 2 - 1024;
    assert.ok(8 * 2 * half <= BEFORE_CELL_MAX && 9 * 2 * half > BEFORE_CELL_MAX, "the fixture: the ninth file read is the one the budget runs out on");
    // The cell touches `high` first, then `low`: the reverse of the real order. Their sizes tell them apart in the line.
    const sizes = { [high]: half, [low]: half - 100 };
    const touched = [...filler, high, low];
    for (const nm of touched) await write(ch, [[nm, body(sizes[nm] ?? half)]]);
    const scope = ch.cellOpen();
    for (const nm of touched) await write(ch, [[nm, "x".repeat((sizes[nm] ?? half) - 1) + "\n"]]);
    const edits = await ch.cellClose(scope);
    const pair = edits.files.filter((f) => f.path.includes(MASKED));
    assert.equal(pair.length, 2, JSON.stringify(edits.files.map((f) => [f.path, f.stat])));
    assert.equal(pair[0].path, pair[1].path, "the fixture: one masked name");
    assert.deepEqual(pair.map((f) => f.after), [sizes[high], sizes[low]], "first touched first: `high` before `low`, against the real order");
    assert.deepEqual(pair.map((f) => f.stat), [undefined, "budget"], "the second one touched pays");
    assert.equal(edits.files.filter((f) => f.stat === "budget").length, 1);
    ch.dispose();
});

// --- stated limits ---
// Limits the code has today and says so (agent-files.ts `dropFile`); a row here is green while the limit holds, and goes red
// when someone changes it, so the change is noticed and the doc is updated with it.

/**
 * One cell: `h.txt` (BEFORE_FILE_MAX) is written first, then seven visible files and `z-last`, all just under BEFORE_FILE_MAX,
 * and each is overwritten with small bytes, `h.txt` first. `h.txt` is visible at every drop; with `hideAtClose` the rule hides
 * it from the close on.
 */
async function limitCell({ hideAtClose }) {
    const st = { closing: false };
    const r = rig({ hidden: (_s, p) => st.closing && p.includes("h.txt") });
    const ch = r.chan();
    const vis = Array.from({ length: 7 }, (_, i) => `m${i}`);
    const order = ["h.txt", ...vis, "z-last"];
    const size = (p) => (p === "h.txt" ? BEFORE_FILE_MAX : VIS_SIZE);
    for (const p of order) await write(ch, [[p, body(size(p))]]);
    const scope = ch.cellOpen();
    for (const p of order) await write(ch, [[p, "n\n"]]);
    st.closing = hideAtClose;
    const edits = await ch.cellClose(scope);
    const visibleSum = order.filter((p) => p !== "h.txt").reduce((a, p) => a + size(p) + 2, 0);
    ch.dispose();
    return { edits, visibleSum };
}

test("STATED LIMIT: a file visible as its bytes left it and hidden at the close has no entry, and its kept copy still counts toward the cell's total, so a later visible file reads budget though the visible files alone fit", { timeout: 30000 }, async () => {
    const { edits, visibleSum } = await limitCell({ hideAtClose: true });
    assert.ok(visibleSum <= BEFORE_CELL_MAX, `the fixture: the visible files alone (${visibleSum}) fit within BEFORE_CELL_MAX, so only the hidden file's charge can spend the budget`);
    const files = byPath(edits);
    assert.equal(files["agent/h.txt"], undefined, "the hidden file has no entry");
    assert.equal(files["agent/z-last"]?.stat, "budget", "the visible file dropped after it is refused its copy");
    for (let i = 0; i < 7; i++) assert.equal(files[`agent/m${i}`]?.stat, undefined, `m${i} keeps its diff`);
});

test("STATED LIMIT, control: the same cell with the file never hidden has its entry, and the later visible file reads budget the same", { timeout: 30000 }, async () => {
    const { edits } = await limitCell({ hideAtClose: false });
    const files = byPath(edits);
    assert.ok(files["agent/h.txt"], "the file has an entry");
    assert.equal(files["agent/z-last"]?.stat, "budget");
});
