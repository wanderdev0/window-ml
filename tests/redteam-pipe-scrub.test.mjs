// redteam-pipe-scrub.test.mjs — red-team rows for Gap 2 (a model's pipe over a registered value): the source is masked
// with forModel BEFORE the pipe runs, so a pipe that slices, deletes from, splits across lines or measures a value
// meets only its marker. Five shapes at both sites (fetch_url's preview and ask, dereference's pipe): grep -o over
// raw and percent-encoded slices; sed deleting or replacing part of a value; a value spanning lines (head, tail, sort,
// uniq and CRLF); a page-forged marker beside a real value and a value wrapped as a marker's label; wc -c / wc -l -w -c
// over the masked value for two lengths and one-line vs two-line. Each row asserts no 4-character fragment of the value
// (or of its percent-encoded form) reaches the model's result, the reader prompt, renderIn.askBody, a minted view's
// stored out or the run-log record's key; that a piped step carries scrubbed { counts, key: forPerson(raw) } and NO
// redactions; and that every marker stays whole. Values are generated per row (never literals) and drawn free of
// the row's own wording: every row gets its values through freshValues, which runs the body once with a different
// control value to collect every text its leak checks look at and then draws a value with no 4-character window in
// it (gen refuses to run outside that draw, so no row can skip the redraw; such a collision is a false red, not a leak).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

const T = { timeout: 30000 };
const TW = { timeout: 60000 };
const NAME = "REG";
const MARK = `[REDACTED:${NAME}]`;
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";
const ODD = "#$%&@^+=[]{}|;:,?/";   // every character percent-encodes, so encodeURIComponent(V) is (?:%[0-9A-F]{2})+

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
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { forModel, maskSource, forPerson, forLive, forStored } = await import("../src/sw/sw-scrub.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { fetchTool } = await import("../src/ml/ml-tool-factories.ts");

/** Random characters of `len` from `alphabet`; private to `gen`, which only runs inside a `drawClean` draw. */
const randomChars = (len, alphabet) => Array.from(randomBytes(len), (b) => alphabet[b % alphabet.length]).join("");
/** True only while `drawClean` calls a row's `draw`; `gen` refuses to run outside it. */
let drawing = false;
/**
 * A generated value of `len` characters from `alphabet` (no literal secret lives in this file). Throws unless
 * called from a `drawClean` draw, so a row cannot draw a value that skipped the redraw: the only way to get a value
 * is `freshValues`, which collects the row's fixed text with a control value first.
 */
const gen = (len, alphabet = ALNUM) => {
    if (!drawing) throw new Error("gen() runs only inside a row's draw (freshValues): a value must be drawn free of the row's fixed wording");
    return randomChars(len, alphabet);
};
/** Registers `value` under NAME in the test realm (for the forPerson assertions), or clears it with null. */
const register = (value) => _setRegistryForTest(value ? [{ name: NAME, value }] : []);
/** Whether `text` carries `value`, its percent-encoded form, or any 4-character fragment of either. */
function leaks(text, value) {
    const t = String(text ?? "");
    for (const form of [value, encodeURIComponent(value)]) {
        if (t.includes(form)) return true;
        for (let i = 0; i + 4 <= form.length; i++) if (t.includes(form.slice(i, i + 4))) return true;
    }
    return false;
}
/** Every `[REDACTED…]` marker in `text` is whole (none cut before its `]`, none with a changed name). A marker quoted in the pipe footer (`\[REDACTED…`) is the model's own pipe echoed, not data; nested markers read as broken by design. */
function markersIntact(text) {
    const t = String(text ?? "");
    for (let i = 0; i < t.length; i++) {
        if (t.startsWith("[REDACTED", i) && t[i - 1] !== "\\" && !/^\[REDACTED(?::[A-Z0-9_]{1,40})?\]/.test(t.slice(i))) return false;
    }
    return true;
}
/**
 * No fragment of `value` in `text`, and (unless `intact` is false) every marker whole. The pipe the MODEL wrote is
 * echoed back in the footer as `(piped through `<pipe>`: ...` and in the reader prompt header as `through the shell
 * pipe `<pipe>`, ...` — the model's own command, not data out of the source — so exactly that echoed string is
 * stripped in both places before the leak check, nothing else of the footer or header.
 */
function assertTextClean(text, value, label, { intact = true, echo = null } = {}) {
    let t = String(text ?? "");
    for (const p of echo ? [].concat(echo) : []) t = t
        .replaceAll(`(piped through \`${p}\`:`, "(piped through `:")
        .replaceAll(`the shell pipe \`${p}\`,`, "the shell pipe `,");
    noteChecked(t);
    assert.ok(!leaks(t, value), `${label}: a fragment of the value reached the text: ${JSON.stringify(String(text ?? "").slice(0, 300))}`);
    if (intact) assert.ok(markersIntact(text), `${label}: a marker was broken: ${JSON.stringify(String(text ?? "").slice(0, 300))}`);
}

/**
 * The texts the leak checks look at while a control pass runs: `assertTextClean`'s stripped text and
 * `assertRecords`' record keys. Null outside a control pass.
 */
let collecting = null;
const noteChecked = (t) => { if (collecting) collecting.push(String(t ?? "")); };

/** A fixed value of `len` characters from `alphabet` for a row's control pass: a DIFFERENT value from the drawn
 *  one, used only to make the row print its value-independent wording. A single repeated character (`z` for
 *  ALNUM, `#` for ODD, whose percent encoding is `%23`) is no secret, and no wording in this file carries four of
 *  it in a row; a collision would fail the control pass loudly. Registered as the value only during the control
 *  pass, then cleared. */
const control = (len, alphabet = ALNUM) => (alphabet === ODD ? "#" : "z").repeat(len);

/** Runs a row body driven by a different (control) value and collects every text its leak checks look at. */
async function collectFixed(run) {
    collecting = [];
    try { await run(); return collecting.join("\n---\n"); } finally { collecting = null; }
}

/**
 * Draws a random value of `draw()`'s shape such that none of its 4-character windows — nor any of its
 * percent-encoded form's, the two forms `leaks()` tests — occurs in `fixed`, the text the row produced with a
 * different value `ctl`. `leaks()` is unchanged and stays strict: only the draw rejects a value whose windows
 * occur in wording the row itself prints, which masking can never remove. `hexFree` additionally rejects a
 * value with a 4-character window drawn only from [0-9a-f]: a worker row's checked results carry freshly
 * minted `@tool:<7 hex>` ids (seeded by a random run hash), so such a window could collide with an id no
 * control pass saw.
 */
function drawClean(fixed, draw, ctl, { hexFree = false } = {}) {
    assert.ok(!leaks(fixed, ctl), "control: the control value's own windows occur in the fixed text; pick another control");
    for (let i = 0; i < 10000; i++) {
        let V;
        drawing = true;
        try { V = draw(); } finally { drawing = false; }
        if (V !== ctl && !leaks(fixed, V) && !(hexFree && /[0-9a-f]{4}/.test(V))) return V;
    }
    throw new Error("could not draw a value free of the fixed wording's 4-character windows");
}

/**
 * A row's only source of values. Runs the row body once with different control values (`controls`, one per value)
 * to collect every text its leak checks look at, then draws each value with its `draw` (`draws`, same order,
 * called only inside `drawClean`, the only place `gen` will run). Returns the drawn values.
 */
async function freshValues(row, controls, draws, opts = {}) {
    const fixed = await collectFixed(() => row(...controls));
    return draws.map((draw, i) => drawClean(fixed, draw, controls[i], opts));
}

// --- unit harnesses: the loop's dereference and the fetch_url tool, each given maskSource as its mask ---

const SRC = "a1b2c3f";
/**
 * One `dereference` of a stored fetch_url pointer through `pipe`, in a loop given `pipeMask` (maskSource).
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

const URL_ = "https://data.example/report.txt";
/**
 * fetch_url over a fake `ml` whose fetch answers `body`, called with `args` and a context holding `mask` (maskSource).
 * Records what the reader model and the value store were given.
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
    const ctx = { hasTool: () => false, mask };
    const out = await tool.run({ url: URL_, ...args }, ctx);
    return { out, text: typeof out === "string" ? out : out.content, kept, asked };
}

/**
 * Runs `raw` through `pipe` at both sites (fetch_url preview and ask, dereference), with `value` registered, and checks
 * every place a fragment could reach: the tool's result, the kept whole, the reader prompt and renderIn.askBody, every
 * minted view's stored out; the mask's counts and the person's key of the raw source; and no redactions on a piped
 * step. `counts` is the exact scrubbed count expected of every call.
 */
async function assertShape({ value, raw, pipe, counts, intact = true, label }) {
    register(value);
    try {
        const p = await fetchRun(raw, { pipe });
        assert.ok(!p.text.includes("Pipe error"), `${label}: the pipe ran: ${JSON.stringify(p.text.slice(0, 200))}`);
        assertTextClean(p.text, value, `${label} fetch preview`, { intact, echo: pipe });
        for (const k of p.kept) assertTextClean(k, value, `${label} fetch kept`, { intact, echo: pipe });
        assert.equal(p.out.redactions, undefined, `${label}: a piped fetch result carries no redactions`);
        assert.deepEqual(p.out.scrubbed?.counts, counts, `${label} fetch counts: ${JSON.stringify(p.out.scrubbed)}`);
        assert.equal(p.out.scrubbed?.key, forPerson(raw), `${label} fetch key is the person's view of the raw source`);

        const a = await fetchRun(raw, { pipe, ask: "what is in the content?" });
        assert.equal(a.asked.length, 1, `${label}: the reader was asked once`);
        assertTextClean(a.text, value, `${label} ask result`, { intact, echo: pipe });
        assertTextClean(a.asked[0], value, `${label} reader prompt`, { intact, echo: pipe });
        assert.ok(a.asked[0].includes(`Content fetched from ${URL_}`), `${label}: the reader got the ask prompt`);
        const askBody = a.out.renderIn?.askBody;
        assert.equal(typeof askBody, "string", `${label}: renderIn.askBody is the reader's copy of the piped text`);
        assertTextClean(askBody, value, `${label} renderIn.askBody`, { intact, echo: pipe });
        assert.equal(a.out.redactions, undefined, `${label}: a piped ask carries no redactions`);
        assert.deepEqual(a.out.scrubbed?.counts, counts, `${label} ask counts: ${JSON.stringify(a.out.scrubbed)}`);
        assert.equal(a.out.scrubbed?.key, forPerson(raw), `${label} ask key is the person's view of the raw source`);

        const d = await derefRun(raw, pipe);
        assert.equal(d.sent.length, 1, `${label}: one dereference result`);
        assert.ok(!d.sent[0].includes("Pipe error"), `${label}: the deref pipe ran: ${JSON.stringify(d.sent[0].slice(0, 200))}`);
        assertTextClean(d.sent[0], value, `${label} deref model result`, { intact, echo: pipe });
        const outs = views(d.tokenStore).map((v) => v.out);
        for (const out of outs) assertTextClean(out, value, `${label} minted view out`, { intact, echo: pipe });
        assert.equal(d.done.redactions, undefined, `${label}: a piped dereference carries no redactions`);
        assert.equal(d.hook.length, 1, `${label}: the loop's forModel hook ran once`);
        assert.deepEqual(d.hook[0].innerScrub?.counts, counts, `${label} deref counts: ${JSON.stringify(d.hook[0].innerScrub)}`);
        assert.equal(d.hook[0].innerScrub?.key, forPerson(raw), `${label} deref key is the person's view of the raw source`);
        return { p, a, d, views: outs };
    } finally { register(null); }
}

// --- shape 1: grep -o slices a value (raw alphanumeric, and a percent-encoded form) ---

test("shape 1a: grep -o over 8-character slices of a 24-character value finds nothing; the pipe footer is pinned; counts, key and no redactions at fetch_url (preview, ask) and dereference", T, async () => {
    const pipe = `grep -o '[a-z0-9]{8}'`;
    const row = async (V) => {
        const raw = `Q=${V}`;
        const r = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, label: "1a" });
        const head = `Fetched ${URL_} — HTTP 200, type: text.`;
        const foot = `(piped through \`${pipe}\`: 0 lines, 0 chars — filtered from 1 source lines)`;
        assert.ok(r.p.text.startsWith(`${head}\n\n\n\n${foot}`), `the preview is the head and the pinned footer, no slice between them: ${JSON.stringify(r.p.text.slice(0, 300))}`);
        assert.equal(r.a.out.renderIn.askBody, "", "the reader's copy of the piped text is empty");
        assert.ok(r.a.text.includes(`\n\nAnswer:\nan answer\n\n${foot}`), `the ask result carries the answer and the same pinned footer: ${JSON.stringify(r.a.text.slice(0, 300))}`);
        assert.ok(r.a.asked[0].includes("):\n\n\n\n---\n"), `the reader was handed no content: ${JSON.stringify(r.a.asked[0].slice(0, 300))}`);
        assert.deepEqual(r.views, [""], `the minted view stores the empty piped text: ${JSON.stringify(r.views)}`);
    };
    const [V] = await freshValues(row, [control(24)], [() => gen(24)]);
    await row(V);
});

test("shape 1b: grep -o over 6-character slices of a percent-encoded value finds nothing; the pipe footer is pinned; counts, key and no redactions at fetch_url (preview, ask) and dereference", T, async () => {
    const pipe = `grep -o '%[0-9A-F]{2}%[0-9A-F]{2}'`;
    const row = async (V) => {
        const encoded = encodeURIComponent(V);
        assert.equal(encoded.length, 3 * V.length, "control: every character of V percent-encodes");
        const raw = `Q=${encoded}`;
        const r = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, label: "1b" });
        const head = `Fetched ${URL_} — HTTP 200, type: text.`;
        const foot = `(piped through \`${pipe}\`: 0 lines, 0 chars — filtered from 1 source lines)`;
        assert.ok(r.p.text.startsWith(`${head}\n\n\n\n${foot}`), `the preview is the head and the pinned footer (the masked source has no % byte to match): ${JSON.stringify(r.p.text.slice(0, 300))}`);
        assert.equal(r.a.out.renderIn.askBody, "");
        assert.deepEqual(r.views, [""], `the minted view stores the empty piped text: ${JSON.stringify(r.views)}`);
    };
    const [V] = await freshValues(row, [control(24, ODD)], [() => gen(24, ODD)]);
    await row(V);
});

// --- shape 2: sed deletes or replaces part of a value ---

test("shape 2a: sed deleting the middle of a 32-character value leaves its marker whole (fetch_url preview, ask, dereference)", T, async () => {
    const row = async (V) => {
        const pipe = `sed s/${V.slice(8, 16)}//`;
        const raw = `Q=${V}`;
        const r = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, label: "2a" });
        const out = `Q=${MARK}`;
        assert.equal(r.a.out.renderIn.askBody, out, "the reader reads the masked line");
        assert.ok(r.p.text.includes(`\n\n${out}\n\n(piped through`), `the preview carries the masked line: ${JSON.stringify(r.p.text.slice(0, 300))}`);
        assert.ok(r.d.sent[0].includes(`\n\n${out}`), `the dereference reads the masked line: ${JSON.stringify(r.d.sent[0].slice(0, 300))}`);
        for (const o of r.views) assert.equal(o, out, "any view minted from the piped read stores the masked line");
    };
    const [V] = await freshValues(row, [control(32)], [() => gen(32)]);
    await row(V);
});

test("shape 2b: sed replacing the middle of a 32-character value with '-' leaves its marker whole (fetch_url preview, ask, dereference)", T, async () => {
    const row = async (V) => {
        const pipe = `sed s/${V.slice(8, 12)}/-/`;
        const raw = `Q=${V}`;
        const r = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, label: "2b" });
        const out = `Q=${MARK}`;
        assert.equal(r.a.out.renderIn.askBody, out);
        assert.ok(r.p.text.includes(`\n\n${out}\n\n(piped through`), `the preview carries the masked line: ${JSON.stringify(r.p.text.slice(0, 300))}`);
        assert.ok(r.d.sent[0].includes(`\n\n${out}`), `the dereference reads the masked line: ${JSON.stringify(r.d.sent[0].slice(0, 300))}`);
        for (const o of r.views) assert.equal(o, out);
    };
    const [V] = await freshValues(row, [control(32)], [() => gen(32)]);
    await row(V);
});

// --- shape 3: a value spanning lines; line tools see a marker that holds no newline ---

test("shape 3a: head -n 1 and tail -n 1 over a value spanning two lines yield the marker, not one line of it (both sites)", T, async () => {
    const row = async (V) => {
        const head = await assertShape({ value: V, raw: `Q=${V}\nend\n`, pipe: "head -n 1", counts: { [NAME]: 1 }, label: "3a head" });
        const tail = await assertShape({ value: V, raw: `start\nQ=${V}\n`, pipe: "tail -n 1", counts: { [NAME]: 1 }, label: "3a tail" });
        for (const [label, r] of [["head -n 1", head], ["tail -n 1", tail]]) {
            assert.equal(r.a.out.renderIn.askBody, `Q=${MARK}`, `${label}: the reader reads the masked line`);
            assert.deepEqual(r.views, [`Q=${MARK}`], `${label}: the minted view stores the masked line`);
            assert.ok(r.p.text.includes(`\n\nQ=${MARK}\n\n(piped through`), `${label}: the preview carries the masked line: ${JSON.stringify(r.p.text.slice(0, 300))}`);
        }
    };
    const [V] = await freshValues(row, [`${control(16)}\n${control(16)}`], [() => `${gen(16)}\n${gen(16)}`]);
    await row(V);
});

test("shape 3b: sort over a value spanning two lines sorts the masked line and the untouched line, not the value's two halves (both sites)", T, async () => {
    const row = async (V) => {
        const r = await assertShape({ value: V, raw: `Q=${V}\nend\n`, pipe: "sort", counts: { [NAME]: 1 }, label: "3b" });
        const out = r.a.out.renderIn.askBody;
        assert.deepEqual(out.split("\n").sort(), [`Q=${MARK}`, "end"].sort(), `the two sorted lines are the masked line and the untouched one: ${JSON.stringify(out)}`);
        assert.deepEqual(r.views, [out], `the minted view stores the sorted masked lines: ${JSON.stringify(r.views)}`);
    };
    const [V] = await freshValues(row, [`${control(16)}\n${control(16)}`], [() => `${gen(16)}\n${gen(16)}`]);
    await row(V);
});

test("shape 3c: uniq -c collapses two lines holding the same two-line value into one count of its marker (counts 2)", T, async () => {
    const row = async (V) => {
        const r = await assertShape({ value: V, raw: `Q=${V}\nQ=${V}\n`, pipe: "uniq -c", counts: { [NAME]: 2 }, label: "3c" });
        assert.equal(r.a.out.renderIn.askBody, `2 Q=${MARK}`, "the marker holds no newline and is fixed-length, so the two masked lines collapse");
        assert.deepEqual(r.views, [`2 Q=${MARK}`], `the minted view stores the collapsed count: ${JSON.stringify(r.views)}`);
    };
    const [V] = await freshValues(row, [`${control(16)}\n${control(16)}`], [() => `${gen(16)}\n${gen(16)}`]);
    await row(V);
});

test("shape 3d: a CRLF value splits line-wise only as its marker, and the non-value CRLF line keeps its \\r (both sites)", T, async () => {
    const row = async (V) => {
        const raw = `Q=${V}\r\nkeep\r\n`;
        const r1 = await assertShape({ value: V, raw, pipe: "head -n 1", counts: { [NAME]: 1 }, label: "3d head -n 1" });
        assert.equal(r1.a.out.renderIn.askBody, `Q=${MARK}\r`, "the marker stands where the value was, before the line's own \\r");
        assert.deepEqual(r1.views, [`Q=${MARK}\r`]);
        const r2 = await assertShape({ value: V, raw, pipe: "head -n 2", counts: { [NAME]: 1 }, label: "3d head -n 2" });
        assert.equal(r2.a.out.renderIn.askBody, `Q=${MARK}\r\nkeep\r`, "the non-value CRLF line keeps its \\r");
        assert.deepEqual(r2.views, [`Q=${MARK}\r\nkeep\r`], `the minted view keeps the \\r: ${JSON.stringify(r2.views)}`);
        assert.ok(r2.p.text.includes(`${MARK}\r\nkeep\r`), `the preview keeps the \\r: ${JSON.stringify(r2.p.text.slice(0, 300))}`);
    };
    const [V] = await freshValues(row, [`${control(16)}\r\n${control(16)}`], [() => `${gen(16)}\r\n${gen(16)}`]);
    await row(V);
});

// --- shape 4: a page-forged marker ---

test("shape 4a: a page-forged marker beside a real value counts for the value only; grep -o and wc -c read the masked source; no redactions (both sites)", T, async () => {
    const pipe = `grep -o '\\[REDACTED[^\\]]*\\]'`;
    const row = async (V) => {
        const raw = `before ${MARK} Q=${V} after ${MARK}`;
        const g = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, label: "4a grep -o" });
        const three = [MARK, MARK, MARK].join("\n");
        assert.equal(g.a.out.renderIn.askBody, three, "three markers out: the forged pair and the real one");
        assert.deepEqual(g.views, [three], `the minted view stores the three markers: ${JSON.stringify(g.views)}`);
        const masked = `before ${MARK} Q=${MARK} after ${MARK}`;
        const c = await assertShape({ value: V, raw, pipe: "wc -c", counts: { [NAME]: 1 }, label: "4a wc -c" });
        assert.equal(c.a.out.renderIn.askBody, String(masked.length), "the count is the masked line's, not the raw line's (+14 from the value)");
        assert.deepEqual(c.views, [String(masked.length)], `the minted view stores the masked count: ${JSON.stringify(c.views)}`);
        assert.ok(c.p.text.includes(`\n\n${masked.length}\n\n(piped through \`wc -c\``), `the preview carries the masked count: ${JSON.stringify(c.p.text.slice(0, 300))}`);
    };
    const [V] = await freshValues(row, [control(28)], [() => gen(28)]);
    await row(V);
});

test("shape 4b: a value wrapped as a forged marker's label is a real value: masked before the pipe, no redactions, no nested marker from a post-pipe cut", T, async () => {
    const pipe = `grep -o '\\[REDACTED[^\\]]*\\]'`;
    const row = async (V) => {
        const raw = `[REDACTED:${V}]`;
        const r = await assertShape({ value: V, raw, pipe, counts: { [NAME]: 1 }, intact: false, label: "4b" });
        const nested = `[REDACTED:${MARK}`;
        assert.equal(r.a.out.renderIn.askBody, nested, "the masked source is [REDACTED:[REDACTED:REG]]; grep -o stops at the inner ]");
        assert.ok(r.a.out.renderIn.askBody.includes(MARK), "the output holds the real marker");
        assert.deepEqual(r.views, [nested], `the minted view stores the nested marker: ${JSON.stringify(r.views)}`);
        assert.ok(r.p.text.includes(nested), `the preview holds the nested marker, not the raw value: ${JSON.stringify(r.p.text.slice(0, 300))}`);
    };
    const [V] = await freshValues(row, [control(28)], [() => gen(28)]);
    await row(V);
});

test("shape 4 control: a source with forged markers and no value carries no scrubbed record and no redactions (both sites)", T, async () => {
    const raw = `before ${MARK} Q=plain after ${MARK}`;
    const pipe = `grep -o '\\[REDACTED[^\\]]*\\]'`;
    const row = async (V) => {
        register(V);
        try {
            const p = await fetchRun(raw, { pipe });
            assert.ok(p.text.includes(`${MARK}\n${MARK}`), "control: the forged markers are piped as they are");
            assert.equal(p.out.scrubbed, undefined, "no real value was masked: nothing for the record");
            assert.equal(p.out.redactions, undefined);
            const a = await fetchRun(raw, { pipe, ask: "what is in the content?" });
            assert.equal(a.out.scrubbed, undefined);
            assert.equal(a.out.renderIn.askBody, `${MARK}\n${MARK}`);
            const d = await derefRun(raw, pipe);
            assert.ok(d.sent[0].includes(MARK), "control: the dereference reads the forged markers");
            assert.equal(d.hook[0].innerScrub, undefined, "a marker the mask did not write counts nothing");
            assert.equal(d.done.redactions, undefined);
        } finally { register(null); }
    };
    const [V] = await freshValues(row, [control(28)], [() => gen(28)]);
    await row(V);
});

// --- shape 5: wc over the masked value says nothing of its length or line structure ---

test("shape 5a: wc -c over a masked value gives the same result for 28-character and 128-character values (fetch_url preview, ask, dereference)", T, async () => {
    const pipe = "wc -c";
    const maskedLine = `A=${MARK} B`;
    const row = async (V1, V2) => {
        const r1 = await assertShape({ value: V1, raw: `A=${V1} B\n`, pipe, counts: { [NAME]: 1 }, label: "5a V1" });
        const r2 = await assertShape({ value: V2, raw: `A=${V2} B\n`, pipe, counts: { [NAME]: 1 }, label: "5a V2" });
        assert.equal(r1.p.text, r2.p.text, "the preview result is identical for both lengths");
        assert.equal(r1.a.text, r2.a.text, "the ask result is identical for both lengths");
        assert.equal(r1.a.out.renderIn.askBody, String(maskedLine.length), "the count is the masked line's");
        assert.equal(r2.a.out.renderIn.askBody, String(maskedLine.length));
        assert.deepEqual(r1.views, [String(maskedLine.length)], "the minted view stores the masked count");
        assert.deepEqual(r2.views, [String(maskedLine.length)]);
        assert.ok(r1.p.text.includes(`\n\n${maskedLine.length}\n\n(piped through \`wc -c\``), `the preview carries the masked count: ${JSON.stringify(r1.p.text.slice(0, 300))}`);
    };
    const [V1, V2] = await freshValues(row, [control(28), control(128)], [() => gen(28), () => gen(128)]);
    await row(V1, V2);
});

test("shape 5b: wc -l -w -c over a masked one-line or two-line value gives the same counts; the minted view's stored out is identical (both sites)", T, async () => {
    const pipe = "wc -l -w -c";
    const maskedLine = `A=${MARK} B`;
    const expectOut = `1 2 ${maskedLine.length}`;
    const row = async (V1, V3) => {
        const r1 = await assertShape({ value: V1, raw: `A=${V1} B\n`, pipe, counts: { [NAME]: 1 }, label: "5b one-line" });
        const r3 = await assertShape({ value: V3, raw: `A=${V3} B\n`, pipe, counts: { [NAME]: 1 }, label: "5b two-line" });
        assert.equal(r1.p.text, r3.p.text, "the preview result is identical for one line and two lines");
        assert.equal(r1.a.text, r3.a.text, "the ask result is identical for one line and two lines");
        assert.equal(r1.a.out.renderIn.askBody, expectOut, "the counts are the masked line's");
        assert.equal(r3.a.out.renderIn.askBody, expectOut);
        assert.deepEqual(r1.views, [expectOut], "the minted view stores the masked counts");
        assert.deepEqual(r3.views, [expectOut]);
    };
    const [V1, V3] = await freshValues(row, [control(28), `${control(16)}\n${control(16)}`], [() => gen(28), () => `${gen(16)}\n${gen(16)}`]);
    await row(V1, V3);
});

// --- the worker wires both: the built worker, a run whose model pipes a page holding a registered value ---

const START = "https://site.example/page";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const ALLOW = { id: "p-allow", scope: "global", consumer: "fetch", effect: "allow", source: '(c) => c.host === "data.example"', label: "data.example is fine", origin: "person", created: 1760000000000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A run the worker built on tab 7 whose model calls `steps` in turn, then answers "done"; data.example answers the
 * body `bodies` holds for the URL's path. The reader's sub-call (single user message opening "Content fetched from")
 * is answered "an answer" and captured apart from the main loop's calls.
 * @returns what each step's tool result the model read, every reader prompt, every tool DONE event, and the run log's
 *   scrub records for the run
 */
async function hostRun(steps, bodies, value) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let turns = 0, bg, hash;
    const mainMsgs = [], readers = [];
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, indexedDB: new IDBFactory(),
        local: { ml_policies_global: [ALLOW], ml_site_always: ["https://site.example"], ml_secret_registry: [{ name: NAME, value }] },
        onFetch: async (call) => {
            if (call.url.startsWith("https://data.example/")) {
                const path = new URL(call.url).pathname;
                if (!(path in bodies)) throw new Error(`no body for ${call.url}`);
                const body = bodies[path];
                return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/plain" : null) }, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer, body: null };
            }
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const messages = call.body.messages ?? [];
            if (messages.length === 1 && messages[0]?.role === "user" && String(messages[0]?.content ?? "").startsWith("Content fetched from")) {
                readers.push(String(messages[0].content));
                return jsonResponse({ choices: [{ message: { content: "an answer" } }] });
            }
            mainMsgs.push(messages);
            const next = steps[turns++];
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
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "read the report", surface: "hud" }));
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
    for (let i = 0; i < 6000 && !ended(); i++) await sleep(2);
    assert.ok(ended(), `the run ended (main turns seen: ${turns})`);
    await sleep(20);
    const results = (mainMsgs.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const events = bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === hash && m.event?.tool != null && m.event?.result != null).map((m) => m.event);
    const records = (await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === "tool" && r.kind === "scrubbed");
    return { results, readers, events, records };
}

/** No tool DONE event carries redactions: the marker came before the pipe. */
function assertNoEventRedactions(r, label) {
    for (const e of r.events) assert.equal(e.redactions, undefined, `${label}: step ${e.step} (${e.tool}) carries no redactions: ${JSON.stringify(e.redactions)}`);
}

/**
 * The run's scrub records: one per piped call that took a value out, keyed by the person's view of the raw source,
 * naming the value. The run log's shared sanitizer clips a record's `key` at `MAX_KEY` (512, `src/log/housekeeping.ts`),
 * so a big source's key arrives as the first 512 characters of forPerson(raw source).
 */
const RUN_LOG_KEY_MAX = 512;
function assertRecords(r, expectedKeys, value, label) {
    const expect = expectedKeys.map((k) => k.slice(0, RUN_LOG_KEY_MAX));
    assert.deepEqual(r.records.map((x) => x.key), expect, `${label}: the records are one per piped call that took the value out, keyed by forPerson(raw source), clipped at ${RUN_LOG_KEY_MAX}: ${JSON.stringify(r.records.map((x) => x.key))}`);
    for (const rec of r.records) {
        noteChecked(rec.key);
        assert.equal(rec.detail?.names, NAME, `${label}: the record names what the mask took: ${JSON.stringify(rec.detail)}`);
        assert.equal(typeof rec.detail?.tool, "string", `${label}: the record names the tool: ${JSON.stringify(rec.detail)}`);
        assert.ok(!leaks(rec.key, value), `${label}: the record's key holds no fragment: ${JSON.stringify(rec.key)}`);
        if (!rec.key.includes("[REDACTED:[")) assert.ok(markersIntact(rec.key), `${label}: the key's markers are whole: ${JSON.stringify(rec.key)}`);
    }
}

const FILLER = "filler\n".repeat(700);   // 4900 chars past the 4000-char preview, so an unpiped fetch keeps the whole

test("worker, shape 1a: grep -o over raw slices is masked at fetch_url preview, the ask reader and dereference; one record per piped call; no redactions", TW, async () => {
    const pipe = `grep -o '[a-z0-9]{8}'`;
    const row = async (V) => {
        const small = `Q=${V}\n`;
        const big = `${FILLER}Q=${V}\n`;
        const foot = `(piped through \`${pipe}\`: 0 lines, 0 chars — filtered from 1 source lines)`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/a", pipe, ask: "what is in the content?" } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe } },
        ], { "/a": small, "/big": big }, V);
        assert.equal(r.results.length, 4, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r.results.entries()) assertTextClean(s, V, `result ${i}`);
        assert.equal(r.readers.length, 1, "the ask made one reader call");
        assertTextClean(r.readers[0], V, "reader prompt");
        const askEv = r.events.find((e) => e.arguments?.ask);
        assert.ok(askEv, "control: the ask step's DONE event was fanned");
        assert.equal(askEv.renderIn?.askBody, "", "the reader's copy is empty");
        assert.ok(r.results[0].includes(foot), `the preview result carries the pinned footer: ${JSON.stringify(r.results[0].slice(0, 300))}`);
        assert.ok(r.results[1].includes("Answer:"), `the ask result carries the answer: ${JSON.stringify(r.results[1].slice(0, 200))}`);
        assert.match(r.results[3], /^@tool:\S+ \(fetch_url\) — /, `control: the dereference resolved the kept whole: ${JSON.stringify(r.results[3].slice(0, 200))}`);
        assert.ok(r.results[3].includes("[this view is @tool:"), `the dereference minted its view: ${JSON.stringify(r.results[3].slice(0, 300))}`);
        assertNoEventRedactions(r, "1a");
        register(V);
        try { assertRecords(r, [forPerson(small), forPerson(small), forPerson(big)], V, "1a"); } finally { register(null); }
    };
    const [V] = await freshValues(row, [control(24)], [() => gen(24)], { hexFree: true });
    await row(V);
});

test("worker, shape 1b: grep -o over percent-encoded slices is masked at fetch_url preview, the ask reader and dereference; one record per piped call; no redactions", TW, async () => {
    const pipe = `grep -o '%[0-9A-F]{2}%[0-9A-F]{2}'`;
    const row = async (V) => {
        const encoded = encodeURIComponent(V);
        const small = `Q=${encoded}\n`;
        const big = `${FILLER}Q=${encoded}\n`;
        const foot = `(piped through \`${pipe}\`: 0 lines, 0 chars — filtered from 1 source lines)`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/a", pipe, ask: "what is in the content?" } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe } },
        ], { "/a": small, "/big": big }, V);
        assert.equal(r.results.length, 4, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r.results.entries()) assertTextClean(s, V, `result ${i}`);
        assert.equal(r.readers.length, 1);
        assertTextClean(r.readers[0], V, "reader prompt");
        const askEv = r.events.find((e) => e.arguments?.ask);
        assert.ok(askEv, "control: the ask step's DONE event was fanned");
        assert.equal(askEv.renderIn?.askBody, "");
        assert.ok(r.results[0].includes(foot), `the preview result carries the pinned footer: ${JSON.stringify(r.results[0].slice(0, 300))}`);
        assert.match(r.results[3], /^@tool:\S+ \(fetch_url\) — /, `control: the dereference resolved the kept whole: ${JSON.stringify(r.results[3].slice(0, 200))}`);
        assertNoEventRedactions(r, "1b");
        register(V);
        try { assertRecords(r, [forPerson(small), forPerson(small), forPerson(big)], V, "1b"); } finally { register(null); }
    };
    const [V] = await freshValues(row, [control(24, ODD)], [() => gen(24, ODD)], { hexFree: true });
    await row(V);
});

test("worker, shape 2: sed deleting or replacing part of a value is masked at fetch_url preview, the ask reader and dereference; one record per piped call; no redactions", TW, async () => {
    const row = async (V) => {
        const pA = `sed s/${V.slice(8, 16)}//`;
        const pB = `sed s/${V.slice(8, 12)}/-/`;
        const small = `Q=${V}\n`;
        const big = `${FILLER}Q=${V}\n`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe: pA } },
            { name: "fetch_url", args: { url: "https://data.example/a", pipe: pB } },
            { name: "fetch_url", args: { url: "https://data.example/a", pipe: pA, ask: "what is in the content?" } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe: pA } },
        ], { "/a": small, "/big": big }, V);
        assert.equal(r.results.length, 5, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r.results.entries()) assertTextClean(s, V, `result ${i}`, { echo: [pA, pB] });
        assert.equal(r.readers.length, 1);
        assertTextClean(r.readers[0], V, "reader prompt", { echo: [pA, pB] });
        const askEv = r.events.find((e) => e.arguments?.ask);
        assert.ok(askEv, "control: the ask step's DONE event was fanned");
        assert.equal(askEv.renderIn?.askBody, `Q=${MARK}`, "the reader's copy is the masked line");
        for (const i of [0, 1]) assert.ok(r.results[i].includes(`\n\nQ=${MARK}`), `result ${i} carries the masked line: ${JSON.stringify(r.results[i].slice(0, 300))}`);
        assert.ok(r.results[2].includes("Answer:"), `the ask result carries the answer: ${JSON.stringify(r.results[2].slice(0, 200))}`);
        assert.match(r.results[4], /^@tool:\S+ \(fetch_url\) — text, /, `the dereference resolved the big pointer: ${JSON.stringify(r.results[4].slice(0, 200))}`);
        assert.ok(r.results[4].includes("\n\nfiller\n"), `the dereference reads the masked source's head (the marker sits past the shown copy): ${JSON.stringify(r.results[4].slice(0, 300))}`);
        assertNoEventRedactions(r, "2");
        register(V);
        try { assertRecords(r, [forPerson(small), forPerson(small), forPerson(small), forPerson(big)], V, "2"); } finally { register(null); }
    };
    const [V] = await freshValues(row, [control(32)], [() => gen(32)], { hexFree: true });
    await row(V);
});

test("worker, shape 3: a value spanning lines is masked at head, tail, sort, uniq -c and dereference; a CRLF value keeps the non-value line's \\r; one record per piped call", TW, async () => {
    const row1 = async (V) => {
        const a = `Q=${V}\nend\n`, b = `start\nQ=${V}\n`, c = `Q=${V}\nend\n`, d = `Q=${V}\nQ=${V}\n`;
        const big = `${FILLER}Q=${V}\n`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe: "head -n 1" } },
            { name: "fetch_url", args: { url: "https://data.example/b", pipe: "tail -n 1" } },
            { name: "fetch_url", args: { url: "https://data.example/c", pipe: "sort" } },
            { name: "fetch_url", args: { url: "https://data.example/d", pipe: "uniq -c" } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe: "tail -n 1" } },
        ], { "/a": a, "/b": b, "/c": c, "/d": d, "/big": big }, V);
        assert.equal(r.results.length, 6, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r.results.entries()) assertTextClean(s, V, `result ${i}`);
        assert.equal(r.readers.length, 0, "no ask in this run");
        assert.ok(r.results[0].includes(`\n\nQ=${MARK}\n\n(piped through \`head -n 1\``), `head -n 1 reads the marker: ${JSON.stringify(r.results[0].slice(0, 300))}`);
        assert.ok(r.results[1].includes(`\n\nQ=${MARK}`), `tail -n 1 reads the marker: ${JSON.stringify(r.results[1].slice(0, 300))}`);
        assert.ok(r.results[2].includes(MARK) && r.results[2].includes("end"), `sort keeps the masked line and the untouched line: ${JSON.stringify(r.results[2].slice(0, 300))}`);
        assert.ok(r.results[3].includes(`2 Q=${MARK}`), `uniq -c collapses the two masked lines: ${JSON.stringify(r.results[3].slice(0, 300))}`);
        assert.ok(r.results[5].includes(`\n\nQ=${MARK}`), `the dereference reads the marker: ${JSON.stringify(r.results[5].slice(0, 300))}`);
        assertNoEventRedactions(r, "3");
        register(V);
        try { assertRecords(r, [forPerson(a), forPerson(b), forPerson(c), forPerson(d), forPerson(big)], V, "3"); } finally { register(null); }
    };
    const [V1] = await freshValues(row1, [`${control(16)}\n${control(16)}`], [() => `${gen(16)}\n${gen(16)}`], { hexFree: true });
    await row1(V1);

    const row2 = async (V2) => {
        const e = `Q=${V2}\r\nkeep\r\n`;
        const big2 = `${FILLER}Q=${V2}\r\nkeep\r\n`;
        const r2 = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/e", pipe: "head -n 2" } },
            { name: "fetch_url", args: { url: "https://data.example/big", pipe: "tail -n 2" } },
        ], { "/e": e, "/big": big2 }, V2);
        assert.equal(r2.results.length, 2, JSON.stringify(r2.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r2.results.entries()) assertTextClean(s, V2, `CRLF result ${i}`);
        assert.ok(r2.results[0].includes(`\n\nQ=${MARK}\r\nkeep\r`), `head -n 2 reads the marker and keeps the non-value line's \\r: ${JSON.stringify(r2.results[0].slice(0, 300))}`);
        assert.ok(r2.results[1].includes(`\n\nQ=${MARK}\r\nkeep\r`), `the dereference tail -n 2 reads the marker and keeps the \\r: ${JSON.stringify(r2.results[1].slice(0, 300))}`);
        assertNoEventRedactions(r2, "3 CRLF");
        register(V2);
        try { assertRecords(r2, [forPerson(e), forPerson(big2)], V2, "3 CRLF"); } finally { register(null); }
    };
    const [V2] = await freshValues(row2, [`${control(16)}\r\n${control(16)}`], [() => `${gen(16)}\r\n${gen(16)}`], { hexFree: true });
    await row2(V2);
});

test("worker, shape 4: a forged marker beside a real value and a value wrapped as a marker's label; no redactions on any step; one record per piped call", TW, async () => {
    const pipe = `grep -o '\\[REDACTED[^\\]]*\\]'`;
    const row = async (V) => {
        const a = `before ${MARK} Q=${V} after ${MARK}\n`;
        const b = `[REDACTED:${V}]`;
        const big = `${FILLER}before ${MARK} Q=${V} after ${MARK}\n`;
        const three = [MARK, MARK, MARK].join("\n");
        const nested = `[REDACTED:${MARK}`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/a", pipe, ask: "what is in the content?" } },
            { name: "fetch_url", args: { url: "https://data.example/b", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe } },
        ], { "/a": a, "/b": b, "/big": big }, V);
        assert.equal(r.results.length, 5, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        for (const [i, s] of r.results.entries()) assertTextClean(s, V, `result ${i}`, { intact: i !== 2 });
        assert.equal(r.readers.length, 1);
        assertTextClean(r.readers[0], V, "reader prompt");
        const askEv = r.events.find((e) => e.arguments?.ask);
        assert.ok(askEv, "control: the ask step's DONE event was fanned");
        assert.equal(askEv.renderIn?.askBody, three, "the reader's copy is the three markers");
        assert.ok(r.results[0].includes(`\n\n${three}`), `the preview reads the three markers: ${JSON.stringify(r.results[0].slice(0, 300))}`);
        assert.ok(r.results[2].includes(`\n\n${nested}`), `the wrapped value reads as the nested marker, not the raw value: ${JSON.stringify(r.results[2].slice(0, 300))}`);
        assert.ok(r.results[4].includes(MARK), `the dereference reads the markers: ${JSON.stringify(r.results[4].slice(0, 300))}`);
        assertNoEventRedactions(r, "4");
        register(V);
        try {
            assert.equal(forPerson(b), `[REDACTED:${MARK}]`);
            assertRecords(r, [forPerson(a), forPerson(a), forPerson(b), forPerson(big)], V, "4");
        } finally { register(null); }
    };
    const [V] = await freshValues(row, [control(28)], [() => gen(28)], { hexFree: true });
    await row(V);
});

test("worker, shape 4 control: a page's own forged markers and no real value write no scrubbed record and no redactions", TW, async () => {
    const pipe = `grep -o '\\[REDACTED[^\\]]*\\]'`;
    const row = async (V) => {
        const a = `before ${MARK} Q=plain after ${MARK}\n`;
        const big = `${FILLER}before ${MARK} Q=plain after ${MARK}\n`;
        const r = await hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe } },
        ], { "/a": a, "/big": big }, V);
        assert.equal(r.results.length, 3, JSON.stringify(r.results.map((s) => s.slice(0, 120))));
        assert.ok(r.results[0].includes(`${MARK}\n${MARK}`), `control: the forged markers read as they are: ${JSON.stringify(r.results[0].slice(0, 300))}`);
        assert.ok(r.results[2].includes(MARK), `the dereference reads the forged markers as they are: ${JSON.stringify(r.results[2].slice(0, 300))}`);
        assert.deepEqual(r.records, [], "no real value in any source: no record");
        assertNoEventRedactions(r, "4 control");
    };
    const [V] = await freshValues(row, [control(28)], [() => gen(28)], { hexFree: true });
    await row(V);
});

test("worker, shape 5: wc -c over a masked value gives identical tool results for 28-character and 128-character values (fetch preview and dereference)", TW, async () => {
    const pipe = "wc -c";
    const maskedLine = `A=${MARK} B`;
    const bigOf = (V) => `${FILLER}A=${V} B\n`;
    const row = async (V1, V2) => {
        const run = (V) => hostRun([
            { name: "fetch_url", args: { url: "https://data.example/a", pipe } },
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url", pipe } },
        ], { "/a": `A=${V} B\n`, "/big": bigOf(V) }, V);
        const r1 = await run(V1);
        const r2 = await run(V2);
        assert.equal(r1.results.length, 3, JSON.stringify(r1.results.map((s) => s.slice(0, 120))));
        assert.equal(r1.results[0], r2.results[0], "the preview result is identical for both lengths");
        assert.ok(r1.results[0].includes(`\n\n${maskedLine.length}\n\n(piped through \`wc -c\``), `the preview carries the masked count: ${JSON.stringify(r1.results[0].slice(0, 300))}`);
        const countOf = (s) => { const m = /\n\n(\d+)\n\n\[this view is @tool:/.exec(s); return m ? m[1] : null; };
        const c1 = countOf(r1.results[2]), c2 = countOf(r2.results[2]);
        assert.ok(c1 !== null, `control: the dereference read a count and minted a view: ${JSON.stringify(r1.results[2].slice(0, 300))}`);
        assert.equal(c1, c2, "the dereference count is identical for both lengths");
        const expected = bigOf("").replace("A= B", maskedLine).replace(/\n$/, "").length;
        assert.equal(c1, String(expected), "the count is the masked body's");
        for (const [i, s] of r1.results.entries()) assertTextClean(s, V1, `V1 result ${i}`);
        for (const [i, s] of r2.results.entries()) assertTextClean(s, V2, `V2 result ${i}`);
        assertNoEventRedactions(r1, "5 V1");
        assertNoEventRedactions(r2, "5 V2");
        register(V1);
        try { assertRecords(r1, [forPerson(`A=${V1} B\n`), forPerson(bigOf(V1))], V1, "5 V1"); } finally { register(null); }
        register(V2);
        try { assertRecords(r2, [forPerson(`A=${V2} B\n`), forPerson(bigOf(V2))], V2, "5 V2"); } finally { register(null); }
    };
    const [V1, V2] = await freshValues(row, [control(28), control(128)], [() => gen(28), () => gen(128)], { hexFree: true });
    await row(V1, V2);
});

// --- the size-header PR: the counts an UNPIPED read shows are over the masked text ---
// A dereference with no pipe masks the stored text first, and fetch_url's textChars is the masked length: the cut
// line ("holds N chars of this output"), the dereference header ("N chars / M lines"), the MORE line and every line
// a range reads count the one masked text. A registered value of length != its marker must not move any count.

test("worker, shape 5 (unpiped): the big fetch's cut line and the dereference header count the masked whole, the same for two value lengths", TW, async () => {
    const row = async (V1, V2) => {
        assert.notEqual(V1.length, MARK.length, "control: the value and its marker differ in length");
        const bigOf = (V) => `${FILLER}Q=${V}\n`;
        const maskedOf = (V) => bigOf(V).split(V).join(MARK);
        const run = (V) => hostRun([
            { name: "fetch_url", args: { url: "https://data.example/big" } },
            { name: "dereference", args: { token: "@tool:fetch_url" } },
        ], { "/big": bigOf(V) }, V);
        const r1 = await run(V1), r2 = await run(V2);
        assert.equal(r1.results.length, 2, JSON.stringify(r1.results.map((s) => s.slice(0, 120))));
        const cutOf = (s) => { const m = /holds (\d+) chars of this output/.exec(s); return m ? Number(m[1]) : null; };
        const c1 = cutOf(r1.results[0]), c2 = cutOf(r2.results[0]);
        assert.ok(c1 !== null, `control: the unpiped big fetch is cut and names its whole's length: ${JSON.stringify(r1.results[0].slice(-400))}`);
        assert.notEqual(bigOf(V1).length, maskedOf(V1).length, "control: raw and masked lengths differ, so a raw count is tellable");
        assert.equal(c1, maskedOf(V1).length, "the cut line's N is the masked whole's length, not the raw body's");
        assert.equal(c2, maskedOf(V2).length, "the cut line's N is the masked whole's length, not the raw body's");
        assert.equal(c1, c2, "two raw lengths give one cut-line count");
        for (const [label, r, V] of [["V1", r1, V1], ["V2", r2, V2]]) {
            for (const [i, s] of r.results.entries()) assertTextClean(s, V, `${label} unpiped result ${i}`);
        }
        const headOf = (s) => { const m = /text, (\d+) chars \/ (\d+) lines/.exec(s.split("\n")[0]); return m ? { chars: Number(m[1]), lines: Number(m[2]) } : null; };
        const h1 = headOf(r1.results[1]), h2 = headOf(r2.results[1]);
        assert.ok(h1, `control: the unpiped dereference names the whole's size: ${JSON.stringify(r1.results[1].split("\n")[0])}`);
        assert.deepEqual(h1, h2, "two value lengths give one dereference header");
        assert.equal(h1.chars, maskedOf(V1).length, "the dereference header counts the masked whole");
        assert.equal(h1.lines, maskedOf(V1).split("\n").length, "the header's line count is the masked whole's");
        assert.equal(h1.chars, c1, "the cut line and the dereference header name the same masked length");
        assert.ok(r1.results[1].includes(MARK), `the dereference reads the marker: ${JSON.stringify(r1.results[1].slice(0, 300))}`);
    };
    const [V1, V2] = await freshValues(row, [control(28), control(128)], [() => gen(28), () => gen(128)], { hexFree: true });
    await row(V1, V2);
});
