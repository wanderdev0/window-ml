// scrub-pipe-mask.test.mjs — a pipe the model writes (fetch_url's `pipe`, `dereference`'s `pipe`) runs over the source
// with every registered value already masked, never over the raw text: a stage that slices, deletes from or measures a
// value (grep -o, sed, wc -c) then meets only its marker, so no fragment and no length of the value reaches the model,
// a minted view or the value store. The worker masks with `forModel` (the config's secrets and the registry, one pass),
// fails closed when those cannot be read, and keeps one execution-log record for the call: the counts of what the mask
// took out of the source, and the key the person reads (`forPerson` of the raw source).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

const T = { timeout: 30000 };

const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: "sk-config-key-0123456789" };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest, _coldRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { forModel, forPerson, forLive, forStored, maskSource, cutSnapshot, forModelMessages } = await import("../src/sw/sw-scrub.ts");
const { TokenStore, derefPipe } = await import("../src/pointers/token-pipe.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { fetchTool } = await import("../src/ml/ml-tool-factories.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
await import("./stub-css.mjs");   // export.ts imports the panel's CSS
const { serializeSession } = await import("../src/sidebar/export/export.ts");

/** A value of characters no marker, filler, note or footer holds, so any of them in a text is a fragment of it. */
const ALPHABET = "§¶¤¦©®°±µ";
const VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const SHORT = "§¶¤¦©®°±";
const NAME = "SEC";
const SLICE = VALUE.slice(5, 9);   // occurs once in VALUE, so grep -o over the raw text prints it once
const MARK = `[REDACTED:${NAME}]`;
const FAILED = "Error: the tool failed (its message could not be checked).";
const leaks = (s) => [...String(s)].some((c) => ALPHABET.includes(c));
/** `text` without the pipe the model wrote: a footer, an ask prompt or an export that quotes the call's own pipe shows
 *  the characters the model typed, which are not the page's. */
const beyond = (text, pipe) => String(text).split(pipe).join("");
const register = (value = VALUE) => _setRegistryForTest([{ name: NAME, value }]);
/** Runs `f` with `value` registered in place of VALUE, restoring VALUE after. */
const under = async (value, f) => { register(value); try { return await f(); } finally { register(); } };
register();

/** The registry and the config made unreadable for `f`, then restored. */
async function unreadable(f) {
    const real = chrome.storage.local.get;
    chrome.storage.local.get = async () => { throw new Error("gone"); };
    _coldRegistryForTest();
    try { return await f(); } finally { chrome.storage.local.get = real; register(); }
}

/** Past the reader's cap of 24,000 characters. */
const FETCH_ASK_CAP = 24100;

/** A body holding the value on one line among filler, `n` filler lines in all. */
const bodyWith = (value = VALUE, n = 3) => `first line\nthe key is ${value} here\n${"filler\n".repeat(n)}`;

// --- dereference: the loop pipes the masked source (the loop's `pipeMask` option, the worker's forModel) ---

const SRC = "a1b2c3f";
/**
 * One `dereference` of a stored fetch_url pointer through `pipe`, in a loop given `pipeMask` (the worker's `maskSource`;
 * absent with `mask: null`).
 * The pointer's whole is `whole`, read from the value store as the worker's run reads it.
 * @returns the DONE event, what the model was sent, the store, and what the worker's hook was handed
 */
async function derefRun(whole, pipe, { mask = maskSource } = {}) {
    const tokenStore = new TokenStore();
    tokenStore.note({ id: SRC, tool: "fetch_url", kind: "text", out: "preview", value: "whole-1", in: "{}", t: 1, step: 1, seq: 1 });
    const emits = [], sent = [], hook = [];
    let turn = 0;
    await runAgentLoop("go", { tools: [{ name: "dereference" }], maxSteps: () => 3, tokenStore, toolTokens: true, runHash: "abc12345", readText: async () => whole, ...(mask ? { pipeMask: mask } : {}) }, {
        callModel: async () => (turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: "dereference", arguments: { token: `@tool:${SRC}`, pipe } }] } : { content: "done", tool_calls: [] }),
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, content) => { m.push({ role: "tool", tool_call_id: call.id, content }); sent.push(content); },
        emit: (ev) => emits.push(ev),
        forModel: async (_n, r, inner, innerScrub) => { hook.push({ result: r, inner, innerScrub }); const m = await forModel(r); return { text: m.text, redactions: m.cuts.length ? m.cuts : undefined }; },
        scrubText: (t, live) => (live ? forLive(t) : forPerson(t)),
        scrubStored: forStored,
    });
    return { done: emits.find((e) => e.tool === "dereference" && e.result != null), sent, tokenStore, hook };
}
/** The views the read minted: every pointer but the source. */
const views = (store) => store.all().filter((v) => v.id !== SRC);

test("dereference: grep -o over a slice of a registered value finds nothing, and no fragment reaches the model or a view", T, async () => {
    const r = await derefRun(bodyWith(), `grep -o '${SLICE}'`);
    assert.equal(r.sent.length, 1);
    assert.ok(!leaks(r.sent[0]), `the model's result: ${JSON.stringify(r.sent[0])}`);
    for (const v of views(r.tokenStore)) assert.ok(!leaks(v.out), `a minted view: ${JSON.stringify(v.out)}`);
});

test("dereference: sed deleting part of a registered value leaves its marker whole, and no fragment", T, async () => {
    const r = await derefRun(bodyWith(), `grep key | sed 's/${VALUE.slice(4, 8)}//'`);
    assert.ok(!leaks(r.sent[0]) && r.sent[0].includes(MARK), `the model's result: ${JSON.stringify(r.sent[0])}`);
    for (const v of views(r.tokenStore)) assert.ok(!leaks(v.out) && v.out.includes(MARK), `the view holds the marker: ${JSON.stringify(v.out)}`);
});

test("dereference: wc -c over a line holding the value counts its marker, so two lengths of value read the same count", T, async () => {
    const counts = [];
    for (const value of [VALUE, SHORT]) {
        register(value);
        // The piped output alone: the line above it describes the stored source (its size included), as every read does.
        try { counts.push((await derefRun(bodyWith(value), "grep key | wc -c")).sent[0].split("\n\n")[1]); } finally { register(); }
    }
    assert.equal(counts[0], counts[1], `the count says nothing of the value's length: ${JSON.stringify(counts)}`);
    assert.ok(counts[0].includes(String(`the key is ${MARK} here`.length)), `the count is the masked line's: ${JSON.stringify(counts[0])}`);
});

test("dereference: a piped result carries no redactions; the hook is handed the source's counts and the person's key of the raw source", T, async () => {
    const whole = bodyWith();
    const r = await derefRun(whole, "grep key");
    assert.equal(r.done.redactions, undefined, "a piped step's text has no cuts of its own: its marker came before the pipe");
    assert.equal(r.hook.length, 1);
    assert.deepEqual(r.hook[0].innerScrub?.counts, { [NAME]: 1 }, `the mask's counts reach the record: ${JSON.stringify(r.hook[0].innerScrub)}`);
    assert.equal(r.hook[0].innerScrub?.key, forPerson(whole), "the record's key is the person's view of the raw source");
});

test("dereference: a source with a forged marker and no value is piped as it is: no redactions and nothing handed to the record", T, async () => {
    const r = await derefRun(`one\nforged ${MARK} here\n`, "grep forged");
    assert.match(r.sent[0], /forged \[REDACTED:SEC\] here/, "control: the forged marker is the page's text, piped as is");
    assert.equal(r.done.redactions, undefined);
    assert.equal(r.hook[0].innerScrub, undefined, "a marker the mask did not write counts nothing");
    const both = await derefRun(`one\nforged ${MARK} here\nreal ${VALUE} here\n`, "grep here");
    assert.deepEqual(both.hook[0].innerScrub?.counts, { [NAME]: 1 }, "only the real value is counted, not the forged marker beside it");
});

/** A GitHub token by shape, registered nowhere: only the model's text masks it. */
const GH_TOKEN = `ghp_${"A1b2C3d4E5".repeat(3)}x9Y8z7`;
const IN_KEY = "config-key-01";   // a registered value lying inside the config apiKey

test("dereference: a source holding the apiKey, a token and a registered value inside the apiKey pipes the model's text; the key is the person's, the counts the model's", T, async () => {
    const raw = `first line\nthe api key is ${sync.apiKey} here\nthe token is ${GH_TOKEN} here\nthe note is ${IN_KEY} here\n`;
    await under(IN_KEY, async () => {
        // The config hit covers the registered form inside the apiKey, so the model's counts and the person's differ.
        const model = await forModel(raw), person = forPerson(raw);
        assert.deepEqual(model.counts, { [NAME]: 1 }, "control: only the note's value is counted for the model; the person's view counts two");
        assert.notEqual(model.text, person, "control: the two views differ");
        const r = await derefRun(raw, "grep here");
        for (const piece of [sync.apiKey.slice(-10), GH_TOKEN.slice(4, 14), GH_TOKEN, IN_KEY])
            assert.ok(!r.sent[0].includes(piece), `the pipe met ${JSON.stringify(piece)}: ${JSON.stringify(r.sent[0])}`);
        assert.ok(r.sent[0].includes(MARK), `the registered value's marker: ${JSON.stringify(r.sent[0])}`);
        for (const [pipe, piece] of [[`grep -o '${sync.apiKey.slice(-8, -3)}'`, sync.apiKey.slice(-8, -3)], [`grep -o '${GH_TOKEN.slice(6, 12)}'`, GH_TOKEN.slice(6, 12)]]) {
            const sliced = await derefRun(raw, pipe);
            assert.ok(!sliced.sent[0].split("\n\n").slice(1).join("\n\n").includes(piece), `${pipe} found a slice: ${JSON.stringify(sliced.sent[0])}`);
        }
        assert.equal(r.hook[0].innerScrub?.key, person, "the record's key is the person's view of the raw source");
        assert.deepEqual(r.hook[0].innerScrub?.counts, model.counts, "the counts are the model's text's");
    });
});

test("dereference: a source with no registered value reads byte for byte as it does with no mask", T, async () => {
    const plain = `first line\nthe key is plain here\n${"filler\n".repeat(3)}`;
    for (const pipe of ["grep key", "grep -o 'pla'", "wc -c", "head 2 | sed 's/first/1st/'"]) {
        const masked = await derefRun(plain, pipe);
        const bare = await derefRun(plain, pipe, { mask: null });
        assert.equal(masked.sent[0], bare.sent[0], `${pipe}: the model's text`);
        assert.deepEqual(views(masked.tokenStore).map((v) => v.out), views(bare.tokenStore).map((v) => v.out), `${pipe}: the minted view`);
        assert.equal(masked.hook[0].innerScrub, undefined, `${pipe}: no record`);
    }
});

test("dereference: secrets that cannot be read fail the read closed: the failure sentence, no pipe run, no view minted", T, async () => {
    const r = await unreadable(() => derefRun(bodyWith(), `grep -o '${SLICE}'`));
    assert.ok(r.sent[0].startsWith(FAILED), `the failure sentence (the loop's own lines may follow it): ${JSON.stringify(r.sent[0])}`);
    assert.ok(!leaks(r.sent[0]));
    assert.deepEqual(views(r.tokenStore), [], "nothing was stored from a read that could not be checked");
});

test("UPGRADE: a whole a fetch stored raw before this change is masked before a pipe reads it", T, async () => {
    // The value store held fetch_url's body as fetched (fetch_url kept `body`, unscrubbed); a run that reads it now pipes
    // the masked text, whatever the store holds.
    const raw = `${"x\n".repeat(3000)}token ${VALUE}\n`;
    const r = await derefRun(raw, `tail 1 | sed 's/^token //' | grep -o '^${VALUE.slice(0, 3)}'`);
    assert.ok(!leaks(r.sent[0]), JSON.stringify(r.sent[0]));
});

test("dereference: neither export of the piped step holds a fragment of the value", T, async () => {
    const pipe = `grep key | sed 's/${VALUE.slice(4, 8)}//'`;
    const r = await derefRun(bodyWith(), pipe);
    const d = r.done;
    const session = { hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [], task: "go", maxSteps: 3,
        steps: [{ step: 1, seq: 1, ts: 1, tool: "dereference", arguments: d.arguments, result: d.result, renderOut: d.renderOut, ...(d.modelResult ? { modelResult: d.modelResult } : {}) }],
        answers: [], summary: "" };
    const json = JSON.stringify(sessionToJson(session));
    assert.ok(!leaks(beyond(json, pipe)) && json.includes(MARK), "the JSON export shows the masked text");
    const { md } = serializeSession(session);
    assert.ok(!leaks(beyond(md, pipe)) && md.includes(MARK), "the Markdown export shows the masked text");
});

test("a pointer read for code (derefPipe, the `ml` wire and the worker's read-only ml) is unchanged: it pipes the text it is given", () => {
    // These hand a value to a script, which the scrub of its own output covers; the model's dereference is the loop's.
    const v = { id: "f00f00f", tool: "fetch_url", kind: "text", out: bodyWith(), t: 1, step: 1 };
    assert.equal(derefPipe(v, "out", `grep -o '${SLICE}'`), SLICE);
});

// --- fetch_url: the tool pipes the masked body (`ToolContext.mask`, the worker's forModel) ---

const URL_ = "https://data.example/report.txt";
/**
 * fetch_url over a fake `ml` whose fetch answers `body`, called with `args` and a context holding `mask` (none with
 * `mask: null`). Records what the reader model and the value store were given.
 */
async function fetchRun(body, args, { mask = maskSource } = {}) {
    const kept = [], asked = [];
    const ml = {
        defineTool: (t) => t,
        fetch: async () => ({ url: URL_, status: 200, ok: true, type: "text", text: body, contentType: "text/plain" }),
        chat: async (prompt) => { asked.push(prompt); return "an answer"; },
        _keepText: async (text) => { kept.push(text); return "vkey-1"; },
    };
    const tool = fetchTool.call(ml);
    const ctx = { hasTool: () => false, ...(mask ? { mask } : {}) };
    const out = await tool.run({ url: URL_, ...args }, ctx);
    return { out, text: typeof out === "string" ? out : out.content, kept, asked };
}

test("fetch_url: grep -o over a slice of a registered value finds nothing, and no fragment reaches the model", T, async () => {
    const pipe = `grep -o '${SLICE}'`;
    const r = await fetchRun(bodyWith(), { pipe });
    assert.ok(!leaks(beyond(r.text, pipe)), JSON.stringify(r.text));
});

test("fetch_url: sed deleting part of a registered value leaves its marker whole", T, async () => {
    const pipe = `grep key | sed 's/${VALUE.slice(4, 8)}//'`;
    const r = await fetchRun(bodyWith(), { pipe });
    assert.ok(!leaks(beyond(r.text, pipe)) && r.text.includes(MARK), JSON.stringify(r.text));
});

test("fetch_url: wc -c and the pipe's footer count the marker, so two lengths of value read the same", T, async () => {
    const texts = [];
    for (const value of [VALUE, SHORT]) {
        register(value);
        try { texts.push((await fetchRun(bodyWith(value), { pipe: "grep key | wc -c" })).text); } finally { register(); }
    }
    assert.equal(texts[0], texts[1], `nothing says the value's length: ${JSON.stringify(texts)}`);
    const lines = [];
    for (const value of [VALUE, SHORT]) {
        register(value);
        try { lines.push((await fetchRun(bodyWith(value), { pipe: "grep key" })).text); } finally { register(); }
    }
    assert.equal(lines[0], lines[1], `the footer's char count is the masked text's: ${JSON.stringify(lines)}`);
});

test("fetch_url: a piped result carries the source's counts and the person's key of the raw body, and no redactions", T, async () => {
    const body = bodyWith();
    const r = await fetchRun(body, { pipe: "grep key" });
    assert.equal(typeof r.out, "object");
    assert.equal(r.out.redactions, undefined, "the marker came before the pipe: no cut of the result's own");
    assert.deepEqual(r.out.scrubbed?.counts, { [NAME]: 1 }, JSON.stringify(r.out.scrubbed));
    assert.equal(r.out.scrubbed?.key, forPerson(body), "the record's key is the person's view of the raw body");
});

test("fetch_url: a body with a forged marker and no value is piped as it is, and carries nothing for the record", T, async () => {
    const r = await fetchRun(`one\nforged ${MARK} here\n`, { pipe: "grep forged" });
    assert.match(r.text, /forged \[REDACTED:SEC\] here/);
    assert.equal(r.out.scrubbed, undefined);
    assert.equal(r.out.redactions, undefined);
    const both = await fetchRun(`one\nforged ${MARK} here\nreal ${VALUE} here\n`, { pipe: "grep here" });
    assert.deepEqual(both.out.scrubbed?.counts, { [NAME]: 1 }, "only the real value is counted");
});

test("fetch_url: a body with no registered value reads byte for byte as it does with no mask, piped or not", T, async () => {
    const plain = `first line\nthe key is plain here\n${"filler\n".repeat(3)}`;
    for (const args of [{}, { pipe: "grep key" }, { pipe: "wc -c" }, { pipe: "grep -o 'pla'" }]) {
        const masked = await fetchRun(plain, args);
        const bare = await fetchRun(plain, args, { mask: null });
        assert.deepEqual(masked.out, bare.out, `${JSON.stringify(args)}: the result`);
    }
});

test("fetch_url: secrets that cannot be read fail a piped fetch closed: the failure sentence, no pipe run, nothing kept", T, async () => {
    const r = await unreadable(() => fetchRun(`${"filler\n".repeat(900)}${bodyWith()}`, { pipe: "grep -v nothing" }));
    assert.equal(r.text, FAILED);
    assert.deepEqual(r.kept, [], "the value store was given nothing");
});

test("fetch_url: a piped body past the preview is kept masked, so the step's pointer reads no fragment", T, async () => {
    const r = await fetchRun(`${"filler\n".repeat(900)}${bodyWith()}`, { pipe: "grep -v nothing" });
    assert.equal(r.kept.length, 1, "control: the piped body is past the preview, so it is kept");
    assert.ok(!leaks(r.kept[0]) && r.kept[0].includes(MARK), "the kept whole is masked");
});

test("fetch_url: ask over a piped body hands the reader the masked text", T, async () => {
    const pipe = `grep key | sed 's/${VALUE.slice(4, 8)}//'`;
    const r = await fetchRun(bodyWith(), { pipe, ask: "what is the key?" });
    assert.equal(r.asked.length, 1);
    assert.ok(!leaks(beyond(r.asked[0], pipe)) && r.asked[0].includes(MARK), JSON.stringify(r.asked[0]));
});

// --- an attached text file: `dereference` of an `@file:` pipes the masked file ---

const { fileId } = await import("../src/pointers/file-pointer.ts");
/**
 * One `dereference` of an attached text file through `pipe`, in a loop given `pipeMask` (absent with `mask: null`).
 * The file's text is `text`, read from the value store as the worker's run reads it.
 * @returns what the model was sent and what the worker's hook was handed
 */
async function fileRun(text, pipe, { mask = maskSource } = {}) {
    const tokenStore = new TokenStore();
    const f = tokenStore.files.note({ id: fileId("abc12345", 1), name: "server.log", type: "text/plain", bytes: text.length, lines: text.split("\n").length, pages: 0, read: 0, turn: 1,
        doc: "doc-1", data: "doc-1", sha256: "s-1", chars: text.length, figures: [], scans: [] });
    const sent = [], hook = [];
    let turn = 0;
    await runAgentLoop("go", { tools: [{ name: "dereference" }], maxSteps: () => 3, tokenStore, toolTokens: true, runHash: "abc12345", readText: async () => text, ...(mask ? { pipeMask: mask } : {}) }, {
        callModel: async () => (turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: "dereference", arguments: { token: `@file:${f.id}`, pipe } }] } : { content: "done", tool_calls: [] }),
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, content) => { m.push({ role: "tool", tool_call_id: call.id, content }); sent.push(content); },
        emit: () => {},
        forModel: async (_n, r, inner, innerScrub) => { hook.push({ result: r, inner, innerScrub }); const m = await forModel(r); return { text: m.text, redactions: m.cuts.length ? m.cuts : undefined }; },
        scrubText: (t, live) => (live ? forLive(t) : forPerson(t)),
        scrubStored: forStored,
    });
    return { sent, hook };
}

test("attached file: grep -o over a slice of a registered value finds nothing, and the mask's take is the call's record", T, async () => {
    const r = await fileRun(bodyWith(), `grep -o '${SLICE}'`);
    assert.equal(r.sent.length, 1);
    assert.ok(!leaks(beyond(r.sent[0], SLICE)) && !r.sent[0].split("\n\n").slice(1).join("\n\n").includes(SLICE), `the model's result: ${JSON.stringify(r.sent[0])}`);
    assert.deepEqual(r.hook[0].innerScrub?.counts, { [NAME]: 1 }, "the mask took the value once");
    assert.equal(r.hook[0].innerScrub?.key, forPerson(bodyWith()), "the key is the raw file's, for the person");
});

test("attached file: grep over the line keeps the marker whole, and hands the worker's count line the one marker shown", T, async () => {
    const r = await fileRun(bodyWith(), "grep key");
    assert.ok(!leaks(r.sent[0]) && r.sent[0].includes(MARK), JSON.stringify(r.sent[0]));
    assert.deepEqual(r.hook[0].innerScrub?.shown, { [NAME]: 1 }, "what the worker's hook counts in the line");
});

test("attached file: secrets that cannot be read fail the read closed: the failure sentence, no pipe run", T, async () => {
    const r = await unreadable(() => fileRun(bodyWith(), "grep key"));
    assert.equal(r.hook[0].result, FAILED, "the tool returned the failure sentence alone");
    assert.ok(r.sent[0].startsWith(FAILED), JSON.stringify(r.sent[0]));
    assert.ok(!leaks(r.sent[0]));
});

test("attached file: no registered value in it, the piped read is byte for byte what it was before the mask", T, async () => {
    const text = "first line\nthe key is plain here\nfiller\n";
    const [a, b] = [await fileRun(text, "grep key"), await fileRun(text, "grep key", { mask: null })];
    assert.equal(a.sent[0], b.sent[0]);
});

// --- a read with no pipe, and the counts the model reads: one masked text (the size-header PR) ---
// A stored whole (fetch_url past its preview, an attached file) is masked once before any read, piped or not: the
// header's chars and lines, the MORE line, the clip and its note, and every line a pipe can address are then counted
// over the same masked text, so no count says how long a registered value is and no cut falls inside one.

const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
const { validate } = await import("./helpers-validate.mjs");
/** The numbers in a dereference header: `text, N chars / M lines`, and the MORE line's count when there is one. */
const headerOf = (sent) => {
    const h = sent.split("\n")[0];
    const m = h.match(/text, (\d+) chars \/ (\d+) lines/);
    const more = h.match(/(\d+) chars MORE/);
    return m ? { chars: Number(m[1]), lines: Number(m[2]), more: more ? Number(more[1]) : 0 } : null;
};
/** What the read returned under its header: the text between the header and the loop's own lines. */
/** The read's text: after the header, before the bracketed notes the loop appends (a view's pointer, the step budget). */
const bodyOf = (sent) => sent.split("\n\n").slice(1).join("\n\n").split("\n\n[")[0];

test("unpiped read: two lengths of value give the same header (chars, lines, MORE) and the same text", T, async () => {
    const [a, b] = [await derefRun(bodyWith(VALUE), ""), await under(SHORT, () => derefRun(bodyWith(SHORT), ""))];
    assert.ok(headerOf(a.sent[0]), a.sent[0]);
    assert.deepEqual(headerOf(a.sent[0]), headerOf(b.sent[0]), `${a.sent[0].split("\n")[0]} | ${b.sent[0].split("\n")[0]}`);
    assert.equal(a.sent[0], b.sent[0]);
});

test("one text: the header's chars and lines are what `type` and `wc -c` read, a value holding a line break included", T, async () => {
    // The dialect addresses lines (head, tail, sed) and measures with wc and type; it has no character offset. So the
    // header names the text those read: a value spanning a line break is one marker, in the header as in a line read.
    const broken = "§¶¤¦\n©®°±µ§¶";
    register(broken);
    try {
        const whole = `first line\nthe key is ${broken} here\nfiller\nlast line`;
        const h = headerOf((await derefRun(whole, "")).sent[0]);
        const typed = bodyOf((await derefRun(whole, "type")).sent[0]);
        assert.equal(typed, `text, ${h.chars} chars / ${h.lines} lines`, "type reads the text the header counts");
        assert.equal(bodyOf((await derefRun(whole, "wc -c")).sent[0]).trim(), String(h.chars), "wc -c counts the header's chars");
        assert.equal(bodyOf((await derefRun(whole, "wc -l")).sent[0]).trim(), String(h.lines), "the value's line break is inside one marker, so wc -l reads the header's lines");
        assert.equal(bodyOf((await derefRun(whole, `head -n ${h.lines} | tail -n 1`)).sent[0]), "last line", "line M is the last line");
        assert.equal(bodyOf((await derefRun(whole, `head -n ${h.lines + 1} | wc -l`)).sent[0]).trim(), bodyOf((await derefRun(whole, `head -n ${h.lines} | wc -l`)).sent[0]).trim(), "there is no line M+1");
    } finally { register(); }
});

test("unpiped read: a whole past the clip counts its note over the masked text, and a value across the raw clip point leaves no fragment", T, async () => {
    const at = (value) => `${"x".repeat(12000 - 5)}${value}\n${"filler\n".repeat(50)}`;
    const [a, b] = [await derefRun(at(VALUE), ""), await under(SHORT, () => derefRun(at(SHORT), ""))];
    assert.ok(!leaks(a.sent[0]) && !leaks(b.sent[0]), `no fragment: ${JSON.stringify(a.sent[0].slice(11950, 12100))}`);
    const note = (s) => s.match(/\[first \d+ of (\d+) chars\]/)?.[1];
    assert.ok(note(a.sent[0]), "the read is clipped");
    assert.equal(note(a.sent[0]), note(b.sent[0]), "the clip note counts the masked whole");
    assert.deepEqual(headerOf(a.sent[0]), headerOf(b.sent[0]));
});

test("unpiped read: the tool's own result is masked and carries the mask's take; the step carries no redactions", T, async () => {
    const r = await derefRun(bodyWith(), "");
    assert.ok(!leaks(r.hook[0].result) && r.hook[0].result.includes(MARK), JSON.stringify(r.hook[0].result));
    assert.deepEqual(r.hook[0].innerScrub?.counts, { [NAME]: 1 }, "the mask took the value once");
    assert.equal(r.hook[0].innerScrub?.key, forPerson(bodyWith()), "the key is the raw whole's, for the person");
    assert.equal(r.done.redactions, undefined, "nothing for the worker's scrub to cut");
});

test("unpiped read: secrets that cannot be read fail the read closed with the pipe's sentence", T, async () => {
    const r = await unreadable(() => derefRun(bodyWith(), ""));
    assert.equal(r.hook[0].result, FAILED, "the tool returned the failure sentence alone");
    assert.ok(!leaks(r.sent[0]));
});

test("unpiped read: a whole with no registered value reads byte for byte as it does with no mask", T, async () => {
    const whole = `first line\nplain\n${"filler\n".repeat(3000)}`;
    const [a, b] = [await derefRun(whole, ""), await derefRun(whole, "", { mask: null })];
    assert.equal(a.sent[0], b.sent[0]);
    assert.equal(a.hook[0].innerScrub, undefined, "no record");
});

test("UPGRADE: a whole a fetch stored raw before this change reads, unpiped, as the same text stored masked", T, async () => {
    // fetch_url kept the body as fetched; the new read masks it, so its header and text are those of the masked whole.
    const raw = `${"x\n".repeat(3000)}token ${VALUE}\n`;
    const [a, b] = [await derefRun(raw, ""), await derefRun(raw.replace(VALUE, MARK), "")];
    assert.ok(!leaks(a.sent[0]));
    assert.equal(a.sent[0], b.sent[0]);
});

test("unpiped read: the step exports with the masked text, both exports, and validates against the export schema", T, async () => {
    const r = await derefRun(bodyWith(), "");
    const d = r.done;
    const session = { hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [], task: "go", maxSteps: 3,
        steps: [{ step: 1, seq: 1, ts: 1, tool: "dereference", arguments: d.arguments, result: d.result, renderOut: d.renderOut, ...(d.modelResult ? { modelResult: d.modelResult } : {}) }],
        answers: [], summary: "" };
    const doc = sessionToJson(session);
    assert.deepEqual(validate(doc, buildSchema()), []);
    const json = JSON.stringify(doc);
    assert.ok(!leaks(json) && json.includes(MARK), "the JSON export shows the masked text");
    const { md } = serializeSession(session);
    assert.ok(!leaks(md) && md.includes(MARK), "the Markdown export shows the masked text");
    assert.equal(d.result, r.sent[0].slice(0, d.result.length), "the step carries what the model was sent");
});

test("UPGRADE: a dereference step saved with redactions, before this change, exports as it did and validates", () => {
    const result = `@tool:${SRC} (fetch_url) — text, 60 chars / 4 lines, captured this step.\n\nthe key is ${MARK} here`;
    const at = result.indexOf(MARK);
    const session = { hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", config: {}, turns: [], task: "go", maxSteps: 3,
        steps: [{ step: 1, seq: 1, ts: 1, tool: "dereference", arguments: { token: `@tool:${SRC}` }, result, redactions: [[at, NAME]] }],
        answers: [], summary: "" };
    const doc = sessionToJson(session);
    assert.deepEqual(validate(doc, buildSchema()), []);
    assert.ok(JSON.stringify(doc).includes(MARK));
    assert.ok(serializeSession(session).md.includes(MARK));
});

test("attached file, unpiped: masked before the clip, so a value across the raw clip point leaves no fragment, and the read carries the mask's take", T, async () => {
    const text = `${"x".repeat(12000 - 5)}${VALUE}\n${"filler\n".repeat(50)}`;
    const r = await fileRun(text, "");
    assert.ok(!leaks(r.sent[0]), JSON.stringify(r.sent[0].slice(11950, 12150)));
    assert.deepEqual(r.hook[0].innerScrub?.counts, { [NAME]: 1 });
    const note = (s) => s.match(/\[first \d+ of (\d+) chars\]/)?.[1];
    assert.equal(note(r.sent[0]), note((await under(SHORT, () => fileRun(text.replace(VALUE, SHORT), ""))).sent[0]), "the clip note counts the masked file");
});

test("attached file, unpiped: secrets that cannot be read fail the read closed", T, async () => {
    const r = await unreadable(() => fileRun(bodyWith(), ""));
    assert.equal(r.hook[0].result, FAILED);
});

test("fetch_url, unpiped past its preview: the stored whole's length it reports is the masked length, and the whole is kept raw", T, async () => {
    const big = (value) => `${"filler line\n".repeat(600)}the key is ${value}\n`;
    const [a, b] = [await fetchRun(big(VALUE), {}), await under(SHORT, () => fetchRun(big(SHORT), {}))];
    assert.equal(typeof a.out.textChars, "number");
    assert.equal(a.out.textChars, b.out.textChars, "two lengths of value report one length");
    assert.equal(a.out.textChars, big(VALUE).replace(VALUE, MARK).length);
    assert.equal(a.kept[0], big(VALUE), "the stored blob stays raw (ruling 133: code reads it faked)");
});

test("fetch_url, unpiped past its preview: secrets that cannot be read fail the fetch closed, with no length to report and nothing kept", T, async () => {
    // textChars is computed only when the whole is kept, and is counted over the masked text; a mask that fails leaves
    // no length (so the loop writes no cut line), and the result is the pipe's failure sentence alone.
    const r = await unreadable(() => fetchRun(`${"filler line\n".repeat(600)}the key is ${VALUE}\n`, {}));
    assert.equal(r.text, FAILED);
    assert.equal(r.out.textChars, undefined, "no length, so no cut line");
    assert.deepEqual(r.kept, [], "the value store was given nothing");
});

test("fetch_url: secrets that cannot be read give a clip no cut, and what it kept never leaves: the failure sentence for the asking model, no request to the reader", T, async () => {
    const body = `${"X".repeat(590)}${VALUE}${"X".repeat(FETCH_ASK_CAP)}`;
    await unreadable(async () => {
        assert.equal(await cutSnapshot(), null, "control: no cut to give the tool");
        const shown = await fetchRun(body, { schema: true });
        assert.ok(shown.text.includes("isn't JSON") && shown.text.includes("[first 600 of"), "control: clipped at the cap");
        assert.equal((await forModel(shown.text)).text, FAILED);
        const { asked } = await fetchRun(body, { ask: "what is it?" });
        assert.ok(asked[0]?.includes("XXXX"), "control: the reader was to be asked over the body");
        await assert.rejects(forModelMessages([{ role: "user", content: asked[0] }]), (e) => !leaks(e.message) && /was not sent/.test(e.message));
    });
});

// --- the worker wires both: the built worker, a run whose model pipes a page holding a registered value ---

const START = "https://site.example/page";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const ALLOW = { id: "p-allow", scope: "global", consumer: "fetch", effect: "allow", source: '(c) => c.host === "data.example"', label: "data.example is fine", origin: "person", created: 1760000000000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A run the worker built on tab 7 whose model calls `calls` in turn, then answers "done"; data.example answers `body`.
 * @returns what each call answered the model, and the run log's scrub records
 */
async function hostRun(calls, body) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let turns = 0, bg;
    const seen = [];
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, indexedDB: new IDBFactory(),
        local: { ml_policies_global: [ALLOW], ml_site_always: ["https://site.example"], ml_secret_registry: [{ name: NAME, value: VALUE }] },
        onFetch: async (call) => {
            if (call.url.startsWith("https://data.example/")) return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/plain" : null) }, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer, body: null };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const next = calls[turns++];
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                if (msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.precheck) return { result: "", precheckFailed: false };
            return { result: "" };
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "read the report", surface: "hud" });
    for (let i = 0; i < 1500 && turns <= calls.length; i++) await sleep(1);
    await sleep(40);
    const results = (seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const records = (await bg.context.__mlRunLog.all()).filter((e) => e.subsystem === "tool" && e.kind === "scrubbed");
    return { results, records };
}

test("the worker's fetch_url pipes the masked body: grep -o finds no fragment, and a kept line carries its marker and its count line, and each call has one record", T, async () => {
    const r = await hostRun([
        { name: "fetch_url", args: { url: "https://data.example/a", pipe: `grep -o '${SLICE}'` } },
        { name: "fetch_url", args: { url: "https://data.example/b", pipe: "grep key" } },
    ], bodyWith());
    assert.equal(r.results.length, 2, JSON.stringify(r.results));
    assert.ok(!leaks(beyond(r.results[0], `grep -o '${SLICE}'`)), `grep -o: ${JSON.stringify(r.results[0])}`);
    assert.ok(!leaks(r.results[1]) && r.results[1].includes(MARK), `grep key: ${JSON.stringify(r.results[1])}`);
    assert.match(r.results[1], /\[1 secret redacted \(SEC\)/, "the count line the model read before this change is still there");
    // Both sources held the value, so each call has its one record, whatever its pipe left of the marker.
    const recs = r.records.filter((e) => e.detail?.tool === "fetch_url" && e.detail?.names === NAME);
    assert.equal(recs.length, 2, `one record per call: ${JSON.stringify(r.records.map((e) => e.detail))}`);
    for (const e of recs) assert.ok(!leaks(e.key) && e.key.includes(MARK), "the record's key masks the value");
});

test("the worker's dereference pipes the masked whole a fetch kept: grep -o finds no fragment", T, async () => {
    const big = `${"filler\n".repeat(900)}${bodyWith()}`;
    const r = await hostRun([
        { name: "fetch_url", args: { url: "https://data.example/big" } },
        { name: "dereference", args: { token: "@tool:fetch_url", pipe: `grep -o '${SLICE}'` } },
    ], big);
    assert.equal(r.results.length, 2, JSON.stringify(r.results.map((s) => s.slice(0, 200))));
    assert.match(r.results[1], /^@tool:\S+ \(fetch_url\) — text, [\d,]+ chars/, `control: the read resolved: ${r.results[1].slice(0, 200)}`);
    assert.match(r.results[1], /MORE than you were shown/, `control: the read is of the stored whole, not the preview: ${r.results[1].slice(0, 200)}`);
    assert.ok(!leaks(r.results[1]), `dereference: ${JSON.stringify(r.results[1].slice(0, 400))}`);
});

// --- the count line after a pipe: markers of each name in the piped output, at most what the mask took from the source ---

/** The model's count line, or null: `[N secret(s) redacted (NAME…)`. */
const countLine = (s) => s.match(/\[(\d+) secrets? redacted \(([^)]*)\)/);
/** One fetch_url through the worker over `body`, piped through `pipe`: what the model read. */
const pipedOnce = async (body, pipe) => (await hostRun([{ name: "fetch_url", args: { url: "https://data.example/c", pipe } }], body)).results[0] ?? "";

test("count line: a pipe that leaves no marker of the name (wc -l) prints no line for it", T, async () => {
    const got = await pipedOnce(bodyWith(), "grep key | wc -l");
    assert.match(got, /\n1\n/, `control: the pipe ran: ${JSON.stringify(got)}`);
    assert.equal(countLine(got), null, `absent, never zero: ${JSON.stringify(got)}`);
});

test("count line: a pipe that cuts the value away (head) prints no line for it", T, async () => {
    const got = await pipedOnce(bodyWith(), "head 1");
    assert.match(got, /first line/, `control: the pipe ran: ${JSON.stringify(got)}`);
    assert.equal(countLine(got), null, JSON.stringify(got));
});

test("count line: a pipe that repeats the marker counts no more than the source held", T, async () => {
    const got = await pipedOnce(bodyWith(), "grep key | sed 's/(.*)/$1 $1/'");
    assert.equal(got.split(MARK).length - 1, 2, `control: the pipe doubled the marker: ${JSON.stringify(got)}`);
    const line = countLine(got);
    assert.ok(line, `a line is printed: ${JSON.stringify(got)}`);
    assert.equal(line[1], "1", "the source held one value, so the count is 1");
});

test("count line, a stated limit: a real value and a forged marker of one name, the pipe keeping only the forged one, prints a count of 1", T, async () => {
    // The count is the markers of the name in the output, capped at what the mask took from the source; it does not track
    // which marker is the mask's through the pipe, so a forged one beside a real one of the same name is counted.
    const got = await pipedOnce(`real ${VALUE} here\nforged ${MARK} here\n`, "grep forged");
    assert.ok(!leaks(got) && got.includes(`forged ${MARK} here`), `control: only the forged line was kept: ${JSON.stringify(got)}`);
    const line = countLine(got);
    assert.ok(line && line[1] === "1" && line[2] === NAME, `the limit as built: ${JSON.stringify(got)}`);
});

test("count line: dereference through the worker prints the same line as fetch_url's pipe", T, async () => {
    const big = `${"filler\n".repeat(900)}${bodyWith()}`;
    const r = await hostRun([
        { name: "fetch_url", args: { url: "https://data.example/big2" } },
        { name: "dereference", args: { token: "@tool:fetch_url", pipe: "grep key" } },
    ], big);
    const viaFetch = await pipedOnce(big, "grep key");
    assert.ok(r.results[1]?.includes(MARK), `control: the read kept the value's line: ${JSON.stringify(r.results[1]?.slice(0, 300))}`);
    const a = countLine(r.results[1] ?? ""), b = countLine(viaFetch);
    assert.ok(a && b, `both sites print a line: ${JSON.stringify([a?.[0], b?.[0]])}`);
    assert.equal(a[0], b[0], "the same line at both sites");
});
