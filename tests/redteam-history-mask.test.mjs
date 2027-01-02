// redteam-history-mask.test.mjs — a secret registered while a run or a worker chat is live (docs/spec/SECRET_HANDLES.md,
// the live-history mask): the next request masks every earlier message but the person's own turns, a value the sender
// supplies cannot forge the worker's mark on a user-role message, and a value has no field left raw on the wire.
//
// The direct rows run the real modules with a mocked `chrome`; the run rows load the built worker (dist/background.js)
// in node:vm through the shared offer harness. Rows H1..H19 and F1..F4 are the red-team pass; H17 and H17b are the
// field-coverage probes, with H17c (a known name is never renamed) and H17d (two names equal once masked).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, streamResponse, loadBackground, runIdOf } = require("./helpers");

// --- the direct modules: a mocked storage, the same shape live-history-mask.test.mjs uses ---

const area = (store) => ({
    get: async (keys) => {
        const list = keys == null ? Object.keys(store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return { ...(keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {}), ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])) };
    },
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
const listeners = [], local = {}, area0 = area(local);
const sync = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m1", apiFormat: "openai" };
globalThis.chrome = {
    storage: { local: area0, session: area({}), sync: area(sync), onChanged: { addListener: (fn) => listeners.push(fn) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};
const scrub = await import("../src/sw/sw-scrub.ts");
const { _setRegistryForTest: register, registryStateNow, SECRET_REGISTRY_KEY } = await import("../src/sw/sw-secret-registry.ts");
const { fetchLLM, streamAgentTurn } = await import("../src/sw/sw-llm.ts");
const chat = await import("../src/sw/sw-chat.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");
let author = null;
try { author = await import("../src/agent/message-author.ts"); } catch { /* absent on the base build: the rows fail on it */ }
const { world, hudOn, shellOn, plain, until, flush } = await import("./offer-tools-harness.mjs");

const T = { timeout: 60000 };
const KEY = SECRET_REGISTRY_KEY ?? "ml_secret_registry";
const VALUE = "hunter2-db-secret", MARK = "[REDACTED:DB_PASSWORD]";
const SECRET = { name: "DB_PASSWORD", value: VALUE };
const OTHER = { name: "TOKEN_B", value: "other-secret-9911" };
const PIXEL = `data:image/png;base64,${VALUE}`;
const BAD = { v: 99, unknown: OTHER.value };
const SITE = "https://site.example/page";
const SITE_ORIGIN = "https://site.example";
const NOT_SENT = "The request was not sent.";

/** The store as a change hears it. */
const store = (v) => { local[KEY] = v; for (const fn of listeners) fn({ [KEY]: { newValue: v } }, "local"); };

/** Runs `f` with fetch answered by `answer(body, n)`, returning every chat request body as text. */
async function wire(answer, f) {
    const sent = [], was = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (String(url) !== sync.chatUrl) return new Response("", { status: 404 });
        sent.push(init.body);
        return await answer(JSON.parse(init.body), sent.length);
    };
    try { await f(); } finally { globalThis.fetch = was; }
    return sent;
}
const ok = (message = { content: "done" }) => new Response(JSON.stringify({ choices: [{ message }] }), { headers: { "content-type": "application/json" } });

/** A world tool hook: returns the given result for a real tool call, undefined for the worker's housekeeping probes. */
const tool = (fn) => async (_tabId, raw) => {
    const p = raw?.payload ?? {};
    if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return undefined;
    return fn ? await fn(p, raw) : { result: "ok" };
};

const errorOf = (w) => w.bg.tabMessages.map(([, m]) => plain(m)?.event).filter((e) => e?.kind === "agent-result").at(-1)?.error;

/** The test browser token `helpers.loadBackground` treats as this browser session. */
const EVICT = "ab".repeat(16);
/** A HUD sender's START_RUN on tab 7. */
const hudTurn = (runId, task, resumeMessages) => ({ type: "START_RUN", payload: {
    runId, task, systemPrompt: "sys", tools: [], model: "default-model", think: null, maxSteps: 2,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...(resumeMessages ? { resumeMessages } : {}),
} });
/** The role-user texts of one request body. */
const userTextsOf = (body) => body.messages.filter((m) => m.role === "user").map((m) => String(m.content));

// --- H1..H3, H12, H13, H15: a live run masks earlier history when the registry changes ---

test("H1 run, not streamed: earlier model reply, call argument and tool result are masked in the next request after a registration between steps, with and without an image", T, async () => {
    for (const images of [null, [PIXEL]]) {
        const w = world({ local: { [KEY]: [] }, config: images ? { defaultModelVision: "yes" } : {}, script: [{ name: "scroll", args: { q: VALUE } }], onToolCall: tool(() => ({ result: `tool says ${VALUE}` })) });
        const hash = await w.startHeld({ task: "collect it", ...(images ? { images } : {}) });
        const first = plain(w.state.bodies[0]);
        const person = (msgs) => msgs.findIndex((m) => m.role === "user" && JSON.stringify(m.content).includes("collect it"));
        const personIdx = person(first.messages);
        assert.ok(personIdx >= 0, "the person's turn is in the first request");
        assert.equal(first.messages.length, personIdx + 1, "control: only the person's turn and the system prompt at the first request");
        assert.ok(!JSON.stringify(first.messages.filter((_m, i) => i !== personIdx)).includes(VALUE), "control: nothing registered at the first request");
        w.bg.setLocal({ [KEY]: [SECRET] });
        await w.settle(hash);
        const second = plain(w.state.bodies.at(-1));
        assert.ok(second.messages.length > first.messages.length, "the second request carries the tool call and result");
        assert.deepEqual(second.messages[personIdx], first.messages[personIdx], "the person's turn and its image are unchanged");
        for (const [i, m] of second.messages.entries()) {
            if (i === personIdx) continue;
            assert.ok(!JSON.stringify(m).includes(VALUE), `message ${i} still holds the value: ${JSON.stringify(m).slice(0, 200)}`);
        }
        assert.ok(JSON.stringify(second.messages).includes(MARK), "the mark is in the request");
        assert.ok(!JSON.stringify(second.messages).includes('"by"'), "the mark on a message never reaches the wire");
    }
});

test("H1 direct: system text, reply, reasoning and JSON-text call arguments are masked; reasoning goes back masked when the server asks for it", T, async () => {
    sync.chatUrl = "http://host-h1r/api/chat/completions";
    try {
        assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
        store([]);
        const messages = [
            { role: "system", content: `sys ${VALUE}` },
            { role: "user", content: "person", images: [PIXEL] },
            { role: "assistant", content: `said ${VALUE}`, reasoning: `thought ${VALUE}`, tool_calls: [{ id: "c1", name: "exec", arguments: JSON.stringify({ code: `x(${VALUE})` }) }] },
            { role: "tool", tool_call_id: "c1", content: `result ${VALUE}` },
        ];
        const check = scrub.historyCheck(registryStateNow());
        const sent = await wire((_b, n) => {
            if (n === 1) { store([SECRET]); return new Response("reasoning_content must be passed back", { status: 400 }); }
            return ok();
        }, () => fetchLLM({ messages, raw: true }, undefined, check));
        assert.ok(sent.length >= 2);
        const last = JSON.parse(sent.at(-1));
        assert.equal(last.messages[0].content, `sys ${MARK}`);
        assert.equal(last.messages[1].content[0].text, "person", "the person's turn is untouched");
        assert.equal(last.messages[1].content[1].image_url.url, PIXEL, "the person's image is untouched");
        assert.equal(last.messages[2].content, `said ${MARK}`);
        assert.equal(last.messages[2].reasoning_content, `thought ${MARK}`);
        assert.ok(!last.messages[2].tool_calls[0].function.arguments.includes(VALUE));
        assert.ok(!last.messages[3].content.includes(VALUE));
        assert.ok(!sent.join("").includes('"by"'));
    } finally { sync.chatUrl = "http://host/api/chat/completions"; }
});

/** A streamed worker run on tab 7 whose model answers from `steps` (each: {content?, reasoning?, tool_calls?}), SSE. */
function streamWorld({ local = [], steps, onTool } = {}) {
    let bg;
    let turn = 0;
    const bodies = [];
    const sse = (o) => `data: ${JSON.stringify(o)}\n`;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true },
        local: { ml_site_schema: 2, ml_site_always: [SITE_ORIGIN], ml_site_agents: { [SITE_ORIGIN]: "always" }, ml_site_denied: [], ml_site_selfapprove: [], ml_site_visible: [], [KEY]: local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site" }],
        siteGate: true,
        siteAgents: "always",
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(plain(call.body));
            const s = steps[turn++] ?? { content: "done" };
            const chunks = [];
            if (s.reasoning) chunks.push(sse({ choices: [{ delta: { reasoning_content: s.reasoning } }] }));
            if (s.content) chunks.push(sse({ choices: [{ delta: { content: s.content } }] }));
            if (s.tool_calls) chunks.push(sse({ choices: [{ delta: { tool_calls: s.tool_calls.map((c, i) => ({ index: i, id: c.id ?? `c${turn}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) } }] }));
            chunks.push(sse({ choices: [{ delta: {}, finish_reason: s.tool_calls ? "tool_calls" : "stop" }] }), "data: [DONE]\n");
            return streamResponse(chunks);
        },
        onTabMessage: async (tabId, raw) => {
            const msg = plain(raw);
            if (!msg) return undefined;
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(tabId, SITE));
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            if (onTool) return await onTool(p, raw, bg);
            return { result: "ok" };
        },
    });
    const runState = () => bg.context.__mlRunStateForTest();
    const ended = (hash) => !runState().controllers.includes(hash) && !runState().starting.includes(hash);
    const run = async (extra = {}) => {
        const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "stream task", surface: "hud", maxSteps: 4, stream: true, ...extra }, { keep: true });
        assert.ok(await until(() => ended(hash)), "the streamed run ends");
        await flush(12);
        return hash;
    };
    return { bg, bodies, ended, run };
}

test("H2 run, streamed: a value in an earlier reply, call argument or tool result, registered during the tool run, is masked in the next streamed request", T, async () => {
    let registered = false;
    const sw = streamWorld({
        steps: [{ content: `say ${VALUE}`, reasoning: `thought ${VALUE}`, tool_calls: [{ name: "scroll", args: { q: VALUE } }] }, { content: "done" }],
        onTool: (_p, _raw, bg) => { if (!registered) { registered = true; bg.setLocal({ [KEY]: [SECRET] }); } return { result: `tool says ${VALUE}` }; },
    });
    const hash = await sw.run();
    assert.ok(await until(() => sw.bodies.length === 2 && sw.ended(hash)), "two streamed requests were made");
    const [first, second] = sw.bodies;
    assert.ok(!JSON.stringify(first).includes(VALUE), "control: nothing registered at the first request");
    for (const [i, m] of second.messages.entries()) {
        assert.ok(!JSON.stringify(m).includes(VALUE), `message ${i} holds the value after the registration: ${JSON.stringify(m).slice(0, 200)}`);
    }
    assert.ok(JSON.stringify(second.messages).includes(MARK), "the earlier reply is masked");
    assert.ok(!JSON.stringify(second.messages).includes('"by"'));
});

test("H3 a value registered while a tool runs is masked in the request carrying its result, and earlier raw history is masked too", T, async () => {
    let calls = 0;
    const w = world({
        local: { [KEY]: [] },
        script: [{ name: "scroll", args: {} }, { name: "scroll", args: {} }],
        onToolCall: tool(() => {
            calls++;
            if (calls === 2) w.bg.setLocal({ [KEY]: [SECRET] });
            return { result: calls === 1 ? `first ${VALUE}` : `second ${VALUE}` };
        }),
    });
    const hash = await w.startHeld();
    await w.settle(hash);
    assert.equal(w.chatCount(), 3);
    const [, second, third] = w.state.bodies.map(plain);
    assert.ok(JSON.stringify(second).includes(VALUE), "control: the first step's raw result was sent before the registration");
    assert.ok(!JSON.stringify(third).includes(VALUE), "no raw value in the request carrying the tool result");
    const toolTexts = third.messages.filter((m) => m.role === "tool").map((m) => m.content);
    assert.equal(toolTexts.length, 2);
    assert.ok(toolTexts.every((t) => t.includes(MARK)), JSON.stringify(toolTexts));
    const logged = plain(await w.log()).filter((x) => x.subsystem === "secrets" && x.kind === "history-masked");
    assert.equal(logged.length, 1);
    assert.deepEqual(logged[0].detail, { step: 3, messages: 1 });
});

test("H12 two registrations between two sends are both masked", T, async () => {
    const w = world({
        local: { [KEY]: [] },
        script: [{ name: "scroll", args: { q: VALUE, r: OTHER.value } }],
        onToolCall: tool((_p, _raw) => {
            w.bg.setLocal({ [KEY]: [SECRET] });
            w.bg.setLocal({ [KEY]: [SECRET, OTHER] });
            return { result: "ok" };
        }),
    });
    const hash = await w.startHeld();
    await w.settle(hash);
    assert.equal(w.chatCount(), 2);
    const second = plain(w.state.bodies[1]);
    assert.ok(!JSON.stringify(second).includes(VALUE) && !JSON.stringify(second).includes(OTHER.value), "both values are masked");
    assert.ok(second.messages.some((m) => JSON.stringify(m).includes(MARK) && JSON.stringify(m).includes("[REDACTED:TOKEN_B]")), "both markers are in the request");
});

test("H13 removing a registration changes the list and restores nothing", async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    const check = scrub.historyCheck(registryStateNow());
    const messages = [{ role: "tool", tool_call_id: "c", content: `${VALUE} ${OTHER.value}` }];
    store([SECRET, OTHER]);
    assert.equal(check(messages), true);
    assert.equal(messages[0].content, `${MARK} [REDACTED:TOKEN_B]`);
    store([]);
    const told = [];
    const check2 = scrub.historyCheck(Object.assign(registryStateNow(), {}));
    const before = structuredClone(messages);
    assert.equal(check(messages), false, "a removal masks nothing");
    assert.deepEqual(messages, before, "the masked history is not restored");
    // A new occurrence after removal is not masked by the old list; registering again masks it.
    const fresh = [{ role: "tool", tool_call_id: "c2", content: `again ${VALUE}` }];
    assert.equal(check2(fresh), false);
    assert.equal(fresh[0].content, `again ${VALUE}`);
    store([SECRET]);
    assert.equal(check2(fresh), true);
    assert.equal(fresh[0].content, `again ${MARK}`);
    assert.ok(told.length === 0);
    store([]);
});

test("H15 a re-mask touches no image and no person's turn byte", async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    sync.chatUrl = "http://host-h15/api/chat/completions";
    try {
        store([]);
        const messages = [
            { role: "user", content: `person ${VALUE}`, images: [PIXEL] },
            { role: "user", content: `worker ${VALUE}`, images: [PIXEL, "data:image/png;base64,AAAA"], by: "worker" },
        ];
        const personRef = messages[0], imagesRef = messages[1].images;
        const baseline = await wire(() => ok(), () => fetchLLM({ messages, raw: true }));
        const check = scrub.historyCheck(registryStateNow());
        store([SECRET]);
        assert.equal(check(messages), true);
        assert.equal(messages[0], personRef, "the person's message object is not even copied");
        assert.equal(messages[1].images, imagesRef, "the images array is not copied");
        assert.deepEqual(messages[1].images, [PIXEL, "data:image/png;base64,AAAA"]);
        assert.equal(messages[1].content, `worker ${MARK}`);
        const after = await wire(() => ok(), () => fetchLLM({ messages, raw: true }, undefined, check));
        const a = JSON.parse(baseline[0]), b = JSON.parse(after[0]);
        assert.deepEqual(b.messages[0], a.messages[0], "the person's turn is byte-identical to before the registration");
        const workerAfter = b.messages[1];
        assert.equal(workerAfter.content[0].text, `worker ${MARK}`);
        assert.equal(workerAfter.content[1].image_url.url, PIXEL);
        assert.equal(workerAfter.content[2].image_url.url, "data:image/png;base64,AAAA");
        assert.equal(workerAfter.content.length, a.messages[1].content.length, "every image part is still sent");
        store([]);
    } finally { sync.chatUrl = "http://host/api/chat/completions"; }
});

test("H14 a value registered while a reply streams is masked in the next request that carries the reply, and the person's turn is not", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    assert.equal(typeof streamAgentTurn, "function", "streamAgentTurn exists");
    store([]);
    sync.chatUrl = "http://host-h14/api/chat/completions";
    try {
        const enc = new TextEncoder();
        const check = scrub.historyCheck(registryStateNow());
        const payload = { messages: [{ role: "user", content: `person ${VALUE}` }] };
        const sent = await wire(async (_body, n) => {
            if (n === 1) {
                return new Response(new ReadableStream({
                    start(c) {
                        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `reply ${VALUE}` } }] })}\n`));
                        store([SECRET]); // registered mid-stream, after the request was sent
                        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: " tail" } }] })}\n`));
                        c.enqueue(enc.encode("data: [DONE]\n"));
                        c.close();
                    },
                }), { headers: { "content-type": "text/event-stream" } });
            }
            return ok();
        }, async () => {
            const r = await streamAgentTurn(payload, () => {}, undefined, check);
            assert.equal(r.content, `reply ${VALUE} tail`);
            const next = [...payload.messages, { role: "assistant", content: r.content }];
            await fetchLLM({ messages: next, raw: true }, undefined, check);
        });
        assert.equal(sent.length, 2, "two requests were sent");
        const last = JSON.parse(sent[1]);
        assert.ok(last.messages[0].content.includes(VALUE), "the person's turn stays as sent");
        assert.equal(last.messages[1].content, `reply ${MARK} tail`, "the streamed reply is masked in the next request");
    } finally { sync.chatUrl = "http://host/api/chat/completions"; store([]); }
});

// --- H4: a worker chat's three sends ---

function configureChat(over = {}) {
    const events = [], requests = [], stored = new Map();
    const base = {
        emit: (e) => events.push(e), now: () => 1000,
        call: async (req, _sig, check) => { check?.(req.messages); requests.push(structuredClone(req.messages)); return { content: "done", model: "m1" }; },
        load: async (hash) => stored.get(hash) ?? null, save: async (hash, s) => { stored.set(hash, structuredClone(s)); },
        images: async () => ({ route: "model" }), read: async () => "",
        scrub: async () => ({ text: (s) => s, again: (s) => s, prior: (s) => s, deep: (v) => v, note: () => "", sentAsIs: () => [], cutsOf: () => [] }),
        masking: { now: registryStateNow, since: (under) => scrub.historyCheck(under, { held: scrub.turnHeld }) },
    };
    chat.configureBackgroundChats({ ...base, ...over });
    return { events, requests, stored };
}
const waitEvent = async (events, kind, n = 1) => {
    for (let i = 0; i < 800; i++) {
        const found = events.filter((e) => e.kind === kind);
        if (found.length >= n) return found;
        await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`${kind} event not seen`);
};

test("H4 chat call: a rehydrated chat masks earlier replies on the copy, the stored chat stays raw, and the chat event equals what was sent", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([SECRET]);
    const hash = "a1a1a1a1";
    const d = configureChat();
    d.stored.set(hash, { messages: [{ role: "user", content: "old" }, { role: "assistant", content: `answer ${VALUE}` }], model: "m1", scrubbedFrom: 0 });
    assert.equal(await chat.sendBackgroundChat(hash, "two"), "turn");
    await waitEvent(d.events, "chat-result", 1);
    assert.equal(d.requests.length, 1);
    assert.equal(d.requests[0][1].content, `answer ${MARK}`, "the earlier reply is masked on the copy");
    assert.equal(d.requests[0][0].content, "old");
    const ev = d.events.find((e) => e.kind === "chat");
    assert.deepEqual(ev.request.messages, d.requests[0], "the emitted chat event holds what was sent");
    assert.ok(d.stored.get(hash).messages[1].content.includes(VALUE), "the stored chat is not rewritten");
    chat.forgetBackgroundChat(hash);
    store([]);
});

test("H4 chat stream: a masked copy is streamed, the stored chat stays raw, and the chat event equals what was sent; a held change sends nothing and says what to repair", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([SECRET]);
    const hash = "b2b2b2b2";
    const d = configureChat({
        stream: async (req, _onDelta, _sig, check) => { check?.(req.messages); d.requests.push(structuredClone(req.messages)); return { content: "streamed", model: "m1" }; },
        call: async () => { throw new Error("call should not be used for a streamed chat"); },
    });
    d.stored.set(hash, { messages: [{ role: "user", content: "old" }, { role: "assistant", content: `answer ${VALUE}` }], model: "m1", scrubbedFrom: 0 });
    assert.equal(await chat.sendBackgroundChat(hash, "two"), "turn");
    await waitEvent(d.events, "chat-result", 1);
    assert.equal(d.requests[0][1].content, `answer ${MARK}`);
    assert.deepEqual(d.events.find((e) => e.kind === "chat").request.messages, d.requests[0]);
    assert.ok(d.events.find((e) => e.kind === "chat").streaming === true);
    assert.ok(d.stored.get(hash).messages[1].content.includes(VALUE), "the stored chat is not rewritten");
    assert.equal(await chat.sendBackgroundChat(hash, "held"), "turn");
    store([SECRET, OTHER]); // readable change: no hold
    await waitEvent(d.events, "chat-result", 2);
    store(BAD); // unreadable change: held
    assert.equal(await chat.sendBackgroundChat(hash, "held-bad"), "turn");
    const errs = await waitEvent(d.events, "chat-error", 1);
    assert.equal(errs[0].error, scrub.TURN_HELD);
    assert.equal(d.requests.length, 2, "the held turn sent nothing");
    assert.equal(d.requests[1].at(-1).content, "held");
    assert.ok(d.requests[1][1].content === `answer ${MARK}` && !JSON.stringify(d.requests[1]).includes(VALUE));
    assert.ok(d.events.filter((e) => e.kind === "chat").at(-1).request.messages.at(-1).content === "held-bad", "the held message stays in the transcript");
    chat.forgetBackgroundChat(hash);
    store([]);
});

test("H4 chat callTools: the tool loop checks again before each call, so a value registered during a tool run is masked in the next call, and the chat event equals the first call", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    const hash = "c3c3c3c3";
    let turn = 0, registered = false;
    const d = configureChat({
        call: async () => { throw new Error("call should not be used when read_pages is offered"); },
        callTools: async (req, _live, _sig, check) => {
            check?.(req.messages);
            d.requests.push(structuredClone(req.messages));
            turn++;
            return turn === 1
                ? { content: `thinking ${VALUE}`, tool_calls: [{ id: "t1", name: "read_pages", arguments: { file: "missing.pdf", pages: "1" } }] }
                : { content: "done" };
        },
        takesTools: async () => true,
        readHeld: async () => JSON.stringify({ pageCount: 2, pages: [] }),
        scrubResult: async (text) => { if (!registered) { registered = true; store([SECRET]); } return text; },
    });
    d.stored.set(hash, {
        messages: [{ role: "user", content: "old" }, { role: "assistant", content: `old answer ${VALUE}` }],
        model: "m1", scrubbedFrom: 0, files: [{ name: "a.pdf", pages: 2, sent: 0, doc: "d1", data: "b1" }],
    });
    assert.equal(await chat.sendBackgroundChat(hash, "two"), "turn");
    await waitEvent(d.events, "chat-result", 1);
    assert.equal(d.requests.length, 2, "the tool loop made two model calls");
    assert.ok(JSON.stringify(d.requests[0]).includes(VALUE), "control: nothing registered at the first call");
    assert.ok(!JSON.stringify(d.requests[1]).includes(VALUE), "the second call masks the reply and stored answer");
    assert.ok(d.requests[1][1].content === `old answer ${MARK}` && d.requests[1].at(-2).content === `thinking ${MARK}`, JSON.stringify(d.requests[1]));
    assert.deepEqual(d.events.find((e) => e.kind === "chat").request.messages, d.requests[0], "the chat event holds the first request's messages");
    chat.forgetBackgroundChat(hash);
    store([]);
});

// --- H5, H6, H6b: whose message is masked, and who may set the mark ---

test("H5 a value in the person's turn stays as sent (also when registered after the send) and is masked in every other message", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    const messages = [
        { role: "user", content: `person sent ${VALUE}` },
        { role: "assistant", content: `said ${VALUE}` },
        { role: "tool", tool_call_id: "c1", content: `result ${VALUE}` },
        { role: "user", content: `worker ${VALUE}`, by: "worker" },
    ];
    const first = await wire(() => ok(), () => fetchLLM({ messages, raw: true }));
    assert.ok(first[0].includes(VALUE), "control: the value was sent while unregistered");
    const check = scrub.historyCheck(registryStateNow());
    store([SECRET]);
    const second = await wire(() => ok(), () => fetchLLM({ messages, raw: true }, undefined, check));
    const body = JSON.parse(second[0]);
    assert.ok(body.messages[0].content.includes(VALUE), "the person's turn keeps the value");
    assert.ok(!body.messages[0].content.includes("[REDACTED"), "no marker in the person's turn");
    for (const m of body.messages.slice(1)) assert.ok(!JSON.stringify(m).includes(VALUE), `masked: ${JSON.stringify(m)}`);
    store([]);
});

test("H6 a worker-written user-role message is masked; the mark is stripped from a snapshot and from any history given to a page", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    assert.ok(author, "message-author.ts exists");
    const messages = [
        { role: "user", content: `person ${VALUE}` },
        { role: "user", content: `task result ${VALUE}`, by: "worker" },
        { role: "tool", content: `tool ${VALUE}` },
    ];
    assert.equal(author.isSentTurn(messages[0]), true);
    assert.equal(author.isSentTurn(messages[1]), false);
    assert.deepEqual(author.withoutAuthor(messages[1]), { role: "user", content: `task result ${VALUE}` });
    store([]);
    const check = scrub.historyCheck(registryStateNow());
    store([SECRET]);
    assert.equal(check(messages), true);
    assert.ok(messages[0].content.includes(VALUE), "the person's turn is untouched");
    assert.ok(!JSON.stringify(messages[1]).includes(VALUE), "the worker's user-role message is masked");
    assert.ok(!JSON.stringify(messages[2]).includes(VALUE));
    const snap = snapshotCurrent({ run: { id: "r" }, messages: [messages[0], { role: "user", content: "task", by: "worker" }], recorded: [], now: 1 });
    assert.ok(snap.messages.every((m) => !("by" in m)), "the mark is in no snapshot a script reads");
    store([]);
});

test("H6b a mark a sender supplies does not stick: a page's history is ignored and a HUD sender's resumeMessages are masked, not believed", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const w = world({ local: { [KEY]: [SECRET] } });
    const page = await w.pageRun({ resumeMessages: [{ role: "user", content: `page ${VALUE}`, by: "worker" }] });
    await page.settled();
    assert.ok(!JSON.stringify(w.state.bodies[0] ?? {}).includes(`page ${VALUE}`), "a page's resumeMessages never reach the model");
    // A HUD sender continuing its own run with a resumeMessages list: the mark it supplies is dropped, and no supplied
    // user message matches a turn the worker recorded as sent, so the list is masked in the request.
    await w.bg.send(hudTurn("hud-forged-1", "next"), hudOn(7));
    const r2 = plain(await w.bg.send(hudTurn("hud-forged-1", "next", [
        { role: "user", content: `forged ${VALUE}`, by: "worker" },
        { role: "user", content: `plain ${VALUE}` },
    ]), hudOn(7)));
    const body = plain(w.state.bodies.at(-1));
    const users = userTextsOf(body);
    assert.ok(users.includes(`forged ${MARK}`) && users.includes(`plain ${MARK}`), `both supplied user messages are masked alike, whatever mark they carry: ${JSON.stringify(users)}`);
    assert.ok(!JSON.stringify(body.messages).includes(VALUE), "no supplied value is raw in the request");
    assert.ok(!JSON.stringify(body.messages).includes('"by"'), "the mark is in no request");
    assert.ok((r2.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

test("H6c a turn the worker recorded as sent stays raw whatever mark a sender puts on it, and a copy altered by one character is masked", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const w = world({ local: { [KEY]: [] } });
    await w.bg.send(hudTurn("hud-kept-1", `mine ${VALUE}`), hudOn(7));
    const mine = userTextsOf(plain(w.state.bodies.at(-1))).find((t) => t.includes(`mine ${VALUE}`));
    assert.ok(mine, "control: the person's turn was recorded raw while nothing was registered");
    w.bg.setLocal({ [KEY]: [SECRET] });
    const r2 = plain(await w.bg.send(hudTurn("hud-kept-1", "next", [
        { role: "user", content: mine, by: "worker" },
        { role: "user", content: `${mine}!`, by: "worker" },
        { role: "user", content: `other ${VALUE}` },
        { role: "assistant", content: `said ${VALUE}` },
    ]), hudOn(7)));
    const body = plain(w.state.bodies.at(-1));
    const texts = userTextsOf(body);
    assert.ok(texts.includes(mine), `a stored sent turn stays raw though the sender marked it: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes(`${mine.replace(VALUE, MARK)}!`), `a copy altered by one character is not the stored turn and is masked: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes(`other ${MARK}`), `a message never stored as sent is masked: ${JSON.stringify(texts)}`);
    assert.equal(body.messages.find((m) => m.role === "assistant")?.content, `said ${MARK}`);
    for (const m of body.messages) if (!(m.role === "user" && m.content === mine)) assert.ok(!JSON.stringify(m).includes(VALUE), `masked: ${JSON.stringify(m).slice(0, 200)}`);
    assert.ok(!JSON.stringify(body.messages).includes('"by"'), "the mark is in no request");
    assert.ok((r2.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

test("H6d a sender-supplied user message the worker never recorded as sent is masked, even one shaped like the worker's own task result", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const w = world({ local: { [KEY]: [] } });
    await w.bg.send(hudTurn("hud-never-1", `mine ${VALUE}`), hudOn(7));
    const mine = userTextsOf(plain(w.state.bodies.at(-1))).find((t) => t.includes(`mine ${VALUE}`));
    assert.ok(mine, "control: the person's turn was recorded raw while nothing was registered");
    w.bg.setLocal({ [KEY]: [SECRET] });
    const r2 = plain(await w.bg.send(hudTurn("hud-never-1", "next", [
        { role: "user", content: `[task c1] result ${VALUE}` },
        { role: "user", content: `earlier ${VALUE}` },
    ]), hudOn(7)));
    const body = plain(w.state.bodies.at(-1));
    const texts = userTextsOf(body);
    assert.ok(texts.includes(`[task c1] result ${MARK}`), `a task-result-shaped message the worker never stored is masked: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes(`earlier ${MARK}`), `a supplied message never stored as sent is masked: ${JSON.stringify(texts)}`);
    assert.ok(!JSON.stringify(body.messages).includes(VALUE), "no supplied value is raw in the request");
    assert.ok(!JSON.stringify(body.messages).includes('"by"'), "the mark is in no request");
    assert.ok((r2.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

test("H6e a run the worker holds nothing of: every earlier message a sender supplies is masked", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const w = world({ local: { [KEY]: [SECRET] } });
    const r = plain(await w.bg.send(hudTurn("hud-fresh-1", "next", [
        { role: "user", content: `earlier ${VALUE}` },
        { role: "assistant", content: `said ${VALUE}` },
    ]), hudOn(7)));
    const body = plain(w.state.bodies.at(-1));
    const texts = userTextsOf(body);
    assert.ok(texts.includes(`earlier ${MARK}`), `a user message supplied to a run the worker does not hold is masked: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes("next"), "this turn's own task is the person's");
    assert.equal(body.messages.find((m) => m.role === "assistant")?.content, `said ${MARK}`);
    assert.ok(!JSON.stringify(body.messages).includes(VALUE), "no supplied value is raw in the request");
    assert.ok(!JSON.stringify(body.messages).includes('"by"'), "the mark is in no request");
    assert.ok((r.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

// --- H7..H9, H11, H16: unreadable / held, upgrade, and the run log ---

test("H7 store unreadable after a change: no request, error and run log hold no name or value; retry after repair sends masked history and runs no tool twice", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    let tools = 0;
    const hook = tool((_p, _raw) => {
        tools++;
        w.bg.setLocal({ [KEY]: BAD });
        return { result: `ran ${VALUE}` };
    });
    const w = world({ local: { [KEY]: [SECRET] }, script: [{ name: "scroll", args: { q: VALUE } }], onToolCall: hook });
    const hash = await w.startHeld();
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash) && errorOf(w)), "the run stopped");
    assert.equal(errorOf(w), scrub.STEP_HELD);
    assert.equal(w.chatCount(), 1, "no second request was sent");
    assert.equal(tools, 1);
    const held = plain(await w.log()).filter((x) => x.subsystem === "secrets" && x.kind === "step-held");
    assert.equal(held.length, 1);
    assert.equal(held[0].reason, "registry-unreadable");
    assert.deepEqual(held[0].detail, { step: 2 });
    for (const word of [VALUE, "DB_PASSWORD", "ACME_TOKEN", "TOKEN_B"]) {
        assert.ok(!JSON.stringify(held).includes(word), `the step-held record carries "${word}"`);
        assert.ok(!String(errorOf(w)).includes(word), `the error carries "${word}"`);
    }
    assert.deepEqual(plain(w.bg.localStore[KEY]), BAD, "the store is untouched");
    // Repair and continue: masked history, no second tool run.
    w.bg.setLocal({ [KEY]: [SECRET] });
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "continue", surface: "hud" } }, hudOn(7));
    assert.ok(await until(() => w.chatCount() === 2 && w.ended(hash)), "the repaired run asked the model again");
    assert.equal(tools, 1, "no tool ran twice");
    const second = plain(w.state.bodies[1]);
    assert.ok(!JSON.stringify(second).includes(VALUE), "the retried request masks the history");
    assert.ok(JSON.stringify(second.messages).includes(MARK), "the value was masked, not dropped from the record");
    const masked = plain(await w.log()).filter((x) => x.subsystem === "secrets" && x.kind === "history-masked");
    assert.ok(masked.length >= 1, "the run log records the re-mask");
    for (const r of masked) assert.ok(!/[DB_PASSWORD|ACME_TOKEN|TOKEN_B]/.test(JSON.stringify(r)) && !JSON.stringify(r).includes(VALUE));
});

test("H8 store unreadable, list unchanged: the step is sent (it is not held and nothing is re-masked)", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([SECRET]);
    store(BAD);
    const messages = [{ role: "tool", tool_call_id: "c", content: "unchanged" }];
    const check = scrub.historyCheck(registryStateNow());
    await assert.rejects((await import("../src/sw/sw-secret-registry.ts")).registryReady());
    assert.equal(check(messages), false, "the unchanged unreadable list holds nothing");
    sync.chatUrl = "http://host-h8/api/chat/completions";
    try {
        const sent = await wire(() => ok(), () => fetchLLM({ messages, raw: true }, undefined, check));
        assert.equal(sent.length, 1, "the step was sent");
        assert.deepEqual(JSON.parse(sent[0]).messages, [{ role: "tool", tool_call_id: "c", content: "unchanged" }]);
    } finally { sync.chatUrl = "http://host/api/chat/completions"; }
    store([]);
});

test("H9 page-built run: readable tool results carry the named mark and no mark reaches the wire; a held step gives the page exactly the not-sent sentence", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const call = { name: `no_such_tool_${VALUE}`, args: {} };
    // Readable: the tool result is masked with the same marker as a worker's run.
    const w1 = world({ local: { [KEY]: [SECRET] }, script: [call] });
    w1.join(7);
    const ans1 = await (await w1.pageRun()).settled();
    const body1 = plain(w1.state.bodies[1]);
    const tools1 = body1.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.equal(tools1.length, 1);
    assert.ok(tools1[0].includes("[REDACTED:DB_PASSWORD]") && !tools1[0].includes(VALUE), `the second request's tool result is masked: ${tools1[0]}`);
    assert.ok(!JSON.stringify(body1.messages).includes('"by"') && !JSON.stringify(ans1).includes('"by"') && !JSON.stringify(w1.bg.tabMessages).includes('"by"'));
    // Held: the page gets the exact sentence, no repair text, no name, no value.
    const w2 = world({ local: { [KEY]: [SECRET] }, script: [call] });
    w2.join(7);
    w2.state.holdOn = true;
    const run2 = await w2.pageRun();
    assert.ok(await until(() => w2.chatCount() === 1 && w2.gates.length === 1), "the first call is held");
    w2.bg.setLocal({ [KEY]: BAD });
    w2.releaseAll();
    const ans2 = await run2.settled();
    assert.deepEqual(ans2, { error: NOT_SENT }, "the page gets exactly the not-sent sentence");
    const page = JSON.stringify([ans2, w2.bg.tabMessages]);
    for (const word of ["Settings, Secrets", "registered secrets", "DB_PASSWORD", "ACME_TOKEN", OTHER.value]) {
        assert.ok(!page.includes(word), `the page's turn carries "${word}"`);
    }
    assert.ok(!JSON.stringify(ans2).includes(VALUE), "the answer holds no value");
});

test("H11 upgrade: an old build's stored run (no mark) keeps its user-role messages raw on RESUME_RUN and has the rest masked in the next request", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const oldHistory = [
        { role: "assistant", content: `said ${VALUE}`, reasoning: `thought ${VALUE}`, tool_calls: [{ id: "c1", name: "exec", arguments: { code: `x(${VALUE})` } }] },
        { role: "tool", tool_call_id: "c1", content: `result ${VALUE}` },
        { role: "user", content: `old task result ${VALUE}` },
        { role: "user", content: `person ${VALUE}` },
    ];
    const before = structuredClone(oldHistory);
    const w = world({
        local: { [KEY]: [SECRET], [`ml_bgrun_${runIdOf("uprun-1")}`]: {
            p: { runId: runIdOf("uprun-1"), task: "next", systemPrompt: "sys", tools: [], model: "default-model", think: null, maxSteps: 2,
                 autoApprovePython: false, autoApproveReadonly: false, surface: "off", inputScrubbed: true },
            tabId: 7, messages: structuredClone(oldHistory), version: "9.9.9", ts: Date.now(), browser: EVICT,
        } },
        session: { privacyModeSession: true, ml_sessions_browser_seen: true, ml_browser_token: EVICT },
    });
    const r = plain(await w.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("uprun-1"), task: "next" } }, hudOn(7)));
    assert.ok(!r?.error, `the resume was accepted: ${JSON.stringify(r)}`);
    const body = plain(w.state.bodies.at(-1));
    assert.ok(body, "the resumed turn reached the server");
    const users = body.messages.filter((m) => m.role === "user");
    assert.ok(users.some((m) => m.content === `person ${VALUE}`), "the person's turn is byte-identical");
    assert.ok(users.some((m) => m.content === `old task result ${VALUE}`), "an old unmarked task result stays raw (stated limit)");
    const assistant = body.messages.find((m) => m.role === "assistant");
    assert.equal(assistant.content, `said ${MARK}`);
    assert.ok(!assistant.tool_calls[0].function.arguments.includes(VALUE), "old call arguments are masked");
    assert.equal(body.messages.find((m) => m.role === "tool").content, `result ${MARK}`);
    assert.ok(!JSON.stringify(body.messages).includes('"by"'));
    // Reasoning (not put on the wire by default) is masked in the history the check returns.
    store([SECRET]);
    const copy = before.map((m) => ({ ...m }));
    scrub.historyCheck(null)(copy);
    store([]);
    assert.equal(copy[0].reasoning, `thought ${MARK}`);
    assert.equal(copy[2].content, before[2].content);
    assert.equal(copy[3].content, before[3].content);
});

test("H11b upgrade: the same old unmarked history supplied through a HUD sender's START_RUN has both user-role messages masked", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const oldHistory = [
        { role: "assistant", content: `said ${VALUE}`, reasoning: `thought ${VALUE}`, tool_calls: [{ id: "c1", name: "exec", arguments: { code: `x(${VALUE})` } }] },
        { role: "tool", tool_call_id: "c1", content: `result ${VALUE}` },
        { role: "user", content: `old task result ${VALUE}` },
        { role: "user", content: `person ${VALUE}` },
    ];
    const w = world({ local: { [KEY]: [SECRET] } });
    const r = plain(await w.bg.send(hudTurn("uprun-2", "next", structuredClone(oldHistory)), hudOn(7)));
    const body = plain(w.state.bodies.at(-1));
    const texts = userTextsOf(body);
    assert.ok(texts.includes(`old task result ${MARK}`), `an unmarked user message is not a stored sent turn here and is masked: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes(`person ${MARK}`), `so is the other: ${JSON.stringify(texts)}`);
    assert.ok(texts.includes("next"), "this turn's own task is the person's");
    assert.equal(body.messages.find((m) => m.role === "assistant")?.content, `said ${MARK}`);
    assert.equal(body.messages.find((m) => m.role === "tool")?.content, `result ${MARK}`);
    assert.ok(!JSON.stringify(body.messages).includes(VALUE), "no supplied value is raw in the request");
    assert.ok(!JSON.stringify(body.messages).includes('"by"'), "the mark is in no request");
    assert.ok((r.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

test("H16 the run log records secrets/history-masked and secrets/step-held with no name and no value", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const w1 = world({
        local: { [KEY]: [] },
        script: [{ name: "scroll", args: { q: VALUE } }],
        onToolCall: tool((_p, _raw) => { w1.bg.setLocal({ [KEY]: [SECRET] }); return { result: "ok" }; }),
    });
    const h1 = await w1.startHeld();
    await w1.settle(h1);
    const masked = plain(await w1.log()).filter((x) => x.subsystem === "secrets" && x.kind === "history-masked");
    assert.equal(masked.length, 1);
    assert.deepEqual(Object.keys(masked[0]).sort(), ["detail", "kind", "origin", "run", "subsystem", "t"]);
    assert.deepEqual(Object.keys(masked[0].detail).sort(), ["messages", "step"]);
    for (const word of [VALUE, "DB_PASSWORD", "ACME_TOKEN"]) assert.ok(!JSON.stringify(masked).includes(word), `history-masked carries "${word}"`);

    const w2 = world({ local: { [KEY]: [SECRET] }, script: [{ name: "scroll", args: {} }], onToolCall: tool(() => ({ result: "ok" })) });
    const h2 = await w2.startHeld();
    w2.bg.setLocal({ [KEY]: BAD });
    await w2.settle(h2);
    const held = plain(await w2.log()).filter((x) => x.subsystem === "secrets" && x.kind === "step-held");
    assert.equal(held.length, 1);
    assert.equal(held[0].reason, "registry-unreadable");
    assert.deepEqual(Object.keys(held[0]).sort(), ["detail", "kind", "level", "origin", "reason", "run", "subsystem", "t"]);
    assert.deepEqual(held[0].detail, { step: 2 });
    for (const word of [VALUE, "DB_PASSWORD", "ACME_TOKEN", "TOKEN_B", "other-secret-9911"]) assert.ok(!JSON.stringify(held).includes(word), `step-held carries "${word}"`);
});

// --- H17: every field the wire reads is masked after a change ---

test("H17 after a registration no registered value stands in any field of the next request (tool call name, tool_call_id, non-string content, an invented field) and a masked call still pairs with its result", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    const messages = [
        { role: "assistant", content: "x", tool_calls: [{ id: `id-${VALUE}`, name: `call_${VALUE}`, arguments: { a: VALUE } }] },
        { role: "tool", tool_call_id: `id-${VALUE}`, content: "ok" },
        { role: "assistant", content: [{ type: "text", text: VALUE }] },
        { role: "assistant", content: { text: VALUE } },
        { role: "assistant", content: "x", customMeta: { note: `invented ${VALUE}` }, [`key_${VALUE}`]: `val ${VALUE}` },
    ];
    const check = scrub.historyCheck(registryStateNow());
    store([SECRET]);
    check(messages);
    // In place: a field the walk has never been told about, and an invented key, are masked like any other string.
    const invented = messages[4];
    assert.ok(!JSON.stringify(invented).includes(VALUE), `an invented field still holds the value: ${JSON.stringify(invented)}`);
    assert.equal(invented.customMeta.note, `invented ${MARK}`);
    assert.equal(invented[`key_${MARK}`], `val ${MARK}`);
    assert.ok(!(`key_${VALUE}` in invented), "the invented key is masked too");
    const sent = await wire(() => ok(), () => fetchLLM({ messages, raw: true }));
    const parsed = JSON.parse(sent[0]);
    const body = JSON.stringify(parsed.messages);
    assert.ok(!body.includes(VALUE), `a registered value is still in the request: ${body}`);
    const call = parsed.messages.find((m) => m.role === "assistant" && m.tool_calls?.length)?.tool_calls[0];
    const result = parsed.messages.find((m) => m.role === "tool");
    assert.ok(call && result, "the call and its result are on the wire");
    assert.equal(call.id, result.tool_call_id, "a masked call id equals its result's tool_call_id");
    assert.match(call.id, /^[A-Za-z0-9_-]+$/, `masked id is an identifier a server accepts: ${call.id}`);
    assert.match(call.function.name, /^[A-Za-z0-9_-]+$/, `masked name is an identifier a server accepts: ${call.function.name}`);
    // Every string leaf of every message sent, keys included, holds no value.
    const leaves = [];
    const walk = (v) => {
        if (typeof v === "string") leaves.push(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { leaves.push(k); walk(x); }
    };
    walk(parsed.messages);
    for (const s of leaves) assert.ok(!s.includes(VALUE), `a string leaf still carries the value: ${s}`);
});

test("H17b long call ids and names are masked to an identifier a server accepts, still pair with their results, and two ids from two values stay distinct", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    const long = "x".repeat(60);
    const wasId = `${long}-${VALUE}`, wasOther = `${long}-${OTHER.value}`;
    const messages = [
        { role: "assistant", content: "a", tool_calls: [{ id: wasId, name: wasId, arguments: {} }] },
        { role: "tool", tool_call_id: wasId, content: "r1" },
        { role: "assistant", content: "b", tool_calls: [{ id: wasOther, name: wasOther, arguments: {} }] },
        { role: "tool", tool_call_id: wasOther, content: "r2" },
    ];
    const check = scrub.historyCheck(registryStateNow());
    store([SECRET, OTHER]);
    check(messages);
    const calls = messages.filter((m) => m.role === "assistant").map((m) => m.tool_calls[0]);
    const results = messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id);
    assert.deepEqual(results, calls.map((c) => c.id), "each result's tool_call_id equals its call's masked id");
    assert.notEqual(calls[0].id, calls[1].id, "two ids from two different values stay distinct");
    for (const v of [...calls.map((c) => c.id), ...calls.map((c) => c.name), ...results]) {
        assert.match(v, /^[A-Za-z0-9_-]+$/, `identifier characters: ${v}`);
        assert.ok(v.length <= Math.max(64, wasId.length), `bounded length: ${v.length}`);
        assert.ok(!v.includes(VALUE) && !v.includes(OTHER.value), "no value in an identifier");
    }
    const sent = await wire(() => ok(), () => fetchLLM({ messages, raw: true }));
    assert.ok(!sent[0].includes(VALUE) && !sent[0].includes(OTHER.value), "no value on the wire");
    store([]);
});

test("H17c a known field name is never renamed, even when a registered value equals it or is contained in it", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    // The registry takes a value of at least 8 characters: `role`, `content`, `images`, `sources`, `id` and `name` are too
    // short to equal one or hold one. `arguments`, `reasoning` and `tool_calls` are known names long enough to equal a
    // value, and "tool_call" (9) sits inside `tool_calls` and `tool_call_id`.
    const ARGS = { name: "ARGS", value: "arguments" };
    const REASON = { name: "REASON", value: "reasoning" };
    const CALLS = { name: "CALLS", value: "tool_calls" };
    const CALL = { name: "CALL", value: "tool_call" };
    const messages = [
        { role: "assistant", content: "x", reasoning: "thought", tool_calls: [{ id: "c1", name: "exec", arguments: { a: "tool_call" } }] },
        { role: "tool", tool_call_id: "c1", content: "ok" },
    ];
    const check = scrub.historyCheck(registryStateNow());
    store([ARGS, REASON, CALLS, CALL]);
    check(messages);
    const a = messages[0];
    assert.deepEqual(Object.keys(a).sort(), ["content", "reasoning", "role", "tool_calls"], `top-level known names survive: ${JSON.stringify(a)}`);
    assert.deepEqual(Object.keys(a.tool_calls[0]).sort(), ["arguments", "id", "name"], `tool-call names survive: ${JSON.stringify(a.tool_calls[0])}`);
    assert.deepEqual(Object.keys(messages[1]).sort(), ["content", "role", "tool_call_id"], `a tool result's names survive: ${JSON.stringify(messages[1])}`);
    assert.equal(a.tool_calls[0].arguments.a, "[REDACTED:CALL]", "a value in a field's content is still masked");
    const sent = await wire(() => ok(), () => fetchLLM({ messages, raw: true }));
    const parsed = JSON.parse(sent[0]);
    const call = parsed.messages.find((m) => m.role === "assistant" && m.tool_calls?.length)?.tool_calls[0];
    const result = parsed.messages.find((m) => m.role === "tool");
    assert.ok(call && result, "the call and its result reach the wire");
    assert.equal(call.id, "c1");
    assert.equal(result.tool_call_id, "c1");
    assert.equal(call.function.name, "exec");
    assert.deepEqual(JSON.parse(call.function.arguments), { a: "[REDACTED:CALL]" });
    store([]);
});

test("H17d two top-level field names equal once masked follow the rule nested keys follow: the later entry's value wins under the one masked name", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    store([]);
    // VALUE and the literal mark both mask to the mark (an existing marker is stepped over whole), so `x_<VALUE>` and
    // `x_<MARK>` are two distinct names that become one.
    const messages = [
        { role: "assistant", content: "x", customMeta: { [`x_${VALUE}`]: "first", [`x_${MARK}`]: "second" } },
        { role: "assistant", content: "y", [`x_${VALUE}`]: "first", [`x_${MARK}`]: "second" },
    ];
    const check = scrub.historyCheck(registryStateNow());
    store([SECRET]);
    check(messages);
    const nested = messages[0].customMeta;
    assert.deepEqual(nested, { [`x_${MARK}`]: "second" }, `control: nested keys clash to the one masked name, the later entry winning: ${JSON.stringify(nested)}`);
    const top = Object.fromEntries(Object.entries(messages[1]).filter(([k]) => k !== "role" && k !== "content"));
    assert.deepEqual(top, nested, `the top-level fields clash to the same one name with the same winner: ${JSON.stringify(top)}`);
    assert.ok(!(`x_${VALUE}` in messages[1]), "the raw name is gone from the top level");
    assert.ok(!JSON.stringify(messages).includes(VALUE), "no registered value stays in a name");
    store([]);
});

// --- F1..F4: every entry that takes a message list drops or replaces what a sender supplies ---
// USER_RUN_ACTION, INJECT_MESSAGE, USER_START_RUN and PANEL_START_RUN take no message list (a text, or none the model
// reads as history), so a mark has no field to ride in on them. A page cannot get text it chose stored raw in a run's
// history to become a sent turn: its task, page context and steer are scrubbed before storage
// (tests/turn-scrub-paths.test.mjs asserts the stored run and the resumed request hold none), so the only unmarked turns
// a stored run holds are the person's own.

test("F1 SAVE_SESSION: a mark a page puts on a stored message is dropped from the stored record and from GET_SESSION", T, async () => {
    const w = world({ local: { [KEY]: [] } });
    const saved = plain(await w.bg.send({ type: "SAVE_SESSION", payload: { hash: "mark01", session: {
        hash: "mark01",
        messages: [
            { role: "user", content: `person ${VALUE}`, by: "worker" },
            { role: "assistant", content: "hello", by: "worker" },
        ],
        model: "m", save: true,
    } } }, shellOn(7)));
    assert.equal(saved?.data, true, JSON.stringify(saved));
    const got = plain(await w.bg.send({ type: "GET_SESSION", payload: { hash: "mark01" } }, shellOn(7)));
    assert.ok(Array.isArray(got?.data?.messages) && got.data.messages.length === 2, `control: the session was stored and read back: ${JSON.stringify(got)}`);
    assert.ok(got.data.messages.every((m) => !("by" in m)), `the mark is in no stored message: ${JSON.stringify(got.data.messages)}`);
    assert.equal(got.data.messages[0].content, `person ${VALUE}`, "the stored text is what the page saved");
});

test("F2 FETCH_LLM: a mark a page or the extension supplies is dropped on the wire; a page's message has its registered value masked", T, async () => {
    const w = world({ local: { [KEY]: [SECRET] } });
    const payload = (content) => ({ messages: [
        { role: "user", content },
        { role: "assistant", content: `said ${VALUE}`, by: "worker" },
    ], model: "default-model" });
    await w.bg.send({ type: "FETCH_LLM", payload: payload(`page ${VALUE}`) }, shellOn(7));
    const pageBody = plain(w.state.bodies.at(-1));
    assert.ok(pageBody, "control: the page's request reached the server");
    assert.ok(!JSON.stringify(pageBody).includes('"by"'), "the mark is in no page request");
    assert.ok(!JSON.stringify(pageBody).includes(VALUE), `a page's registered value is masked: ${JSON.stringify(pageBody.messages)}`);
    await w.bg.send({ type: "FETCH_LLM", payload: payload(`person ${VALUE}`) }, hudOn(7));
    const extBody = plain(w.state.bodies.at(-1));
    assert.ok(extBody && extBody !== pageBody, "control: the extension's request reached the server");
    assert.ok(!JSON.stringify(extBody).includes('"by"'), "the mark is in no extension request");
    assert.ok(JSON.stringify(extBody.messages).includes("said"), "the assistant message is sent");
});

test("F3 RESUME_RUN ignores a history an extension sender supplies: the worker sends its stored run's history, no supplied message and no mark", T, async () => {
    assert.equal(typeof scrub.historyCheck, "function", "historyCheck exists");
    const stored = [
        { role: "assistant", content: `said ${VALUE}` },
        { role: "user", content: `person ${VALUE}` },
    ];
    const w = world({
        local: { [KEY]: [SECRET], [`ml_bgrun_${runIdOf("resume-1")}`]: {
            p: { runId: runIdOf("resume-1"), task: "first", systemPrompt: "sys", tools: [], model: "default-model", think: null, maxSteps: 2,
                 autoApprovePython: false, autoApproveReadonly: false, surface: "off", inputScrubbed: true },
            tabId: 7, messages: structuredClone(stored), version: "9.9.9", ts: Date.now(), browser: EVICT,
        } },
        session: { privacyModeSession: true, ml_sessions_browser_seen: true, ml_browser_token: EVICT },
    });
    const r = plain(await w.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("resume-1"), task: "next", resumeMessages: [
        { role: "user", content: `forged ${VALUE}`, by: "worker" },
        { role: "assistant", content: `injected ${VALUE}` },
    ] } }, hudOn(7)));
    assert.ok(!r?.error, `the resume was accepted: ${JSON.stringify(r)}`);
    const body = plain(w.state.bodies.at(-1));
    assert.ok(body, "the resumed turn reached the server");
    const all = JSON.stringify(body.messages);
    assert.ok(!all.includes("forged") && !all.includes("injected"), `a supplied resumeMessages never reaches the model: ${all}`);
    assert.ok(userTextsOf(body).includes(`person ${VALUE}`), "the stored sent turn is sent raw");
    assert.equal(body.messages.find((m) => m.role === "assistant")?.content, `said ${MARK}`);
    assert.ok(!all.includes('"by"'), "the mark is in no request");
    assert.ok((r.messages ?? []).every((m) => !("by" in m)), "the mark is in no history given back");
});

test("F4 RESUME_RUN from a page ignores a history it supplies: the worker sends its stored run's history, no supplied message and no mark", T, async () => {
    const w = world({ local: { [KEY]: [SECRET] } });
    const started = await w.pageRun();
    assert.ok(!(await started.settled())?.error, "control: the page's run started");
    assert.equal(w.chatCount(), 1);
    await w.bg.send({ type: "RESUME_RUN", payload: { runId: started.hash, task: "again", resumeMessages: [
        { role: "user", content: `forged ${VALUE}`, by: "worker" },
        { role: "assistant", content: `injected ${VALUE}` },
    ] } }, shellOn(7));
    assert.equal(w.chatCount(), 2, "the resumed turn reached the model");
    const body = plain(w.state.bodies.at(-1));
    const all = JSON.stringify(body.messages);
    assert.ok(!all.includes("forged") && !all.includes("injected"), `a supplied resumeMessages never reaches the model: ${all}`);
    assert.ok(userTextsOf(body).some((t) => t.includes("do it")), "the stored turn is in the request");
    assert.ok(!all.includes(VALUE), "no registered value is in the request");
    assert.ok(!all.includes('"by"'), "the mark is in no request");
});

test("H10 control: with no change, two requests share an identical prefix and no mark is on the wire", T, async () => {
    const w = world({ local: { [KEY]: [] }, script: [{ name: "scroll", args: {} }], onToolCall: tool(() => ({ result: "plain result" })) });
    const hash = await w.startHeld();
    await w.settle(hash);
    assert.equal(w.chatCount(), 2);
    const [first, second] = w.state.bodies.map(plain);
    assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages, "the prefix is byte-identical");
    assert.ok(JSON.stringify(second).includes("plain result"));
    assert.ok(!JSON.stringify(first.messages).includes('"by"') && !JSON.stringify(second.messages).includes('"by"'));
});
