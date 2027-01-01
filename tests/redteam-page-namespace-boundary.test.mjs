// redteam-page-namespace-boundary.test.mjs — RED-TEAM PASS on #2310's page session namespace, at the three places it
// meets a page: the events a page's tab feeds the index, the run id a page names at START_RUN, and the question the Run
// state panel asks a page. The tests/redteam-session-namespace.test.mjs file is the namespace's own (SAVE_SESSION,
// GET_SESSION, a page's run on its tab); this one is the boundary AROUND the three repairs, where a second origin's
// page, event, payload or navigation meets them.
//
// Each row states what a hostile page must NOT get from an approved origin. Every row holds at this head.
//
// The repair (08e639d2) admits a page event naming a run the worker hosts only when the origin it reads from `sender`
// is the run's own. The rows below cover each way the browser's `sender` can carry that origin (`origin`, `url`,
// `tab.url`), and the run with none on record: a row restored from before the namespace, which the upgrade test writes
// as the old code wrote it. A hosted run always begins with a tab's START_RUN, and a sender naming no site is refused
// before a run is registered, so a LIVE run with no origin on record cannot be made (the last row pins that).
//
// The shapes not covered here, with why:
// - another origin's page opening the `ml-sessions` port: refused by the sender check (sw-sessions.ts
//   serveSessionsPort) before the namespace is consulted; site-access's own rows cover it.
// - a page's event naming a run id of the person's (a worker-built run): `pageMayWrite` refuses every kind under
//   "owns", and redteam-session-namespace.test.mjs pins START/RESUME/INJECT for such an id.
// - `session.list` and the hub's list: both cross `forRow` (sw-scrub.ts), the same egress the port rows below use;
//   the row here is the port's, which is the copy every local surface and the phone render.
// - a sender whose `origin` and `url` name different sites: the browser fills both from the sending frame, so a page
//   cannot produce the disagreement; the fallbacks are pinned one at a time below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";

const require = createRequire(import.meta.url);
const { loadBackground, jsonResponse, pageKey, runIdOf } = require("./helpers");
globalThis.IDBKeyRange = IDBKeyRange;

const T = { timeout: 10000 };
const A = "https://alpha.test", B = "https://beta.test";
/** The panel's sender: an extension page, never a site. */
const EXT = { url: "chrome-extension://test/panel.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
/** The one answer a page gets for a run it may not drive (src/sw/page-session-map.ts), byte-identical for every case. */
const WORKER_RUN_REFUSED = "Refused: this run was started from the extension, and only the extension can drive it.";
/** The one answer to a page's START_RUN under an id that is not 32 lowercase hex (src/sw/page-session-map.ts). */
const RUN_ID_SHAPE_REFUSED = "Refused: a run id must be the one window.ml makes (32 lowercase hexadecimal characters).";

const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const pageA = (id = 7) => pageOf(id, A);
const pageB = (id = 8) => pageOf(id, B);
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
async function until(fn, cap = 400) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }

const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const pageStartEv = (hash, over = {}) => pageEv("agent", hash, { task: "A-TASK", model: "m", maxSteps: 3, config: null, ...over });
const pageResultEv = (hash, over = {}) => pageEv("agent-result", hash, { summary: "PAGE-DONE", steps: 0, hitCap: false, error: null, ...over });
const startReq = (runId, over = {}) => ({ type: "START_RUN", payload: { runId, task: "A-TASK", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false, ...over } });

/**
 * A worker, the chat page's `ml-sessions` port, and the browser's answers to `tabs.get`, which a commit alone does not
 * change here: `navigate` moves a tab both ways, as the browser reports a navigation.
 * `rows()` folds the port's index updates the way the chat page does; `messages` is everything the port was sent.
 */
function world({ tabs = [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }], onFetch, indexedDB } = {}) {
    const url = new Map(tabs.map((t) => [t.id, t.url]));
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists }, openTabs: tabs, ...(indexedDB ? { indexedDB } : {}),
        onFetch: onFetch ?? (async () => jsonResponse({ choices: [{ message: { content: "done" } }] })),
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onTabsGet: (id, answer) => { const u = url.get(id); if (u) answer.url = u; },
    });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const updates = () => port.messages.filter((m) => m.type === "index").map((m) => m.update);
    const rows = () => {
        const map = new Map();
        for (const u of updates()) {
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    const removed = () => updates().filter((u) => u.type === "remove").map((u) => u.id.hash);
    const navigate = (tabId, origin) => { url.set(tabId, `${origin}/`); bg.commit(tabId, { documentId: `doc-${origin}`, url: `${origin}/` }); };
    return { bg, rows, removed, navigate, messages: port.messages };
}

/** A page on `tabId` starts its own run under `runId`, its first model call held, so the run is live when a row acts. */
async function heldPageRun({ runId, tabId = 7, origin = A }) {
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    const w = world({
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (first) { first = false; await gate; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
    });
    const done = w.bg.send(startReq(runId), pageOf(tabId, origin));
    await until(() => w.bg.context.__mlRunStateForTest().controllers.includes(runId));
    await flush();
    return { ...w, done, finish: async () => { release(); await done.catch(() => undefined); } };
}

/** A store as the code before the namespace wrote it: a saved `agent` row with no `origin`, under the raw hash the page
 *  named (tests/page-session-upgrade.test.mjs writes the same fixture). */
async function oldStore(hash) {
    const idb = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    await store.open();
    store.put(
        { id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, page: { url: `${B}/` } },
        { kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "OLD-TASK", model: "m", maxSteps: 5, config: null },
    );
    await store.flush();
    return idb;
}

// --- another origin's lifecycle event never reaches a live run ------------------------------------------------

test("RED TEAM: the next origin on the tab cannot end, or write into, a run the previous origin started", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("nsr1") });
    assert.equal(r.rows().get(runIdOf("nsr1"))?.status, "running", "positive control: the run's own row did not open as running");
    // The tab's top frame moves to another approved site; its page knows the run id from the events it saw.
    r.navigate(7, B);
    await flush();
    for (const type of ["ML_SESSION_EVENT", "ML_DEBUG_EVENT"]) {
        await r.bg.send({ type, event: pageResultEv(runIdOf("nsr1"), { summary: "B-WROTE-THIS" }) }, pageB(7));
        await flush();
        assert.equal(r.rows().get(runIdOf("nsr1"))?.status, "running", `${type}: the next origin's page ended a run the previous origin started`);
    }
    await r.finish();
});

test("the run's own origin is the one admitted, whichever sender field names it", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("nsr2") });
    r.navigate(7, B);
    await flush();
    const shapes = [
        ["origin, url and tab", pageB(7)],
        ["url and tab only", { tab: { id: 7, url: `${B}/` }, url: `${B}/`, frameId: 0 }],
        ["tab.url only", { tab: { id: 7, url: `${B}/` } }],
        ["an opaque origin", { tab: { id: 7, url: `${B}/` }, url: `${B}/`, origin: "null", frameId: 0 }],
    ];
    for (const [label, sender] of shapes) {
        await r.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv(runIdOf("nsr2")) }, sender);
        await flush();
        assert.equal(r.rows().get(runIdOf("nsr2"))?.status, "running", `${label}: the next origin's page ended the run the previous origin started`);
    }
    // The run's own origin back on the tab, also carrying only tab.url, is admitted: the check reads the origin, not
    // the field set the browser happened to fill.
    r.navigate(7, A);
    await flush();
    await r.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv(runIdOf("nsr2")) }, { tab: { id: 7, url: `${A}/` } });
    await flush();
    assert.equal(r.rows().get(runIdOf("nsr2"))?.status, "done", "the run's own origin was refused on a second visit to the site");
    await r.finish();
});

// --- another origin's start or event never removes, refiles or renames a row --------------------------------

test("another origin's START_RUN under the same raw id removes, refiles and renames nothing of the page session it names", T, async () => {
    const w = world();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsb1"), { task: "B-TASK" }) }, pageB(8));
    await flush();
    const keyB = pageKey(B, runIdOf("nsb1"));
    const before = w.rows().get(keyB);
    assert.ok(before && before.task === "B-TASK", `setup: origin B's own session did not open: ${JSON.stringify(before)}`);
    const r = await w.bg.send(startReq(runIdOf("nsb1")), pageA(7));
    await flush();
    assert.ok(!r?.error, `origin A's own start under the raw id was refused: ${JSON.stringify(r?.error)}`);
    const after = w.rows().get(keyB);
    assert.equal(after?.task, "B-TASK", "origin A's start refiled origin B's session under A's task");
    assert.equal(after?.status, before.status, "origin A's start changed origin B's session's status");
    assert.equal(after?.origin, B, "origin B's session lost its origin");
    assert.ok(!w.removed().includes(keyB), "origin A's start removed origin B's page session row");
    const raw = w.rows().get(runIdOf("nsb1"));
    assert.equal(raw?.origin, A, "the run under the raw id is not filed as origin A's");
    assert.equal(raw?.task, "A-TASK", `origin B's event was refiled into origin A's run: ${JSON.stringify(raw?.task)}`);
});

test("a page cannot name another origin's key as a run id, and the row it names stays as it was", T, async () => {
    const w = world();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsk1")) }, pageA(7));
    await flush();
    const key = pageKey(A, runIdOf("nsk1"));
    const before = w.rows().get(key);
    assert.ok(before, "setup: origin A's own page session did not open");
    for (const [type, payload, expected] of [
        ["START_RUN", startReq(key).payload, RUN_ID_SHAPE_REFUSED],
        ["RESUME_RUN", { runId: key, task: "again" }, WORKER_RUN_REFUSED],
    ]) {
        const got = await w.bg.send({ type, payload }, pageB(8));
        assert.equal(got?.error, expected, `${type} under another origin's key was answered with ${JSON.stringify(got)}`);
    }
    await flush();
    assert.deepEqual(JSON.parse(JSON.stringify(w.rows().get(key))), JSON.parse(JSON.stringify(before)), "the row a page named by its key was changed");
});

test("a row from before the namespace, which has no origin on record, is no origin's: every origin's event changes nothing", T, async () => {
    const w = world({ indexedDB: await oldStore("nso1") });
    await flush();
    const before = w.rows().get("nso1");
    assert.ok(before, "setup: the old row was not listed");
    assert.equal(before.origin, undefined, "setup: an old row carries no origin");
    for (const [type, origin] of [["ML_SESSION_EVENT", B], ["ML_DEBUG_EVENT", A]]) {
        await w.bg.send({ type, event: pageResultEv("nso1", { summary: "NEW-WRITER" }) }, pageOf(7, origin));
        await flush();
        assert.deepEqual(JSON.parse(JSON.stringify(w.rows().get("nso1"))), JSON.parse(JSON.stringify(before)), `${type} from ${origin} changed a row no origin owns`);
    }
    // The index binds a restored row to the background, so `pageMayWrite` drops these events under "owns" rather than
    // filing them under the sender's key. Either way the row is nobody's page's: the assertion above is the property,
    // and it does not pin which of the two the worker does with an event it cannot place.
});

// --- no hosted run exists without an origin on record -------------------------------------------------------

test("a sender that names no site cannot start a run, so no hosted run lacks an origin on record", T, async () => {
    const w = world();
    for (const [type, payload] of [["START_RUN", startReq(runIdOf("nsv1")).payload], ["RESUME_RUN", { runId: runIdOf("nsv1"), task: "again" }]]) {
        for (const [label, sender] of [["a tab naming no URL", { tab: { id: 7 } }], ["the extension", EXT]]) {
            const got = await w.bg.send({ type, payload }, sender);
            assert.ok(got?.error, `${type} from ${label} was not refused: ${JSON.stringify(got)}`);
        }
    }
    assert.equal(w.rows().get(runIdOf("nsv1")), undefined, "a row was opened under the id a refused start named");
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv(runIdOf("nsv1")) }, pageA(7));
    await flush();
    assert.equal(w.rows().get(runIdOf("nsv1")), undefined, "an event opened a row under the id no start could register");
    assert.ok(w.rows().get(pageKey(A, runIdOf("nsv1"))), "the event was not filed under the sender's own key");
});

// --- no answer says whether an id is elsewhere ----------------------------------------------------------------

test("a hash another origin keeps under its key reads to a page exactly as an unknown id", T, async () => {
    const w = world();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsq1")) }, pageA(7));
    await flush();
    assert.ok(w.rows().get(pageKey(A, runIdOf("nsq1"))), "setup: origin A's own page session did not open");
    const held = await w.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("nsq1"), task: "again" } }, pageB(8));
    const unknown = await w.bg.send({ type: "RESUME_RUN", payload: { runId: runIdOf("nsq9"), task: "again" } }, pageB(8));
    assert.equal(JSON.stringify(held), JSON.stringify(unknown), `the id another origin holds and an unknown one read differently: ${JSON.stringify({ held, unknown })}`);
    assert.ok(held?.error, `a page resumed another origin's page session: ${JSON.stringify(held)}`);
});

// --- a race around START_RUN lands nothing in the other origin's run ----------------------------------------

test("a page's event sent ahead of another origin's START_RUN stays in the page's own namespace", T, async () => {
    const w = world();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsx1"), { task: "B-TASK" }) }, pageB(8));
    await w.bg.send(startReq(runIdOf("nsx1")), pageA(7));
    await flush();
    const keyB = pageKey(B, runIdOf("nsx1"));
    assert.equal(w.rows().get(keyB)?.task, "B-TASK", "origin B's own event did not open its session under its key");
    assert.ok(!w.removed().includes(keyB), "origin A's start removed origin B's row");
    const raw = w.rows().get(runIdOf("nsx1"));
    assert.equal(raw?.origin, A, "the run's row is not filed as origin A's");
    assert.equal(raw?.task, "A-TASK", `origin B's event was refiled into origin A's run: ${JSON.stringify(raw?.task)}`);
});

test("a page's event naming a live run another origin started, on another tab, leaves the run's row as it was", T, async () => {
    const r = await heldPageRun({ runId: runIdOf("nsx2") });
    const before = JSON.parse(JSON.stringify(r.rows().get(runIdOf("nsx2"))));
    await r.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsx2"), { task: "B-TASK" }) }, pageB(8));
    await flush();
    const after = r.rows().get(runIdOf("nsx2"));
    assert.equal(after?.status, "running", "another tab's event ended the run the page started");
    assert.equal(after?.task, "A-TASK", "another tab's event rewrote the run's task");
    assert.equal(JSON.stringify(after), JSON.stringify(before), `another tab's event changed the run's row: ${JSON.stringify({ before, after })}`);
    await r.finish();
});

// --- a payload names nothing the browser did not ------------------------------------------------------------

test("a payload's origin and rawHash fields change neither the key a page files under nor the run it starts", T, async () => {
    const w = world();
    const sent = { origin: B, originUrl: `${B}/`, rawHash: "PWNED", sender: pageB(8), task: "A-TASK" };
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(runIdOf("nsy1"), sent) }, pageA(7));
    await flush();
    const keyA = pageKey(A, runIdOf("nsy1"));
    assert.equal(w.rows().get(keyA)?.origin, A, "the event was not filed under the sender's origin's key");
    assert.equal(w.rows().get(pageKey(B, runIdOf("nsy1"))), undefined, "the event was filed under the origin its payload named");
    assert.ok(!JSON.stringify(w.messages).includes("PWNED"), "a payload's rawHash reached the index's egress");
    // The payload's real `origin` field is the prompt origin (PromptOrigin: a surface), not a site: a page can send it,
    // and it must not move where the run or its row is filed either.
    const r = await w.bg.send(startReq(runIdOf("nsy2"), { origin: { surface: "chat", remote: true }, rawHash: "PWNED2" }), pageA(7));
    await flush();
    assert.ok(!r?.error, `origin A's start was refused: ${JSON.stringify(r?.error)}`);
    assert.equal(w.rows().get(runIdOf("nsy2"))?.origin, A, "the run's row is not filed as the sender origin's");
    assert.equal(w.rows().get(pageKey(B, runIdOf("nsy2"))), undefined, "the run was filed under the origin its payload named");
    assert.ok(!JSON.stringify(w.messages).includes("PWNED2"), "a payload's rawHash reached the index's egress");
});

// --- the Run state panel asks only the site the run belongs to ----------------------------------------------

test("the Run state panel's question reaches no tab that has navigated to another site, and names no raw hash to it", T, async () => {
    const w = world();
    const raw = "nsz0001";
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv(raw, { task: "A-TASK" }) }, pageA(7));
    await flush();
    const key = pageKey(A, raw);
    w.bg.tabMessages.length = 0;
    const before = await w.bg.send({ type: "DUMP_RUN_STATE", payload: { run: key } }, EXT);
    const asked = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "RUN_STATE_IN_PAGE");
    assert.equal(asked.length, 1, `positive control: the panel did not ask the page's own tab: ${JSON.stringify(w.bg.tabMessages)}`);
    assert.equal(asked[0][1].payload.runId, raw, "positive control: the page was not asked under its own name for the session");
    assert.ok(!before?.error, `positive control: the panel's read failed before the navigation: ${JSON.stringify(before?.error)}`);
    w.navigate(7, B);
    await flush();
    w.bg.tabMessages.length = 0;
    const after = await w.bg.send({ type: "DUMP_RUN_STATE", payload: { run: key } }, EXT);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type === "RUN_STATE_IN_PAGE").length, 0, `the panel's question was sent to the tab now showing another site: ${JSON.stringify(w.bg.tabMessages)}`);
    assert.match(String(after?.data?.pageError), /no longer shows the site/, `the panel was not told why the page is missing: ${JSON.stringify(after?.data?.pageError)}`);
    // The dump's own entries are the local DevTools surface, which may carry rawHash; what must not cross is a message
    // to a TAB, and after the navigation none is sent at all.
    assert.ok(!JSON.stringify(w.bg.tabMessages).includes(raw), `the page's own name was named to a tab: ${JSON.stringify(w.bg.tabMessages)}`);
});

// --- the page's own name never crosses the index's egress --------------------------------------------------

test("the page's own name for its session never crosses the index's egress", T, async () => {
    const w = world();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nsg0001", { task: "A-TASK" }) }, pageA(7));
    await flush();
    const key = pageKey(A, "nsg0001");
    const shown = w.messages.filter((m) => m.type === "index").flatMap((m) => {
        const u = m.update;
        return u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : [];
    }).filter((s) => s.id.hash === key);
    assert.ok(shown.length, "setup: the page's session was not listed on the port at all");
    for (const row of shown) {
        assert.equal("rawHash" in row, false, `a listed row carried the page's own name for its session: ${JSON.stringify(row.rawHash)}`);
        assert.ok(!JSON.stringify(row).includes("nsg0001"), `the page's own name left in a listed row: ${JSON.stringify(row)}`);
    }
});
