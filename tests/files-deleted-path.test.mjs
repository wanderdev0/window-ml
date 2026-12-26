// files-deleted-path.test.mjs — a read by PATH of an attached file the person deleted: the reader, `ml.fs` and `ml.table` say it was deleted, and nothing else is called deleted.
// Spec: docs/spec/FILE_MANAGE.md, "The model's answer for a deleted file". Python's words are in files-mount-real.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fsOver } from "./ml-fs-harness.mjs";
import { withDeletedSaid } from "../src/sw/sw-fs-call.ts";
import { createFilesSource } from "../src/python/files-source.ts";
import { fileReadSaid } from "../src/python/table-answer.ts";

const AT = Date.UTC(2026, 11, 25, 14, 3, 59);
const SAID = (path) => `'/files/${path}' was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.`;
const rec = (id, name) => ({ id, name, size: 3, turn: 1, at: AT, by: "person" });
const SECRET = "tok3n-abc", FORMS = [{ name: "K", index: 0, find: SECRET, put: "[REDACTED:K]" }];
const over = (o = {}) => fsOver({ sessions: { s1: [{ handle: "bbbbbbb", name: "b.txt", bytes: "here" }] }, deleted: { s1: [rec("aaaaaaa", "a.txt"), rec("ccccccc", `${SECRET}.txt`)] }, forms: FORMS, agent: true, ...o });
const channel = (w, session = "s1") => { const ch = w.reader.openChannel("files"); ch.setSession(session); return ch; };
const fails = async (p) => { try { await p; } catch (e) { return e; } assert.fail("it answered"); };

// --- the reader ---

test("stat, open, opendir and a copy of a deleted file's path or folder are ENOENT with the sentence", async () => {
    const ch = channel(over());
    for (const path of ["attached/aaaaaaa/a.txt", "attached/aaaaaaa"]) {
        for (const go of [() => ch.stat(path), () => ch.open(path), () => ch.opendir(path, { limit: 10 })]) {
            const e = await fails(go());
            assert.deepEqual([e.code, e.why, e.message], ["ENOENT", "deleted", SAID("attached/aaaaaaa/a.txt")], path);
        }
    }
    const t = await ch.begin();
    assert.equal((await fails(ch.copyFile("attached/aaaaaaa/a.txt", "agent/x.txt", "w", t))).message, SAID("attached/aaaaaaa/a.txt"));
});

test("a wrong name, a longer path, an unknown id, another session and a file still there are not called deleted", async () => {
    const w = over(), ch = channel(w);
    for (const path of ["attached/aaaaaaa/b.txt", "attached/aaaaaaa/a.txt/x", "attached/ddddddd/a.txt", "attached/ddddddd", "attached/bbbbbbb/a.txt", "agent/aaaaaaa/a.txt"]) {
        const e = await fails(ch.stat(path));
        assert.deepEqual([e.code, e.why, e.message], ["ENOENT", undefined, `ENOENT: stat '${path}'`]);
    }
    assert.equal((await fails(channel(w, "s2").stat("attached/aaaaaaa/a.txt"))).why, undefined);
    assert.equal((await ch.stat("attached/bbbbbbb/b.txt")).size, 4);
    assert.deepEqual((await ch.opendir("attached", { limit: 10 })).entries.map((x) => x.name), ["bbbbbbb"]);
});

test("a name holding a secret is matched as stored and as shown, and said only as shown", async () => {
    const ch = channel(over());
    for (const path of [`attached/ccccccc/${SECRET}.txt`, "attached/ccccccc/[REDACTED:K].txt", "attached/ccccccc"]) {
        assert.equal((await fails(ch.stat(path))).message, SAID("attached/ccccccc/[REDACTED:K].txt"));
    }
});

test("a path a hiding rule covers keeps the plain answer, and so does one whose rule or records cannot be read", async () => {
    const plain = async (w, path = "attached/aaaaaaa/a.txt") => assert.equal((await fails(channel(w).stat(path))).message, `ENOENT: stat '${path}'`);
    const file = over({ hidden: (s, p) => p === "attached/aaaaaaa/a.txt" });
    await plain(file);
    await plain(file, "attached/aaaaaaa");
    await plain(over({ hidden: () => { throw new Error("no rules"); } }));
    await plain(over({ deleted: { get s1() { throw new Error("no worker"); } } }));
});

test("the source takes the records from the worker's answer, and none from a failed or malformed one", async () => {
    const source = (answer) => createFilesSource({ store: () => ({ rows: async () => [] }), send: async () => { if (answer instanceof Error) throw answer; return answer; } });
    const r = rec("aaaaaaa", "a.txt");
    assert.deepEqual(await source({ files: [], deleted: [r, null, { id: 1, name: "x", at: AT }, { ...r, at: "now" }, { ...r, at: 1e300 }] }).deleted("s1"), [r]);
    for (const bad of [{ files: [] }, undefined, { deleted: "x" }, new Error("gone")]) assert.deepEqual(await source(bad).deleted("s1"), []);
});

// --- ml.fs: the world gets Node's error, the exec's result gets the sentence ---

test("ml.fs throws Node's plain ENOENT, and the exec that failed on it gets the sentence once", async () => {
    const w = over();
    const e = await fails(w.fs.readFile("/files/attached/aaaaaaa/a.txt", "utf8"));
    assert.equal(e.message, "ENOENT: no such file or directory, open '/files/attached/aaaaaaa/a.txt'");
    const threw = `The exec threw: Error: ${e.message}`;
    const said = `${threw}\n${SAID("attached/aaaaaaa/a.txt")}`;
    assert.equal(withDeletedSaid(threw, w.relay.deletedSaid()), said);
    assert.equal(withDeletedSaid(said, w.relay.deletedSaid()), said);
});

test("an exec that caught it, failed on another file, or on something else gets no sentence", async () => {
    const w = over();
    await fails(w.fs.stat("/files/attached/aaaaaaa/a.txt"));
    const said = w.relay.deletedSaid();
    assert.equal(said.length, 1);
    for (const result of ["done", "The exec threw: Error: ENOENT: no such file or directory, open '/files/agent/x'", "The exec threw: Error: '/files/attached/aaaaaaa/a.txt' is not JSON"]) assert.equal(withDeletedSaid(result, said), result);
    const none = over();
    await fails(none.fs.stat("/files/attached/aaaaaaa/other.txt"));
    assert.deepEqual(none.relay.deletedSaid(), []);
});

// --- ml.table ---

test("ml.table on a deleted file's path says it was deleted, with no path", async () => {
    const e = await fails(channel(over()).open("attached/aaaaaaa/a.txt"));
    assert.equal(fileReadSaid("ENOENT", e), "that file was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.");
    assert.equal(fileReadSaid("ENOENT", { code: "ENOENT", message: "ENOENT: open 'x'" }), "no such file.");
});
