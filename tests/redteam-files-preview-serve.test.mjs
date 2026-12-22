// redteam-files-preview-serve.test.mjs — RED TEAM for `files.preview`'s offscreen reader and worker relay
// (ml-fs slice 3, PR B; docs/spec/FILE_ATTACHMENTS.md, "The preview"): what a confused session or a hostile file must
// NOT get from the reader-side halves. The reader is a real RangedReader over a source of in-memory bytes, so the hide
// rule and the secret mask are the model's own; the relay is driven through its injected `send`. Written failing-first
// at 94b96ab6, where only the contract's names exist: each row fails on its own assertion (the missing module named,
// or the fixed sentence, the spy count, the answer's shape), never on a comparison with nothing.
// The command handler's refusals are in redteam-files-preview-command.test.mjs; reach is in
// redteam-files-preview-reach.test.mjs; the renderer's whole text form is in redteam-files-preview-renderer.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { RangedReader } from "../src/session/ranged-reader.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { FILE_PREVIEW_MAX } from "../src/session/session-host.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const T = { timeout: 20000 };
const SENTENCES = Object.values(PREVIEW_SENTENCE);
const KINDS = ["invalid", "not-found", "forbidden", "unsupported", "failed", "unavailable"];
const ALPHABET = "BFGHJLPQSUVWXYZ";
/** A distinctive marker generated per run: never a hardcoded secret-like literal. */
const fresh = (len = 16) => Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
const enc = new TextEncoder();
const utf8 = (s) => enc.encode(s);
const sortedKeys = (o) => Object.keys(o).sort();
const repeat = (n, b = 0x61) => new Uint8Array(n).fill(b);
const joinBytes = (...parts) => {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
};

/** Load a module under test, failing the row on its own assertion when it has not landed yet. */
async function load(path, what) {
    try {
        return await import(path);
    } catch (e) {
        assert.fail(`${what} is missing: ${e.message}`);
    }
}
const loadServe = () => load("../src/session/files-preview-serve.ts", "files-preview-serve");
const loadRelay = () => load("../src/sw/sw-files-preview.ts", "sw-files-preview");

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const u32be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = (w, h) => Uint8Array.from([...PNG_SIG, 0, 0, 0, 13, ...utf8("IHDR"), ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0]);
const WEBP_OK = "data:image/webp;base64,AAAA";
const DRAWN = { image: WEBP_OK, width: 1, height: 1 };

/** A real RangedReader over a fake source, with every channel method counted (as redteam-files-thumb-serve's fixture). */
function fixture({ attached = {}, agentSpec = null, forms = [], hidden = () => false, blobError = new Map() } = {}) {
    const stats = {
        opened: 0, disposed: 0, setSession: 0, stat: 0, open: 0, read: 0, readBytes: 0, readReturned: 0,
        readRanges: [], close: 0, blob: 0, agentBlob: 0,
    };
    const contents = new Map();
    const rows = {};
    for (const [session, list] of Object.entries(attached)) {
        rows[session] = list.map((f) => {
            const key = `${session}:${f.handle}:${f.name}`;
            if (f.content !== undefined) contents.set(key, f.content);
            return { handle: f.handle, name: f.name, key, bytes: f.content !== undefined ? f.content.length : f.size, sha256: `sha-${key}`, attachedMs: 5000 };
        });
    }
    const source = {
        attached: async (s) => rows[s] ?? [],
        blob: async (key) => {
            stats.blob++;
            if (blobError.has(key)) throw new Error(blobError.get(key));
            const content = contents.get(key);
            if (content === undefined) throw new Error(`the blob of ${key} was asked and never given`);
            return new Blob([content]);
        },
        secretForms: async () => forms,
    };
    let agent;
    if (agentSpec) {
        const kids = (rel) => Object.keys(agentSpec)
            .filter((k) => k !== rel && (rel === "" ? !k.includes("/") : k.startsWith(`${rel}/`) && !k.slice(rel.length + 1).includes("/")))
            .map((path) => ({ path }));
        agent = {
            children: async (s, rel) => kids(rel),
            node: async (s, rel) => {
                if (!Object.hasOwn(agentSpec, rel)) return null;
                const content = agentSpec[rel];
                return { kind: "file", size: content.length, mtimeMs: 7000, birthtimeMs: 7000, version: `v-${rel}`, blob: rel, path: rel };
            },
            blob: async (key) => { stats.agentBlob++; return new Blob([agentSpec[key]]); },
            usage: async () => 0,
            commit: async () => ({}),
        };
    }
    const reader = new RangedReader({ source, hidden, now: () => 123, ...(agent ? { agent, hiddenAt: snapshotOf(hidden) } : {}) });
    const open = () => {
        const ch = reader.openChannel("files", { formsOnce: true });
        stats.opened++;
        const orig = { setSession: ch.setSession, stat: ch.stat, open: ch.open, read: ch.read, close: ch.close, dispose: ch.dispose };
        ch.setSession = (...a) => { stats.setSession++; return orig.setSession(...a); };
        ch.stat = async (...a) => { stats.stat++; return orig.stat(...a); };
        ch.open = async (...a) => { stats.open++; return orig.open(...a); };
        ch.read = async (fd, pos, len, dest) => {
            stats.read++; stats.readBytes += len; stats.readRanges.push([pos, len]);
            const n = await orig.read(fd, pos, len, dest);
            stats.readReturned += n;
            return n;
        };
        ch.close = async (...a) => { stats.close++; return orig.close(...a); };
        ch.dispose = () => { stats.disposed++; return orig.dispose(); };
        return ch;
    };
    return { stats, reader, open, contents, rows };
}

/** The masked bytes of a file read through a fresh channel of the same reader, as ml.fs.readFile reads them. */
async function readMasked(fx, session, path) {
    const ch = fx.reader.openChannel("files", { formsOnce: true });
    ch.setSession(session);
    const { fd, size } = await ch.open(path);
    const dest = new Uint8Array(size);
    const n = await ch.read(fd, 0, size, dest);
    await ch.close(fd);
    ch.dispose();
    return new TextDecoder().decode(dest.subarray(0, n));
}

/** Wait until `cond` holds, with a bound so a hang is a failure and not a timeout of the whole file. */
async function until(cond, what, ms = 2000) {
    const end = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 1));
    }
}

/** Resolve `promise` within `ms`, else reject naming `what`. */
function within(ms, promise, what) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms); });
    return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
}

const HASH = "c0ffee7e57";

// --- path and max shape: refused before a channel opens ---

test("RED TEAM (preview server): a path not shaped as a file under /files/ or a max that is not a whole number of bytes at least 1 is invalid with its fixed sentence and opens no channel", { ...T }, async () => {
    const mod = await loadServe();
    const files = fixture({ attached: { s1: [{ handle: "h1", name: "notes.txt", content: utf8("hello") }] } });
    const { preview } = mod.filesPreviewServer({ open: files.open });
    const badPaths = ["..", "attached/../agent/x.txt", "agent/./x.txt", "/agent/x.txt", "~/agent/x.txt", "agent/~", "agent\\x.txt", "agent/x\u0000.txt", "agent//x.txt", "agent/x.txt/", "", ".", "x".repeat(4097)];
    for (const path of badPaths) {
        assert.deepEqual(await preview("s1", path), { fail: "invalid", message: PREVIEW_SENTENCE.path }, `path ${JSON.stringify(path).slice(0, 48)}`);
    }
    for (const path of [undefined, null, 5, {}, ["attached/h1/notes.txt"]]) {
        assert.deepEqual(await preview("s1", path), { fail: "invalid", message: PREVIEW_SENTENCE.path }, String(path));
    }
    const badMax = [0, -1, -8, 1.5, 0.5, NaN, Number.POSITIVE_INFINITY, "10", "1024", null, true, {}, []];
    for (const max of badMax) {
        assert.deepEqual(await preview("s1", "attached/h1/notes.txt", max), { fail: "invalid", message: PREVIEW_SENTENCE.max }, String(max));
    }
    assert.equal(files.stats.opened, 0, "a refusal on path or max shape opens no channel");
    assert.equal(files.stats.read, 0, "and reads no byte");
    // Positive control: a well-formed request opens one channel, disposes it, and answers the contract's fields only.
    const r = await preview("s1", "attached/h1/notes.txt");
    assert.deepEqual(r, { ok: { size: 5, text: "hello", read: 5, stopped: false } }, JSON.stringify(r));
    assert.deepEqual(sortedKeys(r.ok), ["read", "size", "stopped", "text"], "the answer carries the contract's fields only");
    assert.equal(files.stats.opened, 1);
    assert.equal(files.stats.disposed, 1);
    assert.equal(JSON.stringify(r).includes("notes.txt") || JSON.stringify(r).includes("h1") || JSON.stringify(r).includes(HASH), false, "the answer carries no name, path or hash");
});

// --- R3: hidden at the call, hidden after the stat, a throwing rule ---

test("RED TEAM (preview server R3): a hidden file, one under a hidden folder, one hidden after the stat and one whose rule threw are forbidden with PREVIEW_SENTENCE.hidden, open and read are never called, and the answer holds no size", { ...T }, async () => {
    const mod = await loadServe();
    const visible = { handle: "h2", name: "visible.txt", content: utf8("visible") };
    const worlds = [
        ["the file", fixture({ attached: { s1: [{ handle: "h1", name: "secret.txt", content: utf8("secret") }, visible] }, hidden: (s, p) => p === "attached/h1/secret.txt" }), "attached/h1/secret.txt"],
        ["its folder", fixture({ attached: { s1: [{ handle: "h3", name: "a.txt", content: utf8("secret") }, visible] }, hidden: (s, p) => p === "attached/h3" || p.startsWith("attached/h3/") }), "attached/h3/a.txt"],
        ["a throwing rule", fixture({ attached: { s1: [{ handle: "h4", name: "throws.txt", content: utf8("secret") }, visible] }, hidden: (s, p) => { if (p === "attached/h4/throws.txt") throw new Error("the hide rules did not load"); return false; } }), "attached/h4/throws.txt"],
    ];
    for (const [what, fx, path] of worlds) {
        const { preview } = mod.filesPreviewServer({ open: fx.open });
        const r = await preview("s1", path);
        assert.deepEqual(r, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }, what);
        assert.equal("data" in r, false, `${what}: no data`);
        assert.equal(/"size"/.test(JSON.stringify(r)), false, `${what}: the refusal carries a size: ${JSON.stringify(r)}`);
        assert.equal(fx.stats.open, 0, `${what}: a hidden file is never opened`);
        assert.equal(fx.stats.read, 0, `${what}: a hidden file is never read`);
        assert.equal(fx.stats.blob, 0, `${what}: its bytes are never asked for`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${what}: the channel is disposed`);
        // Positive control: the visible file in the same world is answered.
        const ok = await preview("s1", "attached/h2/visible.txt");
        assert.deepEqual(ok, { ok: { size: 7, text: "visible", read: 7, stopped: false } }, `${what}: positive control ${JSON.stringify(ok)}`);
    }
    // A rule that flips between stat and open: EACCES at open is the hidden refusal, and nothing is read.
    let calls = 0;
    const raced = fixture({
        attached: { s1: [{ handle: "h1", name: "race.txt", content: utf8("secret") }] },
        hidden: (s, p) => { if (p.endsWith("race.txt")) { calls++; return calls > 1; } return false; },
    });
    const rs = mod.filesPreviewServer({ open: raced.open });
    const race = await rs.preview("s1", "attached/h1/race.txt");
    assert.deepEqual(race, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden });
    assert.equal(raced.stats.open, 1, "the file reached open");
    assert.equal(raced.stats.read, 0, "no byte is read once open says hidden");
    assert.equal(raced.stats.blob, 0, "the blob is not asked once open says hidden");
    assert.equal(raced.stats.disposed, raced.stats.opened);
});

// --- R4 and R9: missing, another session's file, an unknown session ---

test("RED TEAM (preview server R4/R9): a missing file, another session's file and an unknown session are refused not-found with PREVIEW_SENTENCE.noSuchFile and read no byte; an empty or non-string session is unavailable", { ...T }, async () => {
    const mod = await loadServe();
    const fx = fixture({
        attached: {
            s1: [{ handle: "h1", name: "own.txt", content: utf8("own") }],
            s2: [{ handle: "h9", name: "other.txt", content: utf8("other") }],
        },
    });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    for (const [session, path, why] of [
        ["s1", "attached/h1/missing.txt", "a missing file"],
        ["s1", "attached/h9/other.txt", "s1 names s2's handle"],
        ["s2", "attached/h1/own.txt", "s2 names s1's handle"],
        ["ghost-session", "attached/h1/own.txt", "an unknown session names a real handle"],
    ]) {
        const r = await preview(session, path);
        assert.deepEqual(r, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }, why);
        assert.equal("data" in r, false, `${why}: no data`);
        assert.equal(/"size"/.test(JSON.stringify(r)), false, `${why}: the refusal carries a size`);
        assert.equal(fx.stats.open, 0, `${why}: not opened`);
        assert.equal(fx.stats.read, 0, `${why}: not read`);
        assert.equal(fx.stats.blob, 0, `${why}: no blob asked`);
    }
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel was disposed");
    const openedBefore = fx.stats.opened;
    for (const session of ["", 5, undefined, null, {}]) {
        const r = await preview(session, "attached/h1/own.txt");
        assert.deepEqual(r, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, `session ${String(session)}`);
    }
    assert.equal(fx.stats.opened, openedBefore, "an invalid session opens no channel");
    // Positive control: each session reads its own file.
    assert.deepEqual(await preview("s1", "attached/h1/own.txt"), { ok: { size: 3, text: "own", read: 3, stopped: false } });
    assert.equal(fx.stats.disposed, fx.stats.opened);
});

// --- R8 and the refusal shape: directory, shared name, masked name, fixed sentences ---

test("RED TEAM (preview server R8): a directory, a shared shown name and a masked name resolving to no stored file are refused with PREVIEW_SENTENCE's sentences, before any byte, and no refusal carries path, stored name, hash or reader message", { ...T }, async () => {
    const mod = await loadServe();
    const PATH = `SECRET-path-${fresh(10)}.txt`;
    const STORED = `stored-${fresh(10)}`;
    const SHOWN_STORED = `shown-${fresh(10)}`;
    const READER = `reader-internal-${fresh(12)}`;
    const fx = fixture({
        attached: {
            [HASH]: [
                { handle: "hp", name: PATH, content: utf8("secret") },
                { handle: "hm", name: `${STORED}.txt`, content: utf8("masked name") },
                { handle: "hv", name: `${SHOWN_STORED}.txt`, content: utf8("visible name") },
                { handle: "hu", name: "plain.txt", content: utf8("plain") },
                { handle: "hx", name: "broken.txt", content: utf8("broken") },
            ],
        },
        agentSpec: { "AAAA.txt": utf8("a"), "BBBB.txt": utf8("b") },
        forms: [
            { find: STORED, put: "[REDACTED:DB_PASS]" },
            { find: SHOWN_STORED, put: "[REDACTED:VIS]" },
            { find: "AAAA", put: "[R]" },
            { find: "BBBB", put: "[R]" },
            { find: "never-in-a-name", put: "[REDACTED:UNSET]" },
        ],
        hidden: (s, p) => p === `attached/hp/${PATH}` || p === `attached/hm/${STORED}.txt`,
        blobError: new Map([[`${HASH}:hx:broken.txt`, `source-internal-${READER}`]]),
    });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const cases = [
        ["attached/hp", { fail: "invalid", message: PREVIEW_SENTENCE.notAFile }, "a directory"],
        ["agent/[R].txt", { fail: "invalid", message: PREVIEW_SENTENCE.shared }, "a shared shown name"],
        ["attached/hu/[REDACTED:UNSET].txt", { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }, "a marker matching no stored name"],
        [`attached/hp/${PATH}`, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }, "a hidden file"],
        [`attached/hm/[REDACTED:DB_PASS].txt`, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }, "a hidden file named by its shown name"],
        ["attached/hx/broken.txt", { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, "a source blob that throws"],
    ];
    for (const [path, expected, why] of cases) {
        const before = { open: fx.stats.open, read: fx.stats.read, blob: fx.stats.blob };
        const r = await preview(HASH, path);
        assert.deepEqual(r, expected, why);
        const text = JSON.stringify(r);
        for (const [what, value] of [["the path as written", path], ["the filed path", PATH], ["a stored name", STORED], ["the session hash", HASH], ["the reader's message", READER]]) {
            if (typeof value !== "string" || !value) continue;
            assert.equal(text.includes(value), false, `${what} is in the refusal for ${why}: ${text}`);
        }
        if (why === "a source blob that throws") assert.equal(fx.stats.open - before.open, 1, `${why}: opened before its blob threw`);
        else {
            assert.equal(fx.stats.open - before.open, 0, `${why}: nothing opened`);
            assert.equal(fx.stats.read - before.read, 0, `${why}: nothing read`);
        }
        assert.equal(fx.stats.blob - before.blob, why === "a source blob that throws" ? 1 : 0, `${why}: blob calls`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${why}: disposed`);
    }
    // Positive control: the stored name behind a real marker resolves, when the file is not hidden, and its answer
    // names no stored name.
    const good = await preview(HASH, "attached/hv/[REDACTED:VIS].txt");
    assert.deepEqual(good, { ok: { size: 12, text: "visible name", read: 12, stopped: false } });
    for (const stored of [STORED, SHOWN_STORED]) {
        assert.equal(JSON.stringify(good).includes(stored), false, "the answer carries the stored name");
    }
});

// --- every failure kind maps to a fixed PREVIEW_SENTENCE, never the reader's own text ---

test("RED TEAM (preview refusal): every failure kind maps to a fixed PREVIEW_SENTENCE, an unknown kind or an unlisted message becomes the kind's default, and no caller text survives", { ...T }, async () => {
    const mod = await loadServe();
    assert.equal(typeof mod.previewRefusal, "function", "previewRefusal is exported");
    const validPairs = [
        ["invalid", PREVIEW_SENTENCE.path], ["invalid", PREVIEW_SENTENCE.notAFile], ["invalid", PREVIEW_SENTENCE.shared],
        ["invalid", PREVIEW_SENTENCE.max], ["invalid", PREVIEW_SENTENCE.tooLarge],
        ["not-found", PREVIEW_SENTENCE.noSuchFile],
        ["forbidden", PREVIEW_SENTENCE.hidden],
        ["unsupported", PREVIEW_SENTENCE.noRuntime],
        ["unavailable", PREVIEW_SENTENCE.unavailable], ["unavailable", PREVIEW_SENTENCE.busy],
    ];
    for (const [fail, message] of validPairs) {
        assert.deepEqual(mod.previewRefusal(fail, message), { fail, message }, `${fail}: ${message}`);
    }
    const RAW = `RAW-${fresh(16)}`;
    for (const fail of KINDS) {
        const r = mod.previewRefusal(fail, `${RAW} ${HASH}`);
        assert.equal(r.fail, fail, `${fail} stays its kind`);
        assert.ok(SENTENCES.includes(r.message), `${fail}: the message is a fixed PREVIEW_SENTENCE: ${JSON.stringify(r)}`);
        assert.equal(JSON.stringify(r).includes(RAW), false, `${fail}: caller text survived`);
    }
    // A sentence of another kind is not this kind's sentence: the kind's own default stands.
    assert.deepEqual(mod.previewRefusal("forbidden", PREVIEW_SENTENCE.noSuchFile), { fail: "forbidden", message: PREVIEW_SENTENCE.hidden });
    assert.deepEqual(mod.previewRefusal("not-found", PREVIEW_SENTENCE.busy), { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile });
    for (const fail of [undefined, null, 7, true, {}, "weird"]) {
        const r = mod.previewRefusal(fail, PREVIEW_SENTENCE.hidden);
        assert.deepEqual(r, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, `unknown kind ${String(fail)}`);
        assert.deepEqual(mod.previewRefusal(fail, `${RAW}`), { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, `unknown kind with raw text ${String(fail)}`);
    }
    for (const message of [undefined, null, 5, {}, `${RAW}`]) {
        const r = mod.previewRefusal("forbidden", message);
        assert.equal(r.fail, "forbidden");
        assert.ok(SENTENCES.includes(r.message), `message ${String(message)}: ${JSON.stringify(r)}`);
        assert.equal(JSON.stringify(r).includes(RAW), false);
    }
    // The real reader's error on a mapping: a stat or open error code becomes the command's own sentence.
    const channelWith = (errAt, code) => ({
        setSession() {},
        stat: async () => { if (errAt === "stat") throw Object.assign(new Error(`${code}: ${RAW}`), { code, syscall: "stat", path: "/files/raw" }); return { kind: "file", size: 3, mtimeMs: 0, birthtimeMs: 0, hidden: false, readonly: false }; },
        open: async () => { if (errAt === "open") throw Object.assign(new Error(`${code}: ${RAW}`), { code, syscall: "open", path: "/files/raw" }); return { fd: 1, size: 3 }; },
        read: async () => 0, close: async () => {}, dispose() {},
    });
    const expectedByCode = [
        ["stat", "ENOENT", { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }],
        ["stat", "ENOTDIR", { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }],
        ["stat", "EISDIR", { fail: "invalid", message: PREVIEW_SENTENCE.notAFile }],
        ["stat", "EACCES", { fail: "invalid", message: PREVIEW_SENTENCE.shared }],
        ["open", "EACCES", { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }],
        ["stat", "EIO", { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }],
    ];
    for (const [at, code, expected] of expectedByCode) {
        let disposed = 0;
        const ch = channelWith(at, code);
        ch.dispose = () => { disposed++; };
        const srv = mod.filesPreviewServer({ open: () => ch });
        const r = await srv.preview("s1", "attached/h1/x.txt");
        assert.deepEqual(r, expected, `${at} ${code}`);
        assert.equal(JSON.stringify(r).includes(RAW), false, `${at} ${code}: the reader's message reached the client`);
        assert.equal(disposed, 1, `${at} ${code}: channel disposed`);
    }
});

// --- R5: the mask, byte for byte with the model's reader, including at the cut and in binary ---

test("RED TEAM (preview server R5): the preview's text is the reader's masked bytes for the same file and prefix, and a registered value never appears, including one straddling the bound's cut and one in a binary file", { ...T }, async () => {
    const mod = await loadServe();
    const SECRET = fresh(24);
    const forms = [{ find: SECRET, put: "[REDACTED:S]" }];
    // Whole small file: byte-identical to the reader's own masked read, and the value is replaced everywhere.
    const body = `head ${SECRET} tail`;
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "secret.txt", content: utf8(body) }] }, forms });
    const expected = await readMasked(fx, "s1", "attached/h1/secret.txt");
    assert.equal(expected.includes(SECRET), false, "fixture: the reader masks the value");
    assert.ok(expected.includes("*".repeat(SECRET.length)), "fixture: an occurrence without a fake reads as as many stars");
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const r = await preview("s1", "attached/h1/secret.txt");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.ok.text, expected, "the preview's text is byte-identical to the reader's masked text for the same prefix");
    assert.equal(JSON.stringify(r).includes(SECRET), false, "the registered value is in the answer");
    assert.equal(r.ok.size, utf8(body).length);
    assert.equal(r.ok.read, r.ok.size);
    assert.equal(r.ok.stopped, false);

    // Straddling the bound's cut: the value starts inside the read and runs past it; no prefix of it leaks.
    const prefixLen = FILE_PREVIEW_MAX - 7;
    const straddle = joinBytes(repeat(prefixLen), utf8(SECRET), repeat(200, 0x62));
    assert.ok(straddle.length > FILE_PREVIEW_MAX);
    const fxs = fixture({ attached: { s1: [{ handle: "h1", name: "edge.txt", content: straddle }] }, forms });
    const srv = mod.filesPreviewServer({ open: fxs.open });
    const rs = await srv.preview("s1", "attached/h1/edge.txt");
    assert.ok(rs.ok, JSON.stringify(rs).slice(0, 200));
    assert.equal(rs.ok.size, straddle.length);
    assert.equal(rs.ok.read, FILE_PREVIEW_MAX, "the read stops exactly at the bound");
    assert.equal(rs.ok.stopped, true, "the file continues past the bound");
    assert.equal(rs.ok.text, "a".repeat(prefixLen) + "*".repeat(7), "the bytes of the value inside the cut are masked, not its prefix");
    assert.equal(JSON.stringify(rs).includes(SECRET.slice(0, 4)), false, "no prefix of the registered value leaks at the cut");
    assert.ok(fxs.stats.readBytes <= FILE_PREVIEW_MAX, `bytes asked of the store: ${fxs.stats.readBytes}`);
    for (const [pos, len] of fxs.stats.readRanges) assert.ok(pos + len <= FILE_PREVIEW_MAX, `a read past the bound: [${pos}, +${len})`);
    // A requested max below the bound is still answered within the bound and carries none of the value.
    const small = await srv.preview("s1", "attached/h1/edge.txt", 64);
    if (small.ok) {
        assert.ok(Buffer.byteLength(small.ok.text ?? "", "utf8") <= 64, "a 64-byte request reads no more text than the bound on the request");
        assert.equal(JSON.stringify(small).includes(SECRET.slice(0, 4)), false, "no prefix of the value leaks with a small max");
    } else assert.equal(small.fail, "invalid", JSON.stringify(small));

    // A registered value in a binary file: the answer carries no text and none of the value.
    const bin = joinBytes(Uint8Array.from([0, 1, 2]), utf8(SECRET), Uint8Array.from([4, 5, 6]));
    const fxb = fixture({ attached: { s1: [{ handle: "h1", name: "secret.bin", content: bin }] }, forms });
    const b = await mod.filesPreviewServer({ open: fxb.open }).preview("s1", "attached/h1/secret.bin");
    assert.ok(b.ok, JSON.stringify(b));
    assert.equal("text" in b.ok, false, "a binary file's answer carries no text");
    assert.equal(JSON.stringify(b).includes(SECRET), false, "the registered value is in the binary answer");
    assert.ok(fxb.stats.readReturned > 0, "the file was read");
});

// --- R5b: a cut inside a multi-byte character, and the exact bound ---

test("RED TEAM (preview server R5b): a cut inside a multi-byte character drops the incomplete tail with no byte read past the bound, and a file exactly the bound's bytes is whole and not stopped", { ...T }, async () => {
    const mod = await loadServe();
    const B = FILE_PREVIEW_MAX;
    const prefix = "a".repeat(B - 2);
    const content = joinBytes(utf8(prefix), utf8("€"), utf8("tail"));
    assert.ok(content.length > B, "fixture: the file crosses the bound inside the euro sign");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "multi.txt", content }] } });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const r = await preview("s1", "attached/h1/multi.txt");
    assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
    assert.equal(r.ok.size, content.length);
    assert.equal(r.ok.read, B, "the read is the bound's bytes");
    assert.equal(r.ok.stopped, true, "the file continues past the bound");
    assert.equal(r.ok.text, prefix, "the incomplete trailing character is dropped, not replaced");
    assert.equal(r.ok.text.includes("�"), false, "no replacement character is drawn");
    assert.ok(Buffer.byteLength(r.ok.text, "utf8") <= B);
    assert.equal(fx.stats.readReturned, B, "bytes taken from the store: exactly the bound");
    assert.ok(fx.stats.readBytes <= B);
    for (const [pos, len] of fx.stats.readRanges) assert.ok(pos + len <= B, `a read past the bound: [${pos}, +${len})`);
    assert.equal(fx.stats.disposed, fx.stats.opened);
    // Exactly the bound's bytes, ending in a complete multi-byte character: whole, uncut, not stopped.
    const exactText = "a".repeat(B - 3) + "€";
    const exact = utf8(exactText);
    assert.equal(exact.length, B);
    const fxe = fixture({ attached: { s1: [{ handle: "h1", name: "exact.txt", content: exact }] } });
    const e = await mod.filesPreviewServer({ open: fxe.open }).preview("s1", "attached/h1/exact.txt");
    assert.deepEqual(e, { ok: { size: B, text: exactText, read: B, stopped: false } }, "exactly the bound is neither cut nor stopped");
});

// --- R6 and R7: the bound, invalid max, and the binary answer's exact shape ---

test("RED TEAM (preview server R6/R7): the bound is FILE_PREVIEW_MAX, a file one byte over stops at it with no byte past it read, and a binary file answers size, read and stopped only, with text absent", { ...T }, async () => {
    const mod = await loadServe();
    const B = FILE_PREVIEW_MAX;
    assert.ok(Number.isInteger(B) && B > 0, `FILE_PREVIEW_MAX is a positive whole number: ${B}`);
    assert.ok(Number.isInteger(mod.PREVIEW_QUEUE_MAX) && mod.PREVIEW_QUEUE_MAX >= 1, `PREVIEW_QUEUE_MAX: ${mod.PREVIEW_QUEUE_MAX}`);
    assert.ok(Number.isFinite(mod.PREVIEW_READ_TIMEOUT_MS) && mod.PREVIEW_READ_TIMEOUT_MS > 0, `PREVIEW_READ_TIMEOUT_MS: ${mod.PREVIEW_READ_TIMEOUT_MS}`);
    const big = utf8("x".repeat(B + 10));
    const nul = Uint8Array.from([0, 65, 66, 67]);
    const badUtf = Uint8Array.from([0x61, 0xff, 0xfe, 0x62]);
    const bigBin = new Uint8Array(B + 50);
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "big.txt", content: big },
                { handle: "h2", name: "nul.bin", content: nul },
                { handle: "h3", name: "bad.bin", content: badUtf },
                { handle: "h4", name: "big.bin", content: bigBin },
            ],
        },
    });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const measure = async (path, max) => {
        const before = { readBytes: fx.stats.readBytes, readReturned: fx.stats.readReturned, ranges: fx.stats.readRanges.length };
        const r = max === undefined ? await preview("s1", path) : await preview("s1", path, max);
        const ranges = fx.stats.readRanges.slice(before.ranges);
        return { r, readBytes: fx.stats.readBytes - before.readBytes, readReturned: fx.stats.readReturned - before.readReturned, ranges };
    };
    // max past the bound and max absent both read the bound; no byte is asked past it.
    for (const [label, max] of [["max past the bound", B * 4], ["max at the bound", B], ["max absent", undefined]]) {
        const { r, readBytes, readReturned, ranges } = await measure("attached/h1/big.txt", max);
        assert.ok(r.ok, `${label}: ${JSON.stringify(r).slice(0, 120)}`);
        assert.deepEqual([r.ok.size, r.ok.read, r.ok.stopped], [big.length, B, true], label);
        assert.equal(r.ok.text.length, B, `${label}: text is the bound's bytes`);
        assert.equal(readReturned, B, `${label}: read counts the bytes taken from the store`);
        assert.ok(readBytes <= B, `${label}: bytes asked of the store ${readBytes}`);
        for (const [pos, len] of ranges) assert.ok(pos + len <= B, `${label}: a read past the bound [${pos}, +${len})`);
    }
    // Invalid max is refused before a channel opens, whatever the handler might have clamped.
    const openedBefore = fx.stats.opened;
    for (const max of [0, -1, -8, 1.5, 0.5, NaN, Number.POSITIVE_INFINITY, "10", "1024"]) {
        const r = await preview("s1", "attached/h1/big.txt", max);
        assert.deepEqual(r, { fail: "invalid", message: PREVIEW_SENTENCE.max }, String(max));
    }
    assert.equal(fx.stats.opened, openedBefore, "an invalid max opens no channel");
    // Binary by a NUL byte and by invalid UTF-8: the answer is the type's fields only and carries no byte of the file.
    for (const [path, content] of [["attached/h2/nul.bin", nul], ["attached/h3/bad.bin", badUtf]]) {
        const { r, readReturned } = await measure(path);
        assert.ok(r.ok, JSON.stringify(r));
        assert.deepEqual(sortedKeys(r.ok), ["read", "size", "stopped"], `${path}: the binary answer's fields`);
        assert.equal("text" in r.ok, false, `${path}: a binary file has no text field`);
        assert.deepEqual([r.ok.size, r.ok.read, r.ok.stopped], [content.length, content.length, false], path);
        assert.equal(readReturned, r.ok.read, `${path}: read counts bytes taken from the store`);
        for (const v of Object.values(r.ok)) assert.notEqual(typeof v, "string", `${path}: a binary answer carries a string value`);
        assert.equal(/[^\x20-\x7e]/.test(JSON.stringify(r)), false, `${path}: a non-printable byte appears in the answer`);
    }
    // A binary file past the bound: read and stopped are the bound's, text absent.
    const bb = await measure("attached/h4/big.bin");
    assert.ok(bb.r.ok, JSON.stringify(bb.r));
    assert.deepEqual(sortedKeys(bb.r.ok), ["read", "size", "stopped"]);
    assert.deepEqual([bb.r.ok.size, bb.r.ok.read, bb.r.ok.stopped], [bigBin.length, B, true]);
    assert.equal(bb.readReturned, B);
    assert.ok(bb.readBytes <= B);
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel disposed");
});

// --- R11: the flood, and the other reader clients staying answerable ---

test("RED TEAM (preview server R11): a flood past PREVIEW_QUEUE_MAX answers busy at once, files.list, thumbnails and the mount stay answerable, and no channel leaks", { ...T }, async () => {
    const mod = await loadServe();
    const { filesListServer } = await import("../src/session/files-list-serve.ts");
    const { filesThumbServer } = await import("../src/session/files-thumb-serve.ts");
    const plot = png(8, 8);
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "notes.txt", content: utf8("hello") },
                { handle: "h3", name: "plot.png", content: plot },
                { handle: "h2", name: "hidden.txt", content: utf8("hidden") },
            ],
        },
        hidden: (s, p) => p === "attached/h2/hidden.txt",
    });
    let release;
    const gate = new Promise((r) => { release = r; });
    let inRead = 0;
    const open = () => {
        const ch = fx.open();
        const origRead = ch.read;
        ch.read = async (...a) => { inRead++; await gate; return origRead(...a); };
        return ch;
    };
    const { preview } = mod.filesPreviewServer({ open });
    const total = 1 + mod.PREVIEW_QUEUE_MAX + 2;
    // One read in flight first, so the queue count behind it and the over-queue count are exact.
    const first = preview("s1", "attached/h1/notes.txt");
    await until(() => inRead === 1, "the first preview read to be in flight");
    const rest = Array.from({ length: total - 1 }, () => preview("s1", "attached/h1/notes.txt"));
    await until(() => inRead === 1 + mod.PREVIEW_QUEUE_MAX, "the flood to fill the queue");

    // While the previews are blocked, the other reader clients answer within 500 ms.
    const listSrv = filesListServer({ open: () => fx.reader.openChannel("files", { formsOnce: true }), attachedCount: async () => 3 });
    const listed = await within(500, listSrv.list("s1", "attached/h1"), "files.list during the preview flood");
    assert.ok(listed.ok, JSON.stringify(listed));
    assert.ok(listed.ok.entries.some((e) => e.name === "notes.txt" && e.kind === "file"), "files.list listed the same file");
    // The thumbnail opens its own raw channel, outside fx.open's preview counts.
    const thumbSrv = filesThumbServer({ open: () => fx.reader.openChannel("files", { formsOnce: true }), draw: async () => DRAWN });
    const thumb = await within(500, thumbSrv.thumbnail("s1", "attached/h3/plot.png"), "files.thumbnail during the preview flood");
    assert.ok(thumb.ok, JSON.stringify(thumb));
    const mount = await within(500, (async () => {
        const ch = fx.reader.openChannel("files");
        ch.setSession("s1");
        const st = await ch.stat("attached/h1/notes.txt");
        const { fd, size } = await ch.open("attached/h1/notes.txt");
        const dest = new Uint8Array(5);
        const n = await ch.read(fd, 0, 5, dest);
        await ch.close(fd);
        ch.dispose();
        return { st, size, n, text: new TextDecoder().decode(dest) };
    })(), "the Python mount's reader during the preview flood");
    assert.equal(mount.st.size, 5);
    assert.equal(mount.size, 5);
    assert.equal(mount.n, 5);
    assert.equal(mount.text, "hello");

    // Release the reads: the in-flight and queued previews answer; the two over the queue were busy at once.
    release();
    const results = await Promise.all([first, ...rest]);
    const busy = results.filter((r) => !r.ok && r.message === PREVIEW_SENTENCE.busy);
    const oks = results.filter((r) => r.ok);
    assert.equal(busy.length, 2, JSON.stringify(results.map((r) => (r.ok ? "ok" : r.message))));
    assert.equal(oks.length, 1 + mod.PREVIEW_QUEUE_MAX);
    for (const r of busy) assert.deepEqual(r, { fail: "unavailable", message: PREVIEW_SENTENCE.busy });
    for (const r of oks) assert.equal(r.ok.text, "hello");
    assert.equal(fx.stats.opened, 1 + mod.PREVIEW_QUEUE_MAX, "the over-queue requests opened no channel");
    assert.equal(fx.stats.disposed, fx.stats.opened, "every admitted preview disposed its channel");

    // Hidden, missing and a failing reader each dispose their channel too.
    const before = fx.stats.opened;
    let disposed = 0;
    const failing = mod.filesPreviewServer({
        open: () => ({
            setSession() {}, stat: async () => { throw Object.assign(new Error("EIO"), { code: "EIO", syscall: "stat", path: "attached/h1/notes.txt" }); },
            open: async () => { throw new Error("unused"); }, read: async () => 0, close: async () => {}, dispose() { disposed++; },
        }),
    });
    const refused = await Promise.all([
        preview("s1", "attached/h2/hidden.txt"),
        preview("s1", "attached/h1/missing.txt"),
        failing.preview("s1", "attached/h1/notes.txt"),
    ]);
    assert.deepEqual(refused.map((r) => r.fail), ["forbidden", "not-found", "unavailable"]);
    assert.equal(fx.stats.opened - before, 2, "hidden and missing each opened one channel");
    assert.equal(disposed, 1, "the failing reader's channel is disposed");
    assert.equal(fx.stats.disposed, fx.stats.opened, "every refused request disposed its channel");
});

// --- the read timeout: unavailable, disposed, admission freed ---

test("RED TEAM (preview server): a channel wait past readTimeoutMs answers unavailable with PREVIEW_SENTENCE.unavailable, disposes its channel and frees the admission for the next request", { ...T }, async () => {
    const mod = await loadServe();
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "notes.txt", content: utf8("hello") }] } });
    let opened = 0, disposed = 0, closed = 0;
    const hang = {
        setSession() {}, stat: () => new Promise(() => {}),
        open: async () => { throw new Error("unused"); }, read: async () => 0,
        close: async () => { closed++; }, dispose() { disposed++; },
    };
    const { preview } = mod.filesPreviewServer({
        readTimeoutMs: 25,
        open: () => { opened++; return opened === 1 ? hang : fx.open(); },
    });
    const started = Date.now();
    const r = await preview("s1", "attached/h1/notes.txt");
    assert.deepEqual(r, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }, "a stalled stat is unavailable with the fixed sentence");
    assert.ok(Date.now() - started >= 15, "the answer waited for the timeout");
    assert.equal(disposed, 1, "the stalled channel is disposed");
    assert.equal(closed, 0, "a timed-out channel is not waited on again to close");
    assert.equal(JSON.stringify(r).includes("notes.txt"), false);
    // The admission was freed: the next request on the same server is answered, not busy.
    const next = await preview("s1", "attached/h1/notes.txt");
    assert.deepEqual(next, { ok: { size: 5, text: "hello", read: 5, stopped: false } }, JSON.stringify(next));
    assert.equal(opened, 2);
    assert.equal(fx.stats.disposed, fx.stats.opened);
    // The default timeout is exported and positive.
    assert.ok(Number.isFinite(mod.PREVIEW_READ_TIMEOUT_MS) && mod.PREVIEW_READ_TIMEOUT_MS > 0);
});

// --- the relay: rebuilds by field, restates refusals, refuses to pass text it does not know ---

test("RED TEAM (preview relay): previewSessionFile sends FILES_PREVIEW with the session hash, path and max, rebuilds the answer field by field, and replaces any text other than PREVIEW_SENTENCE with the fixed refusal", { ...T }, async () => {
    const mod = await loadServe();
    const { previewSessionFile } = await loadRelay();
    const PATH = `agent/SECRET-${fresh(12)}.txt`;
    const STORED = `stored-${fresh(12)}`;
    const READER = `reader-internal-${fresh(12)}`;
    const msg = { type: "FILES_PREVIEW", session: HASH, path: PATH, max: 64 };
    const relay = async (reply) => {
        const sent = [];
        const rel = await previewSessionFile(HASH, PATH, 64, { send: async (m) => { sent.push(m); return reply; } });
        return { rel, sent };
    };
    const TEXT = fresh(20);
    const ANSWER = { size: 40, text: TEXT, read: 40, stopped: false };
    // Valid text answer with extra fields: rebuilt to the contract's fields only.
    const extra = { ...ANSWER, path: `/files/${PATH}`, name: STORED, detail: READER };
    const ok = await relay({ ok: extra, fail: "forbidden", message: READER });
    assert.deepEqual(ok.sent, [msg], "the relay sends exactly the contract message with the session, path and max");
    assert.deepEqual(ok.rel, { ok: ANSWER }, "the relay rebuilds the text answer field by field");
    assert.deepEqual(sortedKeys(ok.rel.ok), ["read", "size", "stopped", "text"]);
    assert.equal(JSON.stringify(ok.rel).includes(PATH) || JSON.stringify(ok.rel).includes(STORED) || JSON.stringify(ok.rel).includes(READER), false);
    // Valid binary answer: text stays absent, extra fields dropped.
    const binReply = { ok: { size: 9, read: 9, stopped: false, path: PATH, kind: "png", extra: READER } };
    const bin = await relay(binReply);
    assert.deepEqual(bin.rel, { ok: { size: 9, read: 9, stopped: false } }, "the relay rebuilds the binary answer with no text field");
    assert.equal("text" in bin.rel.ok, false);
    assert.deepEqual(sortedKeys(bin.rel.ok), ["read", "size", "stopped"]);
    // Invalid ok shapes: whatever the offscreen document said, a fixed refusal with no marker, never an ok.
    const bads = {
        "a missing size": { read: 4, stopped: false },
        "a negative size": { ...ANSWER, size: -1 },
        "a fractional size": { ...ANSWER, size: 1.5 },
        "a string size": { ...ANSWER, size: "40" },
        "a negative read": { ...ANSWER, read: -1 },
        "a fractional read": { ...ANSWER, read: 2.5 },
        "a string read": { ...ANSWER, read: "40" },
        "a non-boolean stopped": { ...ANSWER, stopped: "false" },
        "a numeric stopped": { ...ANSWER, stopped: 0 },
        "a numeric text": { ...ANSWER, text: 5 },
        "an object text": { ...ANSWER, text: { v: READER } },
        "a null ok": null,
    };
    for (const [why, bad] of Object.entries(bads)) {
        const { rel } = await relay({ ok: bad });
        assert.equal("ok" in rel, false, `${why}: an invalid ok was passed through`);
        assert.ok(KINDS.includes(rel.fail), `${why}: fail kind ${JSON.stringify(rel)}`);
        assert.ok(SENTENCES.includes(rel.message), `${why}: message is a fixed PREVIEW_SENTENCE: ${JSON.stringify(rel)}`);
        const text = JSON.stringify(rel);
        assert.equal(text.includes(PATH) || text.includes(STORED) || text.includes(READER), false, `${why}: the refusal carries a marker: ${text}`);
    }
    // Refusals carrying a sentence the command may carry are kept; any other text becomes the kind's fixed sentence.
    const refusals = [
        [{ fail: "forbidden", message: PREVIEW_SENTENCE.hidden }, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }],
        [{ fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }],
        [{ fail: "invalid", message: PREVIEW_SENTENCE.path }, { fail: "invalid", message: PREVIEW_SENTENCE.path }],
        [{ fail: "invalid", message: PREVIEW_SENTENCE.max }, { fail: "invalid", message: PREVIEW_SENTENCE.max }],
        [{ fail: "unsupported", message: PREVIEW_SENTENCE.noRuntime }, { fail: "unsupported", message: PREVIEW_SENTENCE.noRuntime }],
        [{ fail: "unavailable", message: PREVIEW_SENTENCE.busy }, { fail: "unavailable", message: PREVIEW_SENTENCE.busy }],
        [{ fail: "forbidden", message: `hidden ${PATH} ${STORED} ${READER}` }, { fail: "forbidden", message: PREVIEW_SENTENCE.hidden }],
        [{ fail: "not-found", message: `/files/${PATH}` }, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }],
        [{ fail: "unavailable", message: READER }, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }],
        [{ fail: "weird", message: READER }, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }],
        [{ fail: "weird", message: PREVIEW_SENTENCE.hidden }, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable }],
    ];
    for (const [reply, expected] of refusals) {
        const { rel } = await relay(reply);
        assert.deepEqual(rel, expected, JSON.stringify(reply));
        assert.equal(JSON.stringify(rel).includes(READER) || JSON.stringify(rel).includes(PATH) || JSON.stringify(rel).includes(STORED), false, "a marker is in the relayed refusal");
    }
    // No answer at all: the relay rejects, so the handler answers unavailable.
    for (const reply of [undefined, null, 42, {}]) {
        await assert.rejects(previewSessionFile(HASH, PATH, 64, { send: async () => reply }), (e) => e instanceof Error, `reply ${JSON.stringify(reply)}`);
    }
});

// --- R10/R10b/R14: only the reader runs; two sessions apart; fresh bytes; nothing stored or logged ---

test("RED TEAM (preview server R10/R10b/R14): two sessions previewing the same path name each get their own text, a changed file is read fresh, and no preview byte reaches storage, a cache, IndexedDB or the console", { ...T }, async () => {
    const mod = await loadServe();
    const PATH = "attached/h1/notes.txt";
    const A = `session-a-${fresh(16)}`;
    const B = `session-b-${fresh(16)}`;
    const ERR = `error-byte-${fresh(16)}`;
    const fx = fixture({
        attached: {
            s1: [{ handle: "h1", name: "notes.txt", content: utf8(A) }],
            s2: [{ handle: "h1", name: "notes.txt", content: utf8(B) }],
            s3: [{ handle: "h1", name: "bad.txt", content: utf8("x") }],
        },
        blobError: new Map([["s3:h1:bad.txt", `source-internal-${ERR}`]]),
    });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const writes = [];
    const orig = { chrome: globalThis.chrome, indexedDB: globalThis.indexedDB, caches: globalThis.caches };
    const spoken = [];
    const origConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
    for (const k of Object.keys(origConsole)) console[k] = (...a) => { spoken.push([k, ...a]); };
    try {
        globalThis.indexedDB = { open: (...a) => { writes.push(["indexedDB.open", ...a]); throw new Error("no indexedDB during preview"); } };
        globalThis.caches = { open: async (...a) => { writes.push(["caches.open", ...a]); throw new Error("no caches during preview"); } };
        const a = await preview("s1", PATH);
        const b = await preview("s2", PATH);
        assert.deepEqual(a, { ok: { size: A.length, text: A, read: A.length, stopped: false } });
        assert.deepEqual(b, { ok: { size: B.length, text: B, read: B.length, stopped: false } });
        assert.equal(JSON.stringify(a).includes(B), false, "session s1's answer holds none of s2's text");
        assert.equal(JSON.stringify(b).includes(A), false, "session s2's answer holds none of s1's text");
        // A changed file is read fresh: nothing caches bytes by session and path.
        const A2 = `session-a2-${fresh(16)}`;
        const A2bytes = utf8(A2);
        fx.contents.set("s1:h1:notes.txt", A2bytes);
        fx.rows.s1[0].bytes = A2bytes.length;
        const a2 = await preview("s1", PATH);
        assert.deepEqual(a2, { ok: { size: A2.length, text: A2, read: A2.length, stopped: false } }, "a changed file is read fresh");
        assert.equal(JSON.stringify(a2).includes(A), false, "the old text is gone from the new answer");
        // A failing reader's error text carries no preview byte and reaches no console; refusals carry fixed text.
        const failed = await preview("s3", "attached/h1/bad.txt");
        assert.deepEqual(failed, { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable });
        assert.equal(JSON.stringify(failed).includes(ERR), false, "the error refusal carries the reader's message");
        assert.equal(writes.length, 0, `a preview wrote to a cache or IndexedDB: ${JSON.stringify(writes)}`);
        assert.equal(spoken.length, 0, `a preview spoke to the console: ${JSON.stringify(spoken)}`);
        const scanned = JSON.stringify([globalThis.chrome, globalThis.indexedDB, globalThis.caches, writes, spoken]);
        for (const marker of [A, B, A2, ERR]) assert.equal(scanned.includes(marker), false, `storage, cache or console holds ${JSON.stringify(marker)}`);
    } finally {
        for (const k of Object.keys(origConsole)) console[k] = origConsole[k];
        globalThis.chrome = orig.chrome; globalThis.indexedDB = orig.indexedDB; globalThis.caches = orig.caches;
    }
    assert.equal(fx.stats.disposed, fx.stats.opened);
});

// --- R13: the shelf's server has no host; a root-like path is a store path ---

test("RED TEAM (preview server R13): a path naming a root or folder on the shelf is an ordinary store path, refused not-found with PREVIEW_SENTENCE.noSuchFile and reading no byte", { ...T }, async () => {
    const mod = await loadServe();
    const fx = fixture({
        attached: { s1: [{ handle: "h1", name: "notes.txt", content: utf8("shelf") }] },
        agentSpec: { "out/notes.txt": utf8("agent") },
    });
    const { preview } = mod.filesPreviewServer({ open: fx.open });
    const rootLike = [
        "attached/project/notes.txt", "agent/out/missing.txt", "mounted-root/notes.txt", "files/notes.txt",
        "project/notes.txt", "attached/h1/notes.txt/sub", "out/notes.txt",
    ];
    for (const path of rootLike) {
        const before = { open: fx.stats.open, read: fx.stats.read, blob: fx.stats.blob };
        const r = await preview("s1", path);
        assert.deepEqual(r, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }, `without mount ${JSON.stringify(path)} is a store path and not-found`);
        assert.equal("data" in r, false);
        assert.equal(JSON.stringify(r).includes("notes.txt"), false, "the refusal names the path");
        assert.equal(fx.stats.open - before.open, 0, `${path}: nothing opened`);
        assert.equal(fx.stats.read - before.read, 0, `${path}: nothing read`);
        assert.equal(fx.stats.blob - before.blob, 0, `${path}: no blob asked`);
    }
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel disposed");
    // Positive control: a real store path is answered.
    const good = await preview("s1", "attached/h1/notes.txt");
    assert.deepEqual(good, { ok: { size: 5, text: "shelf", read: 5, stopped: false } });
    // The server's deps carry only the channel opener (and an optional timeout): no host or mount seam exists here.
    const asked = [];
    const deps = new Proxy({ open: fx.open }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return undefined; };
        },
    });
    const spy = mod.filesPreviewServer(deps);
    assert.deepEqual(await spy.preview("s1", "attached/project/notes.txt"), { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile });
    assert.deepEqual(asked, [], `no other dependency was touched: ${JSON.stringify(asked)}`);
});

// --- the command handler in front of the real server: same answer, only hash/path/max passed, nothing stored ---

test("RED TEAM (preview): the handler threads only the session hash, path and clamped max to the server, and its answer carries the preview's text without writing a store", { ...T }, async () => {
    const mod = await loadServe();
    const fx = fixture({ attached: { [HASH]: [{ handle: "h1", name: "notes.txt", content: utf8("hello") }] } });
    const server = mod.filesPreviewServer({ open: fx.open });
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const before = JSON.stringify([index.list(), index.backfill(HASH)]);
    const asked = [];
    const deps = new Proxy({
        runtime: "local", index, ownsRuntime: undefined,
        previewFile: async (...a) => { asked.push(a); return server.preview(...a); },
    }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return undefined; };
        },
    });
    const run = createCommandHandler(deps);
    const session = { runtime: "local", hash: HASH };
    // max past the bound is clamped before the server is asked; the server itself also clamps.
    const over = await run({ type: "files.preview", session, path: "attached/h1/notes.txt", max: FILE_PREVIEW_MAX * 4 });
    assert.deepEqual(over, { ok: true, data: { size: 5, text: "hello", read: 5, stopped: false } });
    assert.equal(asked.length, 1, "one server call");
    assert.equal(asked[0][0], HASH);
    assert.equal(asked[0][1], "attached/h1/notes.txt");
    assert.equal(asked[0][2], FILE_PREVIEW_MAX, "the handler clamps max past the bound before calling the reader");
    // Binary answer reaches the client with no text field.
    const fxBin = fixture({ attached: { [HASH]: [{ handle: "h1", name: "a.bin", content: Uint8Array.from([0, 1, 2]) }] } });
    const bin = await createCommandHandler({ runtime: "local", index, ownsRuntime: undefined, previewFile: async (...a) => mod.filesPreviewServer({ open: fxBin.open }).preview(...a) })({ type: "files.preview", session, path: "attached/h1/a.bin" });
    assert.deepEqual(bin, { ok: true, data: { size: 3, read: 3, stopped: false } });
    assert.equal("text" in bin.data, false);
    assert.equal(JSON.stringify([index.list(), index.backfill(HASH)]), before, "a preview changed no run state");
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel disposed");
});
