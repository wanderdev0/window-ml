// redteam-page-request-unread-fields.test.mjs — a registered value placed in a page-started request field outside
// message content, a text part's text and a tool call's arguments must not reach a model backend. Each row drives
// the real bundle (dist/background.js in node:vm, via tests/helpers.js loadBackground) on FETCH_LLM and LLM_STREAM
// from a page tab and from an extension frame's extend:"utility" call, with an unsplit value and with the value
// split by whitespace. The body sent to the backend is valid JSON, a value in payload.model is sent as the marker
// and fails as an unknown model with no value in the error answered, a value in a tool name, a call name, a
// parameter key or a sibling field leaves as the marker, two keys that both become the marker leave as one key,
// and tool_calls[].id and tool_call_id stay equal to each other.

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
const EXT_FRAME = { tab: { id: 7, url: SITE_URL }, url: "chrome-extension://test/sidebar/sidebar.html", origin: "chrome-extension://test", frameId: 0 };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", utilityModel: "tiny" };
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };
const ALPHABET = "BFGHJLPQSUVWXYZ";
function freshValue(len = 24) {
    return Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
}
const splitAt = (value, at, ws = " \n ") => `${value.slice(0, at)}${ws}${value.slice(at)}`;
function leaksIn(text, value, min = 4) {
    const t = typeof text === "string" ? text : JSON.stringify(text ?? "");
    for (let i = 0; i + min <= value.length; i++) if (t.includes(value.slice(i, i + min))) return true;
    return false;
}
function world(value) {
    const bg = loadBackground({
        config,
        local: { ml_secret_registry: [{ name: NAME, value }] },
        onFetch: (call) => {
            const b = call.body || {};
            const known = new Set([config.model, config.utilityModel]);
            if (call.url.includes("/chat/completions") && !known.has(b.model)) {
                return jsonResponse({ error: { message: `model "${b.model}" not found, try pulling it first` } }, 404);
            }
            if (b.stream) return new Response('data: {"message":{"content":"ok"},"done":true}\n\n', { headers: { "content-type": "text/event-stream" } });
            return jsonResponse({ choices: [{ message: { content: "ok" } }] });
        },
    });
    return bg;
}
const chatCalls = (bg) => bg.calls.filter((c) => c.url.includes("/chat/completions"));
const PATHS = [
    { label: "FETCH_LLM from a tab", kind: "fetch", sender: PAGE, extra: {} },
    { label: "LLM_STREAM from a tab", kind: "stream", sender: PAGE, extra: {} },
    { label: "FETCH_LLM extend utility from an extension frame", kind: "fetch", sender: EXT_FRAME, extra: { extend: "utility" } },
    { label: "LLM_STREAM extend utility from an extension frame", kind: "stream", sender: EXT_FRAME, extra: { extend: "utility" } },
];
async function sendAlong(bg, path, payload) {
    const full = { ...payload, ...path.extra };
    const before = chatCalls(bg).length;
    let ok = false;
    let responseText = "";
    if (path.kind === "fetch") {
        const r = await bg.send({ type: "FETCH_LLM", payload: full }, structuredClone(path.sender));
        await flush();
        responseText = JSON.stringify(r);
        ok = r.data === "ok";
    } else {
        const port = bg.connect("LLM_STREAM", structuredClone(path.sender));
        port.send({ payload: full });
        for (let i = 0; i < 400 && !port.messages.some((m) => m.type === "done" || m.type === "error"); i++) await flush();
        responseText = JSON.stringify(port.messages);
        ok = port.messages.some((m) => m.type === "done");
    }
    const calls = chatCalls(bg).slice(before);
    assert.equal(calls.length, 1, `${path.label}: one chat request sent`);
    const raw = calls[0].opts.body;
    assert.equal(typeof raw, "string", `${path.label}: the request body is sent as JSON text`);
    assert.doesNotThrow(() => JSON.parse(raw), `${path.label}: the request body is valid JSON`);
    return { body: calls[0].body, ok, responseText };
}

function row(title, variantsFor, check, { expectUnknownModel = false } = {}) {
    test(`RED TEAM page request: ${title} carries no registered value to the backend and takes the marker, on FETCH_LLM and LLM_STREAM from a page tab and an extension frame's utility call, unsplit or split by whitespace`, T, async () => {
        const value = freshValue();
        const variants = variantsFor(value);
        for (const variant of variants) {
            for (const path of PATHS) {
                const bg = world(value);
                const label = `${path.label} (${variant.name})`;
                const { body, ok, responseText } = await sendAlong(bg, path, { ...variant.payload, maxTokens: 32 });
                if (expectUnknownModel) {
                    assert.equal(ok, false, `${label}: the marked model fails as an unknown model`);
                    assert.ok(responseText.includes("not found"), `${label}: the error says the model was not found`);
                } else {
                    assert.ok(ok, `${label}: request answered`);
                }
                assert.ok(!leaksIn(body, value), `${label}: no part of the registered value reaches the backend body: ${JSON.stringify(body)}`);
                assert.ok(!leaksIn(responseText, value), `${label}: no part of the registered value in the answer: ${responseText}`);
                check(body, variant.name, label, value);
            }
        }
    });
}

const toolsPayload = (value, name, description, parameters = { type: "object", properties: {} }) => ({
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name, description, parameters } }],
});

row(
    "payload.tools name",
    (value) => [
        { name: "unsplit", payload: toolsPayload(value, `n_${value}`, "d") },
        { name: "split", payload: toolsPayload(value, `n_${splitAt(value, 12)}`, "d") },
    ],
    (body, variant, label) => {
        assert.equal(body.tools?.[0]?.function?.name, `n_${MARK}`, `${label}: the tool name carries the marker`);
    },
);
row(
    "payload.tools description",
    (value) => [
        { name: "unsplit", payload: toolsPayload(value, "n", `d ${value}`) },
        { name: "split", payload: toolsPayload(value, "n", `d ${splitAt(value, 12, "\t")}`) },
    ],
    (body, variant, label) => {
        assert.equal(body.tools?.[0]?.function?.description, `d ${MARK}`, `${label}: the tool description carries the marker`);
    },
);
row(
    "payload.tools parameters",
    (value) => [
        {
            name: "unsplit",
            payload: toolsPayload(value, "n", "d", { type: "object", description: `p ${value}`, properties: { [`k_${value}`]: { type: "string" } } }),
        },
        {
            name: "split",
            payload: toolsPayload(value, "n", "d", { type: "object", description: `p ${splitAt(value, 12)}`, properties: { [`k_${splitAt(value, 8, "  ")}`]: { type: "string" } } }),
        },
        {
            name: "two keys that both become the marker",
            payload: toolsPayload(value, "n", "d", { type: "object", description: `p ${value}`, properties: { [`k_${value}`]: { type: "string" }, [`k_${splitAt(value, 12)}`]: { type: "string" } } }),
        },
    ],
    (body, variant, label, value) => {
        const params = body.tools?.[0]?.function?.parameters;
        assert.equal(params?.description, `p ${MARK}`, `${label}: the parameters description carries the marker`);
        const keys = Object.keys(params?.properties ?? {});
        assert.equal(keys.length, 1, `${label}: the properties leave one key, not two: ${JSON.stringify(keys)}`);
        assert.equal(keys[0], `k_${MARK}`, `${label}: the parameter key carries the marker`);
        assert.ok(!leaksIn(keys, value), `${label}: no part of the registered value in the keys`);
    },
);
row(
    "payload.model",
    (value) => [
        { name: "unsplit", payload: { messages: [{ role: "user", content: "hi" }], model: `m_${value}` } },
        { name: "split", payload: { messages: [{ role: "user", content: "hi" }], model: `m_${splitAt(value, 12)}` } },
    ],
    (body, variant, label) => {
        assert.equal(body.model, `m_${MARK}`, `${label}: the model is sent as the marker`);
    },
    { expectUnknownModel: true },
);
row(
    "tool_calls[].id",
    (value) => [
        {
            name: "unsplit",
            payload: {
                messages: [
                    { role: "user", content: "go" },
                    { role: "assistant", content: "", tool_calls: [{ id: value, name: "lookup", arguments: "{}" }] },
                    { role: "tool", tool_call_id: value, content: "ok" },
                ],
            },
        },
        {
            name: "split",
            payload: (() => {
                const id = splitAt(value, 12);
                return {
                    messages: [
                        { role: "user", content: "go" },
                        { role: "assistant", content: "", tool_calls: [{ id, name: "lookup", arguments: "{}" }] },
                        { role: "tool", tool_call_id: id, content: "ok" },
                    ],
                };
            })(),
        },
    ],
    (body, variant, label) => {
        const assistant = body.messages.find((m) => m.role === "assistant");
        const tool = body.messages.find((m) => m.role === "tool");
        assert.ok(assistant?.tool_calls?.[0] && tool, `${label}: the call and its result are in the body`);
        assert.equal(assistant.tool_calls[0].id, MARK, `${label}: the call id carries the marker`);
        assert.equal(tool.tool_call_id, MARK, `${label}: the tool result id carries the marker`);
        assert.equal(assistant.tool_calls[0].id, tool.tool_call_id, `${label}: the call id and tool_call_id stay equal`);
    },
);
row(
    "tool_calls[].name",
    (value) => [
        {
            name: "unsplit",
            payload: {
                messages: [
                    { role: "user", content: "go" },
                    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: value, arguments: "{}" }] },
                    { role: "tool", tool_call_id: "c1", content: "ok" },
                ],
            },
        },
        {
            name: "split",
            payload: {
                messages: [
                    { role: "user", content: "go" },
                    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: splitAt(value, 12), arguments: "{}" }] },
                    { role: "tool", tool_call_id: "c1", content: "ok" },
                ],
            },
        },
    ],
    (body, variant, label) => {
        const assistant = body.messages.find((m) => m.role === "assistant");
        assert.equal(assistant?.tool_calls?.[0]?.function?.name, MARK, `${label}: the call name carries the marker`);
    },
);
row(
    "tool_call_id",
    (value) => [
        {
            name: "unsplit",
            payload: {
                messages: [
                    { role: "user", content: "go" },
                    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "lookup", arguments: "{}" }] },
                    { role: "tool", tool_call_id: value, content: "ok" },
                ],
            },
        },
        {
            name: "split",
            payload: {
                messages: [
                    { role: "user", content: "go" },
                    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "lookup", arguments: "{}" }] },
                    { role: "tool", tool_call_id: splitAt(value, 12), content: "ok" },
                ],
            },
        },
    ],
    (body, variant, label) => {
        const tool = body.messages.find((m) => m.role === "tool");
        assert.ok(tool, `${label}: the tool result is in the body`);
        assert.equal(tool.tool_call_id, MARK, `${label}: tool_call_id carries the marker`);
    },
);
row(
    "a content that is neither string nor array",
    (value) => [
        { name: "unsplit", payload: { messages: [{ role: "user", content: { text: value } }] } },
        { name: "split", payload: { messages: [{ role: "user", content: { text: splitAt(value, 12) } }] } },
    ],
    (body, variant, label) => {
        assert.equal(body.messages?.[0]?.content?.text, MARK, `${label}: the content object's string carries the marker`);
    },
);
row(
    "a text part's sibling fields",
    (value) => [
        {
            name: "unsplit",
            payload: { messages: [{ role: "user", content: [{ type: "text", text: "hi", meta: { v: value }, [`k_${value}`]: 1 }] }] },
        },
        {
            name: "split",
            payload: { messages: [{ role: "user", content: [{ type: "text", text: "hi", meta: { v: splitAt(value, 12) }, [`k_${splitAt(value, 8, "  ")}`]: 1 }] }] },
        },
    ],
    (body, variant, label, value) => {
        const part = body.messages?.[0]?.content?.[0];
        assert.equal(part?.text, "hi", `${label}: the text part's text is unchanged`);
        assert.equal(part?.meta?.v, MARK, `${label}: the sibling value carries the marker`);
        assert.ok(Object.keys(part ?? {}).includes(`k_${MARK}`), `${label}: the sibling key carries the marker: ${JSON.stringify(Object.keys(part ?? {}))}`);
        assert.ok(!leaksIn(Object.keys(part ?? {}), value), `${label}: no part of the registered value in the sibling keys`);
    },
);
