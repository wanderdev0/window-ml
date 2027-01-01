// redteam-run-id-shape.test.mjs — the id a hostile page's START_RUN may make a run under: a missing, empty or
// non-string id keeps the payload check's own answer; a payload-valid string of the wrong shape gets the one shape
// sentence; the two never swap and neither writes anything; a stored run under an older id goes on for its own site;
// and the shape sentence is the same whether or not another origin holds the id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { RUN_ID_SHAPE_REFUSED, WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
globalThis.IDBKeyRange = IDBKeyRange;

const T = { timeout: 20_000 };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const A = "https://alpha.test", B = "https://beta.test";
const SITE = `${A}/`, ORIGIN = A;
const tab = (id = 7, origin = ORIGIN) => ({ tab: { id, url: `${origin}/`, title: "Site" }, url: `${origin}/`, origin, frameId: 0 });
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const MINTED = "0123456789abcdef0123456789abcdef", WEAK = "myrun";
const PAYLOAD_ANSWER = /^START_RUN refused: /;
const startPayload = (runId, task = "do it") => ({ runId, task, systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 3, surface: "off" });
const start = (runId, task = "do it") => ({ type: "START_RUN", payload: startPayload(runId, task) });
const missing = (payload) => { const p = { ...payload }; delete p.runId; return { type: "START_RUN", payload: p }; };

/** A worker whose model answers "done" at once, with the index the chat page's port reads. */
function worker(over = {}) {
    const asked = [];
    const bg = loadBackground({
        config, openTabs: [{ id: 7, url: SITE, title: "Site" }, { id: 8, url: `${B}/`, title: "B" }], ...over,
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            asked.push(JSON.stringify(call.body.messages));
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const listed = () => {
        const seen = new Set();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            if (m.update.type === "snapshot") { seen.clear(); for (const s of m.update.sessions) seen.add(s.id.hash); }
            else if (m.update.type === "upsert") seen.add(m.update.session.id.hash);
        }
        return seen;
    };
    const state = () => JSON.stringify({
        local: bg.localStore ?? null,
        session: bg.sessionStore ?? null,
        controllers: bg.context.__mlRunStateForTest().controllers,
        listed: [...listed()],
    });
    return { bg, asked, listed, state };
}
const answered = (p) => Promise.race([p, flush(200).then(() => "no answer yet")]);

/** A page-built run as the code before the shape rule stored it: a saved row with its origin, and the run's stored state. */
async function oldRun(hash, origin) {
    const idb = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    await store.open();
    store.put({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, origin, page: { url: SITE } },
        { kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "look it up", model: "m", maxSteps: 3, config: null });
    await store.flush();
    return idb;
}

/** A page on `tabId` starts its own run which is held inside its first model call. */
async function heldPageRun(runId, tabId, origin) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first = true;
    const bg = loadBackground({
        config, openTabs: [{ id: 7, url: SITE, title: "Site" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (first) { first = false; await held; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const done = bg.send(start(runId), tab(tabId, origin));
    for (let i = 0; i < 400 && !bg.context.__mlRunStateForTest().controllers.includes(runId); i++) await new Promise((r) => setTimeout(r, 0));
    return { bg, release, finish: async () => { release(); await done.catch(() => undefined); } };
}

// --- missing, empty and non-string ids keep the payload check's answer ---------------------------------------

test("each of a missing, empty or non-string run id gets the payload check's answer, never the shape sentence, and writes nothing", T, async () => {
    // guards: a run-control payload is checked before any handler, and the shape rule refuses only a payload-valid string.
    const w = worker();
    await flush();
    const payload = startPayload(MINTED);
    const cases = [
        ["key absent", missing(payload)],
        ["key undefined", { type: "START_RUN", payload: { ...payload, runId: undefined } }],
        ["no payload", { type: "START_RUN" }],
        ["payload null", { type: "START_RUN", payload: null }],
        ["payload a string", { type: "START_RUN", payload: "run" }],
        ["payload an array", { type: "START_RUN", payload: [] }],
        ["empty string", start("")],
        ["null", start(null)],
        ["zero", start(0)],
        ["number", start(7)],
        ["true", start(true)],
        ["false", start(false)],
        ["NaN", start(NaN)],
        ["object", start({ id: MINTED })],
        ["array", start([MINTED])],
    ];
    assert.ok(cases.length > 0, "the table must not be empty");
    // The first message from a site lets the origin gate record the site; the baseline is after that bookkeeping.
    await answered(w.bg.send({ type: "START_RUN", payload: {} }, tab()));
    await flush();
    const before = w.state();
    for (const [name, msg] of cases) {
        const got = await answered(w.bg.send(msg, tab()));
        assert.match(String(got?.error ?? ""), PAYLOAD_ANSWER, `${name}: not the payload check's answer: ${JSON.stringify(got)}`);
        assert.notEqual(got?.error, RUN_ID_SHAPE_REFUSED, `${name}: the two answers swapped: ${JSON.stringify(got)}`);
        assert.equal(w.state(), before, `${name}: a refused malformed start wrote something`);
    }
    assert.equal(w.asked.length, 0, "a model was called");
    assert.ok(!w.listed().has(MINTED), "a row was opened under the id");
});

test("a payload-invalid string keeps the payload check's answer and never gets the shape sentence", T, async () => {
    // guards: the payload check's own runId rule runs first; the shape sentence is only for a string the payload accepts.
    const w = worker();
    await flush();
    const cases = [
        ["trailing newline", `${MINTED}\n`],
        ["trailing space", `${MINTED} `],
        ["slash", "a/b"],
        ["colon", "a:b"],
        ["one over the payload limit", "x".repeat(129)],
        ["__proto__", "__proto__"],
        ["constructor", "constructor"],
        ["prototype", "prototype"],
    ];
    assert.ok(cases.length > 0, "the table must not be empty");
    // The first message from a site lets the origin gate record the site; the baseline is after that bookkeeping.
    await answered(w.bg.send({ type: "START_RUN", payload: {} }, tab()));
    await flush();
    const before = w.state();
    for (const [name, id] of cases) {
        const got = await answered(w.bg.send(start(id), tab()));
        assert.match(String(got?.error ?? ""), PAYLOAD_ANSWER, `${name}: not the payload check's answer: ${JSON.stringify(got)}`);
        assert.notEqual(got?.error, RUN_ID_SHAPE_REFUSED, `${name}: the two answers swapped: ${JSON.stringify(got)}`);
        assert.equal(w.state(), before, `${name}: a refused start wrote something`);
    }
    assert.equal(w.asked.length, 0, "a model was called");
});

// --- a payload-valid string of the wrong shape gets the shape sentence ----------------------------------------

test("a payload-valid string of the wrong shape gets the shape sentence, never the payload check's, and writes nothing", T, async () => {
    // guards: every other id a page sends at START_RUN is refused by the one shape sentence before anything is registered.
    const w = worker();
    await flush();
    const cases = [
        ["short token", WEAK],
        ["31 hex", "0".repeat(31)],
        ["33 hex", "0".repeat(33)],
        ["session-key shape", "a.b-c_d"],
        ["uppercase hex", MINTED.toUpperCase()],
        ["non-hex letters", "g".repeat(32)],
        ["64 hex", "0".repeat(64)],
        ["128 valid payload characters", "e".repeat(128)],
        ["8 hex", "deadbeef"],
        ["underscores and dashes", "ab_cd-ef.01"],
        ["mixed hex and non-hex", `${MINTED.slice(0, 31)}z`],
    ];
    assert.ok(cases.length > 0, "the table must not be empty");
    // The first message from a site lets the origin gate record the site; the baseline is after that bookkeeping.
    await answered(w.bg.send({ type: "START_RUN", payload: {} }, tab()));
    await flush();
    const before = w.state();
    for (const [name, id] of cases) {
        const got = await answered(w.bg.send(start(id), tab()));
        assert.equal(got?.error, RUN_ID_SHAPE_REFUSED, `${name}: not the shape sentence: ${JSON.stringify(got)}`);
        assert.ok(!PAYLOAD_ANSWER.test(String(got?.error ?? "")), `${name}: the two answers swapped: ${JSON.stringify(got)}`);
        assert.equal(w.state(), before, `${name}: a refused start wrote something`);
    }
    assert.equal(w.asked.length, 0, "a model was called");
});

test("every string a page can send at START_RUN gets exactly one of the two answers, never the other", T, async () => {
    // guards: the shape sentence and the payload check's answer do not swap: only a payload-valid wrong-shape string gets the sentence.
    const w = worker();
    await flush();
    const malformed = [missing(startPayload(MINTED)), start(""), start(null), start(7), start({}), start([MINTED]), start("a/b"), start("x".repeat(129))];
    const wrongShape = [WEAK, "0".repeat(31), "0".repeat(33), MINTED.toUpperCase(), "g".repeat(32), "a.b-c_d", "e".repeat(128)];
    for (const msg of malformed) {
        const got = await answered(w.bg.send(msg, tab()));
        assert.match(String(got?.error ?? ""), PAYLOAD_ANSWER, `malformed: ${JSON.stringify(got)}`);
        assert.ok(got?.error !== RUN_ID_SHAPE_REFUSED, `malformed got the shape sentence: ${JSON.stringify(got)}`);
    }
    for (const id of wrongShape) {
        const got = await answered(w.bg.send(start(id), tab()));
        assert.equal(got?.error, RUN_ID_SHAPE_REFUSED, `wrong shape ${JSON.stringify(id)}: ${JSON.stringify(got)}`);
        assert.ok(!PAYLOAD_ANSWER.test(String(got?.error ?? "")), `wrong shape got the payload answer: ${JSON.stringify(got)}`);
    }
    assert.equal(w.asked.length, 0, "a model was called");
});

// --- the shape sentence says nothing about who holds the id --------------------------------------------------

test("the shape sentence is the same whether or not another origin holds the id", T, async () => {
    // guards: the shape answer reads the text sent and the asking origin's own row only, never another origin's row.
    const w = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    const held = await answered(w.bg.send(start(WEAK), tab(8, B)));
    const unknown = await answered(w.bg.send(start("nobodys"), tab(8, B)));
    assert.equal(held?.error, RUN_ID_SHAPE_REFUSED, JSON.stringify(held));
    assert.equal(unknown?.error, RUN_ID_SHAPE_REFUSED, JSON.stringify(unknown));
    assert.equal(JSON.stringify(held), JSON.stringify(unknown), `a held older id and an unknown one read differently: ${JSON.stringify({ held, unknown })}`);
    assert.equal(w.asked.length, 0, "a model was called");
});

test("another origin's RESUME_RUN, steer and cancel under an older id read the same as an unknown one", T, async () => {
    // guards: only START_RUN asks the shape rule; the other run controls give the one answer for an unknown id.
    const w = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    const probes = (id) => [
        [{ type: "RESUME_RUN", payload: { runId: id, task: "again" } }, "RESUME_RUN"],
        [{ type: "INJECT_MESSAGE", payload: { runId: id, text: "STEER" } }, "INJECT_MESSAGE"],
        [{ type: "PAGE_CANCEL_RUN", payload: { runId: id } }, "PAGE_CANCEL_RUN"],
    ].map(async ([msg, type]) => ({ type, got: await answered(w.bg.send(msg, tab(8, B))) }));
    const held = await Promise.all(probes(WEAK));
    const unknown = await Promise.all(probes("nobodys"));
    for (const [i, h] of held.entries()) {
        assert.notEqual(h.got?.error, RUN_ID_SHAPE_REFUSED, `${h.type}: the shape sentence was given for the other type: ${JSON.stringify(h.got)}`);
        assert.equal(JSON.stringify(h.got), JSON.stringify(unknown[i].got), `${h.type}: an older id another origin holds read differently from an unknown one: ${JSON.stringify({ held: h.got, unknown: unknown[i].got })}`);
    }
    const resume = held.find((h) => h.type === "RESUME_RUN");
    assert.equal(resume.got?.error, WORKER_RUN_REFUSED, `RESUME_RUN under another origin's older id: ${JSON.stringify(resume.got)}`);
});

test("a minted id another origin holds gets the one refusal, not the shape sentence", T, async () => {
    // guards: the shape rule lets a minted id through, so another origin's held run keeps WORKER_RUN_REFUSED.
    const r = await heldPageRun(MINTED, 7, ORIGIN);
    try {
        const got = await answered(r.bg.send(start(MINTED), tab(8, B)));
        assert.equal(got?.error, WORKER_RUN_REFUSED, `a minted id another origin holds: ${JSON.stringify(got)}`);
        assert.notEqual(got?.error, RUN_ID_SHAPE_REFUSED, "the shape sentence replaced the one refusal for a minted id");
        assert.ok(!PAYLOAD_ANSWER.test(String(got?.error ?? "")), `the payload answer came back: ${JSON.stringify(got)}`);
    } finally {
        await r.finish();
    }
});

// --- a run stored under an older id goes on ------------------------------------------------------------------

test("a stored run under an older id goes on for its own site: start, resume, steer and cancel are not asked the shape", T, async () => {
    // guards: a START_RUN on a row the asking origin already has is not asked, so a run stored under an older id goes on.
    const { bg, asked } = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    const next = await answered(bg.send(start(WEAK, "the next turn"), tab()));
    assert.equal(next?.error, undefined, `the own site's next turn under its older id: ${JSON.stringify(next)}`);
    assert.equal(asked.length, 1, "the next turn's model call did not run");
    assert.match(asked[0], /the next turn/);
    const again = await answered(bg.send({ type: "RESUME_RUN", payload: { runId: WEAK, task: "and then" } }, tab()));
    assert.equal(again?.error, undefined, `the own site's RESUME_RUN under its older id: ${JSON.stringify(again)}`);
    assert.equal(asked.length, 2, "the resumed turn's model call did not run");
    assert.match(asked[1], /and then/);
    const steer = await answered(bg.send({ type: "INJECT_MESSAGE", payload: { runId: WEAK, text: "STEER" } }, tab()));
    assert.notEqual(steer?.error, RUN_ID_SHAPE_REFUSED, `steer under the older id got the shape sentence: ${JSON.stringify(steer)}`);
    assert.ok(!PAYLOAD_ANSWER.test(String(steer?.error ?? "")), `steer under the older id got the payload answer: ${JSON.stringify(steer)}`);
    const cancel = await answered(bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: WEAK } }, tab()));
    assert.notEqual(cancel?.error, RUN_ID_SHAPE_REFUSED, `cancel under the older id got the shape sentence: ${JSON.stringify(cancel)}`);
    assert.ok(!PAYLOAD_ANSWER.test(String(cancel?.error ?? "")), `cancel under the older id got the payload answer: ${JSON.stringify(cancel)}`);
});
