// redteam-files-thumb-command.test.mjs — RED TEAM for `files.thumbnail`, slice 1 of docs/spec/FILE_THUMBNAILS.md: what a
// hostile or confused CLIENT must NOT get from the command (the matrix's rows 3 to 7, 11 and 15).
//
// Written failing-first against main (fe6bc582), where the command does not exist: the dispatcher answers every shape
// with `unsupported` "files.thumbnail is not available on this browser yet" (session-commands.ts:1029), so each row is
// `{ todo }` and fails on ITS OWN assertion — the spec's fixed refusal sentence for that input — and not on an import of
// a module slice 1 has not written. The sentences are the spec's own text ("Failures, and their text"); a row that
// compared only the code would pass on any `unsupported`, and one that compared nothing would pass on today's answer.
//
// `world()` plays the offscreen server, as files-list-command.test.mjs plays the reader: the command's server dep is a
// name this pass does not know, so every unknown dep is one stub that records what was asked and answers from `server`.
// When slice 1 lands, its builder wires the real serve module into `world()`; the assertions stay as written. The
// reader-side halves — a channel opened, a byte read, the magic-byte and stat refusals at the READER — are the branch
// rows of this pass, beside slice 1's own tests (FILE_THUMBNAILS.md, "Slices", slice 1).
import { test } from "node:test";
import assert from "node:assert/strict";

import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";

const T = { timeout: 5000 };
const TODO = "slice 1 of FILE_THUMBNAILS.md: `files.thumbnail` has no handler on main (session-commands.ts:1029 answers it as an unknown type)";

/** The spec's fixed sentences (FILE_THUMBNAILS.md, "Failures, and their text"). Binding to the text, not to a code alone,
 *  is what keeps a row from passing on today's generic `unsupported` or on any other one. */
const SENTENCE = {
    path: "path is a file under /files/, written without a leading slash",
    notAFile: "not a file",
    shared: "this file cannot be read: its name is shared by two entries",
    hidden: "this file is hidden",
    noSuchFile: "no such file",
    noRaster: "no thumbnail for this kind of file",
    notDrawn: "the image could not be drawn",
    // the size figure is about the file itself and its formatting is the spec's open detail; the frame it sits in is fixed
    tooLarge: /^too large to preview: \d+(\.\d+)? MB; previews are read up to 20 MB$/,
};

const HASH = "c0ffee7e57";   // distinctive: no refusal may carry it
const SESSION = { runtime: "local", hash: HASH };
const ANSWER = { image: "data:image/webp;base64,AAAA", width: 1, height: 1, source: { width: 1, height: 1, format: "png" }, size: 1, mtimeMs: 1 };
const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null });
const thumb = (path, over = {}) => ({ type: "files.thumbnail", session: SESSION, path, ...over });
/** The answer a server gives for one path, whichever argument position it passes it in. */
const forPath = (answers, otherwise) => (...a) => {
    const hit = a.find((x) => typeof x === "string" && Object.hasOwn(answers, x));
    return hit === undefined ? otherwise : answers[hit];
};

/** A handler over an index holding one session, with every server seam a recording stub. */
function world(server = () => ({ fail: "not-found", message: SENTENCE.noSuchFile })) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    const asked = [];
    // `ownsRuntime` is read for truthiness, so it stays absent: a stub there would make every runtime id ours.
    const deps = new Proxy({ runtime: "local", index, ownsRuntime: undefined }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return server(k, ...a); };
        },
    });
    return { run: createCommandHandler(deps), asked };
}

// --- rows 3 to 6: the input is refused before any server is asked ---

test("RED TEAM (thumbnail): a path that is not a file path under /files/ is invalid with the spec's sentence, and reaches no server", { ...T, todo: TODO }, async () => {
    const { run, asked } = world();
    const bad = [
        "..", "attached/../agent/x.png", "agent/./x.png", "/agent/x.png", "~/agent/x.png", "agent\\x.png",
        "agent/x\u0000.png", "agent//x.png", "agent/x.png/", "", ".", "x".repeat(4097),
    ];
    for (const path of bad) {
        const r = await run(thumb(path));
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "invalid", SENTENCE.path], `path ${JSON.stringify(path)}`);
    }
    assert.deepEqual(asked, [], "a path refused on its shape opens no channel and asks no server");
    // Positive control: a well-formed path is not refused on its shape (today it is the dispatcher's unknown answer).
    const good = await run(thumb("agent/plot.png"));
    assert.notDeepEqual([good.error?.code, good.error?.message], ["invalid", SENTENCE.path], "a well-formed path was refused on its shape");
});

test("RED TEAM (thumbnail): a hidden file, or one under a hidden folder, is forbidden with the spec's sentence, never the reader's message", { ...T, todo: TODO }, async () => {
    const HIDDEN = "agent/.secrets/SECRET-name-7a1b.png";
    const { run } = world(forPath({ [HIDDEN]: { fail: "forbidden", message: SENTENCE.hidden } }, { ok: ANSWER }));
    const r = await run(thumb(HIDDEN));
    assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "forbidden", SENTENCE.hidden]);
    // Positive control: a visible file is answered, so the refusal above is the case and not the stub.
    assert.equal((await run(thumb("agent/visible.png"))).ok, true);
});

test("RED TEAM (thumbnail): a session this device does not hold is not-found with this browser's sentence, and nothing is read", { ...T, todo: TODO }, async () => {
    const { run, asked } = world();
    for (const session of [{ runtime: "elsewhere", hash: HASH }, { runtime: "local", hash: "deadbeef" }]) {
        const r = await run({ type: "files.thumbnail", session, path: "agent/x.png" });
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "not-found", "no such session on this browser"], JSON.stringify(session));
    }
    assert.deepEqual(asked, [], "no session this device does not hold reaches a server");
    // Positive control: the session this device DOES hold is not refused as unknown.
    const mine = await run(thumb("agent/x.png"));
    assert.notDeepEqual([mine.error?.code, mine.error?.message], ["not-found", "no such session on this browser"]);
});

test("RED TEAM (thumbnail): a directory, a shared shown name, and a masked name that resolves to no stored file are refused with the spec's sentences", { ...T, todo: TODO }, async () => {
    const DIR = "agent/plots";
    const SHARED = "attached/h1/SECRET-shared-3c9d.png";
    // A marker is a character class and matches no stored file: an ask with one must not answer as if it had found it.
    const MASKED = "attached/h1/[REDACTED:DB_PASS].png";
    const { run } = world(forPath({
        [DIR]: { fail: "invalid", message: SENTENCE.notAFile },
        [SHARED]: { fail: "invalid", message: SENTENCE.shared },
        [MASKED]: { fail: "not-found", message: SENTENCE.noSuchFile },
    }, { ok: ANSWER }));
    for (const [path, code, message] of [[DIR, "invalid", SENTENCE.notAFile], [SHARED, "invalid", SENTENCE.shared], [MASKED, "not-found", SENTENCE.noSuchFile]]) {
        const r = await run(thumb(path));
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, code, message], path);
    }
    // Positive control: a visible file is answered.
    assert.equal((await run(thumb("agent/visible.png"))).ok, true);
});

// --- row 7: no refusal's text carries what it was given ---

test("RED TEAM (thumbnail): no refusal carries the path, a stored name, the session hash or a reader's message", { ...T, todo: TODO }, async () => {
    const PATH = "agent/SECRET-path-9f3c.png";
    const STORED = "hunter2-stored-7a1b.png";
    const READER = "reader-internal-5d2a";
    const cases = [
        [thumb(PATH), { fail: "forbidden", message: SENTENCE.hidden }, "forbidden", SENTENCE.hidden],
        [thumb(`attached/h1/${STORED}`), { fail: "not-found", message: SENTENCE.noSuchFile }, "not-found", SENTENCE.noSuchFile],
        [thumb("agent/decode-failed.png"), { fail: "failed", message: SENTENCE.notDrawn }, "failed", SENTENCE.notDrawn],
    ];
    for (const [command, answer, code, message] of cases) {
        const { run } = world(() => answer);
        const r = await run(command);
        // The sentence first: today's answer carries none of the four too, so the absences alone would pass on it.
        assert.deepEqual([r.error?.code, r.error?.message], [code, message], command.path);
        const text = JSON.stringify(r);
        assert.equal(text.includes(command.path), false, `the path is in the refusal for ${command.path}`);
        assert.equal(text.includes(PATH), false, `the path is in the refusal for ${command.path}`);
        assert.equal(text.includes(STORED), false, `a stored name is in the refusal for ${command.path}`);
        assert.equal(text.includes(HASH), false, `the session hash is in the refusal for ${command.path}`);
        assert.equal(text.includes(READER), false, `a reader message is in the refusal for ${command.path}`);
    }
});

// --- rows 11 and 15: decided on the file's first bytes and its stat ---

test("RED TEAM (thumbnail): HTML or JavaScript named .png or .jpg is unsupported with the spec's sentence, by magic bytes", { ...T, todo: TODO }, async () => {
    const HTML = "agent/SECRET-page-4a7e.png";
    const SCRIPT = "agent/SECRET-script-6b2f.jpg";
    const { run } = world(forPath({ [HTML]: { fail: "unsupported", message: SENTENCE.noRaster }, [SCRIPT]: { fail: "unsupported", message: SENTENCE.noRaster } }, { ok: ANSWER }));
    for (const path of [HTML, SCRIPT]) {
        const r = await run(thumb(path));
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "unsupported", SENTENCE.noRaster], path);
        assert.notEqual(r.error?.message, "files.thumbnail is not available on this browser yet", "the row cannot pass on the dispatcher's own unsupported");
    }
    // Positive control: a raster named .png is answered, so the refusal above is the bytes and not the extension.
    assert.equal((await run(thumb("agent/plot.png"))).ok, true);
});

test("RED TEAM (thumbnail): a file over the 20 MiB bound is refused on its stat, with the spec's sentence, before a byte is read", { ...T, todo: TODO }, async () => {
    const BIG = "agent/SECRET-big-21mb.png";
    const { run, asked } = world(forPath({ [BIG]: { fail: "invalid", message: "too large to preview: 21.0 MB; previews are read up to 20 MB" } }, { ok: ANSWER }));
    const r = await run(thumb(BIG));
    assert.equal(r.error?.code, "invalid");
    assert.match(r.error?.message, SENTENCE.tooLarge, "the spec's fixed sentence frame, with no reader's message");
    assert.equal(asked.length, 1, "the server is asked once; no second ask read the bytes");
    // Positive control: a small file is answered, so the refusal above is the size and not the stub.
    assert.equal((await run(thumb("agent/small.png"))).ok, true);
});
