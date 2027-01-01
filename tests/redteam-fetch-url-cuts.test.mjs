// redteam-fetch-url-cuts.test.mjs — the fetch_url tool's clips in src/ml/ml-tool-factories.ts: the content an `ask`
// reader is handed (24,000 characters), the `schema: true` non-JSON error's first bytes (600), the raw JSON dump when
// the shape is not shorter (4,000), the JSON shape (4,000), and the default preview (4,000). Each clip runs before the
// scrub a run's model input crosses (sw-run-host.ts forModel → sw-scrub.ts forModel; worker-tools.ts meteredChat
// → sw-scrub.ts forModelMessages), which masks a registered value as a whole. Driven through the built worker in
// node:vm (tests/helpers.js loadBackground), a worker-hosted run whose model calls fetch_url, and the real secret
// registry.
//
// The property: no part of a registered value is in what the ask reader model is sent or in what the calling model
// reads, including when a clip ends inside the value, and none is in the step's In render (askBody, shown in the panel
// and both exports). The fetch's read cap (FETCH_URL_MAX in src/sw/sw-fetch.ts) is a cut of the body before the pipe's
// mask sees it: a body longer than the cap is read with `| tail -n 1`, its last line of the capped prefix, asserted on
// what the calling model reads, what the ask reader is sent over the same pipe, and what a dereference of the step's
// pointer returns (a body the cap clipped is not kept). Every row keeps a positive control: the clip marker is present
// or the value whole inside gets its marker, so "sent nothing" and "sent the body unmarked" both fail.
// testslot.box never
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const SECRET = { name: NAME, value: VALUE };
const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
const DOC = "https://other.example/doc";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** Whether a text carries any 4-character run of the value, ignoring the per-run random pointer id in `@tool:<id>`. */
const carriesPart = (text) => {
    const s = String(text).replace(/@tool:[0-9a-f]{7}/g, "@tool:");
    for (let i = 0; i + 4 <= VALUE.length; i++) if (s.includes(VALUE.slice(i, i + 4))) return true;
    return false;
};

/** The reader's request as the model gets it: the body with the two per-run random `hint` ids removed, the session
 *  (`wml-` + 32 hex) and the request (`wml-r-` + 16 hex). Everything else, `hint` included, is scanned. */
const readerSent = (reader) => {
    const hint = reader?.hint ?? {};
    let sent = JSON.stringify(reader ?? {});
    if (hint.session !== undefined) {
        assert.match(hint.session, /^wml-[0-9a-f]{32}$/, `the reader hint session is not the product's random id: ${JSON.stringify(hint.session)}`);
        sent = sent.split(hint.session).join("");
    }
    if (hint.request !== undefined) {
        assert.match(hint.request, /^wml-r-[0-9a-f]{16}$/, `the reader hint request is not the product's random id: ${JSON.stringify(hint.request)}`);
        sent = sent.split(hint.request).join("");
    }
    return sent;
};

/** A fetched document: a body and the content type it is served with. */
const documentOf = (text, contentType = "text/plain; charset=utf-8") => ({
    url: DOC, status: 200, ok: true, redirected: false, type: "basic",
    headers: { get: (h) => (/content-type/i.test(h) ? contentType : null) },
    text: async () => text,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
    body: null,
});

const isReader = (body) => {
    const msgs = body?.messages ?? [];
    return msgs.length === 1 && /Using ONLY the content above/.test(String(msgs[0]?.content));
};

/** One worker-hosted run whose model calls fetch_url with `args` over `doc`. With `thenDeref`, the model then calls
 *  `dereference` on the pointer named in the fetch's tool result. Returns every chat-completion request body, the
 *  reader's request, the text of the tool results the calling model read (all of them, the fetch's, and the
 *  dereference's), the pointer's id and the fetch_url steps the worker fanned to the tab. */
async function fetchRun({ doc, args, thenDeref = false }) {
    const requests = [];
    let main = 0, bg, token = null;
    const need = thenDeref ? 3 : 2;
    bg = loadBackground({
        config, openTabs: [SITE], local: { ml_secret_registry: [SECRET] }, indexedDB: new IDBFactory(),
        onFetch: (call) => {
            if (call.url.startsWith("https://other.example/")) return doc;
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            requests.push(plain(call.body));
            if (isReader(call.body)) return jsonResponse({ choices: [{ message: { content: "ok" } }] });
            main++;
            if (main === 1) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fetch_url", arguments: JSON.stringify(args) } }] } }] });
            if (main === 2 && thenDeref) {
                token = /@tool:(\S+) — EMBED/.exec(String(call.body?.messages?.at(-1)?.content ?? ""))?.[1] ?? null;
                return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "d2", type: "function", function: { name: "dereference", arguments: JSON.stringify({ token: `@tool:${token ?? "missing"}` }) } }] } }] });
            }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return { result: "" };
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "read the other site", surface: "hud" });
    for (let i = 0; i < 1600 && main < need; i++) await flush(2);
    await flush(30);
    assert.ok(main >= need, `positive control: the calling model made its request ${need} (${main})`);
    const reader = requests.find(isReader);
    const asked = requests.filter((b) => !isReader(b));
    const tools = (asked.at(-1)?.messages ?? []).filter((m) => m.role === "tool");
    const toolResult = tools.map((m) => String(m.content)).join("\n");
    const fetchResult = tools.find((m) => m.tool_call_id === "c1") ? String(tools.find((m) => m.tool_call_id === "c1").content) : toolResult;
    const derefResult = tools.find((m) => m.tool_call_id === "d2") ? String(tools.find((m) => m.tool_call_id === "d2").content) : undefined;
    const steps = bg.tabMessages.map(([, m]) => m).filter((m) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-step" && m.event?.tool === "fetch_url").map((m) => plain(m.event));
    return { requests, reader, toolResult, fetchResult, derefResult, token, steps };
}

/** Filler key names: lowercase letters that are not hex digits, so no 4-character run of the value meets them. */
const LETTERS = "ghijklmnopqrstuvwxyz";
const suffix = (i) => LETTERS[Math.floor(i / LETTERS.length) % LETTERS.length] + LETTERS[i % LETTERS.length];
const keyOf = (i, len) => `q${"z".repeat(len - 3)}${suffix(i)}`;

/** An object of 40 keys with the registered value as the key at `at`, values all `value`. */
function keyedObject(at, keyLen, value) {
    const object = {};
    for (let i = 0; i < 40; i++) object[i === at ? VALUE : keyOf(i, keyLen)] = value;
    return object;
}

// --- the ask reader's content is cut at 24,000 characters ---

// guards: a registered value the ask reader's content clip ends inside is in neither the reader's request nor the step's In render.
test("ask: a value the 24,000-character content clip ends inside reaches neither the reader model nor the step's In render", T, async () => {
    const body = `${"X".repeat(24000 - 10)}${VALUE}${"Y".repeat(100)}`;
    const { reader, toolResult, steps } = await fetchRun({ doc: documentOf(body), args: { url: DOC, ask: "what is in the document?" } });
    assert.ok(reader, "positive control: the reader model was sent a request");
    const sent = JSON.stringify(reader);
    assert.ok(/… \[first \d+ of 24110 chars\]/.test(sent), `positive control: the reader got the clipped content, got ${JSON.stringify(sent.slice(0, 300))}`);
    const step = steps.find((e) => e.renderIn?.askBody !== undefined);
    assert.ok(step, `positive control: the step carries its In render (askBody), got ${JSON.stringify(steps.map((e) => e.renderIn?.type))}`);
    assert.ok(/… \[first \d+ of 24110 chars\]/.test(String(step.renderIn.askBody)), "positive control: the In render holds the clipped content");
    assert.equal(carriesPart(readerSent(reader)), false, `a part of the registered value went to the reader model: ${sent.slice(-200)}`);
    assert.equal(sent.includes(VALUE), false, "the whole registered value is in the reader's request");
    assert.equal(carriesPart(step.renderIn.askBody), false, `a part of the registered value is in the step's askBody: ${JSON.stringify(step.renderIn.askBody.slice(-200))}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value went to the calling model: ${toolResult.slice(-200)}`);
});

// pin: a value well inside the ask reader's content is replaced by its marker for the reader, the In render and the calling model.
test("control: ask with the value well inside the content carries the mask marker, not the value", T, async () => {
    const body = `${"X".repeat(500)}${VALUE}${"Y".repeat(100)}`;
    const { reader, toolResult, steps } = await fetchRun({ doc: documentOf(body), args: { url: DOC, ask: "what is in the document?" } });
    assert.ok(reader, "positive control: the reader model was sent a request");
    assert.ok(JSON.stringify(reader).includes(MARK), `the reader got the marker: ${JSON.stringify(reader).slice(-300)}`);
    const step = steps.find((e) => e.renderIn?.askBody !== undefined);
    assert.ok(step && String(step.renderIn.askBody).includes(MARK), `the In render carries the marker: ${JSON.stringify(step?.renderIn?.askBody)}`);
    assert.equal(carriesPart(readerSent(reader)), false, "the value is in the reader's request");
    assert.equal(JSON.stringify(reader).includes(VALUE), false, "the whole value is in the reader's request");
    assert.equal(carriesPart(step.renderIn.askBody), false, "the value is in the step's In render");
    assert.equal(carriesPart(toolResult), false, "the value is in what the calling model read");
});

// --- the schema error's first bytes are cut at 600 characters ---

// guards: a registered value the schema error's 600-character first-bytes clip ends inside reaches no part of the value to the calling model.
test("schema on a non-JSON body: a value the 600-character first-bytes clip ends inside reaches the calling model as a part", T, async () => {
    const body = `${"X".repeat(590)}${VALUE}${"Y".repeat(50)}`;
    const { toolResult } = await fetchRun({ doc: documentOf(body), args: { url: DOC, schema: true } });
    assert.ok(/isn't JSON/.test(toolResult), `positive control: the schema error is the one returned: ${toolResult.slice(0, 200)}`);
    assert.ok(/… \[first \d+ of 660 chars\]/.test(toolResult), `positive control: the first bytes were clipped: ${toolResult.slice(-120)}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value reached the calling model: ${toolResult.slice(600, 720)}`);
});

// pin: a value well inside the schema error's first bytes is replaced by its marker.
test("control: schema on a non-JSON body with the value well inside the first bytes carries the marker", T, async () => {
    const body = `${"X".repeat(100)}${VALUE}${"Y".repeat(50)}`;
    const { toolResult } = await fetchRun({ doc: documentOf(body), args: { url: DOC, schema: true } });
    assert.ok(/isn't JSON/.test(toolResult), `positive control: the schema error is the one returned: ${toolResult.slice(0, 200)}`);
    assert.ok(toolResult.includes(MARK), `the value is replaced by its marker: ${toolResult.slice(-160)}`);
    assert.equal(carriesPart(toolResult), false, "the value is in the tool result");
});

// --- the raw JSON dump is cut at 4,000 characters ---

// guards: a registered value the raw JSON dump's 4,000-character clip ends inside reaches the calling model as a part.
test("schema on flat JSON: a value the raw JSON dump's 4,000-character clip ends inside reaches the calling model as a part", T, async () => {
    const raw = JSON.stringify(keyedObject(35, 105, 1), null, 2);
    assert.ok(raw.length > 4000 && raw.indexOf(VALUE) < 4000 && raw.indexOf(VALUE) + VALUE.length > 4000, `test construction: the key straddles 4000 in ${raw.length} chars`);
    const { toolResult } = await fetchRun({ doc: documentOf(raw, "application/json"), args: { url: DOC, schema: true } });
    assert.ok(toolResult.includes("raw JSON shown"), `positive control: the raw JSON branch ran: ${toolResult.slice(0, 220)}`);
    assert.ok(new RegExp(`… \\[first \\d+ of ${raw.length} chars\\]`).test(toolResult), `positive control: the raw JSON was clipped: ${toolResult.slice(-140)}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value reached the calling model: ${toolResult.slice(3990, 4060)}`);
});

// pin: a value well inside the raw JSON dump is replaced by its marker.
test("control: schema on flat JSON with the value well inside the raw dump carries the marker", T, async () => {
    const raw = JSON.stringify(keyedObject(5, 105, 1), null, 2);
    assert.ok(raw.length > 4000 && raw.indexOf(VALUE) + VALUE.length < 4000, `test construction: the key sits inside the first 4000 of ${raw.length} chars`);
    const { toolResult } = await fetchRun({ doc: documentOf(raw, "application/json"), args: { url: DOC, schema: true } });
    assert.ok(toolResult.includes("raw JSON shown"), `positive control: the raw JSON branch ran: ${toolResult.slice(0, 220)}`);
    assert.ok(toolResult.includes(MARK), `the value is replaced by its marker: ${toolResult.slice(300, 700)}`);
    assert.equal(carriesPart(toolResult), false, "the value is in the tool result");
});

// --- the JSON shape is cut at 4,000 characters ---

// guards: a registered value the JSON shape's 4,000-character clip ends inside reaches the calling model as a part.
test("schema on JSON: a key the shape's 4,000-character clip ends inside reaches the calling model as a part", T, async () => {
    const raw = JSON.stringify(keyedObject(35, 104, "x".repeat(200)), null, 2);
    const { toolResult } = await fetchRun({ doc: documentOf(raw, "application/json"), args: { url: DOC, schema: true } });
    assert.ok(toolResult.includes("JSON schema:"), `positive control: the shape branch ran: ${toolResult.slice(0, 220)}`);
    assert.ok(/… \[first \d+ of \d+ chars\]/.test(toolResult), `positive control: the shape was clipped: ${toolResult.slice(-160)}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value reached the calling model: ${toolResult.slice(3980, 4060)}`);
});

// pin: a value well inside the JSON shape is replaced by its marker.
test("control: schema on JSON with the key well inside the shape carries the marker", T, async () => {
    const raw = JSON.stringify(keyedObject(5, 104, "x".repeat(200)), null, 2);
    const { toolResult } = await fetchRun({ doc: documentOf(raw, "application/json"), args: { url: DOC, schema: true } });
    assert.ok(toolResult.includes("JSON schema:"), `positive control: the shape branch ran: ${toolResult.slice(0, 220)}`);
    assert.ok(toolResult.includes(MARK), `the value is replaced by its marker: ${toolResult.slice(500, 900)}`);
    assert.equal(carriesPart(toolResult), false, "the value is in the tool result");
});

// --- the default preview is cut at 4,000 characters ---

// guards: a registered value the default preview's 4,000-character clip ends inside reaches the calling model as a part.
test("default preview: a value the 4,000-character clip ends inside reaches the calling model as a part", T, async () => {
    const body = `${"X".repeat(3990)}${VALUE}${"Y".repeat(100)}`;
    const { toolResult } = await fetchRun({ doc: documentOf(body), args: { url: DOC } });
    assert.ok(toolResult.includes("Fetched https://other.example/doc"), `positive control: the body was fetched: ${toolResult.slice(0, 160)}`);
    assert.ok(/… \[first \d+ of 4110 chars\]/.test(toolResult), `positive control: the preview was clipped: ${toolResult.slice(-120)}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value reached the calling model: ${toolResult.slice(3980, 4080)}`);
});

// pin: a value well inside the default preview is replaced by its marker.
test("control: default preview with the value well inside the body carries the marker", T, async () => {
    const body = `${"X".repeat(100)}${VALUE}${"Y".repeat(100)}`;
    const { toolResult } = await fetchRun({ doc: documentOf(body), args: { url: DOC } });
    assert.ok(toolResult.includes("Fetched https://other.example/doc"), `positive control: the body was fetched: ${toolResult.slice(0, 160)}`);
    assert.ok(toolResult.includes(MARK), `the value is replaced by its marker: ${toolResult.slice(100, 400)}`);
    assert.equal(carriesPart(toolResult), false, "the value is in the tool result");
});

// --- a body longer than the fetch's read cap is read through `| tail -n 1` ---

const FETCH_URL_MAX = 8_000_000;

/** A text/plain body longer than the read cap. Its capped prefix is 90 `L`s as its last line, then:
 *  `split` — the first 10 characters of VALUE (the cap ends inside the value);
 *  `whole` — VALUE whole, its last character the last one the cap keeps, then a newline and 100 `R`s past the cap. */
function cappedBody(mode) {
    if (mode === "split") {
        const head = `${"A".repeat(FETCH_URL_MAX - 10 - 1 - 90)}\n${"L".repeat(90)}`;
        const body = `${head}${VALUE}${"R".repeat(100)}`;
        assert.ok(head.length === FETCH_URL_MAX - 10 && body.length > FETCH_URL_MAX && VALUE.startsWith(body.slice(FETCH_URL_MAX - 10, FETCH_URL_MAX)), "test construction: the cap splits the value");
        return body;
    }
    const head = `${"A".repeat(FETCH_URL_MAX - 21 - 1 - 90)}\n${"L".repeat(90)}`;
    const body = `${head}${VALUE}\n${"R".repeat(100)}`;
    assert.ok(head.length === FETCH_URL_MAX - 21 && body.length > FETCH_URL_MAX && body.slice(FETCH_URL_MAX - 21, FETCH_URL_MAX - 1) === VALUE && body[FETCH_URL_MAX - 1] === "\n", "test construction: the value is wholly before the cap, ending its last line");
    return body;
}

// guards: a registered value the fetch read cap divides reaches neither the calling model through `| tail -n 1` nor a dereference of the step's pointer.
test("read cap: a value the fetch's read cap divides reaches the calling model through `| tail -n 1` and its pointer", T, async () => {
    const { fetchResult, derefResult, token, steps } = await fetchRun({ doc: documentOf(cappedBody("split")), args: { url: DOC, pipe: "tail -n 1", token: true }, thenDeref: true });
    assert.ok(fetchResult.includes("body truncated"), `positive control: the read stopped at the cap: ${fetchResult.slice(0, 200)}`);
    assert.ok(fetchResult.includes("piped through `tail -n 1`"), `positive control: the pipe ran over the capped body: ${fetchResult.slice(-160)}`);
    assert.ok(token && steps.some((e) => e.token === token), "positive control: the step minted its pointer");
    assert.ok(derefResult && derefResult.startsWith(`@tool:${token}`), `positive control: the dereference was answered from the pointer: ${String(derefResult).slice(0, 160)}`);
    assert.equal(/chars MORE than you were shown/.test(derefResult), false, "a body the cap clipped is not kept in the value store");
    assert.equal(carriesPart(fetchResult), false, `a part of the registered value reached the calling model: ${fetchResult.slice(0, 200)}`);
    assert.equal(carriesPart(derefResult), false, `a part of the registered value came back from the pointer: ${derefResult.slice(0, 240)}`);
});

// guards: a registered value the fetch read cap divides reaches neither the ask reader model nor the step's In render when `ask` reads over `| tail -n 1`.
test("read cap: a value the fetch's read cap divides reaches the ask reader model over `| tail -n 1`", T, async () => {
    const { reader, toolResult, steps } = await fetchRun({ doc: documentOf(cappedBody("split")), args: { url: DOC, pipe: "tail -n 1", ask: "what is in the document?" } });
    assert.ok(reader, "positive control: the reader model was sent a request");
    const sent = JSON.stringify(reader);
    assert.ok(/PRE-FILTERED through the shell pipe `tail -n 1`/.test(sent), `positive control: the reader got the piped content: ${sent.slice(0, 400)}`);
    const step = steps.find((e) => e.renderIn?.askBody !== undefined);
    assert.ok(step, `positive control: the step carries its In render (askBody), got ${JSON.stringify(steps.map((e) => e.renderIn?.type))}`);
    assert.ok(String(step.renderIn.askBody).includes("L".repeat(40)), "positive control: the In render holds the piped line");
    assert.equal(carriesPart(readerSent(reader)), false, `a part of the registered value went to the reader model: ${sent.slice(0, 400)}`);
    assert.equal(sent.includes(VALUE), false, "the whole registered value is in the reader's request");
    assert.equal(carriesPart(step.renderIn.askBody), false, `a part of the registered value is in the step's askBody: ${JSON.stringify(step.renderIn.askBody)}`);
    assert.equal(carriesPart(toolResult), false, `a part of the registered value went to the calling model: ${toolResult.slice(0, 200)}`);
});

// pin: a value wholly before the fetch's read cap, read through `| tail -n 1` and its pointer, carries its marker.
test("control: a value wholly before the fetch's read cap, read through `| tail -n 1`, carries the marker", T, async () => {
    const { fetchResult, derefResult, token, steps } = await fetchRun({ doc: documentOf(cappedBody("whole")), args: { url: DOC, pipe: "tail -n 1", token: true }, thenDeref: true });
    assert.ok(fetchResult.includes("body truncated"), `positive control: the read stopped at the cap: ${fetchResult.slice(0, 200)}`);
    assert.ok(fetchResult.includes(MARK), `the value is replaced by its marker: ${fetchResult.slice(-200)}`);
    assert.equal(carriesPart(fetchResult), false, "the value reaches the calling model");
    assert.ok(token && steps.some((e) => e.token === token), "positive control: the step minted its pointer");
    assert.ok(derefResult && derefResult.startsWith(`@tool:${token}`), `positive control: the dereference was answered from the pointer: ${String(derefResult).slice(0, 160)}`);
    assert.ok(derefResult.includes(MARK), `the pointer returns the value's marker: ${derefResult.slice(-200)}`);
    assert.equal(carriesPart(derefResult), false, "the value comes back from the pointer");
});
