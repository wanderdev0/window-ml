// redteam-thrown-text-scrub.test.mjs — a registered secret in text that THROWS is still a registered secret: the
// execution log's `key` and the error result the model reads carry no part of it, wherever the cut falls.
//
// The throw text is cut twice before it reaches a reader: `thrownKey` keeps its first 200 characters for the run log
// (sw-run-host.ts — the no-tab exec wrapper, `toolThrew`, and the approval gate's bookkeeping), and the model's error
// result keeps its first 300 characters (`toolThrewResult`, agent-loop.ts). A whole-value scrub after the cut misses
// any value the cut split. Each row here registers a generated value (never a literal) and asserts no whole value and
// no fragment of it reaches the key or the model's text. A value at every offset across both cuts is enumerated for
// one caller, not sampled.
import { test, after } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const SECRET_NAME = "REG";
const KEY_CUT = 200;
const MODEL_CUT = 300;
const THREW = /failed inside the extension/;

/** The `ml-sessions` ports this file opens; an after() disconnects any a red row left open. */
const openPorts = new Set();
after(() => { for (const p of openPorts) p.disconnect(); openPorts.clear(); });

// A generated value uses 15 upper-case letters that share no 4-letter run with the mask, the marker names or any
// fixed upper-case text a checked result carries, so a 4-character window of the value never meets a fixed word by
// chance while leaks() still flags any 4+ character fragment of the value that appears anywhere.
/** A generated value of `len` characters from `alphabet` (no literal secret lives in this file). */
function generatedValue(alphabet = "BFGHJLPQSUVWXYZ", len = 28) {
    return Array.from(randomBytes(len), (b) => alphabet[b % alphabet.length]).join("");
}
/** The seeded local storage that registers `value` under {@link SECRET_NAME}. */
const registryNamed = (value) => ({ ml_secret_registry: [{ name: SECRET_NAME, value }] });
/** An error message with `value` starting at `offset`, padded with `#` on both sides (filler is never a digit). */
const msgAt = (offset, value) => "#".repeat(offset) + value + "#".repeat(20);
/** Whether `text` carries `value` whole or any fragment of it at least `min` characters long. */
function leaks(text, value, min = 4) {
    const t = String(text ?? "");
    if (t.includes(value)) return true;
    for (let i = 0; i + min <= value.length; i++) if (t.includes(value.slice(i, i + min))) return true;
    return false;
}
/** The inner message `toolThrewResult` put in the model's text, without the wrapper or an appended scrub note. */
function innerOf(text) {
    const m = /failed inside the extension \(([\s\S]*?)\)\. It did not complete/.exec(String(text));
    return m ? m[1] : "";
}
/** The run-log records of one subsystem/kind (and reason, when given). */
const records = (r, subsystem, kind, reason) =>
    r.log.filter((x) => x.subsystem === subsystem && x.kind === kind && (reason === undefined || x.reason === reason));

/**
 * One worker-built run on tab 7 (an approved page) that makes each of `steps` as a tool call, approving every gate,
 * then answers "done". A step's `raw` is passed as `function.arguments` untouched (to carry a non-JSON value the
 * JSON response mock would otherwise stringify); else `args` is JSON-encoded. `local` seeds chrome.storage.local.
 * @returns the tool results the model read on its last call, how many model calls there were, every run-log record
 *   for the run, the terminal agent-result event, and the worker
 */
async function runSteps(steps, { page, side, config = {}, local = {}, beforeApprove } = {}) {
    let n = 0, bg, hash;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", ...config },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = steps[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            const args = step.raw !== undefined ? step.raw : JSON.stringify(step.args);
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: args } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                beforeApprove?.(msg.event);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return side ? side(msg.payload) : {};
            return page ? page(msg.payload, bg, hash) : { result: "ok" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    const maxSteps = Math.min(200, Math.max(20, steps.length + 5));
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps }));
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
    const cap = 4000 + steps.length * 40;
    for (let i = 0; i < cap && !ended(); i++) await new Promise((r) => setTimeout(r, 0));
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const results = (models.at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const log = JSON.parse(JSON.stringify((await bg.context.__mlRunLog.all()).filter((r) => r.run === hash)));
    return { results, modelCalls: models.length, log, end: JSON.parse(JSON.stringify(ended() ?? null)), bg, hash };
}

/** A click step whose page answer throws an Error carrying `value` at `offset` (the answerMedia iterator throws). */
const runClickThrow = (offset, value, opts = {}) => {
    const msg = msgAt(offset, value);
    return runSteps([{ name: "click", args: { selector: "#a" } }], {
        ...opts,
        local: registryNamed(value),
        page: () => ({ result: "clicked", answerMedia: { length: 1, [Symbol.iterator]() { throw new Error(msg); } } }),
    });
};

/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await new Promise((r) => setTimeout(r, 0)); return done(); }

/**
 * A detached (no-tab) run whose read-only try rejects `sync.get` with an Error carrying `value` at `offset`
 * (the :1445 `routing/no-tab-exec-threw` caller reached the way tests/no-tab-run.test.mjs reaches it).
 * @returns the run-log records and the worker
 */
async function runDetachedExecThrow(value, offset) {
    const msg = msgAt(offset, value);
    const script = [];
    let armed = false, bg, modelCalls = 0;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        local: { ml_secret_registry: [{ name: SECRET_NAME, value }] },
        openTabs: [
            { id: 7, windowId: 3, active: false, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" },
        ],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            armed = step?.name === "exec";
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${++modelCalls}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, m) => {
            if (m.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (m.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: m.event.id, seq: m.event.seq, decision: true } });
            if (m.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (m.payload.finish || m.payload.renderOnly || m.payload.precheck || m.payload.readonlyTry) return {};
            return { result: "ok" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", PAGE);
    openPorts.add(port);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 900, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 6, target: { kind: "detached" } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 900)), "agent.start with no tab is answered");
    const answer = port.messages.find((m) => m.type === "result" && m.id === 900).result;
    assert.equal(answer.ok, true, `agent.start with no tab starts: ${JSON.stringify(answer)}`);
    const hash = answer.data.session.hash;
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    assert.ok(await until(() => !live() && bg.calls.filter((c) => c.url.includes("/chat/completions")).length >= 1), "the first turn ends");
    const sync = bg.context.chrome.storage.sync;
    const get = sync.get.bind(sync);
    try {
        sync.get = (...a) => {
            if (!armed || !/\btryReadonly\b/.test(new Error().stack)) return get(...a);
            armed = false;
            return Promise.reject(new Error(msg));
        };
        script.push({ name: "exec", args: { js: "1 + 1" } });
        port.send({ type: "cmd", id: 1, command: { type: "session.send", session: { runtime: "local", hash }, text: "go on" } });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 1)), "the send is answered");
        assert.ok(await until(() => !live()), "the second turn ends");
    } finally {
        // Restore the swap on a red row too; an earlier failure after `connect` is closed by the after() hook.
        sync.get = get;
        openPorts.delete(port);
        port.disconnect();
    }
    const log = JSON.parse(JSON.stringify((await bg.context.__mlRunLog.all()).filter((r) => r.run === hash)));
    return { log, bg, hash };
}

// --- the two cuts: a registered value in a thrown message never reaches the key or the model ---

test("thrownKey: a registered value whole inside the first 200 characters is absent from the log key", async () => {
    const value = generatedValue();
    const r = await runClickThrow(10, value);
    assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
    const threw = records(r, "tool", "threw", "run");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(threw[0].detail?.tool, "click");
    assert.equal(leaks(threw[0].key, value), false, `the key carries the registered value: ${threw[0].key}`);
});

test("thrownKey: a registered value straddling character 200 leaves no fragment in the log key", async () => {
    const value = generatedValue();
    const r = await runClickThrow(KEY_CUT - 10, value);
    assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
    const threw = records(r, "tool", "threw", "run");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(threw[0].detail?.tool, "click");
    assert.equal(leaks(threw[0].key, value), false, `the key carries a fragment of the registered value: ${threw[0].key}`);
});

test("tool result: a registered value straddling character 300 leaves no fragment in the model's text or the log key", async () => {
    const value = generatedValue();
    // Offset 280 (not 290): an Error created outside the worker's realm reaches toolThrewResult as `String(error)`,
    // whose `"Error: "` prefix (7 characters) sits before the 300-character cut, so 280 leaves a 13-character fragment.
    const r = await runClickThrow(MODEL_CUT - 20, value);
    assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
    assert.equal(r.results.length, 1, "the model read the call's result");
    assert.match(r.results[0], THREW);
    assert.equal(leaks(r.results[0], value), false, `the model's text carries a fragment of the registered value: ${r.results[0]}`);
    const threw = records(r, "tool", "threw", "run");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(leaks(threw[0].key, value), false, `the key carries a fragment of the registered value: ${threw[0].key}`);
});

// --- each of the three thrownKey callers ---

test("thrownKey caller :1445 (no-tab exec threw): a registered value inside the first 200 characters is absent from the key", async () => {
    const value = generatedValue();
    const r = await runDetachedExecThrow(value, 20);
    const threw = records(r, "routing", "no-tab-exec-threw");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(threw[0].detail?.tool, "exec");
    assert.equal(leaks(threw[0].key, value), false, `the key carries the registered value: ${threw[0].key}`);
});

test("thrownKey caller :2180 (tool threw): a registered value inside the first 200 characters is absent from the key", async () => {
    const value = generatedValue();
    const r = await runClickThrow(150, value);
    assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
    const threw = records(r, "tool", "threw", "run");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(threw[0].detail?.tool, "click");
    assert.equal(leaks(threw[0].key, value), false, `the key carries the registered value: ${threw[0].key}`);
});

test("thrownKey caller :2472 (approve threw): a registered value inside the first 200 characters is absent from the key", async () => {
    const value = generatedValue();
    const msg = msgAt(25, value);
    // navigate's approve reads args.url when it records the consent; an object whose String() throws on that read
    // throws inside the approve resolve, after the person approved the card. The `toString` method is
    // non-enumerable so the checkpoint that clones the history afterwards skips it (structuredClone copies own
    // enumerable properties only) instead of failing on a function. It throws once; later reads give a
    // cross-origin URL, which is what routes the call to the gate in the first place.
    const state = { throwNow: false };
    const url = {};
    Object.defineProperty(url, "toString", {
        enumerable: false,
        value() {
            if (state.throwNow) { state.throwNow = false; throw new Error(msg); }
            return "https://other.example/doc";
        },
    });
    const r = await runSteps([{ name: "navigate", raw: { url } }], {
        local: registryNamed(value),
        beforeApprove: () => { state.throwNow = true; },
        // The call answers with an Error result so the navigate tool does not wait for the destination's re-adopt.
        page: () => ({ result: "Error: no navigation in this test" }),
    });
    assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
    const asked = r.bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval === true
        && m.event?.tool === "navigate" && m.event?.id === r.hash);
    assert.equal(asked, true, "the approval card was raised before the approve record");
    const threw = records(r, "tool", "threw", "approve");
    assert.equal(threw.length, 1, JSON.stringify(r.log));
    assert.equal(threw[0].detail?.tool, "navigate");
    assert.equal(leaks(threw[0].key, value), false, `the key carries the registered value: ${threw[0].key}`);
});

// --- every offset across both cuts, enumerated for one caller (:2180, tool threw) ---

test("a digits-only registered value at every offset 0..300 across both cuts leaves no digit in the key or the model's text", async () => {
    const value = generatedValue("0123456789", 28);
    const offsets = Array.from({ length: MODEL_CUT + 1 }, (_, i) => i);
    // Chunks of 50 keep each run's records under the run log's 200-record cap (two records per throwing step).
    const chunks = [];
    for (let i = 0; i < offsets.length; i += 50) chunks.push(offsets.slice(i, i + 50));
    for (const chunk of chunks) {
        let i = 0;
        const page = () => {
            const msg = msgAt(chunk[i++], value);
            return { result: "clicked", answerMedia: { length: 1, [Symbol.iterator]() { throw new Error(msg); } } };
        };
        const r = await runSteps(chunk.map(() => ({ name: "click", args: { selector: "#a" } })), { local: registryNamed(value), page });
        assert.equal(i, chunk.length, "every step reached the page");
        assert.equal(r.end?.summary, "done", JSON.stringify(r.end));
        const threw = records(r, "tool", "threw", "run");
        assert.equal(threw.length, chunk.length, `one threw record per step; got ${threw.length}`);
        for (let k = 0; k < threw.length; k++) {
            const key = String(threw[k].key ?? "");
            assert.equal(/\d/.test(key), false, `offset ${chunk[k]}: the key carries a digit of the registered value: ${key}`);
        }
        assert.equal(r.results.length, chunk.length, `the model read ${r.results.length} results`);
        for (let k = 0; k < r.results.length; k++) {
            const inner = innerOf(r.results[k]);
            assert.ok(inner.length > 0, `offset ${chunk[k]}: the threw text was in the model's result: ${r.results[k]}`);
            assert.equal(/\d/.test(inner), false, `offset ${chunk[k]}: the model's text carries a digit of the registered value: ${inner}`);
        }
    }
});
