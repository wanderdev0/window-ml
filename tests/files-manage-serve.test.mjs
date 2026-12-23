// THE PERSON'S DELETE AND RENAME (src/session/files-manage-serve.ts over ranged-reader.ts and agent-files.ts): what each
// does to a session's `/files/agent/`, every refusal by its sentence, and the store's two options they use (`noReplace`,
// `removeHidden`) with what every other caller keeps. The store is a real AgentFiles on fake-indexeddb; the hide rule is
// production's own. Red-team properties: tests/redteam-files-manage*.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesManageServer } from "../src/session/files-manage-serve.ts";
import { filesListServer } from "../src/session/files-list-serve.ts";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 10000 };
const hide = (source) => ({ id: source, effect: "hide", source, layer: "session" });

/** A server over a store seeded with `files` (path under agent/ → text; a trailing slash makes an empty folder). */
async function setup(files, { entries = [], forms = [] } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    const dirs = new Set(Object.keys(files).flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
    await agent.commit("s1", [...[...dirs].map((path) => ({ op: "mkdir", path })), ...Object.entries(files).filter(([p]) => !p.endsWith("/")).map(([path, text]) => ({ op: "put", path, data: new Blob([text]) }))], { hidden: () => false });
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => forms };
    const hidden = (s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 123 });
    const commits = [];
    const server = filesManageServer({ open: () => reader.openPersonChannel(), shown: async (_s, p) => p, onCommit: (s) => commits.push(s) });
    return { agent, reader, server, commits, entries };
}
/** Every path the session holds, sorted, a folder with a trailing slash. */
async function tree(agent, dir = "") {
    const out = [];
    for (const n of await agent.children("s1", dir)) { out.push(n.kind === "dir" ? `${n.path}/` : n.path); if (n.kind === "dir") out.push(...await tree(agent, n.path)); }
    return out.sort();
}
const text = async (agent, path) => (await agent.blob((await agent.node("s1", path)).blob)).text();
const refused = (r, fail, message) => assert.deepEqual(r, { fail, message });
const FILES = { "a.txt": "A", "b.txt": "B", "d/x.txt": "X", "d/e/y.txt": "Y", "empty/": "" };

// --- delete ---

test("deleting a file removes it alone, says what went, and is told as a commit", T, async () => {
    const w = await setup(FILES);
    assert.deepEqual(await w.server.remove("s1", "agent/a.txt"), { ok: { files: 1, folders: 0, hidden: 0 }, told: { change: "delete", path: "agent/a.txt", folder: false } });
    assert.deepEqual(await tree(w.agent), ["b.txt", "d/", "d/e/", "d/e/y.txt", "d/x.txt", "empty/"]);
    assert.deepEqual(w.commits, ["s1"]);
});

test("deleting a folder removes everything under it, hidden files counted, and frees their bytes", T, async () => {
    const w = await setup(FILES, { entries: [hide("/files/agent/d/e/y.txt")] });
    assert.deepEqual(await w.server.remove("s1", "agent/d"), { ok: { files: 2, folders: 2, hidden: 1 }, told: { change: "delete", path: "agent/d", folder: true } });
    assert.deepEqual(await tree(w.agent), ["a.txt", "b.txt", "empty/"]);
    assert.equal(await w.agent.usage("s1"), 2);
});

test("a file added while the delete runs: the folder still goes whole, and one added every time leaves all of it", T, async () => {
    const once = await setup(FILES), always = await setup(FILES);
    for (const [w, times] of [[once, 1], [always, Infinity]]) {
        const commit = w.agent.commit.bind(w.agent);
        let n = 0;
        w.agent.commit = async (s, ops, o) => {
            if (o.removeHidden && n < times) await commit(s, [{ op: "put", path: `d/late${n++}.txt`, data: new Blob(["L"]) }], { hidden: () => false });
            return commit(s, ops, o);
        };
    }
    assert.equal((await once.server.remove("s1", "agent/d")).ok?.files, 3);
    assert.deepEqual(await tree(once.agent), ["a.txt", "b.txt", "empty/"]);
    refused(await always.server.remove("s1", "agent/d"), "conflict", S.changed);
    assert.deepEqual(await tree(always.agent), ["a.txt", "b.txt", "d/", "d/e/", "d/e/y.txt", "d/late0.txt", "d/late1.txt", "d/x.txt", "empty/"]);
    assert.deepEqual(always.commits, []);
});

test("a hidden file an open cell had written leaves no copy of its bytes behind once the person deletes it", T, async () => {
    const w = await setup({ "k.txt": "old" });
    const ch = w.reader.openChannel("files");
    ch.setSession("s1");
    ch.cellOpen();
    // The cell renames the file away and back, so its scope holds the path's row with the stored bytes as the before side.
    for (const [a, b] of [["agent/k.txt", "agent/m.txt"], ["agent/m.txt", "agent/k.txt"]]) { const t = await ch.begin(); await ch.rename(a, b, t); await ch.commitTx(t); }
    const { blob } = await w.agent.node("s1", "k.txt");
    w.entries.push(hide("/files/agent/k.txt"));
    assert.equal((await w.server.remove("s1", "agent/k.txt")).ok?.hidden, 1);
    await assert.rejects(async () => { const b = await w.agent.blob(blob); if (!b) throw new Error("gone"); });
    ch.dispose();
});

test("a change whose shown names cannot be had still answers done, and carries no name to tell", T, async () => {
    const w = await setup(FILES);
    const server = filesManageServer({ open: () => w.reader.openPersonChannel(), shown: async () => { throw new Error("no store"); } });
    assert.deepEqual(await server.rename("s1", "agent/a.txt", "agent/c.txt"), { ok: {} });
    assert.deepEqual(await server.remove("s1", "agent/c.txt"), { ok: { files: 1, folders: 0, hidden: 0 } });
    assert.equal((await tree(w.agent)).includes("c.txt"), false);
});

// --- rename and move ---

test("a rename and a move keep the bytes, a folder takes everything under it", T, async () => {
    const w = await setup(FILES);
    assert.deepEqual(await w.server.rename("s1", "agent/a.txt", "agent/d/a2.txt"), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: "agent/d/a2.txt" } });
    assert.ok("ok" in await w.server.rename("s1", "agent/d", "agent/empty/d"));
    assert.deepEqual(await tree(w.agent), ["b.txt", "empty/", "empty/d/", "empty/d/a2.txt", "empty/d/e/", "empty/d/e/y.txt", "empty/d/x.txt"]);
    assert.equal(await text(w.agent, "empty/d/a2.txt"), "A");
});

for (const [what, to] of [["a file", "agent/b.txt"], ["an empty folder", "agent/empty"], ["a folder with files", "agent/d"], ["itself", "agent/a.txt"]]) {
    test(`a rename onto ${what} is refused and changes nothing`, T, async () => {
        const w = await setup(FILES);
        const before = await tree(w.agent);
        refused(await w.server.rename("s1", "agent/a.txt", to), "conflict", S.taken);
        refused(await w.server.rename("s1", "agent/d/e", to === "agent/a.txt" ? "agent/d/e" : to), "conflict", S.taken);
        assert.deepEqual(await tree(w.agent), before);
        assert.equal(await text(w.agent, "b.txt"), "B");
        assert.deepEqual(w.commits, []);
    });
}

for (const [what, op] of [["a file", { op: "put", path: "new", data: new Blob(["LATE"]) }], ["a folder", { op: "mkdir", path: "new" }]]) {
    test(`${what} made at the new path between the check and the commit refuses the rename, and stays`, T, async () => {
        const w = await setup(FILES);
        const commit = w.agent.commit.bind(w.agent);
        w.agent.commit = async (s, ops, o) => { await commit(s, [op], { hidden: () => false }); return commit(s, ops, o); };
        refused(await w.server.rename("s1", "agent/a.txt", "agent/new"), "conflict", S.taken);
        assert.equal(await text(w.agent, "a.txt"), "A");
        assert.equal((await w.agent.node("s1", "new")).kind, op.op === "put" ? "file" : "dir");
    });
}

test("a rename onto a file holding a value the source shows as a fake is refused too: it is never turned into a write", T, async () => {
    // Without `noReplace` the reader turns this rename into a put of restored bytes, which would replace the file.
    const forms = [{ find: "hunter2hunter2", put: "[secret:K]", fake: "fakevalue00001" }];
    const w = await setup({ "real.txt": "k=hunter2hunter2", "copy.txt": "k=fakevalue00001" }, { forms });
    refused(await w.server.rename("s1", "agent/copy.txt", "agent/real.txt"), "conflict", S.taken);
    assert.equal(await text(w.agent, "real.txt"), "k=hunter2hunter2");
    assert.deepEqual(await tree(w.agent), ["copy.txt", "real.txt"]);
});

test("the panel's move of a file and a folder whose shown names are masked keeps their stored names", T, async () => {
    const dom = new JSDOM("<body></body>");
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node });
    const { moveRows } = await import("../src/chat/files-actions.tsx");
    const forms = [{ find: "hunter2hunter2", put: "[REDACTED:K]" }];
    const w = await setup({ "hunter2hunter2.txt": "A", "dir hunter2hunter2/x.txt": "X", "d/hunter2hunter2.md": "M", "to/": "" }, { forms });
    const lister = filesListServer({ open: () => w.reader.openPersonChannel(), attachedCount: async () => 0 });
    const rowsOf = async (dir) => (await lister.list("s1", dir, { detail: true })).ok.entries.filter((e) => e.realName).map((entry) => ({ path: `${dir}/${entry.name}`, entry, detail: true }));
    const rows = [...await rowsOf("agent"), ...await rowsOf("agent/d")];
    assert.deepEqual(rows.map((r) => r.path).sort(), ["agent/[REDACTED:K].txt", "agent/d/[REDACTED:K].md", "agent/dir [REDACTED:K]"]);
    const send = async (from, to) => { const r = await w.server.rename("s1", from, to); return "ok" in r ? { ok: true } : { ok: false, message: r.message }; };
    assert.deepEqual(await moveRows(rows, "agent/to", "agent/to", send), []);
    assert.deepEqual(await tree(w.agent), ["d/", "to/", "to/dir hunter2hunter2/", "to/dir hunter2hunter2/x.txt", "to/hunter2hunter2.md", "to/hunter2hunter2.txt"]);
    // The masked name is no target: the runtime keeps it for itself.
    refused(await w.server.rename("s1", "agent/to/[REDACTED:K].txt", "agent/[REDACTED:K].txt"), "invalid", S.reserved);
});

// --- refusals, by their sentence ---

test("each refusal is its fixed sentence, and changes nothing", T, async () => {
    const w = await setup(FILES, { entries: [hide("/files/agent/d/x.txt"), hide("/files/agent/secret")], forms: [{ find: "hunter2hunter2", put: "[secret:K]", fake: "fakevalue00001" }] });
    const before = await tree(w.agent);
    const rows = [
        [w.server.remove("s1", "agent/none"), "not-found", S.missing],
        [w.server.remove("s1", "agent/a.txt/under"), "not-found", S.missing],
        [w.server.rename("s1", "agent/none", "agent/c"), "not-found", S.missing],
        [w.server.rename("s1", "agent/a.txt", "agent/nodir/c"), "not-found", S.noFolder],
        [w.server.rename("s1", "agent/a.txt", "agent/b.txt/c"), "not-found", S.noFolder],
        [w.server.rename("s1", "agent/d", "agent/d/e/in"), "forbidden", S.hidden],
        [w.server.rename("s1", "agent/empty", "agent/empty/in"), "invalid", S.inside],
        [w.server.rename("s1", "agent/d/x.txt", "agent/x"), "forbidden", S.hidden],
        [w.server.rename("s1", "agent/d", "agent/d2"), "forbidden", S.hidden],
        [w.server.rename("s1", "agent/a.txt", "agent/secret"), "forbidden", S.hidden],
        [w.server.rename("s1", "agent/a.txt", "agent/x[secret:K]"), "invalid", S.reserved],
    ];
    for (const p of ["", "agent", "agent/", "/files/agent/a.txt", "agent/../agent/a.txt", "attached/h/a.txt", "a.txt", "agent/~/a", null, 7]) {
        rows.push([w.server.remove("s1", p), "invalid", S.path], [w.server.rename("s1", p, "agent/c"), "invalid", S.path], [w.server.rename("s1", "agent/a.txt", p), "invalid", S.path]);
    }
    for (const s of ["", null, undefined, {}]) rows.push([w.server.remove(s, "agent/a.txt"), "unavailable", S.unavailable]);
    for (const [r, fail, message] of rows) refused(await r, fail, message);
    refused(await w.server.remove("s2", "agent/a.txt"), "not-found", S.missing);
    assert.deepEqual(await tree(w.agent), before);
    assert.deepEqual(w.commits, []);
});

test("a shown name two stored files share is refused by its own sentence, and neither file changes", T, async () => {
    const forms = ["hunter2hunter2", "swordfish123456"].map((find, i) => ({ find, put: "[secret:K]", fake: `fakevalue0000${i}` }));
    const w = await setup({ "k-hunter2hunter2.txt": "1", "k-swordfish123456.txt": "2" }, { forms });
    refused(await w.server.remove("s1", "agent/k-[secret:K].txt"), "conflict", S.shared);
    refused(await w.server.rename("s1", "agent/k-[secret:K].txt", "agent/c.txt"), "conflict", S.shared);
    assert.deepEqual(await tree(w.agent), ["k-hunter2hunter2.txt", "k-swordfish123456.txt"]);
    assert.deepEqual(w.commits, []);
});

// --- the channel a change runs on ---

for (const [how, fails] of [["lands", false], ["is refused", true]]) {
    test(`a delete and a rename each dispose their channel once when the change ${how}`, T, async () => {
        let disposed = 0;
        const answer = async (v) => { if (fails) throw Object.assign(new Error("no"), { code: "ENOENT" }); return v; };
        const open = () => ({
            setSession() {}, dispose() { disposed++; },
            removeTree: () => answer({ files: 1, folders: 0, hidden: 0, kind: "file" }),
            stat: () => answer({}), begin: async () => 1, rename: async () => {}, commitTx: async () => {},
        });
        const server = filesManageServer({ open, shown: async (_s, p) => p });
        assert.equal("ok" in await server.remove("s1", "agent/a.txt"), !fails);
        assert.equal(disposed, 1, "after the delete");
        assert.equal("ok" in await server.rename("s1", "agent/a.txt", "agent/b.txt"), !fails);
        assert.equal(disposed, 2, "after the rename");
    });
}

// --- what is gone by the time a rename lands ---

/** Make the store run `ops` once, between the rename's check of its source and its commit. */
function meanwhile(agent, ops) {
    const commit = agent.commit.bind(agent);
    let done = false;
    agent.commit = async (s, mine, o) => {
        if (!done) { done = true; await commit(s, ops, { hidden: () => false }); }
        return commit(s, mine, o);
    };
}

for (const [what, from, to, ops] of [
    ["a file", "agent/a.txt", "agent/c.txt", [{ op: "unlink", path: "a.txt" }]],
    ["a folder", "agent/empty", "agent/c", [{ op: "rmdir", path: "empty" }]],
]) {
    test(`${what} gone between the check and the commit of its rename is a missing file, not a missing folder`, T, async () => {
        const w = await setup(FILES);
        meanwhile(w.agent, ops);
        refused(await w.server.rename("s1", from, to), "not-found", S.missing);
        assert.deepEqual(w.commits, []);
    });
}

test("a destination folder gone between the check and the commit is a missing folder, and the source stays", T, async () => {
    const w = await setup(FILES);
    meanwhile(w.agent, [{ op: "rmdir", path: "empty" }]);
    refused(await w.server.rename("s1", "agent/a.txt", "agent/empty/a.txt"), "not-found", S.noFolder);
    assert.equal(await text(w.agent, "a.txt"), "A");
    assert.deepEqual(w.commits, []);
});

// --- what every other caller keeps ---

test("the person's channel deletes only under agent/: any other path is EROFS, and nothing changes", T, async () => {
    const w = await setup(FILES);
    const ch = w.reader.openPersonChannel();
    ch.setSession("s1");
    // "attach/a.txt" is as long before its name as "agent/a.txt": cut as an agent path, it would name a file of the store.
    for (const p of ["attached/h/a.txt", "attached", "agent", "a.txt", "attach/a.txt", ""]) await assert.rejects(ch.removeTree(p), { code: "EROFS" }, p);
    ch.dispose();
    assert.deepEqual(await tree(w.agent), ["a.txt", "b.txt", "d/", "d/e/", "d/e/y.txt", "d/x.txt", "empty/"]);
});

test("a rename through an ordinary channel still replaces a file and an empty folder", T, async () => {
    const w = await setup(FILES);
    const ch = w.reader.openChannel("files");
    ch.setSession("s1");
    const t = await ch.begin();
    await ch.rename("agent/a.txt", "agent/b.txt", t);
    await ch.rename("agent/d", "agent/empty", t);
    await ch.commitTx(t);
    assert.deepEqual(await tree(w.agent), ["b.txt", "empty/", "empty/e/", "empty/e/y.txt", "empty/x.txt"]);
    assert.equal(await text(w.agent, "b.txt"), "A");
});

test("only the person's channel can take a hidden file: an ordinary one has no removeTree, and its unlink is refused", T, async () => {
    const w = await setup(FILES, { entries: [hide("/files/agent/a.txt")] });
    const ch = w.reader.openChannel("files");
    ch.setSession("s1");
    assert.equal(ch.removeTree, undefined);
    const t = await ch.begin();
    await assert.rejects(ch.unlink("agent/a.txt", t), { code: "EACCES" });
    // The option covers removals only: the same commit's other ops are still asked of the rule.
    const opts = { hidden: (p) => p === "a.txt", removeHidden: true };
    await assert.rejects(w.agent.commit("s1", [{ op: "rename", from: "a.txt", to: "z" }], opts), { code: "EACCES" });
    await assert.rejects(w.agent.commit("s1", [{ op: "put", path: "a.txt", data: new Blob([""]) }], opts), { code: "EACCES" });
    assert.equal(await text(w.agent, "a.txt"), "A");
});
