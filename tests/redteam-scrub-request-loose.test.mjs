// redteam-scrub-request-loose.test.mjs — the red-team pass on the whitespace-tolerant registry match for a
// page-started model request: what forBackendFromPage scrubs where a request leaves the worker for the backend
// (FETCH_LLM and the LLM_STREAM port, from a tab sender and from an extension frame's extend:"utility" call). A
// registered value whose characters are separated by whitespace in a message's content, a text part of its content
// array, or a tool call's arguments is replaced by one bare `[REDACTED]` spanning its first to last matched character,
// with the whitespace outside the span kept; a value whose whitespace-free core is under 8 characters takes the exact
// match only. Config-field forms are not read at this crossing: its substitutions are registered values only. A value
// inside an image or an image_url.url is left as sent: the spec's stated limit (a value in an image). Every row drives
// the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`); registered values are generated
// per run, so no literal secret appears in the source.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const NAME = "ACME_TOKEN";
const MARK = "[REDACTED]";
const SITE_URL = "https://site.example/page";
const PAGE = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 };
// The sidebar's frame inside a tab: sender.tab is set and sender.url is the extension's.
const EXT_FRAME = { tab: { id: 7, url: SITE_URL }, url: "chrome-extension://test/sidebar/sidebar.html", origin: "chrome-extension://test", frameId: 0 };
const EXT_PAGE = { url: "chrome-extension://test/sidebar/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", utilityModel: "tiny" };
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };

// A generated value uses 24 upper-case letters from an alphabet disjoint from every upper-case letter of the fixtures'
// fixed text, so a 4-character window is never a fixed word by chance; leaksIn() still flags any 4+ character window.
const ALPHABET = "BFGHJLPQSUVWXYZ";
/** A random value (24 characters), long enough for the registry's minimum. */
function freshValue(len = 24) {
    return Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
}
/** `value` with `ws` inserted at `at`: the same characters in the same order, separated by whitespace. */
const splitAt = (value, at, ws = " ") => `${value.slice(0, at)}${ws}${value.slice(at)}`;
/** `value` split at `a` and `b` by `ws`, with two gaps inside its span. */
const splitTwice = (value, a, b, ws = " ") => `${value.slice(0, a)}${ws}${value.slice(a, b)}${ws}${value.slice(b)}`;
/** Whether any 4+ consecutive characters of `value` appear anywhere in `text` (an object is serialized first). */
function leaksIn(text, value, min = 4) {
    const t = typeof text === "string" ? text : JSON.stringify(text ?? "");
    for (let i = 0; i + min <= value.length; i++) if (t.includes(value.slice(i, i + min))) return true;
    return false;
}
/** A worker with the registered entries, answering SSE for a streamed request and JSON otherwise. */
function world({ value = freshValue(), more = [] } = {}) {
    const entries = [{ name: NAME, value }, ...more];
    return loadBackground({
        config,
        local: { ml_secret_registry: entries },
        onFetch: (call) => {
            if (call.body?.stream) return new Response('data: {"message":{"content":"ok"},"done":true}\n\n', { headers: { "content-type": "text/event-stream" } });
            return jsonResponse({ choices: [{ message: { content: "ok" } }] });
        },
    });
}
/** The chat requests the backend received, not the model-capability probes. */
const chatBodies = (bg) => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
/** The four real ways a page-composed request leaves the worker. */
const PATHS = [
    { label: "FETCH_LLM from a tab", kind: "fetch", sender: PAGE, extra: {} },
    { label: "LLM_STREAM from a tab", kind: "stream", sender: PAGE, extra: {} },
    { label: "FETCH_LLM extend utility from an extension frame", kind: "fetch", sender: EXT_FRAME, extra: { extend: "utility" } },
    { label: "LLM_STREAM extend utility from an extension frame", kind: "stream", sender: EXT_FRAME, extra: { extend: "utility" } },
];
/** Sends one request along `path` and returns the one chat body it produced. */
async function sendAlong(bg, path, payload) {
    const before = chatBodies(bg).length;
    const full = { ...payload, ...path.extra };
    if (path.kind === "fetch") {
        const r = await bg.send({ type: "FETCH_LLM", payload: full }, structuredClone(path.sender));
        await flush();
        assert.equal(r.data, "ok", `${path.label}: the call was made: ${JSON.stringify(r)}`);
    } else {
        const port = bg.connect("LLM_STREAM", structuredClone(path.sender));
        port.send({ payload: full });
        for (let i = 0; i < 400 && !port.messages.some((m) => m.type === "done" || m.type === "error"); i++) await tick();
        assert.ok(port.messages.some((m) => m.type === "done"), `${path.label}: the call was made: ${JSON.stringify(port.messages)}`);
        await flush();
    }
    const got = chatBodies(bg).slice(before);
    assert.equal(got.length, 1, `${path.label}: exactly one chat request reached the backend`);
    return got[0];
}
/** A message array with one user message whose content is `content`. */
const userMsg = (content) => [{ role: "user", content }];
/** Asserts one request body carries the bare marker and no 4+ character window of the value. */
function assertMasked(body, value, label) {
    const text = JSON.stringify(body);
    assert.ok(text.includes(MARK), `${label}: the request carries the bare marker: ${text.slice(0, 500)}`);
    assert.ok(!leaksIn(text, value), `${label}: no fragment of the value reached the backend: ${text.slice(0, 500)}`);
}

// --- row 1: string content, every JS whitespace code unit, multiple gaps, repeats, span and surroundings ---

test("row 1: a registered value split by any whitespace in a message's string content leaves the worker as one [REDACTED] per occurrence, surrounding whitespace kept, on both entry points and from both senders", T, async () => {
    const value = freshValue();
    const wsList = [];
    for (let c = 0; c < 0x10000; c++) if (/\s/.test(String.fromCharCode(c))) wsList.push(String.fromCharCode(c));
    assert.ok(wsList.length >= 20, "the JS whitespace set is enumerated from the code unit table");
    const messages = wsList.map((ws) => ({ role: "user", content: `pre ${splitTwice(value, 8, 16, ws)} post` }));
    messages.push({ role: "user", content: `crlf ${splitTwice(value, 8, 16, "\r\n")} end` });
    messages.push({ role: "user", content: `outer \n\t${splitAt(value, 12, "  ")} \r post` });
    messages.push({ role: "user", content: `first ${splitAt(value, 8, " ")} middle ${splitAt(value, 16, "\n")} last` });
    const expected = [
        ...wsList.map(() => "pre [REDACTED] post"),
        "crlf [REDACTED] end",
        "outer \n\t[REDACTED] \r post",
        "first [REDACTED] middle [REDACTED] last",
    ];
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assert.deepEqual(body.messages.map((m) => m.content), expected, `${path.label}: every whitespace kind and span`);
        assert.ok(!leaksIn(body, value), `${path.label}: no fragment of the value reached the backend`);
    }
});

// --- row 2: content array parts, text masked, other parts untouched ---

test("row 2: a split registered value in a text part of a content array leaves as one [REDACTED] with surroundings kept; non-text parts, non-string text and bare string parts are sent untouched", T, async () => {
    const value = freshValue();
    const parts = [
        { type: "text", text: `pre ${splitAt(value, 10, "  \n ")} post` },
        { type: "text", text: `again ${splitTwice(value, 8, 16, "\t")} end` },
        { type: "image_url", image_url: { url: `data:image/png;base64,${value}` } },
        { type: "text", text: 42 },
        "plain",
    ];
    const expected = [
        { type: "text", text: "pre [REDACTED] post" },
        { type: "text", text: "again [REDACTED] end" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${value}` } },
        { type: "text", text: 42 },
        "plain",
    ];
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages: userMsg(parts), maxTokens: 32 });
        assert.deepEqual(body.messages[0].content, expected, `${path.label}: only the string text parts are masked`);
        assert.ok(!leaksIn(JSON.stringify(body.messages[0].content.slice(0, 2)), value), `${path.label}: the text parts carry no fragment`);
    }
});

// --- row 3: neutral tool_calls arguments, string and object, values and keys ---

test("row 3: a split registered value in neutral tool_calls arguments leaves as one [REDACTED], as a string or an object (values, keys and nested values included), and the scrubbed object parses back as JSON", T, async () => {
    const value = freshValue();
    const keySplit = splitAt(value, 8, "  ");
    const calls = [
        { id: "c1", name: "lookup", arguments: `{"text":"pre ${splitAt(value, 10, "  ")} post"}` },
        { id: "c2", name: "lookup", arguments: `raw \n\t${splitTwice(value, 8, 16, "  \n ")} \t end` },
        { id: "c3", name: "lookup", arguments: { text: `pre ${splitAt(value, 10, "  ")} post`, [keySplit]: 1, nested: { v: value } } },
    ];
    const messages = [
        { role: "user", content: "go" },
        { role: "assistant", content: "", tool_calls: calls },
        ...calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: "ok" })),
    ];
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        const sent = body.messages.find((m) => m.role === "assistant").tool_calls;
        const byId = Object.fromEntries(sent.map((c) => [c.id, c.function.arguments]));
        assert.deepEqual(JSON.parse(byId.c1), { text: "pre [REDACTED] post" }, `${path.label}: string JSON arguments`);
        assert.equal(byId.c2, "raw \n\t[REDACTED] \t end", `${path.label}: raw string arguments, surroundings kept`);
        assert.deepEqual(JSON.parse(byId.c3), { text: "pre [REDACTED] post", [MARK]: 1, nested: { v: MARK } }, `${path.label}: object arguments, values and keys, parsed back`);
        assert.ok(!leaksIn(body, value), `${path.label}: no fragment of the value reached the backend`);
    }
});

// --- row 4: OpenAI wire shape function.arguments ---

test("row 4: an OpenAI-wire function.arguments on a page tool call, as a string or an object with the value in a key, carries no registered value to the backend on either entry point", T, async () => {
    const value = freshValue();
    const calls = [
        { id: "w1", type: "function", function: { name: "lookup", arguments: `{"text":"pre ${splitAt(value, 12, "  ")} post"}` } },
        { id: "w2", type: "function", function: { name: "lookup", arguments: { [value]: "x", text: splitAt(value, 12, "\t") } } },
    ];
    const messages = [
        { role: "user", content: "go" },
        { role: "assistant", content: "", tool_calls: calls },
        ...calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: "ok" })),
    ];
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assert.ok(!leaksIn(body, value), `${path.label}: no fragment of the value reached the backend: ${JSON.stringify(body).slice(0, 500)}`);
        assert.equal(body.messages[0].content, "go", `${path.label}: the request was carried`);
    }
});

// --- row 5: a split value inside JSON-escaped whitespace of tool call arguments (RED) ---

test("row 5: a registered value split by JSON-escaped whitespace inside a tool call's arguments leaves the worker as one [REDACTED], keys included, as a JSON argument string or an object, on both entry points and from both senders", T, async () => {
    const value = freshValue();
    const a = value.slice(0, 10), b = value.slice(10);
    const calls = [
        { id: "e1", name: "lookup", arguments: `{"text":"pre ${a}\\n${b} post"}` },
        { id: "e2", name: "lookup", arguments: `{"text":"pre ${a}\\t${b} post"}` },
        { id: "e3", name: "lookup", arguments: `{"text":"pre ${a}\\r${b} post"}` },
        { id: "e4", name: "lookup", arguments: `{"text":"pre ${a}\\f${b} post"}` },
        { id: "e5", name: "lookup", arguments: `{"text":"pre ${a}\\u000b${b} post"}` },
        { id: "e6", name: "lookup", arguments: { text: `pre ${a}\n${b} post`, [`${value.slice(0, 8)}\n${value.slice(8)}`]: 1, nested: { v: `${value.slice(0, 12)}\t${value.slice(12)}` } } },
        { id: "e7", name: "lookup", arguments: { text: `${a}\r\n${b}`, [`${value.slice(0, 8)}\t${value.slice(8)}`]: 1 } },
        { id: "e8", name: "lookup", arguments: `{"text":"pre ${a}\\u00a0${b} post"}` },
        { id: "e9", name: "lookup", arguments: `{"text":"pre ${a}\\u2028${b} post"}` },
        { id: "e10", name: "lookup", arguments: `raw \n\t${splitTwice(value, 8, 16, "  \n ")} \t end` },
    ];
    const messages = [
        { role: "user", content: "go" },
        { role: "assistant", content: "", tool_calls: calls },
        ...calls.map((c) => ({ role: "tool", tool_call_id: c.id, content: "ok" })),
    ];
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assertMasked(body, value, `${path.label}: JSON-escaped whitespace in arguments`);
        const sent = body.messages.find((m) => m.role === "assistant").tool_calls;
        const byId = Object.fromEntries(sent.map((c) => [c.id, c.function.arguments]));
        for (const c of calls.filter((x) => x.id !== "e10")) {
            assert.ok(String(byId[c.id]).includes(MARK), `${path.label} ${c.id}: the decoded whitespace split leaves a marker: ${byId[c.id]}`);
            assert.ok(!leaksIn(byId[c.id], value), `${path.label} ${c.id}: no fragment of the value in the argument: ${byId[c.id]}`);
        }
        assert.equal(byId.e10, "raw \n\t[REDACTED] \t end", `${path.label}: a non-JSON string argument is matched as text`);
    }
});

// --- row 6: every role alike ---

test("row 6: system, user, assistant and tool messages all take the whitespace-tolerant match: a split registered value in any role leaves the worker as one [REDACTED] on both entry points and from both senders", T, async () => {
    const value = freshValue();
    const roles = ["system", "user", "assistant", "tool"];
    const messages = roles.map((role) => ({ role, content: `(${role}) pre ${splitAt(value, 12, " \n\t ")} post` }));
    const expected = roles.map((role) => `(${role}) pre [REDACTED] post`);
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assert.deepEqual(body.messages.map((m) => m.content), expected, `${path.label}: all four roles are masked`);
        assert.ok(!leaksIn(body, value), `${path.label}: no fragment of the value reached the backend`);
    }
});

// --- row 7: the trigger is the sender and extend, never a payload field ---

test("row 7: the scrub follows the sender and extend, never a field in the payload: a tab sender's look-alike fields do not opt out, and an extension frame's utility call is scrubbed with or without a tab, on both entry points", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, "  \n ");
    const payload = { messages: userMsg(`pre ${split} post`), maxTokens: 32 };
    const lookalike = { ...payload, fromPage: false, sender: EXT_PAGE, extend: "not-utility" };
    const cases = [
        { path: PATHS[0], payload: lookalike },
        { path: PATHS[1], payload: lookalike },
        { path: PATHS[2], payload },
        { path: PATHS[3], payload },
        { path: { label: "FETCH_LLM extend utility from an extension page with no tab", kind: "fetch", sender: EXT_PAGE, extra: { extend: "utility" } }, payload },
        { path: { label: "LLM_STREAM extend utility from an extension page with no tab", kind: "stream", sender: EXT_PAGE, extra: { extend: "utility" } }, payload },
    ];
    for (const { path, payload: p } of cases) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, p);
        assert.equal(body.messages[0].content, "pre [REDACTED] post", `${path.label}: the split value is masked`);
    }
});

// --- row 8: the floor, exact cores under 8, and a core of exactly 8 ---

test("row 8: a registered value whose whitespace-free core is under 8 characters takes the exact match only at the request crossing (exact form cut, split variant and bare core sent as written), and a core of 8 is matched with whitespace ignored", T, async () => {
    const value = freshValue();
    const shortCore = freshValue(7);
    const short = `${shortCore.slice(0, 3)}   ${shortCore.slice(3)}`;
    const shortVariant = `${shortCore.slice(0, 3)} ${shortCore.slice(3)}`;
    const eight = freshValue(8);
    const eightSplit = `${eight.slice(0, 4)}\n\t${eight.slice(4)}`;
    const messages = [
        { role: "user", content: `exact ${short} end` },
        { role: "user", content: `variant ${shortVariant} end` },
        { role: "user", content: `core ${shortCore} end` },
        { role: "user", content: `eight ${eightSplit} end` },
    ];
    const expected = [
        "exact [REDACTED] end",
        `variant ${shortVariant} end`,
        `core ${shortCore} end`,
        "eight [REDACTED] end",
    ];
    const bg = world({ value, more: [{ name: "SHORT_CORE", value: short }, { name: "EIGHT_CORE", value: eight }] });
    for (const path of PATHS) {
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assert.deepEqual(body.messages.map((m) => m.content), expected, `${path.label}: the floor and the boundary`);
    }
});

// --- row 9: positive control, near misses, surroundings, and the asker's array ---

test("row 9: an unregistered spaced string, a near miss and a shared-prefix string are sent unchanged, the exact hit keeps its surroundings, and the asker's messages are not mutated, on both entry points and from both senders", T, async () => {
    const value = freshValue();
    const alt = ALPHABET[(ALPHABET.indexOf(value[12]) + 1) % ALPHABET.length];
    const near = `${value.slice(0, 12)}${alt}${value.slice(13)}`;
    const sharedPrefix = `${value.slice(0, 10)}${freshValue(14)}`;
    const plain = splitAt(freshValue(), 12, " \t\n ");
    const messages = [
        { role: "user", content: `near ${near} end` },
        { role: "user", content: `prefix ${sharedPrefix} end` },
        { role: "user", content: `plain ${plain} end` },
        { role: "user", content: `exact  ${value}\t` },
    ];
    const expected = [
        `near ${near} end`,
        `prefix ${sharedPrefix} end`,
        `plain ${plain} end`,
        "exact  [REDACTED]\t",
    ];
    const sent = structuredClone(messages);
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages, maxTokens: 32 });
        assert.deepEqual(body.messages.map((m) => m.content), expected, `${path.label}: positive control and exact hit`);
        assert.deepEqual(messages, sent, `${path.label}: the asker's messages are left as they were`);
    }
});

// --- row 11: a non-array messages sends nothing and leaks nothing in the error ---

test("row 11: a request whose messages is not an array sends no chat request to the backend, and the error answered carries no part of the value, on both entry points and from both senders", T, async () => {
    const value = freshValue();
    for (const path of PATHS) {
        const bg = world({ value });
        const payload = { messages: `not-array ${value}`, maxTokens: 32, ...path.extra };
        if (path.kind === "fetch") {
            const r = await bg.send({ type: "FETCH_LLM", payload }, structuredClone(path.sender));
            await flush();
            assert.ok(r.error, `${path.label}: refused with an error: ${JSON.stringify(r)}`);
            assert.ok(!JSON.stringify(r).includes(value), `${path.label}: the error carries no part of the value`);
        } else {
            const port = bg.connect("LLM_STREAM", structuredClone(path.sender));
            port.send({ payload });
            for (let i = 0; i < 400 && !port.messages.some((m) => m.type === "done" || m.type === "error"); i++) await tick();
            assert.ok(port.messages.some((m) => m.type === "error"), `${path.label}: refused with an error: ${JSON.stringify(port.messages)}`);
            assert.ok(!port.messages.some((m) => m.type === "done"), `${path.label}: no completion was sent`);
            assert.ok(!JSON.stringify(port.messages).includes(value), `${path.label}: the error carries no part of the value`);
        }
        assert.equal(chatBodies(bg).length, 0, `${path.label}: no chat request reached the backend`);
        assert.ok(!bg.calls.some((c) => JSON.stringify(c.body ?? "").includes(value)), `${path.label}: no backend request carried a part of the value`);
    }
});

// --- row 12: options, format and unknown top-level fields are not forwarded ---

test("row 12: top-level options, format and an unknown field carry no registered value to the backend; the wire body has none of them, on both entry points and from both senders", T, async () => {
    const value = freshValue();
    for (const path of PATHS) {
        const bg = world({ value });
        const payload = {
            messages: userMsg("hi"),
            maxTokens: 32,
            options: { temperature: 0.5, notes: `o ${value}` },
            format: `format ${value}`,
            extra: `extra ${value}`,
        };
        const body = await sendAlong(bg, path, payload);
        assert.equal(body.messages[0].content, "hi", `${path.label}: the message was carried`);
        assert.ok(!JSON.stringify(body).includes(value), `${path.label}: no part of the not-read fields reached the backend`);
        assert.equal(body.options, undefined, `${path.label}: no options field in the wire body`);
        assert.equal(body.format, undefined, `${path.label}: no format field in the wire body`);
        assert.equal(body.extra, undefined, `${path.label}: no unknown field in the wire body`);
    }
});

// --- row 13: another registered form, base64, wrapped across lines ---

test("row 13: a registered form other than the written value (its base64 form) wrapped across whitespace inside message content is cut to one [REDACTED], on both entry points and from both senders", T, async () => {
    const value = freshValue();
    const b64 = Buffer.from(value, "utf8").toString("base64");
    const wrapped = `${b64.slice(0, 10)}\n  ${b64.slice(10, 22)}\t${b64.slice(22)}`;
    for (const path of PATHS) {
        const bg = world({ value });
        const body = await sendAlong(bg, path, { messages: userMsg(`pre ${wrapped} post`), maxTokens: 32 });
        assert.equal(body.messages[0].content, "pre [REDACTED] post", `${path.label}: the wrapped base64 form is cut`);
    }
});
