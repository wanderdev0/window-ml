// RANGED READER, A RENAME MOVES A SUBTREE (src/session/ranged-reader.ts over src/session/agent-files.ts): the store moves
// a folder with everything under it, and the hide rule is by path, so a rename is refused when the source or anything
// under it is hidden, or when it would land a file on a hidden path, at queue time and again at commit (FILE_ATTACHMENTS.md,
// beside the hide rule). The rule here is production's own (`resolveHidden` over `/files/<path>`, files-hide-rule.ts);
// the store is a real AgentFiles on fake-indexeddb. Python's end of the same rows: files-mount-real.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 5000 };
const dec = (u) => new TextDecoder().decode(u);

/** A reader whose hide rule is `resolveHidden` over `entries` (mutable), and a store seeded with `files` (path → text). */
async function setup(files, entries = []) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    const dirs = new Set(Object.keys(files).flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
    await agent.commit("s1", [...[...dirs].map((path) => ({ op: "mkdir", path })), ...Object.entries(files).map(([path, text]) => ({ op: "put", path, data: new Blob([text]) }))], { hidden: () => false });
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => [] };
    const hidden = (s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 123 });
    const ch = reader.openChannel("files");
    ch.setSession("s1");
    return { agent, ch, entries };
}
const hide = (source, id = source) => ({ id, effect: "hide", source, layer: "session" });
/** A stored file's text, read from the store itself (around the hide rule), or undefined. */
async function stored(agent, path) {
    const n = await agent.node("s1", path);
    return n?.kind === "file" ? dec(new Uint8Array(await (await agent.blob(n.blob)).arrayBuffer())) : undefined;
}
async function refused(p, code) {
    let err;
    try { await p; } catch (e) { err = e; }
    assert.ok(err, `expected ${code}, the call resolved`);
    assert.equal(err.code, code, `got ${err.code}: ${err.message}`);
    return err;
}
/** Queue one rename in its own transaction and commit it. */
async function rename(ch, from, to) {
    const t = await ch.begin();
    try { await ch.rename(from, to, t); await ch.commitTx(t); } catch (e) { await ch.abortTx(t).catch(() => {}); throw e; }
}

// --- a hidden file under the folder refuses the rename, whichever entry hides it ---

for (const [kind, entry] of [
    ["a literal file entry (the browser's Hide on a file)", "/files/agent/proj/key.txt"],
    ["a folder entry under the source", "/files/agent/proj/keys"],
    ["a pattern entry", "/files/agent/proj/*.txt"],
    ["a pattern entry on a deeper level", "/files/agent/proj/*/key.txt"],
]) {
    test(`e3's escape: a folder holding a file hidden by ${kind} is not renamed (EACCES), and the file stays where its entry matches`, T, async () => {
        const at = entry.includes("keys") || entry.includes("/*/") ? "proj/keys/key.txt" : "proj/key.txt";
        const { agent, ch } = await setup({ [at]: "SECRET", "proj/open.md": "visible" }, [hide(entry)]);
        await refused(ch.open(`agent/${at}`), "EACCES");
        const e = await refused(rename(ch, "agent/proj", "agent/p2"), "EACCES");
        assert.match(e.message, /'agent\/proj' holds a hidden file/);
        assert.equal(await stored(agent, at), "SECRET");
        assert.equal(await agent.node("s1", "p2"), null);
        await refused(ch.open(`agent/${at}`), "EACCES");
    });
}

test("a hidden file three folders down refuses a rename of the top folder", T, async () => {
    const { agent, ch } = await setup({ "x/y/z/key.txt": "SECRET", "x/top.md": "t" }, [hide("/files/agent/x/y/z/key.txt")]);
    await refused(rename(ch, "agent/x", "agent/w"), "EACCES");
    assert.equal(await stored(agent, "x/y/z/key.txt"), "SECRET");
});

test("a file a built-in default holds (.env) refuses a rename of its folder, as rm and rmdir of the tree refuse at it", T, async () => {
    const { agent, ch } = await setup({ "app/.env": "TOKEN=1", "app/main.py": "print()" });
    await refused(ch.open("agent/app/.env"), "EACCES");
    await refused(rename(ch, "agent/app", "agent/app2"), "EACCES");
    assert.equal(await stored(agent, "app/.env"), "TOKEN=1");
});

test("the refusal comes at ch.rename itself, before any commit, leaving and landing alike, and the transaction holds nothing", T, async () => {
    const { agent, ch } = await setup({ "proj/key.txt": "SECRET", "src/key.txt": "mine" }, [hide("/files/agent/proj/key.txt"), hide("/files/agent/dst/key.txt")]);
    const t = await ch.begin();
    const e = await refused(ch.rename("agent/proj", "agent/p2", t), "EACCES");
    assert.match(e.message, /'agent\/proj' holds a hidden file/);
    await refused(ch.rename("agent/src", "agent/dst", t), "EACCES");
    await ch.commitTx(t);
    assert.equal(await stored(agent, "proj/key.txt"), "SECRET");
    assert.equal(await stored(agent, "src/key.txt"), "mine");
    assert.equal(await agent.node("s1", "p2"), null);
    assert.equal(await agent.node("s1", "dst"), null);
});

// --- the reverse: a rename that lands a visible file on a hidden path ---

test("a folder whose file would land on a hidden path is not renamed (EACCES)", T, async () => {
    const { agent, ch } = await setup({ "src/key.txt": "mine" }, [hide("/files/agent/dst/key.txt")]);
    await refused(rename(ch, "agent/src", "agent/dst"), "EACCES");
    assert.equal(await stored(agent, "src/key.txt"), "mine");
    assert.equal(await agent.node("s1", "dst"), null);
});

test("already held: a file renamed onto a hidden path, and a hidden file renamed, are EACCES", T, async () => {
    const { ch } = await setup({ "a.txt": "a", "key.txt": "k" }, [hide("/files/agent/held.txt"), hide("/files/agent/key.txt")]);
    await refused(rename(ch, "agent/a.txt", "agent/held.txt"), "EACCES");
    await refused(rename(ch, "agent/key.txt", "agent/free.txt"), "EACCES");
});

test("already held: a hidden folder itself is not renamed", T, async () => {
    const { ch } = await setup({ "keys/k": "1" }, [hide("/files/agent/keys")]);
    await refused(rename(ch, "agent/keys", "agent/k2"), "EACCES");
});

// --- the commit asks again: hidden between the queue and the commit ---

test("a file under the folder hidden after the rename was queued refuses the commit, and nothing of the transaction lands", T, async () => {
    const { agent, ch, entries } = await setup({ "proj/key.txt": "SECRET", "other.txt": "o" });
    const t = await ch.begin();
    await ch.rename("agent/other.txt", "agent/other2.txt", t);
    await ch.rename("agent/proj", "agent/p2", t);
    entries.push(hide("/files/agent/proj/key.txt"));
    const e = await refused(ch.commitTx(t), "EACCES");
    assert.match(e.message, /'agent\/proj' holds a hidden file/);
    await ch.abortTx(t);
    assert.equal(await stored(agent, "proj/key.txt"), "SECRET");
    assert.equal(await stored(agent, "other.txt"), "o");
    assert.equal(await agent.node("s1", "p2"), null);
});

test("a destination path hidden after the rename was queued refuses the commit too", T, async () => {
    const { agent, ch, entries } = await setup({ "src/key.txt": "mine" });
    const t = await ch.begin();
    await ch.rename("agent/src", "agent/dst", t);
    entries.push(hide("/files/agent/dst/*"));
    await refused(ch.commitTx(t), "EACCES");
    await ch.abortTx(t);
    assert.equal(await stored(agent, "src/key.txt"), "mine");
});

// --- what is not refused: nothing hidden under or at the landing place ---

test("a folder with nothing hidden under it renames with all of it, a hidden file elsewhere notwithstanding", T, async () => {
    const { agent, ch } = await setup({ "proj/a/b.txt": "B", "proj/c.txt": "C", "other/key.txt": "K" }, [hide("/files/agent/other/key.txt")]);
    await rename(ch, "agent/proj", "agent/p2");
    assert.equal(await stored(agent, "p2/a/b.txt"), "B");
    assert.equal(await stored(agent, "p2/c.txt"), "C");
    assert.equal(await agent.node("s1", "proj"), null);
});

test("a rename of a folder to its own path asks nothing of what is under it and moves nothing", T, async () => {
    const { agent, ch } = await setup({ "proj/key.txt": "SECRET" }, [hide("/files/agent/proj/key.txt")]);
    await rename(ch, "agent/proj", "agent/proj");
    assert.equal(await stored(agent, "proj/key.txt"), "SECRET");
});

test("a folder holding a stored name with a marker renames: the rename makes no new reserved name (rule 8 governs making one)", T, async () => {
    const { agent, ch } = await setup({ "proj/[REDACTED:K].txt": "r" });
    await rename(ch, "agent/proj", "agent/p2");
    assert.equal(await stored(agent, "p2/[REDACTED:K].txt"), "r");
});

// --- the mount's boundary: already held ---

test("already held: a rename out of agent/, into attached/, or of agent/ itself is EROFS", T, async () => {
    const { ch } = await setup({ "proj/key.txt": "k" });
    await refused(rename(ch, "agent/proj", "attached/h/proj"), "EROFS");
    await refused(rename(ch, "agent/proj", "proj"), "EROFS");
    await refused(rename(ch, "agent", "agent2"), "EROFS");
});
