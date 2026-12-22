// files-panel-mounts.test.mjs — PanelMounts (src/session/files-mounts.ts) driven directly over a fake host client:
// the mount preview's text path (masked, a mask that cannot be applied, binary, a cut multibyte character) and the
// worker's own `.git` refusal, with a host whose stat never says `protected`.
import { test } from "node:test";
import assert from "node:assert/strict";

const { PanelMounts, MOUNT_SENTENCE } = await import("../src/session/files-mounts.ts");
const { PREVIEW_SENTENCE } = await import("../src/session/files-preview.ts");

const HASH = "c0de0001";
const ROOT = "/w/work";

/**
 * A fake host client over `files` (mount-relative path → Uint8Array), recording every call. Its `stat` never answers
 * `protected`, so a `.git` refusal can only be the worker's.
 */
function fakeHost(files) {
    const calls = [];
    const basisOf = (path, data) => ({ dev: 1, ino: path.length + 7, size: data.length, mtimeNs: 1700000000000000000 });
    const client = {
        isClosed: false,
        async mount(a) { calls.push({ call: "mount", ...a }); return { id: "m1", path: a.path, root: a.path, mode: a.mode, uploads: null }; },
        async unmount(_s, id) { calls.push({ call: "unmount", id }); return {}; },
        async list() { calls.push({ call: "list" }); return { entries: [], total: 0, more: false }; },
        async stat(_s, mount, path) {
            calls.push({ call: "stat", path });
            const data = files[path];
            return { mount, path, inMount: true, mode: "ro", kind: data ? "file" : null, exists: !!data, secret: false, protected: false, basis: data ? basisOf(path, data) : null };
        },
        async fetch(a) {
            calls.push({ call: "fetch", path: a.path });
            const data = files[a.path];
            const chunk = data.subarray(a.offset, a.offset + a.length);
            return { mount: a.mount, path: a.path, offset: a.offset, size: data.length, eof: a.offset + chunk.length >= data.length, data: { $bytes: Buffer.from(chunk).toString("base64") } };
        },
    };
    return { client, calls };
}

/** PanelMounts over one root of `host`, with `mask` as its secret mask; `masked` records what it was given. */
async function world(files, { mask = async (t) => t.replaceAll("hunter2", "[secret]") } = {}) {
    const host = fakeHost(files);
    const masked = [];
    const pm = new PanelMounts({
        host: async () => ({ client: host.client, roots: [{ given: ROOT, path: ROOT }] }),
        hold: (fn) => fn(),
        stamp: (h) => `stamp-${h}`,
        hideEntries: async () => [],
        mask: async (t) => { masked.push(t); return mask(t); },
        draw: async () => { throw new Error("no draw in these rows"); },
    });
    const [{ token }] = await pm.roots(HASH);
    return { pm, token, calls: host.calls, masked };
}

const utf8 = (s) => new TextEncoder().encode(s);

// --- a mount preview's text: masked, refused when the mask cannot be applied, absent for binary, never a broken character ---

test("mount preview: text holding a value the mask covers comes back masked", async () => {
    const { pm, token, masked } = await world({ "notes.txt": utf8("password = hunter2\n") });
    const r = await pm.preview(HASH, token, "notes.txt", 4096);
    assert.ok("ok" in r, JSON.stringify(r));
    assert.equal(r.ok.text, "password = [secret]\n");
    assert.doesNotMatch(r.ok.text, /hunter2/);
    assert.deepEqual(masked, ["password = hunter2\n"], "the mask saw the decoded text once");
    assert.deepEqual([r.ok.size, r.ok.read, r.ok.stopped], [19, 19, false]);
});

test("mount preview: a mask that cannot be applied (null) is unavailable with the preview sentence and no text", async () => {
    const { pm, token, calls } = await world({ "notes.txt": utf8("password = hunter2\n") }, { mask: async () => null });
    const r = await pm.preview(HASH, token, "notes.txt", 4096);
    assert.deepEqual(r, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable });
    assert.ok(calls.some((c) => c.call === "fetch"), "positive control: the file was read, so the refusal is the mask's");
});

test("mount preview: a binary file gives size and read but no text, and its bytes never reach the mask", async () => {
    const bin = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x0d, 0x68, 0x75, 0x6e, 0x74]);
    const { pm, token, masked } = await world({ "logo.png": bin });
    const r = await pm.preview(HASH, token, "logo.png", 4096);
    assert.ok("ok" in r, JSON.stringify(r));
    assert.equal("text" in r.ok, false);
    assert.deepEqual([r.ok.size, r.ok.read, r.ok.stopped], [12, 12, false]);
    assert.deepEqual(masked, []);
});

test("mount preview: a max that cuts a multibyte character gives text without U+FFFD, stopped", async () => {
    // "café ünïcode": é is two bytes at 3..4; a max of 4 cuts it after its first byte.
    const { pm, token } = await world({ "cafe.txt": utf8("café ünïcode") });
    const r = await pm.preview(HASH, token, "cafe.txt", 4);
    assert.ok("ok" in r, JSON.stringify(r));
    assert.equal(r.ok.text, "caf");
    assert.doesNotMatch(r.ok.text, /�/);
    assert.deepEqual([r.ok.read, r.ok.stopped], [4, true]);
});

// --- the worker's own `.git` refusal, with a host that never says protected ---

for (const path of [".git/config", ".GIT/config", "sub/.GiT/config"]) {
    test(`mount ${path}: preview and thumbnail are forbidden by the worker, and the host sees no stat or fetch of it`, async () => {
        const { pm, token, calls } = await world({ [path]: utf8("[core]\n"), "ok.txt": utf8("fine") });
        assert.deepEqual(await pm.preview(HASH, token, path, 4096), { fail: "forbidden", message: MOUNT_SENTENCE.protected });
        assert.deepEqual(await pm.thumbnail(HASH, token, path), { fail: "forbidden", message: MOUNT_SENTENCE.protected });
        assert.deepEqual(calls.filter((c) => c.path === path), []);
        const ok = await pm.preview(HASH, token, "ok.txt", 4096);
        assert.equal(ok.ok?.text, "fine", "positive control: the same host answers a file outside .git");
    });
}
