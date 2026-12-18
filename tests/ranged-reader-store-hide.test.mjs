// ranged-reader-store-hide.test.mjs — the store's hide check (agent-files.ts) held up through the reader's channel and
// ml.fs: with the reader's own check off, every op that changes agent/ is refused by the store alone, with the reader's
// own text; with both on, the two agree; the one limit (a copy from attached/) is pinned; and a reader is given a store
// only with the hide rule's snapshot, while a reader with none reaches no store commit.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { FS_WRITE_OPS } from "../src/ml/ml-fs.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 10000 };
const S = "s1";
const enc = new TextEncoder();
const PASS = { hidden: () => false };
const hideAt = (sources) => sources.map((source, i) => ({ id: `h${i}`, effect: "hide", source, layer: "session" }));
/** A predicate over volume paths ("agent/d/x.txt") from hide entries, as production builds it. */
const over = (entries) => (p) => resolveHidden(`/files/${p}`, entries).hidden;

// The four kinds of hide, each with a hidden file name and folder name inside a folder `d` ("" for agent/ itself). The
// literal and folder kinds hide only under "", "lv/" and "to/", so a folder moved from "ld/" to "to/" meets a hidden
// node only where it LANDS; the by-name kinds (pattern, default) hide at every depth, so they skip that case.
const DIRS = ["", "lv/", "to/"];
const KINDS = {
    literal: { file: (d) => `${d}secret.txt`, dir: (d) => `${d}secretdir`, pred: over(hideAt(DIRS.flatMap((d) => [`/files/agent/${d}secret.txt`, `/files/agent/${d}secretdir`]))) },
    folder: { file: (d) => `${d}vault/a.txt`, dir: (d) => `${d}vault`, pred: over(hideAt(DIRS.map((d) => `/files/agent/${d}vault`))) },
    pattern: { file: (d) => `${d}k.pem`, dir: (d) => `${d}x.pem`, pred: over(hideAt(["/files/agent/*.pem", "/files/agent/*/*.pem", "/files/agent/*/*/*.pem"])) },
    default: { file: (d) => `${d}.env`, dir: (d) => `${d}.env.d`, pred: over([]) },
};
const parentsOf = (p) => { const segs = p.split("/"); return segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join("/")); };

/**
 * A reader over a real store on fake-indexeddb, seeded under pass-all, with `readerOn` its own check (the predicate) or off.
 * The store's snapshot is always `pred`, so the store alone holds when the reader's check is off.
 */
async function setup({ dirs = [], files = {} }, pred, { readerOn = false, snapshot } = {}) {
    const store = new AgentFiles({ idb: new IDBFactory(), dbName: "t", now: () => 1000 });
    const all = new Set();
    for (const p of [...dirs, ...Object.keys(files)]) for (const d of parentsOf(p)) all.add(d);
    for (const d of dirs) all.add(d);
    const mk = [...all].sort((a, b) => a.split("/").length - b.split("/").length).map((path) => ({ op: "mkdir", path }));
    const ops = [...mk, ...Object.entries(files).map(([path, text]) => ({ op: "put", path, data: new Blob([text]) }))];
    if (ops.length) await store.commit(S, ops, PASS);
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => [] };
    const reader = new RangedReader({ source, agent: store, now: () => 123, hidden: readerOn ? (s, p) => pred(p) : () => false, hiddenAt: snapshot ?? (async () => pred) });
    const ch = reader.openChannel("files");
    ch.setSession(S);
    return { store, ch };
}
/** Every node of the session with each file's bytes: what a refused commit must leave as it was. */
async function dump(store) {
    const out = [];
    for (const n of (await store.all(S)).sort((a, b) => a.path.localeCompare(b.path))) out.push([n.path, n.kind, n.kind === "file" ? await (await store.blob(n.blob)).text() : null]);
    return out;
}
/** Queue a file write in the transaction. */
async function write(ch, t, path, text, flags = "w") {
    const { wfd } = await ch.openWrite(path, flags, t);
    await ch.write(wfd, 0, enc.encode(text));
    await ch.closeWrite(wfd);
}
/** Run `queue` in one transaction and commit it; resolves to null, or the error (the transaction is aborted). */
async function attempt(ch, queue) {
    const t = await ch.begin();
    try { await queue(ch, t); await ch.commitTx(t); return null; } catch (e) { await ch.abortTx(t).catch(() => {}); return e; }
}
const isHiddenText = (p) => `EACCES: '${p}' is hidden`;
const holdsText = (p) => `EACCES: '${p}' holds a hidden file`;

/** The rows of one kind: what each op queues, the path its refusal names as written, and the text it carries. */
function rowsOf(K) {
    const F = K.file(""), D = K.dir(""), under = K.file("to/").slice("to/".length);
    const rows = [
        { name: "openWrite + write + closeWrite: a new hidden path", seed: { dirs: parentsOf(F) }, queue: (ch, t) => write(ch, t, `agent/${F}`, "new"), text: isHiddenText(`agent/${F}`) },
        { name: "openWrite over a hidden file", seed: { files: { [F]: "SECRET" } }, queue: (ch, t) => write(ch, t, `agent/${F}`, "new"), text: isHiddenText(`agent/${F}`) },
        { name: "mkdir of a hidden folder", seed: { dirs: parentsOf(D) }, queue: (ch, t) => ch.mkdir(`agent/${D}`, t), text: isHiddenText(`agent/${D}`) },
        { name: "rmdir of a hidden folder", seed: { dirs: [D] }, queue: (ch, t) => ch.rmdir(`agent/${D}`, t), text: isHiddenText(`agent/${D}`) },
        { name: "unlink of a hidden file", seed: { files: { [F]: "SECRET" } }, queue: (ch, t) => ch.unlink(`agent/${F}`, t), text: isHiddenText(`agent/${F}`) },
        { name: "rename of a file, leaving a hidden path", seed: { files: { [F]: "SECRET" } }, queue: (ch, t) => ch.rename(`agent/${F}`, "agent/out.txt", t), text: isHiddenText(`agent/${F}`) },
        { name: "rename of a file, landing on a hidden path", seed: { dirs: parentsOf(F), files: { "ok.txt": "ok" } }, queue: (ch, t) => ch.rename("agent/ok.txt", `agent/${F}`, t), text: isHiddenText(`agent/${F}`) },
        { name: "rename of a folder, a node under it hidden where it leaves", seed: { files: { [K.file("lv/")]: "SECRET", "lv/plain.txt": "p" } }, queue: (ch, t) => ch.rename("agent/lv", "agent/out", t), text: holdsText("agent/lv") },
        { name: "copyFile onto a hidden destination", seed: { dirs: parentsOf(F), files: { "ok.txt": "ok" } }, queue: (ch, t) => ch.copyFile("agent/ok.txt", `agent/${F}`, "w", t), text: isHiddenText(`agent/${F}`) },
        { name: "copyFile from a hidden agent/ source", seed: { files: { [F]: "SECRET" } }, queue: (ch, t) => ch.copyFile(`agent/${F}`, "agent/plain.txt", "w", t), text: isHiddenText(`agent/${F}`) },
    ];
    if (!K.pred(`agent/ld/${under}`)) rows.push({ name: "rename of a folder, a node under it hidden only where it lands", seed: { files: { [`ld/${under}`]: "x" } }, queue: (ch, t) => ch.rename("agent/ld", "agent/to", t), text: holdsText("agent/ld") });
    else assert.ok(["pattern", "default"].includes(K.name), `${K.name}: a by-name kind hides the node where it leaves too, so there is no lands-only case`);
    return rows;
}
/** Rows no kind hides: they must land with the reader on and off alike. */
const VISIBLE = [
    { name: "write a new file", seed: {}, queue: (ch, t) => write(ch, t, "agent/ok.txt", "new") },
    { name: "mkdir", seed: {}, queue: (ch, t) => ch.mkdir("agent/okdir", t) },
    { name: "rmdir", seed: { dirs: ["emptydir"] }, queue: (ch, t) => ch.rmdir("agent/emptydir", t) },
    { name: "unlink", seed: { files: { "u.txt": "u" } }, queue: (ch, t) => ch.unlink("agent/u.txt", t) },
    { name: "rename of a file", seed: { files: { "a.txt": "a" } }, queue: (ch, t) => ch.rename("agent/a.txt", "agent/b.txt", t) },
    { name: "rename of a folder", seed: { files: { "vd/x.txt": "x" } }, queue: (ch, t) => ch.rename("agent/vd", "agent/vd2", t) },
    { name: "copyFile", seed: { files: { "c0.txt": "c" } }, queue: (ch, t) => ch.copyFile("agent/c0.txt", "agent/c1.txt", "w", t) },
];
for (const [name, K] of Object.entries(KINDS)) K.name = name;

// --- the store alone, through the channel: the reader's check off, every op x every kind of hide ---

for (const [kind, K] of Object.entries(KINDS)) {
    test(`store alone, ${kind}: commitTx is refused EACCES (syscall commit) in the reader's own text, and the store is unchanged`, T, async (t) => {
        for (const p of [K.file(""), K.dir(""), K.file("lv/"), K.file("to/")]) assert.ok(K.pred(`agent/${p}`), `${kind} hides ${p}`);
        assert.equal(K.pred("agent/ok.txt"), false);
        for (const row of rowsOf(K)) {
            await t.test(row.name, async () => {
                const { store, ch } = await setup(row.seed, K.pred);
                const before = await dump(store);
                const e = await attempt(ch, row.queue);
                assert.ok(e, "the commit resolved: the store did not refuse");
                assert.equal(e.code, "EACCES", `${e.code}: ${e.message}`);
                assert.equal(e.syscall, "commit");
                assert.equal(e.message, row.text);
                assert.deepEqual(await dump(store), before, "a refused commit lands nothing");
                // The same ops land when nothing is hidden, so the refusal above is the store's hide check and no other rule.
                const ok = await setup(row.seed, () => false);
                assert.equal(await attempt(ok.ch, row.queue), null);
                assert.notDeepEqual(await dump(ok.store), before);
            });
        }
    });
}

// --- agreement: the reader's check and the store's, both on, answer alike ---

test("both checks on: for every kind x op the reader refuses where the store alone refuses, and lands where it lands, with the same result", T, async () => {
    const mismatches = [];
    let refusedBoth = 0, landedBoth = 0;
    for (const [kind, K] of Object.entries(KINDS)) {
        for (const row of [...rowsOf(K), ...VISIBLE]) {
            const tag = `${kind}: ${row.name}`;
            const alone = await setup(row.seed, K.pred), on = await setup(row.seed, K.pred, { readerOn: true });
            const a = await attempt(alone.ch, row.queue), b = await attempt(on.ch, row.queue);
            const hiddenRow = "text" in row;
            if (hiddenRow) {
                if (a?.code !== "EACCES") mismatches.push(`${tag}: the store alone did not refuse (${a?.code})`);
                if (b?.code !== "EACCES") mismatches.push(`${tag}: the reader did not refuse (${b?.code})`);
                if (a && b) refusedBoth++;
            } else {
                if (a || b) mismatches.push(`${tag}: a visible op was refused (${a?.message} / ${b?.message})`);
                else landedBoth++;
            }
            if (!!a !== !!b) mismatches.push(`${tag}: store alone ${a?.code ?? "lands"}, reader on ${b?.code ?? "lands"}`);
            if (JSON.stringify(await dump(alone.store)) !== JSON.stringify(await dump(on.store))) mismatches.push(`${tag}: the two ends differ`);
        }
    }
    assert.deepEqual(mismatches, []);
    assert.ok(refusedBoth >= 38 && landedBoth === 4 * VISIBLE.length, `${refusedBoth} refused, ${landedBoth} landed`);
});

// --- mid-commit flip: visible at the call and at the recheck, hidden in the snapshot the store gets ---

for (const [kind, K] of Object.entries(KINDS)) {
    test(`mid-commit flip, ${kind}: a file write refused by the store alone names the path as written, in the reader's own text`, T, async () => {
        const F = K.file(""), row = rowsOf(K)[0];
        const flip = { on: false };
        const rule = (p) => flip.on && K.pred(p);
        const { store, ch } = await setup(row.seed, rule, { snapshot: async () => { flip.on = true; return rule; } });
        // The reader's own refusal of the same path, from a reader whose rule says hidden from the start.
        const own = await attempt((await setup(row.seed, K.pred, { readerOn: true })).ch, row.queue);
        assert.equal(own.message, isHiddenText(`agent/${F}`));
        const before = await dump(store);
        const e = await attempt(ch, row.queue);
        assert.equal(flip.on, true, "the snapshot was taken after the call and the recheck");
        assert.equal(e?.code, "EACCES");
        assert.equal(e.syscall, "commit");
        assert.equal(e.message, own.message);
        assert.deepEqual(await dump(store), before);
    });
}

test("mid-commit flip: a folder rename whose file turns hidden after the recheck names the source, 'holds a hidden file', and nothing moves", T, async () => {
    const seed = { files: { "proj/key.txt": "SECRET", "proj/open.md": "o", "other.txt": "x" } };
    const queue = async (ch, t) => { await ch.rename("agent/other.txt", "agent/other2.txt", t); await ch.rename("agent/proj", "agent/p2", t); };
    const pred = over(hideAt(["/files/agent/proj/key.txt"]));
    const own = await attempt((await setup(seed, pred, { readerOn: true })).ch, queue);
    assert.equal(own.message, holdsText("agent/proj"));
    const flip = { on: false };
    const rule = (p) => flip.on && pred(p);
    const { store, ch } = await setup(seed, rule, { snapshot: async () => { flip.on = true; return rule; } });
    const before = await dump(store);
    const e = await attempt(ch, queue);
    assert.equal(flip.on, true);
    assert.equal(e?.code, "EACCES");
    assert.equal(e.syscall, "commit");
    assert.equal(e.message, own.message);
    assert.deepEqual(await dump(store), before, "the other rename of the transaction does not land either");
});

// --- a snapshot that cannot be had: the reader's check passed, the store hides every node ---

const NONE = () => false;
const UNREADABLE = [
    { name: "a new file", seed: { dirs: ["d"] }, queue: (ch, t) => write(ch, t, "agent/d/new.txt", "new"), path: "agent/d/new.txt" },
    { name: "a write over a stored file", seed: { files: { "a.txt": "old" } }, queue: (ch, t) => write(ch, t, "agent/a.txt", "new"), path: "agent/a.txt" },
    { name: "a mkdir", seed: {}, queue: (ch, t) => ch.mkdir("agent/made", t), path: "agent/made" },
    { name: "an unlink", seed: { files: { "a.txt": "old" } }, queue: (ch, t) => ch.unlink("agent/a.txt", t), path: "agent/a.txt" },
    { name: "a rename", seed: { files: { "a.txt": "old" } }, queue: (ch, t) => ch.rename("agent/a.txt", "agent/b.txt", t), path: "agent/a.txt" },
    { name: "a copy", seed: { files: { "a.txt": "old" } }, queue: (ch, t) => ch.copyFile("agent/a.txt", "agent/b.txt", "w", t), path: "agent/b.txt" },
];
for (const row of UNREADABLE) {
    test(`a snapshot that rejects, ${row.name}: EACCES at commit and nothing lands, though the reader's own check passed`, T, async () => {
        let asked = 0;
        const { store, ch } = await setup(row.seed, NONE, { readerOn: true, snapshot: async () => { asked++; throw new Error("the hiding rules could not be read"); } });
        const before = await dump(store);
        const e = await attempt(ch, row.queue);
        assert.equal(asked, 1, "the commit asked for the snapshot once");
        assert.equal(e?.code, "EACCES");
        assert.equal(e.syscall, "commit");
        assert.match(e.message, /^EACCES: '.+' (is hidden|holds a hidden file)$/);
        assert.deepEqual(await dump(store), before);
    });
}

test("the shipped rule: the list read at the recheck, then a hide change and a worker that cannot answer before the snapshot: EACCES, nothing lands", T, async () => {
    const { makeHideRule } = await import("../src/session/files-hide-rule.ts");
    let answer = [];
    const hide = makeHideRule(async () => answer);
    const store = new AgentFiles({ idb: new IDBFactory(), dbName: "t", now: () => 1000 });
    await store.commit(S, [{ op: "put", path: "a.txt", data: new Blob(["old"]) }], PASS);
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => [] };
    // FILES_HIDE_CHANGED (forget) arrives between the reader's recheck and the store's snapshot, and the worker's re-ask fails.
    const hiddenAt = async (s) => { hide.forget(); answer = null; return hide.at(s); };
    const reader = new RangedReader({ source, agent: store, now: () => 123, hidden: hide.rule, hiddenAt });
    const ch = reader.openChannel("files");
    ch.setSession(S);
    const before = await dump(store);
    const e = await attempt(ch, (c, t) => write(c, t, "agent/a.txt", "new"));
    assert.equal(e?.code, "EACCES");
    assert.equal(e.syscall, "commit");
    assert.equal(e.message, isHiddenText("agent/a.txt"));
    assert.deepEqual(await dump(store), before);
});

// --- the stated limit: a copy from attached/ is the reader's alone ---

test("a copy from attached/ lands with the reader's check off and the snapshot hiding the source: the store never sees attached/ paths", T, async () => {
    const sessions = { s1: [{ handle: "h1", name: "notes.txt", bytes: "attached text" }] };
    const att = "/files/attached/h1/notes.txt";
    const storeHidden = (s, p) => p.startsWith("attached/");
    // Off: the store alone is asked, and it is never asked of attached/.
    const off = fsOver({ writes: true, sessions, storeHidden });
    await off.fs.copyFile(att, "/files/agent/c.txt");
    assert.equal(new TextDecoder().decode(await off.get("s1", "agent/c.txt")), "attached text");
    // On: the reader's own check refuses the same copy at the call, so the limit is the store's, not the file's.
    const on = fsOver({ writes: true, sessions, hidden: storeHidden });
    await assert.rejects(on.fs.copyFile(att, "/files/agent/c.txt"), (e) => e.code === "EACCES");
    assert.equal(await on.get("s1", "agent/c.txt"), null);
});

// --- ml.fs: a recursive remove over a folder holding a hidden file, the store alone holding ---

for (const [kind, K] of Object.entries(KINDS)) {
    test(`ml.fs rm recursive, ${kind}: a folder holding a hidden file is EACCES and nothing is removed, with the reader's check off`, T, async () => {
        const f = K.file("lv/");
        const { fs, store } = fsOver({ writes: true, storeHidden: (s, p) => K.pred(p) });
        await store.commit(S, [...parentsOf(f).map((path) => ({ op: "mkdir", path })), { op: "put", path: f, data: new Blob(["SECRET"]) }, { op: "put", path: "lv/plain.txt", data: new Blob(["p"]) }], PASS);
        const before = await dump(store);
        await assert.rejects(fs.rm("/files/agent/lv", { recursive: true }), (e) => e.code === "EACCES");
        assert.deepEqual(await dump(store), before);
        // A folder with no hidden file is removed by the same call, so the refusal is the hidden file's.
        await store.commit(S, [{ op: "mkdir", path: "free" }, { op: "put", path: "free/x.txt", data: new Blob(["x"]) }], PASS);
        await fs.rm("/files/agent/free", { recursive: true });
        assert.equal(await store.node(S, "free"), null);
    });
}

// --- a store comes with its snapshot; with no store, no op reaches a commit ---

test("a reader given a store and no hiddenAt is refused at construction", () => {
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => [] };
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    for (const extra of [{}, { hiddenAt: undefined }, { hiddenAt: "no" }, { hidden: () => false }]) {
        assert.throws(() => new RangedReader({ source, agent, ...extra }), TypeError, JSON.stringify(Object.keys(extra)));
    }
    assert.doesNotThrow(() => new RangedReader({ source, agent, hiddenAt: async () => () => false }));
    assert.doesNotThrow(() => new RangedReader({ source }), "a reader with no store needs none");
});

test("a reader with no store reaches AgentFiles.commit by no write op, enumerated from FS_WRITE_OPS: every change is EROFS, so no descriptor exists and a transaction holds nothing", T, async () => {
    const real = AgentFiles.prototype.commit;
    let commits = 0;
    AgentFiles.prototype.commit = function (...a) { commits++; return real.apply(this, a); };
    try {
        const source = { attached: async () => [{ handle: "h1", name: "a.txt", key: "k", bytes: 1, sha256: "x", attachedMs: 1 }], blob: async () => new Blob(["a"]), secretForms: async () => [] };
        const ch = new RangedReader({ source, now: () => 1 }).openChannel("files");
        ch.setSession(S);
        const t = await ch.begin();
        // Every op that would change agent/ is EROFS; the descriptor ops have no descriptor to act on (openWrite, the one
        // way to get one, is EROFS); begin, commit and abort act on a transaction that holds nothing.
        const calls = {
            openWrite: [() => ch.openWrite("agent/x.txt", "w", t), "EROFS"],
            rename: [() => ch.rename("agent/a", "agent/b", t), "EROFS"],
            unlink: [() => ch.unlink("agent/a", t), "EROFS"],
            mkdir: [() => ch.mkdir("agent/d", t), "EROFS"],
            rmdir: [() => ch.rmdir("agent/d", t), "EROFS"],
            copyFile: [() => ch.copyFile("attached/h1/a.txt", "agent/b.txt", "w", t), "EROFS"],
            write: [() => ch.write(1, 0, enc.encode("x")), "EBADF"],
            truncate: [() => ch.truncate(1, 0), "EBADF"],
            closeWrite: [() => ch.closeWrite(1), "EBADF"],
            commitTx: [() => ch.commitTx(t), "ok"],
            abortTx: [async () => ch.abortTx(await ch.begin()), "ok"],
            begin: [() => ch.begin(), "ok"],
        };
        assert.deepEqual(Object.keys(calls).sort(), [...FS_WRITE_OPS].sort(), "every write op is enumerated");
        const got = {}, want = {};
        for (const [op, [call, w]] of Object.entries(calls)) {
            try { await call(); got[op] = "ok"; } catch (e) { got[op] = e.code; }
            want[op] = w;
        }
        assert.deepEqual(got, want);
        assert.equal(commits, 0, "no op reached a store's commit");
    } finally { AgentFiles.prototype.commit = real; }
});
