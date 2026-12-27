// files-panel-mounts.test.mjs — PanelMounts (src/session/files-mounts.ts) driven directly over a fake host client:
// the mount preview's text path (masked, a mask that cannot be applied, binary, a cut multibyte character) and the
// worker's own `.git` refusal, with a host whose stat never says `protected`.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const { PanelMounts, MOUNT_SENTENCE } = await import("../src/session/files-mounts.ts");
const { PREVIEW_SENTENCE } = await import("../src/session/files-preview.ts");

const { HostClient, hostMtimeMs } = await import("../src/shell/host-protocol.ts");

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

// --- the host's 64-bit integers: sent back as they came, read for display alone ---

const NS = "1798238739200389893", INO = "9007199254740993";
/** A 1 by 1 PNG's header, and bytes after it. */
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

/**
 * PanelMounts over a host that is TEXT on the wire, as the real one is: its integers are digits that JSON.parse reads, and
 * a basis sent back is compared with them digit for digit.
 * @param ns the file's modification time in digits
 * @param quoted whether the host sends its integers as strings (a host up to 0.14.0 sends numbers)
 */
async function wire(files, { ns = NS, ino = INO, quoted = true } = {}) {
    const q = (digits) => (quoted ? `"${digits}"` : digits), sent = [];
    const basisText = (data) => `{"dev":${q("16777234")},"ino":${q(ino)},"size":${data.length},"mtimeNs":${q(ns)}}`;
    const valueOf = ({ call, args }) => {
        const data = files[args.path];
        if (call === "mount") return JSON.stringify({ id: "m1", path: ROOT, root: ROOT, mode: "ro", uploads: null });
        if (call === "list") return `{"mount":"m1","path":"","entries":[${Object.keys(files).map((name) => `{"name":${JSON.stringify(name)},"kind":"file","size":${files[name].length},"mtimeNs":${q(ns)}}`)}],"total":1,"more":false}`;
        if (call === "stat") return `{"mount":"m1","path":${JSON.stringify(args.path)},"inMount":true,"mode":"ro","kind":"file","exists":true,"secret":false,"protected":false,"basis":${basisText(data)}}`;
        if (call !== "fetch") return "{}";
        sent.push(JSON.stringify(args.basis));
        if (JSON.stringify(args.basis) !== basisText(data)) return null;
        const chunk = data.subarray(args.offset, args.offset + args.length);
        return JSON.stringify({ mount: "m1", path: args.path, offset: args.offset, size: data.length, eof: true, data: { $bytes: Buffer.from(chunk).toString("base64") } });
    };
    let onMsg;
    const client = new HostClient({
        onMessage: (cb) => { onMsg = cb; }, onClose: () => {}, close: () => {},
        send: (m) => queueMicrotask(() => {
            const value = valueOf(m);
            onMsg(JSON.parse(value === null ? `{"seq":${m.seq},"error":{"code":"ChangedSinceJudged","message":"changed since it was judged"}}` : `{"seq":${m.seq},"value":${value}}`));
        }),
    });
    const pm = new PanelMounts({
        host: async () => ({ client, roots: [{ given: ROOT, path: ROOT }] }), hold: (fn) => fn(), stamp: (h) => h,
        hideEntries: async () => [], mask: async (t) => t, draw: async () => ({ image: "data:image/webp;base64,UklGRg==", width: 1, height: 1 }),
    });
    const [{ token }] = await pm.roots(HASH);
    return { pm, token, sent, basis: (data) => basisText(data) };
}

test("a text preview and a thumbnail send the judged basis back digit for digit, past 2^53", async () => {
    const files = { "notes.txt": utf8("plain words\n"), "dot.png": PNG };
    const { pm, token, sent, basis } = await wire(files);
    assert.notEqual(String(Number(NS)), NS, "control: a number cannot hold these digits");
    const text = await pm.preview(HASH, token, "notes.txt", 4096);
    assert.equal(text.ok?.text, "plain words\n", JSON.stringify(text));
    const thumb = await pm.thumbnail(HASH, token, "dot.png");
    assert.ok("ok" in thumb, JSON.stringify(thumb));
    assert.equal(thumb.ok.mtimeMs, 1798238739200);
    assert.deepEqual(sent, [basis(files["notes.txt"]), basis(files["dot.png"])]);
    const list = await pm.list(HASH, token, "", {});
    assert.deepEqual(list.ok?.entries.map((e) => e.mtimeMs), [1798238739200, 1798238739200], "the list and the thumbnail give one time, by which a thumbnail is matched to its row");
});

test("an older host, which sends numbers: a time JavaScript can hold still reads, any other is refused as before", async () => {
    const files = { "notes.txt": utf8("plain words\n") };
    const whole = await wire(files, { ns: "1790000000000000000", ino: "12345", quoted: false });
    assert.equal((await whole.pm.preview(HASH, whole.token, "notes.txt", 4096)).ok?.text, "plain words\n");
    const { pm, token, sent } = await wire(files, { ino: "12345", quoted: false });
    assert.deepEqual(await pm.preview(HASH, token, "notes.txt", 4096), { fail: "unavailable", message: MOUNT_SENTENCE.unavailable });
    assert.equal(sent.length, 2, "judged again once, then refused");
    const list = await pm.list(HASH, token, "", {});
    assert.equal(list.ok?.entries[0].mtimeMs, 1798238739200, "its times are still shown");
});

test("a time for display: ms from the digits, and no time for one that is short, negative or not digits", () => {
    for (const [ns, ms] of [[NS, 1798238739200], ["1000000", 1], ["999999", 0], ["0", 0], ["", 0], [`-${NS}`, 0], ["1e18", 0], [" 1798238739200389893", 0], ["9".repeat(21), 0],
        [1790000000000000000, 1790000000000], [-5, 0], [NaN, 0], [Infinity, 0], [null, 0], [undefined, 0], [{}, 0]]) assert.equal(hostMtimeMs(ns), ms, String(ns));
});

test("nothing in src reads the host's integers as numbers but the one helper", () => {
    const FIELD = String.raw`(?:\bmtimeNs|\.dev|\.ino)\b`;
    const reads = [new RegExp(String.raw`(?:Number|parseInt|parseFloat|BigInt|Math\.\w+)\((?:[^()]|\([^()]*\))*${FIELD}`), new RegExp(String.raw`${FIELD}\s*(?:[-+*%]|/(?!/))\s*[\w(]`), new RegExp(String.raw`[-+*/%]\s*[\w.!?]*\.(?:mtimeNs|dev|ino)\b`)];
    // `(e.mtimeNs as number)` and `(e.mtimeNs)` are read as `e.mtimeNs`: a cast or a parenthesis hides nothing.
    const bare = (line) => line.replace(/(?<![\w$])\(\s*([\w.!?]+)(?:\s+as\s+[\w.| ]+)?\s*\)/g, "$1");
    const hit = (line) => reads.some((re) => re.test(line) || re.test(bare(line)));
    for (const bad of ["Number(e.mtimeNs) / 1e6", "Math.floor(basis.mtimeNs / 1e6)", "b.ino + 1", "x - b.dev", "parseInt(b.ino, 10)", "Math.floor((e.mtimeNs as number) / 1e6)", "(b.ino as unknown as number) + 1", "(b.dev) - x"]) assert.ok(hit(bad), `control: ${bad}`);
    assert.equal(hit("mtimeMs: hostMtimeMs(basis.mtimeNs),"), false, "control: the helper's call");
    const found = [];
    for (const f of fs.readdirSync(new URL("../src/", import.meta.url), { recursive: true })) {
        if (!/\.tsx?$/.test(f) || /\.gen\.ts$/.test(f)) continue;
        fs.readFileSync(new URL(`../src/${f.split(path.sep).join("/")}`, import.meta.url), "utf8").split("\n").forEach((line, i) => { if (!/^\s*(?:\*|\/\/|\/\*)/.test(line) && hit(line)) found.push(`${f}:${i + 1} ${line.trim().slice(0, 120)}`); });
    }
    assert.deepEqual(found, []);
});
