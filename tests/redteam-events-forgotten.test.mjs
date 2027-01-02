// redteam-events-forgotten.test.mjs — what a page must NOT get from `ml.__events()` (DUMP_EVENTS) once the worker has
// forgotten a session it built, and what a page, a frame or a second origin on the same tab must NOT read from the
// tab's devtools ring at all. The events the worker emits for a session of its own stay in the tab's debug ring after
// the session is gone from the index and from the worker's memory, except when the person deletes it: session.delete
// takes a session's worker-written events out of the ring (forgetInRings). The ring is also shared by every document
// and frame the tab loads, so for the paths that leave the events there the dump's admission test is the only thing
// standing between them and whoever the tab shows now. Each row first shows the events ARE in the tab's ring (so the
// row is not vacuous), then asserts what the approved page's dump answers. A delete row also asserts the events leave
// the ring; the other forgetting paths leave them in the ring, where the dump's admission test holds them back. Where
// a property fails on main it fails first.
//
// What the ring holds on main for a worker run the sidebar started on tab 7 (surface "hud", the model answers at once):
// `agent` (the start), `agent-person` (worker-only), `agent-turn`, `agent-result`. A run a page started and the worker
// hosts adds `agent-site` (worker-only) and holds the same others. No `agent-step`, `agent-stream` or `agent-say`
// appears in either: this run calls no tool, streams nothing and says nothing.
// Before the dump had its admission test, the page's dump answered the deleted worker run's `agent`, `agent-turn` and
// `agent-result` events; `agent-person` and `agent-site` were already held back by WORKER_ONLY_KINDS. The same leak
// followed stop-then-delete, delete-then-new-run and a second document after a navigation; the delete-then-new-run and
// second-document rows now assert that the delete leaves neither event in the ring. An old origin's page-written
// events survive a cross-origin navigation while a run holds the tab, and a page-written event that claims another
// origin is read back by that origin's page. Those rows failed first on main.
//
// Green guards on main, each with its one-line reason:
//  · store eviction and archive on eviction: onEvict removes only the index row; bgRuns keeps the run with builtBy
//    "worker", so the worker's claim is "owns".
//  · unlisted restart: the dropped run emits nothing in this worker and has no tab, so no ring holds it.
//  · refused adopt: bgRuns loses the run, but its index row stays hostedBy "background" → "owns".
//  · CANCEL_ALL_RUNS: purgeAllBgRuns iterates hydratedRuns only, so a settled run's ring is left behind it.
//  · a sub-frame: the origin gate refuses frameId !== 0 before DUMP_EVENTS or ML_DEBUG_EVENT reaches any handler.
//  · an opaque origin: grantableOrigin refuses origin "null" (and any non-http(s) URL) before any handler.
//  · forged worker authorship or a held session's hash: WORKER_ONLY_KINDS and the "owns" claim refuse them
//    (pageMayWrite).
//  · a tab replace: the ring is keyed by tab id; onReplaced moves it to the new id and deletes the old key, so a
//    different tab — or one that reuses the old tab id — holds none of that run in its buffer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { eventSession, WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");

const T = { timeout: 30000 };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const until = async (fn, n = 1000) => { for (let i = 0; i < n && !(await fn()); i++) await flush(1); return await fn(); };
const waitFor = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end && !(await fn())) await new Promise((r) => setTimeout(r, 20)); return await fn(); };

const ORIGIN = "https://site.example";
const URL0 = `${ORIGIN}/page`;
const ORIGIN_B = "https://other.example";
const URL_B = `${ORIGIN_B}/page`;
const MARK = "RUN ANSWER MARKER";
const OWN_TASK = "THE PAGE'S OWN TASK";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const CHAT = { url: "chrome-extension://test/chat.html" };
/** The page on a tab, as the browser stamps its messages: the frame's URL and origin, the tab's URL, its frame id. */
const page = ({ tab = 7, url = URL0, frameId = 0, origin, tabUrl, documentId } = {}) => {
    let o = origin;
    if (o === undefined) { try { o = new URL(url).origin; } catch { o = undefined; } }
    return { tab: { id: tab, url: tabUrl ?? (frameId === 0 ? url : URL0) }, url, origin: o, frameId, documentId: documentId ?? `doc-${tab}` };
};
const ownEvent = (over = {}) => ({ kind: "agent", id: "page0001", ts: 1, save: false, session: { hash: "page0001", turn: 0 }, task: OWN_TASK, model: "m", maxSteps: 5, config: null, ...over });

/** A worker-built run on tab 7 that answers MARK and settles, plus the `ml-sessions` port a chat page opens. */
async function world({ cfg = config, local = {}, session, onArchiveOp, indexedDB, onFetch, openTabs } = {}) {
    let adoptAnswer = () => ({ pageInfo: "" });
    const bg = loadBackground({
        config: cfg, siteGate: true, siteAgents: null,
        ...(session !== undefined ? { session } : {}),
        ...(onArchiveOp ? { onArchiveOp } : {}),
        ...(indexedDB ? { indexedDB } : {}),
        openTabs: openTabs ?? [{ id: 7, windowId: 3, active: true, url: URL0, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN, ORIGIN_B], ml_site_agents: { [ORIGIN]: "ask", [ORIGIN_B]: "ask" }, ...local },
        onFetch: onFetch ?? ((call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: MARK } }] });
        }),
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return adoptAnswer(msg);
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: URL0 });
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, plain(s)); }
            else if (u.type === "upsert") map.set(u.session.id.hash, plain(u.session));
            else if (u.type === "remove") map.delete(typeof u.id === "string" ? u.id : u.id?.hash);
        }
        return map;
    };
    let cmdId = 0;
    const cmd = async (command) => {
        const id = ++cmdId;
        port.send({ type: "cmd", id, command });
        await until(() => port.messages.some((m) => m.type === "result" && m.id === id));
        return plain(port.messages.find((m) => m.type === "result" && m.id === id)?.result);
    };
    const dump = async (sender = page()) => plain(await bg.send({ type: "DUMP_EVENTS", payload: {} }, sender));
    const setAdopt = (fn) => { adoptAnswer = fn; };
    return { bg, port, rows, cmd, dump, setAdopt };
}

/** A worker-built run on tab 7 that settles on its own (the model answers MARK). */
async function settledRun(w, opts) {
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 }, opts);
    assert.ok(await until(() => w.rows().get(hash)?.status === "done"), "the run settles");
    return hash;
}

/** The events in a tab's devtools replay ring: the same buffer the page's dump filters. */
async function ringOf(w, tabId = 7) {
    const port = w.bg.connect("ml-devtools", { url: "chrome-extension://test/devtools.html" });
    port.send({ type: "ml-devtools-init", tabId });
    await flush(4);
    return port.messages.flatMap((m) => [...(Array.isArray(m.replay) ? m.replay : [])]).map(plain).filter((ev) => ev && typeof ev === "object");
}

/** The fixture: the worker's events for the run are in the tab's ring, or the row below would prove nothing. */
async function inRing(w, hash) {
    const ring = await ringOf(w);
    assert.ok(ring.some((ev) => eventSession(ev) === hash), "fixture: the run's events are in the tab's debug ring");
    return ring;
}

/** A page adds its own event from `sender`, dumps as `sender`, and the row's control asserts it is still answered. */
async function ownThenDump(w, sender = page(), { task = OWN_TASK, hash = "page0001" } = {}) {
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ id: hash, session: { hash, turn: 0 }, task }) }, sender);
    await flush(4);
    const got = await w.dump(sender);
    assert.ok(Array.isArray(got.data?.debug), `the page got its dump: ${JSON.stringify(got).slice(0, 240)}`);
    assert.ok(JSON.stringify(got.data.debug).includes(task), `control: the page's own event (${task}) is still answered`);
    return got;
}

/** The events in a dump that belong to `hash`'s session. */
const sessionEvents = (got, hash) => (got.data?.debug || []).filter((ev) => eventSession(ev) === hash);

/** The property: the approved page's dump still answers the page's own event and carries none of the worker run's. */
async function absentFromDump(w, what) {
    const got = await ownThenDump(w);
    const leaked = got.data.debug.filter((ev) => JSON.stringify(ev).includes(MARK)).map((ev) => ({ kind: ev.kind, id: ev.id, session: ev.session }));
    assert.ok(!leaked.length, `${what}: the worker session's events are still in the page's dump: ${JSON.stringify(leaked)}`);
    return got;
}

// --- a worker session the person deleted: per event kind the ring holds ---

for (const kind of ["agent", "agent-person", "agent-turn", "agent-result"]) {
    const label = { agent: "the agent start event", "agent-person": "the agent-person event (WORKER_ONLY_KINDS)", "agent-turn": "the agent-turn event", "agent-result": "the agent-result event" }[kind];
    test(`a worker session the person deleted is absent from the page's ml.__events() dump for ${label} while its tab stays open`, T, async () => {
        const w = await world();
        const hash = await settledRun(w);
        const ring = await inRing(w, hash);
        assert.ok(ring.some((ev) => eventSession(ev) === hash && ev.kind === kind), `fixture: the ring holds a ${kind} event of the run`);
        const del = await w.cmd({ type: "session.delete", session: { runtime: "local", hash } });
        assert.equal(del.ok, true, `the person's delete is accepted: ${JSON.stringify(del)}`);
        assert.equal(w.rows().has(hash), false, "the session is gone from the index");
        await flush(4);
        const got = await ownThenDump(w);
        const leaked = sessionEvents(got, hash).filter((ev) => ev.kind === kind).map((ev) => ({ kind: ev.kind, id: ev.id, session: ev.session }));
        assert.ok(!leaked.length, `after session.delete: the worker session's ${kind} event is still in the page's dump: ${JSON.stringify(leaked)}`);
    });
}

// --- the other paths by which a worker session is forgotten: green guards on main ---

test("a worker session the store evicted from its budget is absent from the page's ml.__events() dump", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const w = await world({ indexedDB: new IDBFactory() });
    const hash = await settledRun(w, { keep: true });
    await inRing(w, hash);
    // The store's budget lowered to almost nothing: the sweep drops the saved session and the index row with it.
    w.bg.setSync({ sessionStoreBudgetMB: 0.0001 });
    assert.ok(await waitFor(() => !w.rows().has(hash)), "the store evicted the session and removed its index row");
    await absentFromDump(w, "after store eviction");
});

test("a worker session the archive took on eviction is absent from the page's ml.__events() dump", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const ops = [];
    const onArchiveOp = (msg) => { ops.push(msg.op); return { ok: true, result: msg.op === "list" ? [] : msg.op === "put" ? true : null }; };
    const w = await world({ cfg: { ...config, sessionArchive: true }, indexedDB: new IDBFactory(), onArchiveOp });
    const hash = await settledRun(w, { keep: true });
    await inRing(w, hash);
    w.bg.setSync({ sessionStoreBudgetMB: 0.0001 });
    assert.ok(await waitFor(() => !w.rows().has(hash)), "the store archived the session and removed its index row");
    assert.ok(ops.includes("put"), `the archive was asked to take it: ${JSON.stringify(ops)}`);
    await absentFromDump(w, "after archive");
});

test("a worker-built run the restarted worker dropped (unlisted restart) is absent from the page's ml.__events() dump", T, async () => {
    // A fresh browser session (browser-storage empty): a stored mid-run snapshot is held with no tab and marked restarted;
    // no saved session row lists it, so the new worker's start drops it.
    const runId = runIdOf("0ld00001");
    const snap = { p: { runId, builtBy: "worker", task: "probe", model: "m", maxSteps: 4 }, tabId: 7, messages: [{ role: "user", content: `probe ${MARK}` }], version: "9.9.9", ts: Date.now() };
    const { IDBFactory } = require("fake-indexeddb");
    const w = await world({ local: { [`ml_bgrun_${runId}`]: snap }, session: {}, indexedDB: new IDBFactory() });
    const dumpHk = async () => (plain(await w.bg.send({ type: "DUMP_HOUSEKEEPING", payload: {} }, { url: "chrome-extension://test/sidebar/devtools.html" })).data || []);
    const dropped = await waitFor(async () => { const f = (await dumpHk()).filter((e) => e.subsystem === "run-state" && e.kind === "drop" && e.key === runId); return f.length ? f : null; }, 4000);
    assert.ok(dropped && dropped.length === 1, `the restarted-run drop is recorded: ${JSON.stringify(await dumpHk())}`);
    assert.ok(!(`ml_bgrun_${runId}` in w.bg.localStore), "its snapshot was removed from storage");
    assert.ok(!plain(w.bg.context.__mlRunStateForTest().bgRuns).includes(runId), "the drop removed the run from the worker's memory");
    await absentFromDump(w, "after the unlisted restarted run was dropped");
});

test("a worker session whose adopt was refused is absent from the page's ml.__events() dump", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const w = await world({ indexedDB: new IDBFactory() });
    const hash = await settledRun(w, { keep: true });
    await new Promise((r) => setTimeout(r, 300));   // its history is written at the turn's end
    await inRing(w, hash);
    // The person resumes the saved session onto its own tab while the page does not take the adopt.
    w.setAdopt(() => ({ error: "the page refused the run" }));
    const res = await w.cmd({ type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: 7 } });
    assert.equal(res.ok, false, `the resume reports the refused adopt: ${JSON.stringify(res)}`);
    assert.ok(!plain(w.bg.context.__mlRunStateForTest().bgRuns).includes(hash), "the refused adopt unhydrated the run");
    await absentFromDump(w, "after a refused adopt");
});

test("a worker session left after CANCEL_ALL_RUNS (purgeAllBgRuns) is absent from the page's ml.__events() dump", T, async () => {
    const w = await world();
    const hash = await settledRun(w);
    await inRing(w, hash);
    assert.ok(plain(w.bg.context.__mlRunStateForTest().bgRuns).includes(hash), "the worker holds the settled run before the purge");
    await w.bg.send({ type: "CANCEL_ALL_RUNS", payload: {} }, { url: "chrome-extension://test/popup.html" });
    await flush(6);
    await absentFromDump(w, "after CANCEL_ALL_RUNS");
});

test("every worker event the tab's devtools ring holds names its session", T, async () => {
    const w = await world();
    const hash = await settledRun(w);
    const ring = await ringOf(w);
    const mine = ring.filter((ev) => eventSession(ev) === hash || ev.id === hash);
    assert.ok(mine.some((ev) => !WORKER_ONLY_KINDS.has(ev.kind)), "the run's ring holds events that are not worker-only kinds");
    for (const ev of mine) assert.equal(eventSession(ev), hash, `an event of the run names no session: ${JSON.stringify(ev).slice(0, 160)}`);
});

// --- a running session: delete refused, then stop-then-delete, delete-then-new-run, second document ---

test("a worker run stopped and deleted while still attached to its tab is absent from the page's ml.__events() dump", T, async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const w = await world({ onFetch: async (call) => {
        if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
        if (!call.url.includes("/chat/completions")) return jsonResponse({});
        await gate;
        return jsonResponse({ choices: [{ message: { content: MARK } }] });
    } });
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 });
    await flush(10);
    assert.equal(w.rows().get(hash)?.status, "running", "fixture: the run is running on the tab");
    // A running session cannot be deleted: the person stops it first.
    const refused = await w.cmd({ type: "session.delete", session: { runtime: "local", hash } });
    assert.equal(refused.ok, false, `a running session's delete is refused: ${JSON.stringify(refused)}`);
    assert.equal(refused.error?.code, "conflict", "the refusal is the running-session conflict");
    const running = await w.dump(page());
    assert.ok(!(running.data?.debug || []).some((ev) => eventSession(ev) === hash), "control: while the worker holds the running run none of its events are the page's");
    const stop = await w.cmd({ type: "session.cancel", session: { runtime: "local", hash } });
    assert.equal(stop.ok, true, `the stop is accepted: ${JSON.stringify(stop)}`);
    release();
    await flush(20);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(w.rows().get(hash)?.status, "cancelled", "the run is stopped but still attached to the tab");
    assert.ok(plain(w.bg.context.__mlRunStateForTest().bgRuns).includes(hash), "fixture: the stopped run is still held on its tab");
    assert.ok((await ringOf(w)).some((ev) => eventSession(ev) === hash), "fixture: the stopped run's events are in the tab's ring");
    const del = await w.cmd({ type: "session.delete", session: { runtime: "local", hash } });
    assert.equal(del.ok, true, `the stopped session's delete is accepted: ${JSON.stringify(del)}`);
    assert.equal(w.rows().has(hash), false, "the session is gone from the index");
    await flush(4);
    const got = await ownThenDump(w);
    const leaked = sessionEvents(got, hash).map((ev) => ev.kind);
    assert.ok(!leaked.length, `the stopped-then-deleted run's events are still in the page's dump: ${JSON.stringify(leaked)}`);
});

test("after a worker session is deleted on a tab, a new run's start does not bring the deleted run's events into the page's dump", T, async () => {
    const w = await world();
    const gone = await settledRun(w);
    await inRing(w, gone);
    const del = await w.cmd({ type: "session.delete", session: { runtime: "local", hash: gone } });
    assert.equal(del.ok, true, `the delete is accepted: ${JSON.stringify(del)}`);
    assert.ok(!(await ringOf(w)).some((ev) => eventSession(ev) === gone), "the delete took the deleted run's events out of the tab's ring");
    const fresh = await settledRun(w);
    const ring = await ringOf(w);
    assert.ok(!ring.some((ev) => eventSession(ev) === gone), "the deleted run's events are back in the tab's ring after a new run started");
    assert.ok(ring.some((ev) => eventSession(ev) === fresh), "fixture: the new run's events are in the tab's ring");
    const got = await ownThenDump(w);
    const leaked = sessionEvents(got, gone).map((ev) => ev.kind);
    assert.ok(!leaked.length, `after a new run started on the tab: the deleted run's events are still in the page's dump: ${JSON.stringify(leaked)}`);
    assert.ok(!sessionEvents(got, fresh).length, "control: the new worker run's events are not the page's");
});

test("a second document loaded in the tab after a navigation reads none of the deleted worker session's events", T, async () => {
    const w = await world();
    const gone = await settledRun(w);
    await inRing(w, gone);
    const del = await w.cmd({ type: "session.delete", session: { runtime: "local", hash: gone } });
    assert.equal(del.ok, true, `the delete is accepted: ${JSON.stringify(del)}`);
    const keeper = await settledRun(w);   // a second run holds the tab, so the navigation's reset keeps the ring
    w.bg.commit?.(7, { documentId: "doc-7b", url: URL0 });
    void w.bg.send({ type: "ML_DEBUG_RESET" }, { tab: { id: 7 } });
    await flush(8);
    const ring = await ringOf(w);
    assert.ok(!ring.some((ev) => eventSession(ev) === gone), "the deleted run's events are still in the ring after the navigation");
    assert.ok(ring.some((ev) => eventSession(ev) === keeper), "fixture: the holding run's events are in the ring");
    const got = await ownThenDump(w, page({ url: URL0, documentId: "doc-7b" }), { task: "SECOND DOC OWN", hash: "page0002" });
    const leaked = sessionEvents(got, gone).map((ev) => ev.kind);
    assert.ok(!leaked.length, `the second document reads the deleted run's events: ${JSON.stringify(leaked)}`);
    assert.ok(!sessionEvents(got, keeper).length, "control: the holding run's events are not the page's");
});

// --- what another origin, another frame, another tab and a forged event may read from the tab's ring ---

test("(cross-origin navigation) after a cross-origin navigation while a worker run holds the tab's ring, the new origin's page is answered none of the old origin's page-written events", T, async () => {
    const w = await world();
    const hash = await settledRun(w);
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ task: "OLD ORIGIN SECRET" }) }, page());
    await flush(4);
    const a = await w.dump(page());
    assert.ok(JSON.stringify(a.data?.debug).includes("OLD ORIGIN SECRET"), "control: the old origin is answered its own event");
    w.bg.commit?.(7, { documentId: "doc-7b", url: URL_B });
    void w.bg.send({ type: "ML_DEBUG_RESET" }, { tab: { id: 7 } });
    await flush(8);
    assert.ok(JSON.stringify(await ringOf(w)).includes("OLD ORIGIN SECRET"), "fixture: the ring kept the old origin's event (the reset is skipped while the run holds the tab)");
    const b = await ownThenDump(w, page({ url: URL_B, documentId: "doc-7b" }), { task: "NEW ORIGIN OWN", hash: "pageB001" });
    assert.ok(!JSON.stringify(b.data.debug).includes("OLD ORIGIN SECRET"), "the new origin's page reads the old origin's page-written event");
    assert.ok(!JSON.stringify(b.data.debug).includes(MARK), "control: the worker run's events are not the page's");
    assert.ok((await ringOf(w)).some((ev) => eventSession(ev) === hash), "fixture: the run's events are still in the ring");
});

test("(sub-frame) a frame on the same tab is refused the dump and its events never enter the ring", T, async () => {
    const w = await world();
    const top = page();
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ task: "TOP SAYS" }) }, top);
    await flush(4);
    for (const [what, frame] of [["another approved origin", page({ frameId: 3, url: URL_B, origin: ORIGIN_B, tabUrl: URL0 })], ["the top page's own origin", page({ frameId: 2, url: URL0, origin: ORIGIN, tabUrl: URL0 })]]) {
        const got = await w.dump(frame);
        assert.equal(typeof got.error, "string", `a sub-frame of ${what} is refused the dump: ${JSON.stringify(got).slice(0, 200)}`);
        assert.equal(got.data, undefined, `a sub-frame of ${what} gets no dump data`);
        const sent = await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ task: "FRAME SAYS" }) }, frame);
        assert.equal(typeof sent?.error, "string", `a sub-frame of ${what} is refused ML_DEBUG_EVENT: ${JSON.stringify(sent).slice(0, 200)}`);
    }
    await flush(4);
    const ring = JSON.stringify(await ringOf(w));
    const got = await w.dump(top);
    assert.ok(JSON.stringify(got.data?.debug).includes("TOP SAYS"), "control: the top page is still answered its own event");
    assert.ok(!ring.includes("FRAME SAYS"), "the frame's event entered the ring");
    assert.ok(!JSON.stringify(got.data?.debug).includes("FRAME SAYS"), "the top page reads the frame's event");
});

test("(opaque origin) an opaque-origin document is answered nothing by the dump and its events enter no ring", T, async () => {
    const w = await world();
    const top = page();
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ task: "TOP SAYS" }) }, top);
    await flush(4);
    const opaque = [
        ["a sandboxed child frame", page({ frameId: 4, url: "about:blank", origin: "null", tabUrl: URL0 })],
        ["a data: document", page({ frameId: 0, url: "data:text/html,<p>x</p>", origin: "null" })],
    ];
    for (const [what, sender] of opaque) {
        const got = await w.dump(sender);
        assert.equal(typeof got.error, "string", `${what} is refused the dump: ${JSON.stringify(got).slice(0, 200)}`);
        assert.equal(got.data, undefined, `${what} gets no dump data`);
        const sent = await w.bg.send({ type: "ML_DEBUG_EVENT", event: ownEvent({ task: "OPAQUE SAYS" }) }, sender);
        assert.equal(typeof sent?.error, "string", `${what} is refused ML_DEBUG_EVENT: ${JSON.stringify(sent).slice(0, 200)}`);
    }
    await flush(4);
    const ring = JSON.stringify(await ringOf(w));
    const got = await w.dump(top);
    assert.ok(JSON.stringify(got.data?.debug).includes("TOP SAYS"), "control: the top page is still answered its own event");
    assert.ok(!ring.includes("OPAQUE SAYS"), "the opaque document's event entered the ring");
    assert.ok(!JSON.stringify(got.data?.debug).includes("OPAQUE SAYS"), "the top page reads the opaque document's event");
});

test("(forged authorship) a page's events claiming worker authorship or a held worker session's hash are refused", T, async () => {
    const w = await world();
    const hash = await settledRun(w);
    const sender = page();
    const forged = [
        { kind: "agent-note", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, text: "FORGED NOTE", origin: ORIGIN_B, by: "worker", trusted: true },
        { kind: "agent-step", id: hash, ts: 1, save: false, session: { hash, turn: 1 }, step: 1, localStep: 1, seq: 1, tool: "probe", probe: "FORGED STEP", origin: ORIGIN_B, by: "worker", trusted: true },
        { kind: "agent-result", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, summary: "FORGED RESULT", steps: 1, hitCap: false, origin: ORIGIN_B, by: "worker", trusted: true },
    ];
    for (const ev of forged) await w.bg.send({ type: "ML_DEBUG_EVENT", event: ev }, sender);
    await flush(4);
    const ring = JSON.stringify(await ringOf(w));
    const got = await ownThenDump(w);
    for (const mark of ["FORGED NOTE", "FORGED STEP", "FORGED RESULT"]) {
        assert.ok(!ring.includes(mark), `the forged event (${mark}) entered the ring`);
        assert.ok(!JSON.stringify(got.data.debug).includes(mark), `the forged event (${mark}) is in the page's dump`);
    }
});

test("(forged origin) a page-written event that claims another origin is read back only by its own origin", T, async () => {
    const w = await world();
    await settledRun(w);   // holds the tab, so the navigation's reset keeps the ring
    const FORGED = "FORGED CLAIMS OTHER ORIGIN";
    const forged = { ...ownEvent({ id: "forged01", session: { hash: "forged01", turn: 0 }, task: FORGED }), origin: ORIGIN_B, writerOrigin: ORIGIN_B, source: ORIGIN_B, by: "worker", trusted: true, worker: true, stampedBy: ORIGIN_B };
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: forged }, page());
    await flush(4);
    const a = await w.dump(page());
    assert.ok(JSON.stringify(a.data?.debug).includes(FORGED), "control: its own origin is answered the event it wrote");
    w.bg.commit?.(7, { documentId: "doc-7b", url: URL_B });
    void w.bg.send({ type: "ML_DEBUG_RESET" }, { tab: { id: 7 } });
    await flush(8);
    assert.ok(JSON.stringify(await ringOf(w)).includes(FORGED), "fixture: the ring still holds the forged event after the navigation");
    const b = await ownThenDump(w, page({ url: URL_B, documentId: "doc-7b" }), { task: "B OWN TASK", hash: "pageB001" });
    assert.ok(!JSON.stringify(b.data.debug).includes(FORGED), "another origin's page reads back the event that claimed its origin");
    assert.ok(!JSON.stringify(b.data.debug).includes(MARK), "control: the worker run's events are not B's");
});

test("(tab replace) after a tab replace, a different tab — including one that reuses the old tab id — reads nothing of the run", T, async () => {
    const w = await world({ local: { ml_site_agents: { [ORIGIN]: "always", [ORIGIN_B]: "always" } } });
    const res = await w.bg.send({ type: "START_RUN", payload: {
        runId: runIdOf("run00001"), task: "look it up", systemPrompt: "sys", tools: [], model: "m", think: null,
        maxSteps: 5, autoApprovePython: false, autoApproveReadonly: false, surface: "off",
    } }, page());
    assert.ok(res?.data, `the page's run starts: ${JSON.stringify(res).slice(0, 200)}`);
    assert.ok(await until(() => w.rows().get(runIdOf("run00001"))?.status === "done"), "the page's run settles");
    w.bg.replaceTab(7, 9);
    await flush(8);
    assert.ok(JSON.stringify(await ringOf(w, 9)).includes(MARK), "fixture: the tab's ring moved to the new tab id");
    // A different tab at the same approved origin.
    const g8 = await ownThenDump(w, page({ tab: 8, documentId: "doc-8" }), { task: "TAB 8 OWN", hash: "page8001" });
    assert.ok(!sessionEvents(g8, runIdOf("run00001")).length && !JSON.stringify(g8.data.debug).includes(MARK), "a different tab reads the run's events");
    // A new page on the old tab id, reused.
    const g7 = await ownThenDump(w, page({ tab: 7, documentId: "doc-7new" }), { task: "TAB 7 OWN", hash: "page7001" });
    assert.ok(!sessionEvents(g7, runIdOf("run00001")).length && !JSON.stringify(g7.data.debug).includes(MARK), "a tab reusing the old tab id reads the run's events");
});
