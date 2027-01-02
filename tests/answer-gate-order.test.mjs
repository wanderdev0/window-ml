// answer-gate-order.test.mjs — the gate on what leaves for one page-started message (src/sw/sw-answer-gate.ts `answerGate`),
// alone: what it asks, in what order, and what a question that cannot be answered lets out.
import { test } from "node:test";
import assert from "node:assert/strict";
const { runIdOf } = (await import("node:module")).createRequire(import.meta.url)("./helpers");
const PAGE_RUN = runIdOf("page-run"), TAKEN_RUN = runIdOf("taken-run");

// The module's imports read `chrome` as they load: the site is approved, and every other read gives nothing.
const listener = { addListener() {}, removeListener() {} };
const API_KEY = "sk-gate-order-key-123456";
const area = { get: async () => ({ apiKey: API_KEY, chatUrl: "http://llm.internal:9999/api/chat/completions" }), set: async () => {} };
const SITE = "https://builder.example", LOCAL = { ml_site_always: [SITE], ml_site_agents: { [SITE]: "always" }, ml_site_schema: 2 };
const anything = () => new Proxy(function () {}, {
    get: (_t, k) => (k === "then" ? undefined : /^on[A-Z]/.test(String(k)) ? listener : k === "storage" ? { sync: area, local: { ...area, get: async () => LOCAL }, session: { ...area, get: async () => ({}) }, onChanged: listener } : anything()),
    apply: () => Promise.resolve({}),
});
globalThis.chrome = anything();
const { answerGate, answerRefusal } = await import("../src/sw/sw-answer-gate.ts");
const { workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { toAsker } = await import("../src/sw/top-frame.ts");

const T = { timeout: 10000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > 5000) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
/** Everything a gate let out, in order: waits for `n` items, then a little longer for one too many. */
const play = async (n, ask, use) => { const out = []; use(answerGate(ask), out); await until(() => out.length >= n, `${n} items, got ${JSON.stringify(out)}`); await sleep(80); return out; };

// --- the order ---

test("frames and the answer leave in the order they were given, however long each question takes", T, async () => {
    const waits = [30, 5, 0, 0];
    const out = await play(4, async () => { await sleep(waits.shift()); return null; }, (g, o) => {
        for (const n of [1, 2, 3]) g.frame(() => o.push(n));
        g.answer({ data: "end" }, (r) => o.push(r));
    });
    assert.deepEqual(out, [1, 2, 3, { data: "end" }]);
});
test("one question at a time: a later frame is judged after the one before it has gone", T, async () => {
    let refused = false;
    const out = await play(2, async () => { const r = refused ? "Refused: no." : null; await sleep(5); return r; }, (g, o) => {
        g.frame(() => { o.push("sent"); refused = true; });
        g.frame(() => o.push("sent late"), (r) => o.push(r));
    });
    assert.deepEqual(out, ["sent", "Refused: no."]);
});
test("the question is the last thing before the send: the answer's secrets are read and taken out before it", T, async () => {
    const seen = [], get = area.get;
    area.get = async (...a) => { seen.push("settings read"); return get(...a); };
    try {
        const g = answerGate(async () => { seen.push("asked"); return null; });
        g.answer({ error: `failed with ${API_KEY}` }, () => seen.push("sent"));
        await until(() => seen.includes("sent"), "the answer is sent");
    } finally { area.get = get; }
    assert.ok(seen.includes("settings read"), "control: the settings are read for this answer");
    assert.deepEqual(seen.slice(-2), ["asked", "sent"]);
});

// --- a question that cannot be answered ---

test("a question that fails is a refusal: no frame and nothing of the answer leaves", T, async () => {
    const out = await play(3, async () => { throw new Error("storage is gone"); }, (g, o) => {
        g.frame(() => o.push("frame"), (r) => o.push(["refused", r]));
        g.answer({ data: "secret" }, (r) => o.push(r), (r) => { o.push(["withheld", r]); });
    });
    assert.deepEqual(out, [["refused", "Refused."], ["withheld", "Refused."], { error: "Refused." }]);
});

// --- what the answer carries ---

test("an answer's error leaves without the server's address or its key", T, async () => {
    const [sent] = await play(1, async () => null, (g, o) => g.answer({ error: `POST http://llm.internal:9999/api/chat/completions with ${API_KEY} failed` }, (r) => o.push(r)));
    assert.equal(typeof sent.error, "string");
    for (const word of ["llm.internal", API_KEY]) assert.ok(!sent.error.includes(word), word);
});
test("a frame goes to the document that sent the message; a sender with none gets no frame", () => {
    assert.deepEqual(toAsker({ documentId: "doc-7", tab: { id: 7 } }), { documentId: "doc-7" });
    for (const documentId of [undefined, null, "", 7]) assert.equal(toAsker({ documentId, tab: { id: 7 } }), null);
});

// --- whose run it is, asked at the answer ---

test("a turn's answer is refused once its run is the extension's own; a steer's is not told apart by it", T, async () => {
    const sender = { tab: { id: 7, url: `${SITE}/start` }, url: `${SITE}/start`, origin: SITE, frameId: 0 };
    const ask = (type, runId) => answerRefusal({ type, payload: { runId } }, sender);
    assert.equal(await ask("START_RUN", PAGE_RUN), null, "control: the page's own run");
    workerRunsStarting.add(TAKEN_RUN);
    for (const type of ["START_RUN", "RESUME_RUN"]) assert.equal(typeof await ask(type, TAKEN_RUN), "string", type);
    assert.equal(await ask("INJECT_MESSAGE", TAKEN_RUN), await ask("INJECT_MESSAGE", "no-such-run"));
});
