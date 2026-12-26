// answer-gate.test.mjs — the gates a page-started message's type passed on arrival are asked again when its answer
// leaves and at each stream frame (src/sw/sw-answer-gate.ts, docs/dev/site-access.md, "Asked again at the answer").
//
// The built worker in node:vm (tests/helpers.js `loadBackground`, with the real origin gate). The types are read from
// HANDLE_MAP, never listed here: a type with no entry in ROUTES fails the first row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { HANDLE_MAP } = require("../src/page-relay.ts");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SITE = "https://builder.example", HOME = `${SITE}/start`;
const UNAPPROVED = `Refused: ${SITE} is not approved to use window.ml. Allow it from the extension's toolbar button.`;
const sender = (documentId = "doc-7") => ({ tab: { id: 7, windowId: 3, url: HOME }, url: HOME, origin: SITE, frameId: 0, documentId });

/** What a site can lose while its message is being answered, as the stored state changes. */
const COVERED = { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } };
const REMOVED = { ml_site_always: [], ml_site_selfapprove: [] };

/** The worker, with the site approved, self-approving and allowed to start agents. */
function worker(opts = {}) {
    return loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m-1", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true, local: { ml_site_always: [SITE], ml_site_selfapprove: [SITE], ml_site_schema: 2, ml_site_agents: { [SITE]: "always" }, ...opts.local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: HOME, title: "Builder" }],
        onCaptureTab: async () => "data:image/png;base64,AAAA",
        onFetch: opts.onFetch ?? (async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m-1" }] });
            if (/chat\/completions/.test(call.url)) return jsonResponse({ choices: [{ message: { content: "the reply" } }] });
            if (/embed/.test(call.url)) return jsonResponse({ data: [{ embedding: [1, 2] }], embeddings: [[1, 2]] });
            if (/\/api\/ps/.test(call.url)) return jsonResponse({ models: [] });
            if (/pics\.example/.test(call.url)) return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "image/png" : null) }, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).buffer };
            return { ok: true, status: 200, redirected: false, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/plain" : null) }, text: async () => "a,b\n1,2", json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(4), blob: async () => new Blob(["x"]) };
        }),
        onPyRun: opts.onPyRun,
    });
}

/**
 * Make `change` once, right after the arrival gate has read the site lists: the read returns the lists as they were, so
 * the message passes the gate, and everything after it finds them changed. `reads()` counts the gate's reads of them.
 */
function afterArrival(bg, change) {
    const local = bg.context.chrome.storage.local, get = local.get.bind(local);
    let n = 0;
    local.get = async (keys, ...rest) => {
        const got = await get(keys, ...rest);
        if (!Array.isArray(keys) || !keys.includes("ml_site_always")) return got;
        const was = plain(got);
        if (++n === 1 && change) bg.setLocal(change);
        return was;
    };
    return { reads: () => n };
}

/** Every page request type, each with what its handler needs to give a real answer here. The run types are the turn's own
 *  rows below: their answer is a whole turn's. */
const RUN_TYPES = new Set(["START_RUN", "RESUME_RUN"]);
const ROUTES = {
    FETCH_LLM: { payload: { messages: [{ role: "user", content: "hi" }] } },
    FETCH_IMAGE_B64: { payload: { url: "https://pics.example/a.png" } },
    LIST_MODELS: {}, GET_MODEL: {}, SET_MODEL: { payload: { model: "m-1" } }, MODEL_CAPS: { payload: { model: "m-1" } },
    EMBED: { payload: { inputs: ["a"], model: "m-1" } }, LIST_SERVER_TOOLS: {}, OLLAMA_INFO: {}, USER_FOCUS: {}, GET_CONFIG: {}, GET_INVOCATION: {},
    OLLAMA_PS: {}, DUMP_EVENTS: {}, DUMP_LOADS: {}, DUMP_HOUSEKEEPING: {}, HOUSEKEEPING_REPORT: { payload: {} }, PYTHON_PREWARM: { payload: { trigger: "commander" } },
    OLLAMA_UNLOAD: { payload: { model: "m-1" } }, CAPTURE_TAB: {},
    SAVE_SESSION: { payload: { hash: "a".repeat(32), session: { messages: [{ role: "user", content: "hi" }] } } }, GET_SESSION: { payload: { hash: "a".repeat(32) } },
    PYTHON_EXEC: { payload: { code: "print(1)", hardened: true } },
    SERVER_TOOL_EXEC: { payload: { toolId: "srv1", name: "x", args: {} } },
    FETCH_SHEET: { payload: { url: "https://docs.google.com/spreadsheets/d/abc/export?format=csv" } },
    FETCH_URL: { payload: { url: "https://other.example/data.txt" } },
    INJECT_MESSAGE: { payload: { runId: "page-run", text: "more" } },
};
const TYPES = [...new Set(Object.values(HANDLE_MAP).map((e) => e.type))];
const ask = async (type, change) => {
    const bg = worker(), gate = afterArrival(bg, change);
    const reply = plain(await bg.send({ type, requestId: `req-${type}`, ...ROUTES[type] }, sender()));
    return { reply, reads: gate.reads() };
};

// --- every request type a page can send ---

test("every page request type has a route here, and there are as many as the relay has", () => {
    assert.ok(TYPES.length >= 29, `the relay's types were read: ${TYPES.length}`);
    assert.deepEqual(TYPES.filter((t) => !RUN_TYPES.has(t) && !ROUTES[t]), [], "a type with no route");
    assert.deepEqual(Object.keys(ROUTES).filter((t) => !TYPES.includes(t)), [], "a route for no type");
});

for (const type of TYPES.filter((t) => !RUN_TYPES.has(t))) {
    test(`${type}: a site that loses window.ml while it is answered gets the refusal and nothing of the answer`, T, async () => {
        const control = await ask(type, null);
        assert.notEqual(control.reply, null, "the control is answered");
        assert.equal(control.reply.error ?? null, null, "the control: nothing changed, and the answer is a real one");
        for (const [what, change] of [["privacy mode covers the tab", COVERED], ["its approval is removed", REMOVED]]) {
            const { reply, reads } = await ask(type, change);
            assert.deepEqual(reply, { error: UNAPPROVED }, what);
            assert.ok(reads >= 2, `${what}: the gate was asked on arrival and again at the answer`);
        }
    });
}

// --- the frames of a stream ---

const enc = (s) => new TextEncoder().encode(s);
/** A response body that gives `parts` one by one, running a part that is a function (the change) instead of
 *  sending it, once the part before it has gone out. */
const bodyOf = (parts, onDone) => ({ getReader: () => ({ cancel: async () => {}, read: async () => {
    while (typeof parts[0] === "function") { await sleep(20); await parts.shift()(); await sleep(20); }
    if (parts.length) return { done: false, value: enc(parts.shift()) };
    onDone?.();
    return { done: true };
} }) });

/** Each stream a page can open: play it with a frame BEFORE the change and one AFTER it, and give what the page got. */
const STREAMS = {
    PYTHON_STREAM: async (change, from = sender()) => {
        let produced = 0, bg;
        const chunk = async (m, text) => { produced++; await bg.send({ type: "PY_STDOUT", streamId: m.streamId, chunk: text, ts: produced }, { url: "chrome-extension://test/offscreen.html" }); };
        bg = worker({ onPyRun: async (m) => {
            if (m.type !== "PY_RUN") return { ok: true };
            void chunk(m, "BEFORE"); await sleep(20);
            if (change) bg.setLocal(change);
            void chunk(m, "AFTER"); void chunk(m, "LAST");
            return { ok: true, value: "THE-VALUE", stdout: "BEFOREAFTERLAST" };
        } });
        const reply = plain(await bg.send({ type: "PYTHON_EXEC", requestId: "req-py", payload: { code: "print(1)", hardened: true, stream: true } }, from));
        const atReply = bg.tabMessages.filter(([, m]) => m.type === "PYTHON_STREAM").length;
        await sleep(20);
        const sends = bg.tabMessages.filter(([, m]) => m.type === "PYTHON_STREAM"), frames = sends.map(([, m]) => m.chunk);
        return { frames, atReply, end: reply, after: produced - 1, ranToItsEnd: true, to: sends.map((a) => plain(a[2] ?? {})) };
    },
    SERVER_TOOL_STREAM: async (change, from = sender()) => {
        let bg, ended = false;
        const line = (o) => `${JSON.stringify(o)}\n`;
        const out = (text, atMs) => line({ type: "output", text, atMs });
        const parts = [out("BEFORE", 1), () => { if (change) bg.setLocal(change); }, out("AFTER", 2), out("LAST", 3), line({ type: "result", result: "THE-VALUE", name: "x", durationMs: 1, queuedMs: 0 })];
        bg = worker({ onFetch: async (call) => (/tools|execute/.test(call.url) ? { ok: true, status: 200, headers: { get: () => "application/x-ndjson" }, text: async () => "", body: bodyOf(parts, () => { ended = true; }) } : jsonResponse({ data: [{ id: "m-1" }] })) });
        const reply = plain(await bg.send({ type: "SERVER_TOOL_EXEC", requestId: "req-st", payload: { toolId: "srv1", name: "x", args: {}, stream: true } }, from));
        const got = () => bg.tabMessages.filter(([, m]) => m.type === "SERVER_TOOL_STREAM").map(([, m]) => m.frame.text).filter(Boolean);
        const atReply = got().length;
        await sleep(20);
        return { frames: got(), atReply, end: reply, after: 3 - parts.length, ranToItsEnd: ended, to: bg.tabMessages.filter(([, m]) => m.type === "SERVER_TOOL_STREAM").map((a) => plain(a[2] ?? {})) };
    },
    LLM_STREAM: async (change) => {
        let bg, ended = false;
        const parts = ["BEFORE", null, "AFTER", "LAST"].map((t) => (t ? `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n` : () => { if (change) bg.setLocal(change); }));
        parts.push("data: [DONE]\n\n");
        let signal = null;
        bg = worker({ onFetch: async (call) => {
            if (!/chat\/completions/.test(call.url)) return jsonResponse({ data: [{ id: "m-1" }] });
            signal = call.opts?.signal ?? null;
            return { ok: true, status: 200, headers: { get: () => "text/event-stream" }, body: bodyOf(parts, () => { ended = true; }) };
        } });
        const port = bg.connect("LLM_STREAM", sender());
        port.send({ payload: { messages: [{ role: "user", content: "hi" }], stream: true } });
        for (let i = 0; i < 500 && !port.messages.some((m) => m.type === "done" || m.type === "error"); i++) await sleep(5);
        await sleep(40);
        const msgs = plain(port.messages);
        const last = msgs.at(-1);
        return { frames: msgs.filter((m) => m.type === "chunk").map((m) => (typeof m.delta === "string" ? m.delta : m.delta?.content)), end: last.type === "error" ? { error: last.error } : last, ends: msgs.filter((m) => m.type !== "chunk").length, after: 3 - parts.length, stopped: !!signal?.aborted, ranToItsEnd: ended };
    },
};

for (const name of ["PYTHON_STREAM", "SERVER_TOOL_STREAM"]) test(`${name}: every frame is sent to the document that asked, whatever the tab shows by then`, T, async () => {
    const { to, frames } = await STREAMS[name](null);
    assert.ok(to.length >= frames.length && frames.length === 3, "control: the frames went out");
    for (const options of to) assert.deepEqual(options, { documentId: "doc-7" });
});
for (const name of ["PYTHON_STREAM", "SERVER_TOOL_STREAM"]) test(`${name}: a sender the browser names no document for gets its answer and no frame`, T, async () => {
    const { documentId, ...from } = sender();
    assert.equal(typeof documentId, "string", "control: the sender names one otherwise");
    const got = await STREAMS[name](null, from);
    assert.ok(JSON.stringify(got.end).includes("THE-VALUE"), "the call ran and was answered");
    assert.ok(got.after >= 1, "control: frames were produced");
    assert.deepEqual(got.to, []);
});
for (const [name, play] of Object.entries(STREAMS)) test(`${name}: a page that loses window.ml between two frames gets no later frame, and the refusal for the answer`, T, async () => {
    const control = await play(null);
    assert.deepEqual(control.frames, ["BEFORE", "AFTER", "LAST"], "the control: every frame, in order");
    assert.ok(JSON.stringify(control.end).includes(name === "LLM_STREAM" ? "BEFOREAFTERLAST" : "THE-VALUE"), "the control: the answer");
    if (control.atReply !== undefined) assert.equal(control.atReply, 3, "the control: no frame comes after the answer");
    for (const [what, change] of [["privacy mode covers the tab", COVERED], ["its approval is removed", REMOVED]]) {
        const got = await play(change);
        assert.ok(got.after >= 1, `${what}: a frame was produced after the change (${got.after})`);
        assert.deepEqual(got.frames, ["BEFORE"], what);
        assert.deepEqual(got.end, { error: UNAPPROVED }, what);
        // What becomes of the work itself: the model's stream is stopped, a script and a server's tool run on unheard.
        if (name === "LLM_STREAM") { assert.equal(got.ends, 1, "told once"); assert.ok(got.stopped, "the model's stream is stopped"); }
        else assert.ok(got.ranToItsEnd, "the call runs to its end");
    }
});
