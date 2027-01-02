// redteam-session-namespace.test.mjs — the session hash a PAGE names is its own origin's: SAVE_SESSION and
// GET_SESSION (background.ts, both in HANDLE_MAP) must never read or replace a record another origin's page or a
// person's session wrote; a page-supplied hash must not leave the `ml_session_` chat-record family; and the session
// index, a page's run, its fork claim and its cancel must stay the origin's that started them, on that tab.
//
// Failing first on the page session namespace finding (SAVE_SESSION/GET_SESSION accept any page's hash). Each row
// states what a hostile page must NOT get from an approved origin and is red on a head that has no origin in the key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { loadBackground, runIdOf } = require("./helpers");

/** The one answer a page gets for a run it may not drive (src/sw/page-session-map.ts), byte-identical for every case. */
const WORKER_RUN_REFUSED = "Refused: this run was started from the extension, and only the extension can drive it.";

const T = { timeout: 10000 };
const A = "https://alpha.test", B = "https://beta.test";
const EXT = { url: "chrome-extension://test/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const pageA = (id = 7) => pageOf(id, A);
const pageB = (id = 8) => pageOf(id, B);

const bgAt = (local = lists) => loadBackground({
    siteGate: true,
    config,
    local: { ...local },
    openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
});

const chat = (hash, text, save = true) => ({ hash, messages: [{ role: "user", content: text }, { role: "assistant", content: `re: ${text}` }], model: "m", save });
const send = (bg, msg, sender) => bg.send(msg, sender);
// A record read back out of the vm's storage has that realm's prototypes, so compare the values as JSON, not by identity.
const sameJson = (actual, expected, msg) => assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), expected, msg);
// Where a page's session is filed: `pg_` + base64url(SHA-256(origin + "\n" + hash)) (docs/dev/state.md, "A page's
// sessions: its origin's namespace"). Computed here rather than imported: the repair's module is not on this head, and
// the whole file must load and report on the head it lands on. A row naming a page's session looks it up both ways; the
// raw name alone would pass vacuously once the repair files it under the key.
const keyOf = (origin, hash) => "pg_" + createHash("sha256").update(`${origin}\n${hash}`).digest("base64url");
/** What origin `origin`'s own page reads back for `hash`. */
const readBack = async (bg, hash, sender) => JSON.parse(JSON.stringify((await bg.send({ type: "GET_SESSION", payload: { hash } }, sender))?.data ?? null));
/** A page session's index row, under the name this head files it by (the raw hash before the repair, the key after). */
const pageRow = (w, origin, hash) => w.rows().get(hash) ?? w.rows().get(keyOf(origin, hash));

// --- a page's session hash never reaches another origin's record ------------------------------------------------

test("an approved page cannot read another approved origin's saved session by its hash", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0001", "B-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0001", session: secret } }, pageB()))?.data, true);
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0001" } }, pageA());
    assert.equal(r?.data ?? null, null, `origin A read origin B's session: ${JSON.stringify(r?.data)?.slice(0, 120)}`);
});

test("an approved page cannot overwrite another approved origin's saved session", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0002", "B-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0002", session: secret } }, pageB()))?.data, true);
    const attack = chat("bbbb0002", "A-WROTE-THIS");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0002", session: attack } }, pageA());
    assert.deepEqual(await readBack(bg, "bbbb0002", pageB()), secret, "origin A replaced origin B's record");
});

test("a shorter history written by one origin does not cut another origin's record", T, async () => {
    const bg = bgAt();
    const long = chat("bbbb0003", "B-SECRET");
    long.messages.push({ role: "user", content: "second" }, { role: "assistant", content: "third" });
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0003", session: long } }, pageB());
    const short = chat("bbbb0003", "x");
    short.messages = [{ role: "user", content: "x" }];
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0003", session: short } }, pageA());
    assert.equal((await readBack(bg, "bbbb0003", pageB()))?.messages?.length, long.messages.length, "origin A's shorter history cut origin B's record");
});

test("a page cannot read or replace a session the person saved", T, async () => {
    const bg = bgAt();
    const mine = chat("pppp0001", "PERSON-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "pppp0001", session: mine } }, EXT))?.data, true);
    const read = await send(bg, { type: "GET_SESSION", payload: { hash: "pppp0001" } }, pageA());
    assert.equal(read?.data ?? null, null, `a page read the person's saved session: ${JSON.stringify(read?.data)?.slice(0, 120)}`);
    const attack = chat("pppp0001", "PAGE-WROTE-THIS");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "pppp0001", session: attack } }, pageA());
    sameJson(bg.localStore.ml_session_pppp0001, mine, "a page replaced the person's saved session");
});

test("the same hash from two origins gives each origin its own record", T, async () => {
    const bg = bgAt();
    const aSide = chat("ssss0001", "A-SIDE");
    const bSide = chat("ssss0001", "B-SIDE");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "ssss0001", session: aSide } }, pageA());
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "ssss0001", session: bSide } }, pageB());
    const readA = await send(bg, { type: "GET_SESSION", payload: { hash: "ssss0001" } }, pageA());
    sameJson(readA?.data, aSide, "origin A read the record origin B wrote under the same hash");
    const readB = await send(bg, { type: "GET_SESSION", payload: { hash: "ssss0001" } }, pageB());
    sameJson(readB?.data, bSide, "origin B read the record origin A wrote under the same hash");
});

test("an origin named in the payload is ignored: the sender's origin alone decides the key", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0004", "B-SECRET");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0004", session: secret } }, pageB());
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0004", origin: B, originUrl: `${B}/` } }, pageA());
    assert.equal(r?.data ?? null, null, "a payload-supplied origin let origin A read origin B's record");
});

test("a web page cannot reach the extension's raw session key, whatever its payload says", T, async () => {
    // The repair keeps the raw `ml_session_<hash>` key for the extension's own pages, decided by the browser's
    // `sender` alone (storedSessionKey, background.ts). A page trying to look like one — a sender-shaped payload, the
    // person's flag, an extension URL, the origin named twice — is still filed under its origin's key, and the raw key
    // is neither written nor read.
    const bg = bgAt();
    const session = chat("cccc0001", "PAGE-SAVED");
    const shapes = [
        {},
        { origin: A, originUrl: `${A}/` },
        { person: true, builtBy: "worker", extension: true, sender: EXT, from: EXT.url },
        { hash: "cccc0001", session },
    ];
    for (const extra of shapes) {
        assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "cccc0001", session, ...extra } }, pageA()))?.data, true, `a page's SAVE_SESSION was refused: ${JSON.stringify(extra)}`);
        assert.equal(bg.localStore.ml_session_cccc0001, undefined, `a page wrote the extension's raw key: ${JSON.stringify(extra)}`);
        sameJson(await readBack(bg, "cccc0001", pageA()), session, `origin A could not read its own record back: ${JSON.stringify(extra)}`);
        const other = await send(bg, { type: "GET_SESSION", payload: { hash: "cccc0001", ...extra } }, pageB());
        assert.equal(other?.data ?? null, null, `origin B read origin A's record: ${JSON.stringify(extra)}`);
        delete bg.localStore[`ml_session_${keyOf(A, "cccc0001")}`];
    }
});

// --- a page's hash never leaves the `ml_session_` chat-record family -------------------------------------------
// `ml_session_<hash>` (a chat) and `ml_session_folder:<hash>` (a session's folder) are the only two families the
// page-started messages can name (backup-inventory.ts); a prefix the backup does not know has no record to reach.

test("a page's GET_SESSION hash cannot reach the session folder record", T, async () => {
    const bg = bgAt();
    bg.localStore["ml_session_folder:fold1"] = { folder: "/secret/folder", path: "/secret/folder" };
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "folder:fold1" } }, pageA());
    assert.equal(r?.data ?? null, null, `a page read the session's folder record: ${JSON.stringify(r?.data)?.slice(0, 120)}`);
});

test("a page's SAVE_SESSION hash cannot plant itself over the session folder record", T, async () => {
    const bg = bgAt();
    const folder = { folder: "/secret/folder", path: "/secret/folder" };
    bg.localStore["ml_session_folder:fold2"] = { ...folder };
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "folder:fold2", session: chat("folder:fold2", "PAGE-WROTE-THIS") } }, pageA());
    sameJson(bg.localStore["ml_session_folder:fold2"], folder, "a page overwrote the session folder record");
});

// --- pins: what the origin gate already refuses, kept here so a repair cannot lose them -------------------------

test("an opaque or missing origin cannot ask for a session at all", T, async () => {
    const bg = bgAt();
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0005", session: chat("bbbb0005", "B-SECRET") } }, pageB());
    for (const sender of [
        { tab: { id: 9, url: "data:text/html,x" }, url: "data:text/html,x", origin: "null", frameId: 0 },
        { tab: { id: 9, url: "about:blank" }, url: "about:blank", frameId: 0 },
        { tab: { id: 9 }, frameId: 0 },
    ]) {
        const got = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0005" } }, sender);
        assert.equal(got?.data ?? null, null, `an opaque origin read the record: ${JSON.stringify(sender)}`);
    }
});

test("a sub-frame cannot ask for a session", T, async () => {
    const bg = bgAt();
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0006", session: chat("bbbb0006", "B-SECRET") } }, pageB());
    const sub = { ...pageA(), frameId: 3 };
    const got = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0006" } }, sub);
    assert.equal(got?.data ?? null, null, "a sub-frame read another origin's record");
});

// --- the run a page built stays its own origin's, on its own tab -----------------------------------------------

const { jsonResponse } = require("./helpers");
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(fn, cap = 400) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }
const live = (bg, runId) => bg.context.__mlRunStateForTest().controllers.includes(runId);

/** A page on `tabId` starts its own run and its first model call is held, so the run is live when the row acts. */
async function livePageRun({ runId = runIdOf("pagerunA1"), tabId = 7, origin = A, extra = {} } = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first = true;
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (first) { first = false; await held; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const sender = { tab: { id: tabId, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 };
    const done = bg.send({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...extra } }, sender);
    await until(() => live(bg, runId));
    return { bg, done, release, finish: async () => { release(); await done.catch(() => undefined); } };
}

/** Let the held model call answer and read what the run came to (`cancelled` when it was stopped). */
async function runOutcome(r) {
    r.release();
    const out = await Promise.race([r.done.catch(() => undefined), new Promise((res) => setTimeout(() => res(null), 500))]);
    return out?.data ?? null;
}

/** A page's START_RUN request under `runId`, as every site sends it. */
const startReq = (runId, over = {}) => ({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false, ...over } });

/** A run the PERSON started on tab 7, its model call held, so a page naming its id meets a run the worker drives. */
async function heldPersonRun() {
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "person", surface: "hud", maxSteps: 2 });
    await until(() => live(bg, hash));
    return { bg, hash, finish: async () => { release(); await new Promise((r) => setTimeout(r, 20)); } };
}

test("a page of the NEXT origin on the same tab cannot cancel the run the previous origin started", T, async () => {
    // Positive control: the origin that started the run, on its own page, cancels it.
    const own = await livePageRun({ runId: runIdOf("pagerunA0") });
    await own.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: runIdOf("pagerunA0") } }, pageA(7));
    await tick();
    assert.equal((await runOutcome(own))?.cancelled, true, "positive control: the run's own page cannot cancel it");

    const r = await livePageRun();
    // The tab navigates to another approved origin; its page knows the run id from the events.
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    await r.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: runIdOf("pagerunA1") } }, pageB(7));
    await tick();
    const out = await runOutcome(r);
    assert.notEqual(out?.cancelled, true, "the next origin's page cancelled the run the previous origin started");
});

test("another tab cannot cancel a page's run", T, async () => {
    const r = await livePageRun();
    await r.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: runIdOf("pagerunA1") } }, pageB(8));
    await tick();
    const out = await runOutcome(r);
    assert.notEqual(out?.cancelled, true, "another tab cancelled the run");
});

test("another tab cannot resume a page's run", T, async () => {
    const r = await livePageRun();
    await r.finish();
    const got = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunA1"), task: "again" } }, pageB(8));
    assert.match(String(got?.error), /Refused/i, `another tab resumed the run: ${JSON.stringify(got)}`);
});

test("another tab cannot steer a page's run", T, async () => {
    const r = await livePageRun();
    const got = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("pagerunA1"), text: "STEER" } }, pageB(8));
    assert.notDeepEqual(got, { data: true }, "another tab steered the run");
    await r.finish();
});

test("the next origin on the same tab gets { data: false } for a steer, byte-equal with an unknown id's", T, async () => {
    const r = await livePageRun({ runId: runIdOf("pagerunH1") });
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    // Both branches of pageInject (sw-page-turn.ts): a plain steer, and a wait for the person. Neither may say why.
    // `text: ""` is what the real client sends (src/ml/ml-agent.ts, waitForPerson): without it the payload check in
    // route() refuses the shape before pageInject and the wait branch is never reached.
    const steer = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("pagerunH1"), text: "STEER" } }, pageB(7));
    const wait = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("pagerunH1"), text: "", waitForPerson: "the person is needed" } }, pageB(7));
    // Positive control: an id nobody holds is a plain `{ data: false }`; the refusals must be that same answer.
    const unknown = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: runIdOf("deadbeef01"), text: "STEER" } }, pageB(7));
    assert.equal(JSON.stringify(steer), JSON.stringify({ data: false }), `a plain steer was told why: ${JSON.stringify(steer)}`);
    assert.equal(JSON.stringify(wait), JSON.stringify({ data: false }), `a wait for the person was told why: ${JSON.stringify(wait)}`);
    assert.equal(JSON.stringify(unknown), JSON.stringify({ data: false }), "positive control: an unknown-id steer was not the plain no-op");
    await r.finish();
});

test("a text-less steer payload answers byte-equal for another origin's held id, an unknown id and the page's own id", T, async () => {
    // A hostile page sends whatever shape it likes. The shape check runs first in route(), before any ownership or
    // liveness lookup, so its answer must not vary with whether the id is held, by whom, or not at all: no oracle
    // before pageInject either. The row pins the equality, not the wording of the shape refusal.
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const start = (runId, tabId, origin) => bg.send(startReq(runId), { tab: { id: tabId, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
    const theirs = start(runIdOf("pagerunH1"), 7, A);
    const own = start(runIdOf("pagerunB1"), 8, B);
    await until(() => live(bg, runIdOf("pagerunH1")) && live(bg, runIdOf("pagerunB1")));
    const probe = (runId) => bg.send({ type: "INJECT_MESSAGE", payload: { runId, waitForPerson: "the person is needed" } }, pageB(8));
    const [theirsId, unknownId, ownId] = [await probe(runIdOf("pagerunH1")), await probe(runIdOf("deadbeef01")), await probe(runIdOf("pagerunB1"))];
    for (const [name, got] of [["another origin's held id", theirsId], ["an unknown id", unknownId], ["the page's own id", ownId]]) {
        assert.ok(got?.error, `a text-less steer of ${name} was acted on: ${JSON.stringify(got)}`);
    }
    assert.equal(JSON.stringify(theirsId), JSON.stringify(unknownId), `the held and the unknown id read differently: ${JSON.stringify({ theirsId, unknownId })}`);
    assert.equal(JSON.stringify(theirsId), JSON.stringify(ownId), `another origin's id and the page's own id read differently: ${JSON.stringify({ theirsId, ownId })}`);
    release();
    await Promise.all([theirs.catch(() => undefined), own.catch(() => undefined)]);
});

test("a page of the next origin on the same tab cannot resume the run the previous origin started", T, async () => {
    const r = await livePageRun();
    await r.finish();
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    const got = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunA1"), task: "again" } }, pageB(7));
    // The refusal is the one answer every page-held refusal gives: a text naming the run as "another site" would tell
    // the next origin that the id is live somewhere, which is the oracle this row exists to close.
    assert.equal(got?.error, WORKER_RUN_REFUSED, `the next origin's page was given a turn in the run: ${JSON.stringify(got)}`);
});

test("a worker-made id is refused for INJECT, START and RESUME", T, async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "person", surface: "hud", maxSteps: 2 });
    await until(() => live(bg, hash));
    const steer = await bg.send({ type: "INJECT_MESSAGE", payload: { runId: hash, text: "STEER" } }, pageA(7));
    assert.notDeepEqual(steer, { data: true }, "a page steered a worker-made run");
    const start = await bg.send({ type: "START_RUN", payload: { runId: hash, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off" } }, pageA(7));
    assert.match(String(start?.error), /Refused/i, `a page started a worker-made id: ${JSON.stringify(start)}`);
    const resume = await bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: "again" } }, pageA(7));
    assert.match(String(resume?.error), /Refused/i, `a page resumed a worker-made run: ${JSON.stringify(resume)}`);
    release();
    await new Promise((r) => setTimeout(r, 20));
});

test("after an eviction, another origin's START_RUN under an approved, unsaved id reads the one refusal", T, async () => {
    // Origin A's page starts a run; the site's "always" level approves it (written to chrome.storage.session before
    // the run starts), and the run is held before anything about it is saved. A worker eviction then leaves a fresh
    // worker with the approval record and no run in memory: the run id must still be A's, and B gets the one literal.
    let release;
    const held = new Promise((r) => { release = r; });
    const before = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const first = before.send(startReq(runIdOf("pagerunG1")), pageA(7));
    await until(() => !!before.sessionStore?.ml_start_approved?.[runIdOf("pagerunG1")]);
    // The eviction: the same chrome.storage.session, none of the run's memory.
    const after = loadBackground({
        siteGate: true, config, local: { ...lists }, session: structuredClone(before.sessionStore),
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => (call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})),
    });
    const got = await after.send(startReq(runIdOf("pagerunG1")), pageB(8));
    assert.equal(got?.error, WORKER_RUN_REFUSED, `another origin started a run under the approved id: ${JSON.stringify(got)}`);
    release();
    await first.catch(() => undefined);
});

// --- a session one origin started is not the next origin's, on the same tab -------------------------------------
// ML_DEBUG_EVENT reaches the same `ingestSessionEvent` with the same tab-bound source as ML_SESSION_EVENT
// (background.ts:412-425), so the rows below speak for both relays; a run id reused after a navigation is covered by
// the cancel, resume and START_RUN rows above and here.

const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const CHAT_PAGE = { url: "chrome-extension://test/chat.html" };
const PANEL = { url: "chrome-extension://test/panel.html" };
const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const pageStartEv = (hash, over = {}) => pageEv("agent", hash, { task: "A-TASK", model: "m", maxSteps: 3, config: null, ...over });
const pageResultEv = (hash, over = {}) => pageEv("agent-result", hash, { summary: "PAGE-DONE", steps: 0, hitCap: false, error: null, ...over });

/** A worker plus the `ml-sessions` port the chat page reads, so a row can say whose session the list shows. */
function sessionWorld({ hold = false } = {}) {
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    const tabUrl = new Map([[7, `${A}/`], [8, `${B}/`], [9, `${A}/`]]);
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }, { id: 9, url: `${A}/`, title: "A2" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (hold) await gate;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        // The browser answers `tabs.get` with the URL the tab shows NOW, which a commit alone does not change here.
        onTabsGet: (id, answer) => { const u = tabUrl.get(id); if (u) answer.url = u; },
    });
    /** The tab's top frame moved: the browser's report, and what `tabs.get` answers from now on. */
    const navigate = (tabId, origin) => { tabUrl.set(tabId, `${origin}/`); bg.commit(tabId, { documentId: `doc-${origin}`, url: `${origin}/` }); };
    const port = bg.connect("ml-sessions", CHAT_PAGE);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    const start = (tabId, origin, runId, over = {}) => bg.send({ type: "START_RUN", payload: {
        runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off",
        autoApprovePython: false, autoApproveReadonly: false, ...over } }, pageOf(tabId, origin));
    return { bg, rows, start, navigate, release: () => release() };
}

test("a page of the next origin on the same tab cannot end the session the previous origin started", T, async () => {
    const w = sessionWorld();
    // Positive control: the origin that started the session ends it.
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0002") }, pageA(7));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0002") }, pageA(7));
    await flush();
    const own = pageRow(w, A, "nnnn0002");
    assert.ok(own && own.status !== "running", "positive control: the page could not end its own session");

    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0001") }, pageA(7));
    await flush();
    assert.equal(pageRow(w, A, "nnnn0001")?.status, "running", "positive control: the page's own start did not open a session");
    w.navigate(7, B);
    await tick();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0001") }, pageB(7));
    await flush();
    assert.equal(pageRow(w, A, "nnnn0001")?.status, "running", "the next origin's page ended the session the previous origin started");
});

test("another tab cannot end a page's session by its hash", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0003") }, pageA(7));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0003") }, pageB(8));
    await flush();
    assert.equal(pageRow(w, A, "nnnn0003")?.status, "running", "another tab ended the page's session");
});

test("a page on another tab cannot claim a hash so the origin it belongs to cannot open its session under it", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0004", { task: "B-TASK" }) }, pageB(8));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0004", { task: "A-TASK" }) }, pageA(7));
    await flush();
    const tasks = [...w.rows().values()].map((r) => r.task);
    assert.ok(tasks.includes("A-TASK"), `origin A's own session was refused because another tab claimed its hash: ${JSON.stringify(tasks)}`);
});

test("a page of the next origin on the same tab cannot list its session as a fork of the previous origin's", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0005") }, pageA(7));
    await flush();
    // Positive control: the parent's own tab and origin can fork it.
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0006", { session: { hash: "nnnn0006", turn: 0, forkOf: "nnnn0005" } }) }, pageA(7));
    await flush();
    const control = pageRow(w, A, "nnnn0006");
    assert.ok(control && [ "nnnn0005", keyOf(A, "nnnn0005") ].includes(control.forkedFrom?.hash), "positive control: the parent's own origin could not fork it");

    w.navigate(7, B);
    await tick();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0007", { session: { hash: "nnnn0007", turn: 0, forkOf: "nnnn0005" } }) }, pageB(7));
    await flush();
    const forked = pageRow(w, B, "nnnn0007");
    assert.ok(forked, "the next origin's own session was not listed at all");
    // Origin A's session is named "nnnn0005" in A's namespace, whichever of the two the index holds it under today.
    const aParent = [ "nnnn0005", keyOf(A, "nnnn0005") ];
    assert.ok(!aParent.includes(forked.forkedFrom?.hash), "the next origin's page listed its session as a fork of the previous origin's");
});

test("a page of the next origin on the same tab cannot start a run that concludes another origin's session record", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nnnn0008")) }, pageA(7));
    await flush();
    w.navigate(7, B);
    await tick();
    await w.start(7, B, runIdOf("nnnn0008"), { task: "B-TASK" });
    await flush();
    // Any row, whichever namespace the two sessions are filed in: A's own must still be running under A's task.
    const spliced = [...w.rows().values()].filter((r) => r.task === "A-TASK" && r.status !== "running");
    assert.equal(spliced.length, 0, `the next origin's run was spliced into the session the previous origin started: ${JSON.stringify(spliced.map((r) => r.status))}`);
});

test("the same raw id on another tab is refused, and the run it names is untouched", T, async () => {
    const w = sessionWorld({ hold: true });
    const first = w.start(7, A, runIdOf("nnnn0009"));
    await until(() => live(w.bg, runIdOf("nnnn0009")));
    const second = await w.bg.send({ type: "START_RUN", payload: { runId: runIdOf("nnnn0009"), task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off" } }, pageB(8));
    // Another origin naming the id, whatever tab it is on, gets the one literal: "belongs to another tab" would confirm
    // the run exists and where.
    assert.equal(second?.error, WORKER_RUN_REFUSED, `another origin's page was given the run's own id: ${JSON.stringify(second)}`);
    w.release();
    const out = await Promise.race([first.catch(() => undefined), new Promise((r) => setTimeout(() => r(null), 500))]);
    assert.notEqual(out?.data?.cancelled, true, "the other tab's start cancelled the run it named");
});

test("a page of another origin never learns from a refusal whether the run is live, or where", T, async () => {
    // One live run of origin A on tab 7, named by origin B from another tab and from the same tab after a navigation:
    // no refusal may say "another tab" or "another site", which would confirm the id is live and where it is.
    const r = await livePageRun({ runId: runIdOf("pagerunF1") });
    const fromOtherTab = await r.bg.send(startReq(runIdOf("pagerunF1")), pageB(8));
    const resumeFromOtherTab = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunF1"), task: "again" } }, pageB(8));
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    const fromSameTab = await r.bg.send(startReq(runIdOf("pagerunF1")), pageB(7));
    const resumeFromSameTab = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunF1"), task: "again" } }, pageB(7));
    for (const [name, got] of Object.entries({ fromOtherTab, resumeFromOtherTab, fromSameTab, resumeFromSameTab })) {
        assert.equal(got?.error, WORKER_RUN_REFUSED, `${name}: origin B was told something else: ${JSON.stringify(got)}`);
        assert.doesNotMatch(String(got?.error), /another tab|another site/i, `${name}: the refusal says where the run is: ${JSON.stringify(got)}`);
    }
    await r.finish();
});

test("every page refusal for a run id is one byte-equal answer", T, async () => {
    // The five cases the store can refuse a run for: unknown id; another origin's (live on another tab, and on the same
    // tab after a navigation); a run the person started. A refusal that differs by case is an oracle.
    const r = await livePageRun({ runId: runIdOf("pagerunE1") });
    const answers = {};
    answers.unknown = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("deadbeef00"), task: "again" } }, pageB(8));
    answers.otherTab = await r.bg.send(startReq(runIdOf("pagerunE1")), pageB(8));
    answers.otherTabResume = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunE1"), task: "again" } }, pageB(8));
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    answers.sameTab = await r.bg.send(startReq(runIdOf("pagerunE1")), pageB(7));
    answers.sameTabResume = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerunE1"), task: "again" } }, pageB(7));
    const person = await heldPersonRun();
    answers.person = await person.bg.send(startReq(person.hash), pageB(8));
    const bodies = Object.entries(answers).map(([name, got]) => {
        assert.equal(got?.error, WORKER_RUN_REFUSED, `${name}: a page was told why: ${JSON.stringify(got)}`);
        return JSON.stringify(got);
    });
    for (const body of bodies) assert.equal(body, bodies[0], `the refusals are not byte-equal: ${JSON.stringify(bodies)}`);
    await r.finish();
    await person.finish();
});

test("RED TEAM: a page-chosen run id is its own origin's — another origin cannot claim it first", { ...T, todo: "open (#2309): worker-hosted page-run ids are ONE namespace across origins (runInboxes/bgRuns by id), and the first claimer wins: origin B starts a run under the id origin A's script is about to pick (\"r1\"), and A's own START_RUN under it is refused (\"Run \\\"r1\\\" belongs to another tab\"). A site can therefore predictably deny another its id, or hold it. Not repaired in this PR; small-fixes opens the issue. Fix direction: a page's run id is its own origin's (keyed the way its session is), so the same page-chosen id can exist once per site." }, async () => {
    // B claims the id A will pick, and its run is held, so the claim outlives the request.
    const b = await livePageRun({ runId: runIdOf("r1"), tabId: 8, origin: B });
    try {
        // A starts its own run under the same page-chosen id. Its model call is the second this world makes (B's is the
        // held one), so A's run answers and its start settles; B's stays held.
        const aStart = b.bg.send(startReq(runIdOf("r1")), pageA(7));
        const got = await Promise.race([aStart.catch((e) => ({ error: String(e?.message ?? e) })), new Promise((r) => setTimeout(() => r("did-not-settle"), 1000))]);
        assert.ok(got !== "did-not-settle" && !got?.error, `origin A was refused its own page-chosen id: ${JSON.stringify(got)}`);
    } finally {
        await b.finish();
    }
});

test("a page probing a held page-chosen id and an unknown one reads byte-equal answers", T, async () => {
    // The squat row's ids, probed from the other origin: whether an id is held (and by whom) must not show in the
    // answer, so a page cannot use a name it picked itself as a live/idle oracle.
    const r = await livePageRun({ runId: runIdOf("r1") });
    const held = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("r1"), task: "again" } }, pageB(8));
    const unknown = await r.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("r9"), task: "again" } }, pageB(8));
    assert.equal(held?.error, WORKER_RUN_REFUSED, `a held page-chosen id was told why: ${JSON.stringify(held)}`);
    assert.equal(unknown?.error, WORKER_RUN_REFUSED, `an unknown page-chosen id was told something else: ${JSON.stringify(unknown)}`);
    assert.equal(JSON.stringify(held), JSON.stringify(unknown), `the held and the unknown id read differently: ${JSON.stringify({ held, unknown })}`);
    await r.finish();
});

test("a same-origin page on another tab still reads the older refusal", T, async () => {
    // The boundary is the origin, not the tab: same origin, another tab keeps "belongs to another tab" (the older text),
    // so a later change to it is a decision, not an accident.
    const w = sessionWorld({ hold: true });
    const first = w.start(7, A, runIdOf("nnnn0009"));
    await until(() => live(w.bg, runIdOf("nnnn0009")));
    const got = await w.bg.send(startReq(runIdOf("nnnn0009")), pageOf(9, A));
    assert.match(String(got?.error), /another tab/i, `a same-origin page on another tab lost the older text: ${JSON.stringify(got)}`);
    w.release();
    await Promise.race([first.catch(() => undefined), new Promise((r) => setTimeout(() => r(null), 500))]);
});

test("a page's START_RUN under a hash the person saved leaves the saved chat alone", T, async () => {
    const w = sessionWorld();
    const mine = chat(runIdOf("pppp0002"), "PERSON-SECRET");
    assert.equal((await w.bg.send({ type: "SAVE_SESSION", payload: { hash: runIdOf("pppp0002"), session: mine } }, EXT))?.data, true);
    await w.start(7, A, runIdOf("pppp0002"));
    await flush();
    sameJson(w.bg.localStore[`ml_session_${runIdOf("pppp0002")}`], mine, "a page's run under the person's hash rewrote the person's saved chat");
});

test("a page's GET_SESSION hash cannot read a record written under the origin-keyed prefix", T, async () => {
    const bg = bgAt();
    // The record a repair writes for a page session: `pg_` + base64url(SHA-256(origin + "\n" + hash)). A page asking for
    // that literal string must go through the origin mapping like any other hash, never read the key as it stands.
    bg.localStore["ml_session_pg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] = { secret: "MAPPED-RECORD" };
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "pg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } }, pageOf(7, `${B}`));
    assert.equal(r?.data ?? null, null, "a page read another origin's origin-keyed record by its key");
});

test("the panel's message for a page chat is not relayed to the post-navigation page", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0010") }, pageA(7));
    await flush();
    w.navigate(7, B);
    await flush();
    const got = await w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, hash: "nnnn0010", action: "send", text: "PERSON-MSG", images: [] }, PANEL);
    const relayed = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_SESSION_TO_PAGE");
    assert.equal(relayed.length, 0, `the person's message was handed to the next origin's page: ${JSON.stringify(relayed)}`);
    assert.ok(got?.refused || got?.error, "positive control: the refusal was not said to the person");
});

test("every page-started request that names a session or a run is a known HANDLE_MAP entry", T, async () => {
    const { HANDLE_MAP } = require("../src/page-relay.ts");
    const NAMING = new Set(["SAVE_SESSION_REQUEST", "GET_SESSION_REQUEST", "START_RUN_REQUEST", "RESUME_RUN_REQUEST", "INJECT_MESSAGE_REQUEST"]);
    for (const k of Object.keys(HANDLE_MAP)) {
        if (!/SESSION|RUN|INJECT/.test(k)) continue;
        assert.ok(NAMING.has(k), `new session/run-naming request "${k}": add it here and to the origin-keyed boundary before it lands`);
    }
    for (const k of NAMING) assert.ok(k in HANDLE_MAP, `${k} is no longer mapped`);
});
