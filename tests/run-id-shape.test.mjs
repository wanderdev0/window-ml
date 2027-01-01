// run-id-shape.test.mjs — the id a page's START_RUN may make a run under (src/sw/sw-sessions.ts `newRunIdRefusal`):
// every page-started type with an id `shortHash` could not have made, and a run stored under such an id by older code.
// The hostile rows are in tests/redteam-run-id-shape.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { MINTED_HASH_RE, shortHash } from "../src/contract/contract-run.ts";
import { HANDLE_MAP } from "../src/page-relay.ts";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { RUN_ID_SHAPE_REFUSED, WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
globalThis.IDBKeyRange = IDBKeyRange;

const T = { timeout: 20_000 };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const SITE = "https://site7.example/", ORIGIN = "https://site7.example";
const tab = (id = 7, url = SITE) => ({ tab: { id, url, title: "Site" }, url, origin: new URL(url).origin, frameId: 0 });
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const WEAK = "myrun", MINTED = "0123456789abcdef0123456789abcdef";
const start = (runId, task = "do it") => ({ type: "START_RUN", payload: { runId, task, systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 3, surface: "off" } });

/** A worker whose model answers "done" at once, with the hashes its index lists. */
function worker(over = {}) {
    const asked = [];
    const bg = loadBackground({
        config, openTabs: [{ id: 7, url: SITE, title: "Site" }], ...over,
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            asked.push(JSON.stringify(call.body.messages));
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
    });
    const port = bg.connect("ml-sessions", PAGE);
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
    return { bg, asked, listed };
}
const answered = (p) => Promise.race([p, flush(200).then(() => "no answer yet")]);

/** A page-built run as the code before this rule stored it: a saved row with its origin, and the run's stored state. */
async function oldRun(hash, origin) {
    const idb = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    await store.open();
    store.put({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, origin, page: { url: SITE } },
        { kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "look it up", model: "m", maxSteps: 3, config: null });
    await store.flush();
    return idb;
}

// --- which ids make a run ---

test("the id window.ml makes has the shape the worker asks for", () => {
    for (let i = 0; i < 50; i++) assert.match(shortHash(), MINTED_HASH_RE);
    const real = globalThis.crypto.getRandomValues;
    globalThis.crypto.getRandomValues = () => { throw new Error("none"); };
    try { for (let i = 0; i < 200; i++) assert.match(shortHash(), MINTED_HASH_RE, "without the browser's generator too"); }
    finally { globalThis.crypto.getRandomValues = real; }
});

test("shortHash without the browser's generator pads a part shorter than eight digits", () => {
    const real = globalThis.crypto.getRandomValues, random = Math.random;
    globalThis.crypto.getRandomValues = () => { throw new Error("none"); };
    try {
        for (const v of [0, 0.5, 1 / 3, 1 - 2 ** -53]) { Math.random = () => v; assert.match(shortHash(), MINTED_HASH_RE, String(v)); }
    } finally { globalThis.crypto.getRandomValues = real; Math.random = random; }
});

test("a page's START_RUN makes a run under a minted id, and under no other", T, async () => {
    const good = worker();
    const ok = await answered(good.bg.send(start(MINTED), tab()));
    assert.equal(ok?.error, undefined, JSON.stringify(ok));
    assert.equal(good.asked.length, 1, "control: the minted id's run asked the model");

    const { bg, asked, listed } = worker();
    for (const id of [WEAK, "f".repeat(31), "f".repeat(33), MINTED.toUpperCase(), `${MINTED.slice(1)}g`]) {
        assert.equal((await answered(bg.send(start(id), tab())))?.error, RUN_ID_SHAPE_REFUSED, JSON.stringify(id));
    }
    // What is no id at all is the payload check's to refuse, and it says so.
    for (const id of ["", `${MINTED}\n`, undefined, null, 7, {}]) {
        assert.match((await answered(bg.send(start(id), tab())))?.error ?? "", /^START_RUN refused: .*runId/, JSON.stringify(id));
    }
    await flush();
    assert.equal(asked.length, 0);
    assert.deepEqual([...listed()], [], "no row");
});

test("no page-started type makes a run or a row under an id of another shape", T, async () => {
    const types = [...new Set(Object.values(HANDLE_MAP).map((h) => h.type))];
    assert.ok(types.includes("START_RUN") && types.length > 20, "the relay's own list");
    for (const type of types) {
        const { bg, listed } = worker();
        const { payload } = start(WEAK);
        const session = { hash: WEAK, messages: [{ role: "user", content: "hi" }], model: "m", save: true };
        void Promise.resolve(bg.send({ type, payload: { ...payload, hash: WEAK, id: WEAK, session, text: "hi" } }, tab())).catch(() => {});
        await flush();
        assert.ok(!listed().has(WEAK), `${type}: a row under the page's own id`);
        assert.ok(!bg.context.__mlRunStateForTest().controllers.includes(WEAK), `${type}: a run under it`);
    }
});

test("an extension page's start is not asked for the shape", T, async () => {
    const { bg, asked } = worker();
    const r = await answered(bg.send(start(WEAK), { ...PAGE, tab: { id: 7, url: SITE } }));
    assert.notEqual(r?.error, RUN_ID_SHAPE_REFUSED);
    assert.equal(asked.length, 1);
});

// --- a run stored by older code ---

test("UPGRADE: a run this site has under an id of another shape takes its next start, on a worker that has just woken", T, async () => {
    const { bg, asked, listed } = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    const r = await answered(bg.send(start(WEAK, "the next turn"), tab()));
    assert.equal(r?.error, undefined, JSON.stringify(r));
    assert.equal(asked.length, 1);
    assert.match(asked[0], /the next turn/);
    assert.ok(listed().has(WEAK));
});

test("UPGRADE: that run is resumed, steered and cancelled under its id as before", T, async () => {
    const { bg, asked } = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    await answered(bg.send(start(WEAK), tab()));
    const again = await answered(bg.send({ type: "RESUME_RUN", payload: { runId: WEAK, task: "and then" } }, tab()));
    assert.equal(again?.error, undefined, JSON.stringify(again));
    assert.match(asked.at(-1), /and then/);
    for (const m of [{ type: "INJECT_MESSAGE", payload: { runId: WEAK, text: "hi" } }, { type: "PAGE_CANCEL_RUN", payload: { runId: WEAK } }]) {
        const r = await answered(bg.send(m, tab()));
        assert.ok(!/Refused/.test(JSON.stringify(r ?? null)), `${m.type}: ${JSON.stringify(r)}`);
    }
});

test("another site naming that id is answered as for an id nobody has", T, async () => {
    const { bg, asked } = worker({ indexedDB: await oldRun(WEAK, ORIGIN) });
    const other = tab(8, "https://other.example/");
    assert.equal((await answered(bg.send(start(WEAK), other)))?.error, RUN_ID_SHAPE_REFUSED);
    assert.equal((await answered(bg.send(start("nobodys"), other)))?.error, RUN_ID_SHAPE_REFUSED);
    assert.equal((await answered(bg.send({ type: "RESUME_RUN", payload: { runId: WEAK, task: "x" } }, other)))?.error, WORKER_RUN_REFUSED, "RESUME_RUN answers as before");
    assert.equal(asked.length, 0);
});
