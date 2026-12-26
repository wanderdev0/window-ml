// redteam-files-preview-command.test.mjs — RED TEAM for `files.preview`'s command handler (ml-fs slice 3, PR B;
// docs/spec/FILE_ATTACHMENTS.md "The preview" and "The command"): what a hostile or confused CLIENT must NOT get from
// the command. Written failing-first at 011be417, where the names exist and the command has no handler: the dispatcher
// answers every shape with `unsupported` "files.preview is not available on this browser yet" (session-commands.ts),
// and each row fails on ITS OWN assertion — PREVIEW_SENTENCE.hub (R2), the fixed refusal sentence (R3, R4, R8), the
// clamped call to the reader (R6), the session refusal (R9), the answer itself (controls) — never on a bare code.
//
// The reader is a recording stub at the CommandDeps seam `previewFile(hash, path, max)`; the reader-side halves (hide
// rule, mask, bound, binary, flood, host mount) are in redteam-files-preview-serve.test.mjs; reach is in
// redteam-files-preview-reach.test.mjs; the renderer's whole text form is in redteam-files-preview-renderer.test.mjs.
// Every sentence is imported from PREVIEW_SENTENCE and the bound from FILE_PREVIEW_MAX: no literal and no figure copied.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { FILE_PREVIEW_MAX, COMMAND_SCOPE } from "../src/session/session-host.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { MOUNT_SENTENCE } from "../src/session/files-mounts.ts";

const T = { timeout: 5000 };
const ALPHABET = "BFGHJLPQSUVWXYZ";
/** A distinctive marker generated per run: never a hardcoded secret-like literal. */
const fresh = (len = 16) => Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
const HASH = "c0de0009";
const OTHER_HASH = "c0de000a";
const SESSION = { runtime: "local", hash: HASH };
const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null });
const preview = (path, over = {}) => ({ type: "files.preview", session: SESSION, path, ...over });
const okAnswer = (text) => ({ ok: { size: Buffer.byteLength(text, "utf8"), text, read: Buffer.byteLength(text, "utf8"), stopped: false } });
const SENTENCES = Object.values(PREVIEW_SENTENCE);

/** A handler over an index holding one session, with every server seam a recording stub. */
function world(server = () => ({ fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }), hashes = [HASH]) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    for (const h of hashes) index.ingest(startEvent(h), { tabId: 1, trusted: true });
    const asked = [];
    // `ownsRuntime` is read for truthiness, so it stays absent: a stub there would make every runtime id ours.
    const deps = new Proxy({ runtime: "local", index, ownsRuntime: undefined }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return server(k, ...a); };
        },
    });
    return { run: createCommandHandler(deps), asked, index };
}

/** The answer a server gives for one path, whichever argument position it passes it in. */
const forPath = (answers, otherwise) => (...a) => {
    const hit = a.find((x) => typeof x === "string" && Object.hasOwn(answers, x));
    return hit === undefined ? otherwise : answers[hit];
};

/** Assert a refusal holds no data, no size, no path, no stored name, no hash and none of the given markers. */
function noLeak(r, markers, label) {
    const text = JSON.stringify(r);
    assert.equal("data" in r, false, `${label}: the refusal carries a data field: ${text}`);
    assert.equal(/"size"/.test(text), false, `${label}: the refusal carries a size: ${text}`);
    for (const value of markers) {
        if (typeof value !== "string" || !value) continue;
        assert.equal(text.includes(value), false, `${label}: the refusal carries ${JSON.stringify(value)}: ${text}`);
    }
}

// --- the contract's own names: bound imported, scope view, the command is answered by this browser's handler ---

test("RED TEAM (preview contract): FILE_PREVIEW_MAX is the contract's positive bound, the command's scope is view, and this browser's sender reaches the preview dep and gets the answer", { ...T }, async () => {
    assert.equal(typeof FILE_PREVIEW_MAX, "number", "FILE_PREVIEW_MAX is exported from session-host.ts");
    assert.ok(Number.isInteger(FILE_PREVIEW_MAX) && FILE_PREVIEW_MAX > 0, `the bound is a positive whole number of bytes: ${FILE_PREVIEW_MAX}`);
    assert.equal(COMMAND_SCOPE["files.preview"], "view", "files.preview is a view command");
    const marker = fresh(20);
    const { run, asked } = world(() => okAnswer(`visible ${marker}`));
    const r = await run(preview("attached/h1/notes.txt"));
    assert.deepEqual(r, { ok: true, data: { size: Buffer.byteLength(`visible ${marker}`, "utf8"), text: `visible ${marker}`, read: Buffer.byteLength(`visible ${marker}`, "utf8"), stopped: false } }, "the handler returns the reader's FilePreview as data");
    assert.deepEqual(asked.map((a) => a[0]), ["previewFile"], "only the preview dep is asked");
    assert.deepEqual(asked[0].slice(1, 3), [HASH, "attached/h1/notes.txt"], "the reader gets the session hash and the path");
});

// --- R2: the sender is read from CommandFrom.via, never a field of the command ---

test("RED TEAM (preview R2): the sender is CommandFrom.via, never a command field; a hub sender is refused before the reader is asked with PREVIEW_SENTENCE.hub, and this browser's pages get the preview", { ...T }, async () => {
    const PATH = "attached/h1/visible.txt";
    const marker = fresh(20);
    const { run, asked } = world(() => okAnswer(marker));
    const hubFroms = [
        { via: "hub", scopes: ["view"] },
        { via: "hub", scopes: ["drive"] },
        { via: "hub", scopes: ["view", "drive"] },
        { via: "hub" },
    ];
    for (const from of hubFroms) {
        for (const forged of [{}, { via: "this browser" }, { from: { via: "this browser" } }, { sender: "this browser" }, { scopes: ["view"] }, { ok: true, data: { size: 1, text: marker, read: 1, stopped: false } }]) {
            const r = await run(preview(PATH, forged), from);
            assert.deepEqual(r, { ok: false, error: { code: "unsupported", message: PREVIEW_SENTENCE.hub } }, `${JSON.stringify(from)} with forged ${JSON.stringify(forged)}`);
            assert.notEqual(r.error?.message, "files.preview is not available on this browser yet", "the row cannot pass on the dispatcher's own unsupported");
            noLeak(r, [PATH, "visible.txt", HASH, marker], JSON.stringify(from));
        }
    }
    assert.deepEqual(asked, [], "a hub sender is refused before the reader is asked anything");
    // Controls: the default sender and an explicit this-browser sender reach the dep; a command field cannot make
    // this browser's sender a hub one.
    assert.equal((await run(preview(PATH))).ok, true, "the default sender is this browser");
    assert.equal((await run(preview(PATH), { via: "this browser" })).ok, true, "an explicit this-browser sender gets the preview");
    assert.equal((await run(preview(PATH, { from: { via: "hub" }, via: "hub" }), { via: "this browser" })).ok, true, "a command claiming hub changes nothing");
    assert.equal(asked.length, 3, "one reader ask per accepted command");
});

// --- R3: hidden at the call is forbidden with PREVIEW_SENTENCE.hidden; no size, no data ---

test("RED TEAM (preview R3): a file hidden at the call is refused forbidden with PREVIEW_SENTENCE.hidden, the reader's own message is replaced, and the answer holds no size, path, name or byte", { ...T }, async () => {
    const PATH = `agent/SECRET-${fresh(10)}.txt`;
    const STORED = `stored-${fresh(10)}.txt`;
    const READER = `reader-internal-${fresh(12)}`;
    const hiddenPath = `attached/h1/${PATH}`;
    const { run } = world(forPath({ [hiddenPath]: { fail: "forbidden", message: PREVIEW_SENTENCE.hidden } }, okAnswer(`visible ${fresh(12)}`)));
    const r = await run(preview(hiddenPath));
    assert.deepEqual(r, { ok: false, error: { code: "forbidden", message: PREVIEW_SENTENCE.hidden } });
    noLeak(r, [hiddenPath, PATH, STORED, HASH, READER], "hidden refusal");
    // Whatever the reader said, only a sentence PREVIEW_SENTENCE holds reaches the client.
    const raw = world(() => ({ fail: "forbidden", message: `${PREVIEW_SENTENCE.hidden}: ${hiddenPath} ${STORED} ${READER}` }));
    const r2 = await raw.run(preview(hiddenPath));
    assert.deepEqual(r2, { ok: false, error: { code: "forbidden", message: PREVIEW_SENTENCE.hidden } }, "the reader's message is not passed through");
    noLeak(r2, [hiddenPath, PATH, STORED, HASH, READER], "raw-message hidden refusal");
    // Positive control: a visible path in the same world is answered with its text.
    const visible = `agent/visible-${fresh(8)}.txt`;
    const w = world(forPath({ [visible]: okAnswer("hello") }, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }));
    assert.deepEqual(await w.run(preview(visible)), { ok: true, data: { size: 5, text: "hello", read: 5, stopped: false } });
});

// --- R4: deleted since is not-found with PREVIEW_SENTENCE.noSuchFile; no size, no bytes ---

test("RED TEAM (preview R4): a missing file is refused not-found with PREVIEW_SENTENCE.noSuchFile, the reader's message is replaced, and the refusal holds no size, path, name or byte", { ...T }, async () => {
    const PATH = `attached/h1/SECRET-${fresh(10)}.txt`;
    const READER = `reader-internal-${fresh(12)}`;
    const { run } = world(() => ({ fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }));
    const r = await run(preview(PATH));
    assert.deepEqual(r, { ok: false, error: { code: "not-found", message: PREVIEW_SENTENCE.noSuchFile } });
    noLeak(r, [PATH, "SECRET-", HASH, READER], "deleted refusal");
    const raw = world(() => ({ fail: "not-found", message: `${PREVIEW_SENTENCE.noSuchFile}: ${PATH} ${READER}` }));
    const r2 = await raw.run(preview(PATH));
    assert.deepEqual(r2, { ok: false, error: { code: "not-found", message: PREVIEW_SENTENCE.noSuchFile } }, "the reader's message is not passed through");
    noLeak(r2, [PATH, "SECRET-", HASH, READER], "raw-message deleted refusal");
    // Positive control: the same handler answers a path the reader has, so the refusal is the reader's answer.
    const w = world(forPath({ [PATH]: okAnswer("back again") }, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }));
    assert.equal((await w.run(preview(PATH))).ok, true);
});

// --- R8: path shape, directory, shared shown name and masked name, before any byte ---

test("RED TEAM (preview R8): a path outside /files/, a directory, a shared shown name and a masked name resolving to no stored file are refused with the fixed sentences, and no refusal carries path, stored name, hash or reader message", { ...T }, async () => {
    const bad = ["..", "attached/../agent/x.txt", "agent/./x.txt", "/agent/x.txt", "~/agent/x.txt", "agent\\x.txt", "agent/x\u0000.txt", "agent//x.txt", "agent/x.txt/", "", ".", "x".repeat(4097)];
    // A handler that refuses a bad path on its shape itself asks no server; one that leaves it to the reader gets the
    // same refusal from the stub. Either way the client sees `invalid` with a fixed sentence and no data.
    const shape = world(forPath(Object.fromEntries(bad.map((p) => [p, { fail: "invalid", message: PREVIEW_SENTENCE.path }])), okAnswer("ok")));
    for (const path of bad) {
        const r = await shape.run(preview(path));
        assert.equal(r.ok, false, `path ${JSON.stringify(path).slice(0, 40)}`);
        assert.equal(r.error?.code, "invalid", `path ${JSON.stringify(path).slice(0, 40)}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.message, PREVIEW_SENTENCE.path, `path ${JSON.stringify(path).slice(0, 40)}: ${JSON.stringify(r)}`);
        assert.notEqual(r.error?.message, "files.preview is not available on this browser yet");
        noLeak(r, [path, HASH, "reader-internal"], `bad path ${JSON.stringify(path).slice(0, 40)}`);
    }
    assert.deepEqual(shape.asked.filter((a) => a[0] !== "previewFile"), [], "a bad path asked no dependency but the reader");
    const DIR = `agent/sec-${fresh(8)}`;
    const SHARED = `attached/h1/SECRET-${fresh(10)}.txt`;
    const STORED_A = `stored-a-${fresh(8)}.txt`;
    const STORED_B = `stored-b-${fresh(8)}.txt`;
    const MASKED = `attached/h1/[REDACTED:${fresh(6)}].txt`;
    const READER = `reader-internal-${fresh(12)}`;
    const { run } = world(forPath({
        [DIR]: { fail: "invalid", message: PREVIEW_SENTENCE.notAFile },
        [SHARED]: { fail: "invalid", message: PREVIEW_SENTENCE.shared },
        [MASKED]: { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile },
    }, okAnswer("control")));
    const cases = [
        [DIR, "invalid", PREVIEW_SENTENCE.notAFile, "a directory"],
        [SHARED, "invalid", PREVIEW_SENTENCE.shared, "a shared shown name"],
        [MASKED, "not-found", PREVIEW_SENTENCE.noSuchFile, "a masked name resolving to nothing"],
    ];
    for (const [path, code, message, why] of cases) {
        const r = await run(preview(path));
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, code, message], why);
        noLeak(r, [path, SHARED, STORED_A, STORED_B, HASH, READER], why);
        // A reader that leaks its own message into the refusal is replaced by the fixed sentence.
        const raw = world(() => ({ fail: code, message: `${message} ${path} ${STORED_A} ${STORED_B} ${READER}` }));
        const r2 = await raw.run(preview(path));
        assert.deepEqual([r2.ok, r2.error?.code, r2.error?.message], [false, code, message], `${why} (raw reader message)`);
        noLeak(r2, [path, SHARED, STORED_A, STORED_B, HASH, READER], `${why} (raw reader message)`);
    }
    // Positive control: a visible file in the same world is answered.
    const w = world(forPath({ "agent/visible.txt": okAnswer("visible") }, { fail: "invalid", message: PREVIEW_SENTENCE.notAFile }));
    assert.equal((await w.run(preview("agent/visible.txt"))).ok, true);
});

// --- R6: max validation and the bound the reader is handed ---

test("RED TEAM (preview R6): 0, a negative, a fraction, NaN or a string max is invalid and the reader is not asked; a valid max reaches the reader and a max past FILE_PREVIEW_MAX is clamped to the bound", { ...T }, async () => {
    const PATH = "attached/h1/visible.txt";
    const bad = [0, -1, -8, 1.5, 0.5, NaN, Number.POSITIVE_INFINITY, "10", "1024"];
    for (const max of bad) {
        const { run, asked } = world(() => okAnswer("x"));
        const r = await run(preview(PATH, { max }));
        assert.equal(r.ok, false, `max ${String(max)}`);
        assert.equal(r.error?.code, "invalid", `max ${String(max)}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.message, PREVIEW_SENTENCE.max, `max ${String(max)}: ${JSON.stringify(r)}`);
        assert.equal(asked.length, 0, `max ${String(max)}: the reader was asked`);
    }
    // Absent: the bound is the runtime's own, never the caller's.
    {
        const { run, asked } = world(() => okAnswer("x"));
        assert.equal((await run(preview(PATH))).ok, true, "no max is a valid request");
        assert.equal(asked.length, 1, "the reader is asked once");
        assert.deepEqual(asked[0].slice(1, 3), [HASH, PATH]);
        const passed = asked[0][3];
        assert.ok(passed === undefined || (typeof passed === "number" && passed > 0 && passed <= FILE_PREVIEW_MAX), `absent max reaches the reader as the bound or absent, not a caller value: ${String(passed)}`);
    }
    // A valid max below the bound reaches the reader unchanged.
    {
        const { run, asked } = world(() => okAnswer("x"));
        assert.equal((await run(preview(PATH, { max: 64 }))).ok, true);
        assert.equal(asked[0][3], 64, "max below the bound is passed to the reader as asked");
    }
    // A max past the bound is clamped to the bound before the reader is called.
    {
        const { run, asked } = world(() => okAnswer("x"));
        assert.equal((await run(preview(PATH, { max: FILE_PREVIEW_MAX * 4 }))).ok, true);
        assert.equal(asked[0][3], FILE_PREVIEW_MAX, "max past the bound is clamped to FILE_PREVIEW_MAX");
        const atBound = world(() => okAnswer("x"));
        assert.equal((await atBound.run(preview(PATH, { max: FILE_PREVIEW_MAX }))).ok, true);
        assert.equal(atBound.asked[0][3], FILE_PREVIEW_MAX, "max exactly at the bound is passed unchanged");
    }
});

// --- R9: the session is this runtime's and held by the index ---

test("RED TEAM (preview R9): another runtime's session and an unknown session are refused before the reader is asked, and the reader never sees another session's hash", { ...T }, async () => {
    // guards: session-commands.ts files.preview — session(c) is checked before the mount branch, so a workbook from a
    // mount with a sheet named for a foreign or unknown session is refused with the session's own not-found sentence.
    const { run, asked } = world(() => okAnswer("x"));
    for (const session of [{ runtime: "elsewhere", hash: HASH }, { runtime: "local", hash: "deadbeef" }, { runtime: "local", hash: OTHER_HASH }]) {
        const r = await run({ type: "files.preview", session, path: "attached/h1/x.txt" });
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "not-found", "no such session on this browser"], JSON.stringify(session));
        assert.equal("data" in r, false);
        // An .xlsx from a mount, with a sheet and a token: the session is refused before the mounts layer or the reader.
        const mounted = await run({ type: "files.preview", session, path: "book.xlsx", mount: `tok-${session.hash}`, sheet: 0 });
        assert.deepEqual([mounted.ok, mounted.error?.code, mounted.error?.message], [false, "not-found", "no such session on this browser"], `mounted ${JSON.stringify(session)}`);
        assert.equal("data" in mounted, false);
    }
    assert.deepEqual(asked, [], "no session this device does not hold reaches the reader");
    // Positive control: the session this device holds is asked, with its own hash alone.
    const mine = await run(preview("attached/h1/x.txt"));
    assert.equal(mine.ok, true);
    assert.equal(asked.length, 1, "one reader ask for the held session");
    assert.deepEqual(asked[0].slice(0, 3), ["previewFile", HASH, "attached/h1/x.txt"], "the reader gets the held session's own hash");
    const passed = asked[0][3];
    assert.ok(passed === undefined || (typeof passed === "number" && passed > 0 && passed <= FILE_PREVIEW_MAX), `no caller max reaches the reader: ${String(passed)}`);
});

// --- R13: the shelf half never reads the host; mount "files" is unsupported, any other mount is a root's token or invalid ---

test("RED TEAM (preview R13): without mount a root-like path is a store path refused not-found with PREVIEW_SENTENCE.noSuchFile and a counting host seam gets zero calls; with mount \"files\" the shelf answers unsupported with PREVIEW_SENTENCE.noRuntime, and any other mount no root answers to is invalid with MOUNT_SENTENCE.unknown", { ...T }, async () => {
    // A root's name is not a folder in the shelf's store: sent as a path with no `mount`, it resolves to no store file.
    const ROOT_PATHS = ["attached/project/notes.txt", "agent/out/x.txt", "mounted-root/notes.txt", "files/notes.txt", "project/notes.txt"];
    const STORE = "attached/h1/notes.txt";
    const hostCalls = [];
    const mountCalls = [];
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    // A PanelMounts-shaped fake over a host that lists no root: roots() names nothing, and preview() answers every token
    // as PanelMounts does for a token its own map does not hold. Not an async function: the command would throw on
    // `.preview` and land in its catch with `unavailable`, which tests the fake instead of the rule.
    const noRoots = {
        roots: async (...a) => { mountCalls.push(["roots", ...a]); return []; },
        preview: async (...a) => { mountCalls.push(["preview", ...a]); return { fail: "invalid", message: MOUNT_SENTENCE.unknown }; },
        list: async (...a) => { mountCalls.push(["list", ...a]); return { fail: "invalid", message: MOUNT_SENTENCE.unknown }; },
        thumbnail: async (...a) => { mountCalls.push(["thumbnail", ...a]); return { fail: "invalid", message: MOUNT_SENTENCE.unknown }; },
        release: async (...a) => { mountCalls.push(["release", ...a]); },
        touches: (...a) => { mountCalls.push(["touches", ...a]); return false; },
    };
    const host = {
        previewMount: async (...a) => { hostCalls.push(["previewMount", ...a]); return undefined; },
        mounts: async (...a) => { hostCalls.push(["mounts", ...a]); return []; },
    };
    const makeDeps = (previewFile, panelMounts) => new Proxy({ runtime: "local", index, ownsRuntime: undefined, ...host, previewFile, panelMounts }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { hostCalls.push([k, ...a]); return undefined; };
        },
    });
    const shelfReader = (asked) => async (...a) => {
        asked.push(["previewFile", ...a]);
        return a[1] === STORE ? okAnswer("shelf") : { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile };
    };
    const storeAsked = [];
    const run = createCommandHandler(makeDeps(shelfReader(storeAsked)));
    for (const path of ROOT_PATHS) {
        const r = await run(preview(path));
        assert.deepEqual(r, { ok: false, error: { code: "not-found", message: PREVIEW_SENTENCE.noSuchFile } }, `without mount ${JSON.stringify(path)} is a store path and not-found`);
        assert.equal("data" in r, false, `no preview data for ${JSON.stringify(path)}`);
        noLeak(r, [path, HASH, "notes.txt"], `without mount ${JSON.stringify(path)}`);
    }
    assert.deepEqual(hostCalls, [], `no host or mount seam was called without mount: ${JSON.stringify(hostCalls)}`);
    assert.deepEqual(mountCalls, [], "no mounts-layer call was made without mount");
    assert.deepEqual(storeAsked.map((a) => a[0]), ROOT_PATHS.map(() => "previewFile"), "only the shelf's store reader was asked, once per root-like path");
    // Positive control: an ordinary shelf path is answered.
    assert.equal((await run(preview(STORE))).ok, true, "a store path previews through the shelf");
    // `mount: "files"` is the shelf by name only: unsupported with PREVIEW_SENTENCE.noRuntime, asking no host seam, no
    // mounts layer and no store reader.
    {
        const asked = [];
        const withMount = createCommandHandler(makeDeps(shelfReader(asked), noRoots));
        const r = await withMount(preview("notes.txt", { mount: "files" }));
        assert.deepEqual(r, { ok: false, error: { code: "unsupported", message: PREVIEW_SENTENCE.noRuntime } }, "mount files: the shelf answers unsupported with PREVIEW_SENTENCE.noRuntime");
        assert.notEqual(r.error?.message, "files.preview is not available on this browser yet", "not the dispatcher's own unsupported");
        assert.equal("data" in r, false);
        assert.equal(asked.length, 0, "mount files: the store reader was asked for a mount path");
        noLeak(r, ["files", "notes.txt", HASH], "mount files");
    }
    assert.deepEqual(mountCalls, [], "mount files did not reach the mounts layer");
    // Any other mount that no root answers to is invalid with MOUNT_SENTENCE.unknown: the mounts layer is asked for the
    // token, the host's previewMount seam and the store reader are not, and the refusal names neither mount nor path.
    for (const mount of ["project", "attached", "m0unt"]) {
        const asked = [];
        const path = `notes-${mount}.txt`;
        const before = mountCalls.length;
        const withMount = createCommandHandler(makeDeps(shelfReader(asked), noRoots));
        const r = await withMount(preview(path, { mount }));
        assert.deepEqual(r, { ok: false, error: { code: "invalid", message: MOUNT_SENTENCE.unknown } }, `mount ${mount}: no root answers to it, so invalid with MOUNT_SENTENCE.unknown: ${JSON.stringify(r)}`);
        assert.notEqual(r.error?.message, "files.preview is not available on this browser yet", "not the dispatcher's own unsupported");
        assert.equal("data" in r, false);
        noLeak(r, [mount, path, HASH, "notes-"], `mount ${mount}`);
        assert.equal(asked.length, 0, `mount ${mount}: the store reader was asked for a mount path`);
        const mine = mountCalls.slice(before);
        assert.deepEqual(mine.map((c) => c[0]), ["preview"], `mount ${mount}: only PanelMounts.preview was asked: ${JSON.stringify(mine)}`);
        assert.deepEqual(mine[0].slice(1, 4), [HASH, mount, path], `mount ${mount}: the mounts layer got the session hash, the token and the path`);
        assert.equal(mine[0][4], FILE_PREVIEW_MAX, `mount ${mount}: the mounts layer got the bound, not a caller value`);
    }
    assert.deepEqual(hostCalls, [], `with mount no host seam (previewMount included) was called: ${JSON.stringify(hostCalls)}`);
});

// --- R14: two sessions reading the same path name each get their own answer; the handler caches nothing ---

test("RED TEAM (preview R14): two sessions previewing the same path name each get their own text, and the handler writes no storage key, cache entry or IndexedDB record holding preview bytes", { ...T }, async () => {
    const PATH = "attached/h1/notes.txt";
    const A = `session-a-${fresh(16)}`;
    const B = `session-b-${fresh(16)}`;
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    index.ingest(startEvent(OTHER_HASH), { tabId: 2, trusted: true });
    const asked = [];
    const deps = new Proxy({
        runtime: "local", index, ownsRuntime: undefined,
        // The dep is asked per command: each session's hash picks its own text, never a shared key of path alone.
        previewFile: async (...a) => { asked.push(["previewFile", ...a]); return okAnswer(a[0] === HASH ? A : B); },
    }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return undefined; };
        },
    });
    const run = createCommandHandler(deps);
    const writes = [];
    const orig = {
        storage: globalThis.chrome, idb: globalThis.indexedDB, caches: globalThis.caches,
    };
    const scan = (value, label) => {
        const t = typeof value === "string" ? value : JSON.stringify(value ?? "");
        assert.equal(t.includes(A), false, `${label} holds session A's preview bytes`);
        assert.equal(t.includes(B), false, `${label} holds session B's preview bytes`);
    };
    globalThis.indexedDB = { open: (...a) => { writes.push(["indexedDB.open", ...a]); throw new Error("no indexedDB during preview"); } };
    globalThis.caches = { open: async (...a) => { writes.push(["caches.open", ...a]); throw new Error("no caches during preview"); } };
    try {
        const a = await run({ type: "files.preview", session: { runtime: "local", hash: HASH }, path: PATH });
        const b = await run({ type: "files.preview", session: { runtime: "local", hash: OTHER_HASH }, path: PATH });
        assert.deepEqual(a, { ok: true, data: { size: A.length, text: A, read: A.length, stopped: false } });
        assert.deepEqual(b, { ok: true, data: { size: B.length, text: B, read: B.length, stopped: false } });
        assert.equal(JSON.stringify(a).includes(B), false, "session A's answer holds none of session B's text");
        assert.equal(JSON.stringify(b).includes(A), false, "session B's answer holds none of session A's text");
        assert.deepEqual(asked.map((x) => [x[0], x[1]]), [["previewFile", HASH], ["previewFile", OTHER_HASH]], "each command asks the reader with its own session hash");
        assert.equal(writes.length, 0, `a preview wrote to a cache: ${JSON.stringify(writes)}`);
        scan(globalThis.chrome, "chrome");
        scan(globalThis.indexedDB, "indexedDB");
        scan(globalThis.caches, "caches");
    } finally {
        globalThis.chrome = orig.storage; globalThis.indexedDB = orig.idb; globalThis.caches = orig.caches;
    }
});

// --- R10 and R10b: only the preview dep runs; nothing stored or logged carries a preview byte ---

test("RED TEAM (preview R10/R10b): only the preview dep runs, the run's index is unchanged, and no preview byte reaches a refused answer, the console, storage or any other dependency", { ...T }, async () => {
    const PATH = "attached/h1/notes.txt";
    const BYTE = `PREVIEW-BYTE-${fresh(20)}`;
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    const before = JSON.stringify([index.list(), index.backfill(HASH)]);
    const asked = [];
    const deps = new Proxy({
        runtime: "local", index, ownsRuntime: undefined,
        previewFile: async (...a) => { asked.push(["previewFile", ...a]); return okAnswer(`${BYTE}\nsecond line`); },
    }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return undefined; };
        },
    });
    const run = createCommandHandler(deps);
    const spoken = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
    for (const k of Object.keys(orig)) console[k] = (...a) => { spoken.push([k, ...a]); };
    let r, refused;
    try {
        r = await run(preview(PATH));
        refused = await run(preview("attached/h1/missing.txt"), { via: "hub", scopes: ["view"] });
    } finally {
        for (const k of Object.keys(orig)) console[k] = orig[k];
    }
    // Positive control: the answer itself carries the preview's bytes.
    assert.deepEqual(r, { ok: true, data: { size: Buffer.byteLength(`${BYTE}\nsecond line`, "utf8"), text: `${BYTE}\nsecond line`, read: Buffer.byteLength(`${BYTE}\nsecond line`, "utf8"), stopped: false } });
    assert.ok(JSON.stringify(r).includes(BYTE), "control: the answer is where preview bytes go");
    // Only the preview dep ran: no log, housekeeping, storage or event dependency was asked, with or without the bytes.
    assert.deepEqual(asked.map((a) => a[0]), ["previewFile"], "no other dependency of the handler ran");
    assert.equal(JSON.stringify(asked[0]).includes(BYTE), false, "the dep call carries none of the returned preview bytes");
    assert.equal(JSON.stringify([index.list(), index.backfill(HASH)]), before, "a preview changed no run state");
    assert.equal(before.includes(BYTE), false);
    // Nothing logged, refused or errored carries a preview byte.
    assert.equal(JSON.stringify(spoken).includes(BYTE), false, `the console was spoken to with preview bytes: ${JSON.stringify(spoken)}`);
    assert.equal(JSON.stringify(refused).includes(BYTE), false, "the refusal carries a preview byte");
    assert.deepEqual(refused, { ok: false, error: { code: "unsupported", message: PREVIEW_SENTENCE.hub } }, `a hub sender is refused with the hub sentence: ${JSON.stringify(refused)}`);
    assert.equal(asked.length, 1, "only the preview reached the reader; the refused hub command asked no dep");
    assert.equal(asked[0][0], "previewFile", "the one ask is the preview");
    assert.deepEqual(asked[0].slice(1, 3), [HASH, PATH], "the preview dep got the session hash and the path");
    // A throwing reader never puts its own message or any preview byte in the handler's error.
    const throwing = createCommandHandler({ runtime: "local", index, ownsRuntime: undefined, previewFile: async () => { throw new Error(`boom ${BYTE}`); } });
    const e = await throwing(preview(PATH));
    assert.equal(e.ok, false);
    assert.equal(e.error?.code, "unavailable", JSON.stringify(e));
    assert.equal(e.error?.message, PREVIEW_SENTENCE.unavailable, `a throwing reader is answered with PREVIEW_SENTENCE.unavailable: ${JSON.stringify(e)}`);
    assert.equal(JSON.stringify(e).includes(BYTE), false, `error text carries a preview byte: ${JSON.stringify(e)}`);
});
