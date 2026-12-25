// files-roots.test.mjs — the chat page's folders on disk (src/chat/files-roots.ts, chat-store.ts): names out, tokens kept in, and a token the runtime forgot replaced once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FilesRoots, ROOT_GONE, ROOTS_MAX } from "../src/chat/files-roots.ts";
import { MOUNT_SENTENCE } from "../src/session/files-mount-say.ts";

const KEY = "local:aaaa0001", OTHER = "local:bbbb0002";
const refused = (message, code = "invalid") => ({ ok: false, error: { code, message } });
const GONE = refused(ROOT_GONE, "not-found");

/** A store over a runtime whose live tokens are `live` (name to token, per session hash); `sent` is every command. */
function world(live = { aaaa0001: { work: "tok-1", notes: "tok-2" } }) {
    const sent = [], w = { live, sent };
    const host = {
        status: () => () => {}, runtimes: () => () => {}, sessions: (cb) => { w.index = cb; return () => {}; },
        send: async (c) => {
            sent.push(c);
            const mine = live[c.session.hash] ?? {};
            if (c.mount === undefined) return { ok: true, data: { entries: [], count: { attached: 1 }, ...(Object.keys(mine).length ? { mounts: Object.entries(mine).map(([name, token]) => ({ name, token })) } : {}) } };
            if (w.answer) return w.answer(c);
            return Object.values(mine).includes(c.mount) ? { ok: true, data: { entries: [], from: c.mount } } : refused(MOUNT_SENTENCE.unknown);
        },
    };
    w.store = new ChatStore(host);
    return w;
}
const mounts = (w) => w.sent.map((c) => c.mount);

// --- what the page is given ---

test("the shelf's root listing gives the page the names, and no token", async () => {
    const w = world();
    await w.store.listFiles(KEY, "");
    assert.deepEqual([...w.store.filesRoots.value], [[KEY, ["work", "notes"]]]);
    assert.ok(!JSON.stringify([...w.store.filesRoots.value]).includes("tok-"));
    w.live.aaaa0001 = {};
    await w.store.refreshFilesCount(KEY);
    assert.equal(w.store.filesRoots.value.size, 0, "an answer with none drops them");
});

test("a listing of a folder on disk, a later page and a refusal change no root", async () => {
    const w = world();
    await w.store.listFiles(KEY, "");
    const names = w.store.filesRoots.value;
    await w.store.listFiles(KEY, "sub");
    await w.store.listFiles(KEY, "", undefined, "work");
    assert.equal(w.store.filesRoots.value, names);
    const r = new FilesRoots(async () => {});
    r.take(KEY, { ok: true, data: { entries: [], mounts: [{ name: "a", token: "t" }] } });
    r.take(KEY, refused("busy", "unavailable"));
    assert.deepEqual(r.names.value.get(KEY), ["a"]);
});

test("roots off their shape are left out, a repeated name keeps its first, and the number is bounded", async () => {
    const r = new FilesRoots(async () => {}), take = (mounts) => { r.take(KEY, { ok: true, data: { entries: [], mounts } }); return r.names.value.get(KEY); };
    assert.deepEqual(take([null, {}, { name: "a" }, { token: "t" }, { name: "", token: "t" }, { name: "b", token: "" }, { name: 1, token: "t" }, { name: "ok", token: "t" }, { name: "ok", token: "u" }]), ["ok"]);
    const sent = [];
    await r.ask(KEY, "ok", async (token) => { sent.push(token); return { ok: true, data: { entries: [] } }; });
    assert.deepEqual(sent, ["t"], "the first one's token");
    assert.equal(take("x"), undefined);
    assert.equal(take(Array.from({ length: ROOTS_MAX + 5 }, (_, i) => ({ name: `n${i}`, token: `t${i}` }))).length, ROOTS_MAX);
});

// --- the token goes in at the send ---

test("each command about a root carries its token and is asked by its name; without one it names no mount", async () => {
    const w = world();
    await w.store.listFiles(KEY, "");
    w.sent.length = 0;
    await w.store.listFiles(KEY, "d", "cur", "notes");
    await w.store.fileThumbnail(KEY, "a.png", "work");
    await w.store.filePreview(KEY, "a.xlsx", 2, "work");
    await w.store.fileThumbnail(KEY, "a.png");
    await w.store.filePreview(KEY, "a.txt");
    const session = { runtime: "local", hash: "aaaa0001" };
    assert.deepEqual(w.sent, [
        { type: "files.list", session, path: "d", cursor: "cur", mount: "tok-2" },
        { type: "files.thumbnail", session, path: "a.png", mount: "tok-1" },
        { type: "files.preview", session, path: "a.xlsx", sheet: 2, mount: "tok-1" },
        { type: "files.thumbnail", session, path: "a.png" },
        { type: "files.preview", session, path: "a.txt" },
    ]);
});

test("a session's root is never asked for with another session's token", async () => {
    const w = world({ aaaa0001: { work: "tok-1" }, bbbb0002: {} });
    await w.store.listFiles(KEY, "");
    await w.store.listFiles(OTHER, "");
    w.sent.length = 0;
    assert.deepEqual(await w.store.listFiles(OTHER, "", undefined, "work"), GONE);
    assert.deepEqual(mounts(w), [undefined], "the roots were listed, and no token sent");
});

// --- a token the runtime forgot ---

test("a forgotten token is replaced by listing the roots once and asking once more, one listing for asks that overlap", async () => {
    const w = world();
    await w.store.listFiles(KEY, "");
    w.live.aaaa0001 = { work: "tok-9", notes: "tok-8" };
    w.sent.length = 0;
    const [a, b] = await Promise.all([w.store.listFiles(KEY, "", undefined, "work"), w.store.filePreview(KEY, "n.txt", undefined, "notes")]);
    assert.deepEqual([a.data.from, b.data.from], ["tok-9", "tok-8"]);
    assert.deepEqual(mounts(w), ["tok-1", "tok-2", undefined, "tok-9", "tok-8"]);
});

test("a root under a new token is told once, before the retry is sent; an unchanged, a new and a lost root are not", async () => {
    const w = world(), told = [];
    await w.store.listFiles(KEY, "");
    const off = w.store.onRootRenewed((key, name) => told.push([key, name, w.sent.length]));
    await w.store.listFiles(KEY, "");
    assert.deepEqual(told, []);
    w.live.aaaa0001 = { work: "tok-9", other: "tok-5" };
    w.sent.length = 0;
    assert.equal((await w.store.listFiles(KEY, "", undefined, "work")).ok, true);
    assert.deepEqual(told, [[KEY, "work", 2]], "after the refused try and the roots listing, before the third command");
    assert.equal(w.sent.length, 3);
    off();
    w.live.aaaa0001 = { work: "tok-10" };
    await w.store.listFiles(KEY, "");
    assert.equal(told.length, 1);
});

test("a token refused again, a root no longer listed and an unchanged token each end there, in our words", async () => {
    for (const [then, asked] of [[{ work: "tok-9" }, ["tok-1", undefined, "tok-9"]], [{ notes: "tok-2" }, ["tok-1", undefined]], [{ work: "tok-1" }, ["tok-1", undefined]]]) {
        const w = world();
        await w.store.listFiles(KEY, "");
        w.live.aaaa0001 = then; w.answer = () => refused(MOUNT_SENTENCE.unknown);
        w.sent.length = 0;
        assert.deepEqual(await w.store.listFiles(KEY, "", undefined, "work"), GONE);
        assert.deepEqual(mounts(w), asked);
    }
});

test("any other refusal is the answer, asked once", async () => {
    for (const r of [refused(MOUNT_SENTENCE.cursor), refused("not a file"), refused(MOUNT_SENTENCE.unknown, "unavailable"), refused("no", "unsupported")]) {
        const w = world();
        await w.store.listFiles(KEY, "");
        w.answer = () => r; w.sent.length = 0;
        assert.deepEqual(await w.store.listFiles(KEY, "", undefined, "work"), r);
        assert.equal(w.sent.length, 1);
    }
});

test("a session removed from the index takes its roots with it, and no other session's", async () => {
    const w = world({ aaaa0001: { work: "tok-1" }, bbbb0002: { work: "tok-9" } });
    w.store.start();
    await w.store.listFiles(KEY, "");
    await w.store.listFiles(OTHER, "");
    w.index({ type: "remove", id: { runtime: "local", hash: "aaaa0001" } });
    assert.deepEqual([...w.store.filesRoots.value], [[OTHER, ["work"]]]);
});

test("closing the page's store drops every root", async () => {
    const w = world();
    await w.store.listFiles(KEY, "");
    w.store.dispose();
    assert.equal(w.store.filesRoots.value.size, 0);
});
