// A NEW NAME UNDER /files/agent/ (src/session/new-name.ts): the characters no caller may set in one, enumerated from the
// constant, over the person's rename, the reader every caller writes through, and ml.fs; and what an older file whose
// stored name holds one still does. Real AgentFiles on fake-indexeddb.
import test from "node:test";
import assert from "node:assert/strict";
import { filesManageServer } from "../src/session/files-manage-serve.ts";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { NEW_NAME_REFUSED, NEW_NAME_SENTENCE, holdsRefusedChar } from "../src/session/new-name.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { quotedPath } from "../src/python/files-reader.ts";

const T = { timeout: 30000 };
const REFUSED = NEW_NAME_REFUSED.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
const hex = (n) => `U+${n.toString(16).toUpperCase().padStart(4, "0")}`;
/** NUL is refused in any path, before the name rule: ENOENT from the reader, the path sentence from the command. */
const NAMED = REFUSED.filter((n) => n !== 0);
const ALLOWED = ["\u200C", "\u200D", "\u200E", "\u200F", "\uFE0F", "\u{E0100}", " ", "\u00A0", "~x", "é", "عربي", "👩\u200D💻"];

/** ml.fs with writes, the person's server over the same store, and `old`: nodes stored as an earlier build stored them. */
async function setup(old = []) {
    const w = fsOver({ writes: true, quotaBytes: 1e9 });
    // The store itself keeps any name, as a build before this rule did.
    await w.store.commit("s1", old.map((p) => p.endsWith("/") ? { op: "mkdir", path: p.slice(0, -1) } : { op: "put", path: p, data: new Blob([`bytes of ${p}`]) }), { hidden: () => false });
    const server = filesManageServer({ open: () => w.reader.openPersonChannel(), shown: async (_s, p) => p });
    const names = async (dir = "") => (await w.store.children("s1", dir)).map((n) => n.path).sort();
    return { ...w, server, names };
}
const nameRefusal = { fail: "invalid", message: S.name };

// --- the set ---

test("the set is the controls, the two separators and the direction embeddings, overrides and isolates, and nothing else", () => {
    const want = [];
    for (let n = 0; n <= 0x10FFFF; n++) if (n < 0x20 || (n >= 0x7F && n <= 0x9F) || n === 0x2028 || n === 0x2029 || (n >= 0x202A && n <= 0x202E) || (n >= 0x2066 && n <= 0x2069)) want.push(n);
    assert.deepEqual(REFUSED, want);
    for (const c of ALLOWED) assert.equal(holdsRefusedChar(`a${c}b`), false, JSON.stringify(c));
    assert.equal(S.name, NEW_NAME_SENTENCE);
});

// --- the person's rename and move ---

test("a rename refuses every refused character at the start, middle and end of the name, and in a folder of a moved path", T, async () => {
    const w = await setup(["a.txt", "d/"]);
    for (const n of NAMED) {
        const c = String.fromCodePoint(n);
        for (const to of [`${c}ab`, `a${c}b`, `ab${c}`, `d/a${c}b`, `n${c}w/a.txt`, `d/n${c}w/a.txt`])
            assert.deepEqual(await w.server.rename("s1", "agent/a.txt", `agent/${to}`), nameRefusal, `${hex(n)} in ${JSON.stringify(to)}`);
        assert.deepEqual(await w.server.rename("s1", "agent/d", `agent/d${c}2`), nameRefusal, `${hex(n)} on a folder`);
    }
    assert.deepEqual(await w.server.rename("s1", "agent/a.txt", "agent/a\0b"), { fail: "invalid", message: S.path });
    assert.deepEqual([await w.names(), await w.names("d")], [["a.txt", "d"], []]);
});

test("a rename accepts every character left out of the set", T, async () => {
    const w = await setup(["a.txt"]);
    let at = "a.txt";
    for (const [i, c] of ALLOWED.entries()) { const to = `${i}${c}z`; assert.ok((await w.server.rename("s1", `agent/${at}`, `agent/${to}`)).ok, JSON.stringify(c)); at = to; }
    assert.deepEqual(await w.names(), [at]);
});

// --- the model's own calls ---

test("ml.fs refuses each in a new file, folder, copy and rename, says the rule and no name, and lands nothing", T, async () => {
    const w = await setup(["a.txt"]);
    const said = (syscall) => (e) => { assert.equal(e.code, "EINVAL"); assert.equal(e.message, `EINVAL: ${NEW_NAME_SENTENCE}, ${syscall}`); return true; };
    for (const n of NAMED) {
        const p = `/files/agent/x${String.fromCodePoint(n)}y`;
        await assert.rejects(w.fs.writeFile(p, "t"), said("open"), hex(n));
        await assert.rejects(w.fs.mkdir(p), said("mkdir"), hex(n));
        await assert.rejects(w.fs.mkdir(`${p}/in`, { recursive: true }), said("mkdir"), hex(n));
        await assert.rejects(w.fs.copyFile("/files/agent/a.txt", p), said("copyfile"), hex(n));
        await assert.rejects(w.fs.rename("/files/agent/a.txt", p), said("rename"), hex(n));
    }
    assert.deepEqual(await w.names(), ["a.txt"]);
    for (const [i, c] of ALLOWED.entries()) await w.fs.writeFile(`/files/agent/ok${i}${c}`, "t");
    assert.equal((await w.names()).length, 1 + ALLOWED.length);
});

test("the reader refuses each at the call, so Python's mount gets the same EINVAL and commits nothing", T, async () => {
    const w = await setup(["a.txt"]);
    const ch = w.reader.openChannel("files");
    ch.setSession("s1");
    for (const n of NAMED) {
        const p = `agent/x${String.fromCodePoint(n)}y`, t = await ch.begin();
        for (const [call, args] of [["openWrite", [p, "w", t]], ["openWrite", [p, "x", t]], ["openWrite", [p, "a", t]], ["mkdir", [p, t]], ["rename", ["agent/a.txt", p, t]], ["copyFile", ["agent/a.txt", p, "w", t]]])
            await assert.rejects(ch[call](...args), (e) => e.code === "EINVAL" && e.why === "name" && e.message === `EINVAL: ${NEW_NAME_SENTENCE}` && e.path === undefined, `${call} ${hex(n)}`);
        await ch.commitTx(t);
    }
    assert.deepEqual(await w.names(), ["a.txt"]);
});

// --- the upgrade: names an earlier build stored ---

test("an older file whose name holds a refused character still lists, opens, is written, renames to a clean name and deletes", T, async () => {
    const old = NAMED.map((n) => `o${String.fromCodePoint(n)}d.txt`);
    const w = await setup([...old, ...old.map((p) => `gone-${p}`)]);
    assert.deepEqual(new Set(await w.fs.readdir("/files/agent")), new Set([...old, ...old.map((p) => `gone-${p}`)]));
    for (const [i, p] of old.entries()) {
        assert.equal(await w.fs.readFile(`/files/agent/${p}`, "utf8"), `bytes of ${p}`);
        await w.fs.writeFile(`/files/agent/${p}`, "again");
        assert.ok((await w.server.rename("s1", `agent/${p}`, `agent/clean${i}.txt`)).ok, JSON.stringify(p));
        assert.equal(await w.fs.readFile(`/files/agent/clean${i}.txt`, "utf8"), "again");
        assert.ok((await w.server.remove("s1", `agent/gone-${p}`)).ok, JSON.stringify(p));
    }
    assert.deepEqual(await w.names(), old.map((_, i) => `clean${i}.txt`).sort());
});

test("an older folder with such a name takes a clean file, refuses a new bad one, and renames clean with what is in it", T, async () => {
    const w = await setup(["a.txt", "o\nd/", "o\nd/in\u202E.txt"]);
    await w.fs.writeFile("/files/agent/o\nd/new.txt", "t");
    assert.ok((await w.server.rename("s1", "agent/a.txt", "agent/o\nd/a.txt")).ok);
    assert.deepEqual(await w.server.rename("s1", "agent/o\nd/a.txt", "agent/o\nd/a\n.txt"), nameRefusal);
    assert.deepEqual(await w.server.rename("s1", "agent/o\nd/in\u202E.txt", "agent/in\u202E.txt"), nameRefusal, "a move sets the name at a new path");
    assert.ok((await w.server.rename("s1", "agent/o\nd", "agent/od")).ok);
    assert.deepEqual(await w.names("od"), ["od/a.txt", "od/in\u202E.txt", "od/new.txt"]);
});

test("readlink of an older file with such a name is the plain EINVAL with its path: it sets no name", T, async () => {
    const w = await setup(["o\nd.txt"]);
    const path = "/files/agent/o\nd.txt";
    await assert.rejects(w.fs.readlink(path), { code: "EINVAL", syscall: "readlink", path, message: `EINVAL: invalid argument, readlink ${quotedPath(path)}` });
});
