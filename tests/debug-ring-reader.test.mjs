// debug-ring-reader.test.mjs — what a page's debug dump (`ml.__events()`) carries of the per-tab debug ring: the
// stamp each entry holds (`pageWriter`, `BY_WORKER`), the pure rule that judges it (`pageMayRead`), and the dump
// answered through the background world (src/sw/sw-debug.ts, `pageDebugDump` in src/background.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { jsonResponse, loadBackground } from "./helpers.js";
import { debugBuffer, forgetInRings, pageWriter, pageMayRead, relayDebugEvent, ringEvents, BY_WORKER } from "../src/sw/sw-debug.ts";

const T = { timeout: 15000 };
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };

const A = "https://builder.example/", OA = "https://builder.example";
const B = "https://other.example/", OB = "https://other.example";

// --- the rule: pageMayRead, over entries and readers ---

const reader = { tabId: 7, origin: OA };
const noWorker = () => { throw new Error("a page-written or unstamped entry never consults the worker's facts"); };
const facts = (over = {}) => () => ({ hash: "h1", builder: { tabId: 7, origin: OA }, workerRun: false, ...over });
const wk = { event: { kind: "agent-step" }, by: BY_WORKER };

test("an entry with no stamp, a non-object entry, and a stamp of neither shape are never readable", () => {
    for (const e of [{ event: {} }, { event: {}, by: null }, { event: {}, by: "page" }, { event: {}, by: {} }, { event: {}, by: { worker: false } }, { event: {}, by: { page: 5 } }, null, undefined, 5, "x", []]) {
        assert.equal(pageMayRead(e, reader, e && typeof e === "object" && (e.by && typeof e.by === "object") ? facts() : noWorker), false, JSON.stringify(e));
    }
});

test("a page stamp is readable only by the same origin", () => {
    const e = { event: {}, by: pageWriter(OA) };
    assert.equal(pageMayRead(e, { tabId: 7, origin: OA }, noWorker), true);
    assert.equal(pageMayRead(e, { tabId: 7, origin: OB }, noWorker), false);
    assert.equal(pageMayRead(e, { tabId: 7, origin: OA + "/" }, noWorker), false);
});

test("a reader origin that is absent, empty or opaque reads nothing, even against a stamp built from the same value", () => {
    for (const o of [undefined, null, "", "null", 5]) {
        assert.equal(pageMayRead({ event: {}, by: pageWriter(o) }, { tabId: 7, origin: o }, noWorker), false, String(o));
        assert.equal(pageMayRead({ event: {}, by: { page: String(o) } }, { tabId: 7, origin: o }, noWorker), false, `raw ${String(o)}`);
        assert.equal(pageMayRead(wk, { tabId: 7, origin: o }, facts()), false, `worker entry, ${String(o)}`);
    }
});

test("an origin-less or opaque page stamp matches no reader", () => {
    for (const w of [pageWriter("null"), pageWriter(undefined), pageWriter("")]) {
        for (const o of [OA, "null", "", undefined]) assert.equal(pageMayRead({ event: {}, by: w }, { tabId: 7, origin: o }, noWorker), false, `${JSON.stringify(w)} / ${String(o)}`);
    }
});

test("a worker entry is readable when the builder exists, its tab and origin match, it is not a worker run and it names a session", () => {
    assert.equal(pageMayRead(wk, reader, facts()), true);
});

test("a worker entry is not readable without a builder", () => assert.equal(pageMayRead(wk, reader, facts({ builder: undefined })), false));
test("a worker entry is not readable by another tab than the builder's", () => assert.equal(pageMayRead(wk, { tabId: 8, origin: OA }, facts()), false));
test("a worker entry is not readable by another origin than the builder's", () => {
    assert.equal(pageMayRead(wk, { tabId: 7, origin: OB }, facts()), false);
    assert.equal(pageMayRead(wk, reader, facts({ builder: { tabId: 7, origin: OB } })), false);
});
test("a worker entry is not readable once its session is a worker run", () => assert.equal(pageMayRead(wk, reader, facts({ workerRun: true })), false));
test("a worker entry that names no session is not readable", () => assert.equal(pageMayRead(wk, reader, facts({ hash: undefined })), false));

// --- the dump, through the background world ---

const sender = (tabId, url) => ({ tab: { id: tabId, url, windowId: 1 }, url, origin: new URL(url).origin, frameId: 0 });
const SA = sender(7, A);
const dumpOf = async (bg, s = SA) => JSON.parse(JSON.stringify((await bg.send({ type: "DUMP_EVENTS" }, s)).data?.debug ?? []));   // a sender the gate refuses reads nothing   // a plain copy: the worker's realm's arrays
const has = (events, needle) => JSON.stringify(events).includes(needle);
const ev = (kind, hash, extra = {}) => ({ kind, id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 }, ...extra });
/** A page writes `event` into the ring, through the shell's forward. */
const pageWrites = async (bg, event, s = SA) => { void bg.send({ type: "ML_DEBUG_EVENT", event }, s); await flush(3); };

/** A world with tabs 7 (A) and 9 (B), both approved, the page answering the toolset push and the finish. */
function world(extra = {}) {
    const sessionFails = {};
    const tabs = [{ id: 7, url: A, title: "Builder" }, { id: 9, url: B, title: "Other" }];
    const bg = loadBackground({
        config, siteGate: true, sessionFails,
        local: { ml_site_always: [OA, OB] },
        openTabs: tabs,
        onFetch: (call) => call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "ok" } }] }) : jsonResponse({}),
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" && msg.payload.finish ? { result: "" } : undefined),
        ...extra,
    });
    return { bg, sessionFails, tabs };
}
const REBUILD = { toolNames: [], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
/** The page's own START_RUN on tab 7: a run the page built and the worker hosts. */
async function pageBuild(bg, runId, s = SA) {
    const r = await bg.send({ type: "START_RUN", payload: {
        runId, task: "first", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2,
        autoApprovePython: false, autoApproveReadonly: false, surface: "off", rebuild: REBUILD,
    } }, s);
    await flush();
    return r;
}
/** Delete a settled session the way the chat page does, asserting the delete was accepted (a running one is refused). */
async function deleteSession(bg, hash) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.delete", session: { runtime: "local", hash } } });
    await flush(30);
    const res = port.messages.find((m) => m.type === "result" && m.id === 1)?.result;
    assert.equal(res?.ok, true, `the delete of ${hash} is accepted: ${JSON.stringify(res)}`);
}
/** The kinds of the events of one session in a dump. */
const kindsOf = (events, hash) => events.filter((e) => e?.session?.hash === hash || e?.id === hash).map((e) => e.kind);

// --- a page-hosted run: its own events ---

test("a page-hosted run's own events are in its page's dump, and stay there after the person deletes the session", T, async () => {
    const { bg } = world();
    await pageWrites(bg, ev("agent", "ovl00001", { task: "the page's own", model: "m", maxSteps: 5, config: null }));
    await pageWrites(bg, ev("agent-result", "ovl00001", { summary: "PAGE OWN ANSWER", steps: 1, hitCap: false }));
    assert.ok(has(await dumpOf(bg), "PAGE OWN ANSWER"), "positive control: the page's events are in its dump");
    await deleteSession(bg, (await import("./helpers.js")).pageKey(OA, "ovl00001"));
    assert.ok(has(await dumpOf(bg), "PAGE OWN ANSWER"), "deleting the session does not change what the page wrote");
    assert.ok(!has(await dumpOf(bg, sender(9, B)), "PAGE OWN ANSWER"), "another origin's page reads none of it");
});

// --- a run a page built that the worker hosts ---

test("a run a page built that the worker hosts: its worker-written steps are in the builder page's dump", T, async () => {
    const { bg } = world();
    await pageBuild(bg, "pagebuilt1");
    const d = await dumpOf(bg);
    assert.ok(kindsOf(d, "pagebuilt1").length > 0, `the builder's dump holds the run's events: ${JSON.stringify(d.map((e) => e.kind))}`);
    assert.ok(kindsOf(d, "pagebuilt1").includes("agent-result"), "including its result");
});

test("the same after a same-origin reload: a new sender on the same tab and origin", T, async () => {
    const { bg } = world();
    await pageBuild(bg, "pagebuilt1");
    const before = kindsOf(await dumpOf(bg), "pagebuilt1");
    void bg.send({ type: "ML_DEBUG_RESET" }, SA);
    await flush(5);
    const reloaded = { ...SA, frameId: 0, documentId: "doc-2" };
    assert.deepEqual(kindsOf(await dumpOf(bg, reloaded), "pagebuilt1"), before, "the reloaded page reads what the first page read");
});

test("a sender on the builder's tab with no origin, or an opaque one, reads none of a hosted run's entries", T, async () => {
    const { bg } = world();
    await pageBuild(bg, "pagebuilt1");
    assert.ok(kindsOf(await dumpOf(bg), "pagebuilt1").length > 0, "positive control");
    assert.deepEqual(kindsOf(await dumpOf(bg, { ...SA, origin: undefined }), "pagebuilt1"), [], "a sender with no origin");
    assert.deepEqual(kindsOf(await dumpOf(bg, { ...SA, origin: "null" }), "pagebuilt1"), [], "an opaque origin");
});

test("after the person deletes a hosted run's session, its worker-written events are not in the dump", T, async () => {
    const { bg } = world();
    await pageBuild(bg, "pagebuilt1");
    assert.ok(kindsOf(await dumpOf(bg), "pagebuilt1").length > 0, "positive control");
    await deleteSession(bg, "pagebuilt1");
    assert.deepEqual(kindsOf(await dumpOf(bg), "pagebuilt1"), []);
});

test("when the page-built record cannot be read, worker-written entries are absent and the page's own are still there", T, async () => {
    const { bg, sessionFails } = world();
    await pageBuild(bg, "pagebuilt1");
    await pageWrites(bg, ev("agent", "ovl00002", { task: "SAME ORIGIN OWN", model: "m", maxSteps: 5, config: null }));
    assert.ok(kindsOf(await dumpOf(bg), "pagebuilt1").length > 0, "positive control");
    sessionFails.get = (keys) => [].concat(keys).includes("ml_pagebuilt");
    const d = await dumpOf(bg);
    assert.deepEqual(kindsOf(d, "pagebuilt1"), [], "no worker-written entry of the hosted run");
    assert.ok(has(d, "SAME ORIGIN OWN"), "the page's own entry of the same origin remains");
});

// --- a tab that Chrome handed a new id ---

test("after chrome.tabs.onReplaced the builder page on the new tab id reads the hosted run's entries as before; a page on another tab reads none", T, async () => {
    const { bg } = world();
    await pageBuild(bg, "pagebuilt1");
    const before = kindsOf(await dumpOf(bg), "pagebuilt1");
    assert.ok(before.length > 0, "positive control");
    bg.replaceTab(7, 17);
    await flush(10);
    assert.deepEqual(kindsOf(await dumpOf(bg, sender(17, A)), "pagebuilt1"), before, "the builder on its new id");
    assert.deepEqual(kindsOf(await dumpOf(bg, sender(9, B)), "pagebuilt1"), [], "a page on a different tab");
    assert.deepEqual(kindsOf(await dumpOf(bg, SA), "pagebuilt1"), [], "the old id names no tab now");
});

test("a dump asked while the page-built record's move is pending never carries the hosted run's entries early, and carries them once it lands", T, async () => {
    const { bg, sessionFails } = world();
    await pageBuild(bg, "pagebuilt1");
    const before = kindsOf(await dumpOf(bg), "pagebuilt1");
    assert.ok(before.length > 0, "positive control");
    let release;
    const gate = new Promise((r) => { release = r; });
    let held = true;
    sessionFails.hold = (keys) => (held && [].concat(keys).includes("ml_pagebuilt") ? gate : undefined);
    bg.replaceTab(7, 17);   // the ring moves at once; the record's move waits on its read
    await flush(5);
    let early;
    const asked = dumpOf(bg, sender(17, A)).then((d) => { early = d; return d; });
    await flush(20);
    assert.ok(early === undefined || kindsOf(early, "pagebuilt1").length === 0, `answered before the record moved with: ${JSON.stringify(early && kindsOf(early, "pagebuilt1"))}`);
    held = false; release();
    const late = await asked;
    const again = await dumpOf(bg, sender(17, A));
    assert.deepEqual(kindsOf(again, "pagebuilt1"), before, "once the record has moved, the same dump carries them");
    assert.deepEqual(kindsOf(late, "pagebuilt1"), before);
});

// --- the DevTools port ---

test("a DevTools port's replay equals the events as they entered, in order, and nothing on the port carries a stamp", T, async () => {
    const { bg } = world();
    const entered = [];
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    await pageWrites(bg, ev("agent", "ovl00003", { task: "first", model: "m", maxSteps: 5, config: null }));
    await pageBuild(bg, "pagebuilt1");
    await pageWrites(bg, ev("agent-result", "ovl00003", { summary: "last", steps: 1, hitCap: false }));
    await flush(5);
    const live = panel.messages.filter((m) => m.__mlDebug).map((m) => m.__mlDebug);
    for (const e of live) entered.push(e);
    assert.ok(live.length >= 3, "positive control: events arrived live");
    const late = bg.connect("ml-devtools");
    late.send({ type: "ml-devtools-init", tabId: 7 });
    await flush(3);
    const replay = late.messages.find((m) => Array.isArray(m.replay)).replay;
    assert.deepEqual(JSON.parse(JSON.stringify(replay)), JSON.parse(JSON.stringify(entered)), "in order, as they entered");
    for (const item of replay) assert.ok(!("by" in item) && !("event" in item && "by" in item), "no stamp, no wrapper");
    for (const m of [...panel.messages, ...late.messages]) assert.ok(!JSON.stringify(m).includes('"by":'), `a message on the port carried a stamp: ${JSON.stringify(m).slice(0, 200)}`);
});

// --- worker-only kinds ---

test("a worker-only kind the worker wrote for a hosted run is not in the builder's dump", T, async () => {
    const { bg } = world();
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    await pageBuild(bg, "pagebuilt1");
    const { WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");
    const onPanel = panel.messages.filter((m) => m.__mlDebug).map((m) => m.__mlDebug).filter((e) => WORKER_ONLY_KINDS.has(e.kind));
    assert.ok(onPanel.length > 0, `positive control: the worker wrote a worker-only kind: ${JSON.stringify(panel.messages.filter((m) => m.__mlDebug).map((m) => m.__mlDebug.kind))}`);
    const d = await dumpOf(bg);
    assert.ok(d.length > 0 && kindsOf(d, "pagebuilt1").length > 0, "the run's other events are there");
    assert.deepEqual(d.filter((e) => WORKER_ONLY_KINDS.has(e.kind)), []);
});

// --- a run handed to the worker during its first turn ---

test("a run handed to the worker during its first turn: its events, the page's earlier ones included, leave the page's dump", T, async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const { bg, tabs } = world({
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "ok" } }] });
        },
    });
    void bg.send({ type: "START_RUN", payload: {
        runId: "pagebuilt2", task: "first", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2,
        autoApprovePython: false, autoApproveReadonly: false, surface: "off", rebuild: REBUILD,
    } }, SA);
    await flush(20);
    await pageWrites(bg, ev("agent", "pagebuilt2", { task: "PAGE EARLIER", model: "m", maxSteps: 2, config: null }));
    assert.ok(has(await dumpOf(bg), "PAGE EARLIER"), "positive control: the page's earlier event is in its dump while the run is the page's");
    tabs[0].url = B;
    const r = await bg.send({ type: "USER_RUN_ACTION", payload: { hash: "pagebuilt2", action: "send", text: "and this" } }, { tab: { id: 7, url: B }, url: B });
    assert.equal(r.data, "steer", "the worker took the run over");
    release();
    await flush(30);
    tabs[0].url = A;
    const d = await dumpOf(bg);
    assert.deepEqual(kindsOf(d, "pagebuilt2"), [], `the session's events: ${JSON.stringify(d.map((e) => e.kind))}`);
    assert.ok(!has(d, "PAGE EARLIER"));
});

// --- a session the worker built ---

test("after the person deletes a session the worker built, none of its events are in the page's dump, and the page's own still are", T, async () => {
    const { bg } = world();
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "survey", surface: "hud" });
    await flush(40);
    await pageWrites(bg, ev("agent", "ovl00004", { task: "PAGE OWN KEPT", model: "m", maxSteps: 5, config: null }));
    assert.deepEqual(kindsOf(await dumpOf(bg), hash), [], "never in the page's dump while it is the worker's run");
    await deleteSession(bg, hash);
    const d = await dumpOf(bg);
    assert.deepEqual(kindsOf(d, hash), [], "nor after it is deleted");
    assert.ok(has(d, "PAGE OWN KEPT"), "the page's own event remains");
});

// --- a deleted session is replayed to no surface of the extension ---

/** What a DevTools panel opened now on tab 7 is replayed. */
async function lateReplay(bg) {
    const late = bg.connect("ml-devtools");
    late.send({ type: "ml-devtools-init", tabId: 7 });
    await flush(5);
    return JSON.parse(JSON.stringify(late.messages.find((m) => Array.isArray(m.replay)).replay));
}

test("a DevTools panel opened after the person deletes a run is replayed none of it, and still every other run on the tab", T, async () => {
    const { bg } = world();
    const { hash: kept } = await bg.context.__mlStartUserRunForTest(7, { task: "the kept one", surface: "hud" });
    await flush(40);
    const { hash: gone } = await bg.context.__mlStartUserRunForTest(7, { task: "the deleted one", surface: "hud" });
    await flush(40);
    const before = await lateReplay(bg);
    assert.ok(kindsOf(before, gone).includes("agent-result"), "positive control: the run is replayed before the delete");
    await deleteSession(bg, gone);
    const after = await lateReplay(bg);
    assert.deepEqual(kindsOf(after, gone), [], "nothing of the deleted run");
    assert.deepEqual(kindsOf(after, kept), kindsOf(before, kept), "the other run is replayed as before");
});

test("a DevTools panel opened after the person deletes a page's own session is replayed none of it; the same hash written by another origin stays", T, async () => {
    const { bg } = world();
    const start = (task) => ev("agent", "ovl00005", { task, model: "m", maxSteps: 5, config: null });
    await pageWrites(bg, start("ONE ORIGIN"));
    await pageWrites(bg, start("OTHER ORIGIN"), sender(7, B));
    await pageWrites(bg, ev("agent-result", "ovl00005", { summary: "done", steps: 1, hitCap: false }));
    assert.ok(has(await lateReplay(bg), "ONE ORIGIN"), "positive control");
    await deleteSession(bg, (await import("./helpers.js")).pageKey(OA, "ovl00005"));
    const after = await lateReplay(bg);
    assert.ok(!has(after, "ONE ORIGIN"), "the deleted session is not replayed");
    assert.ok(has(after, "OTHER ORIGIN"), "another origin's session of the same hash is");
    assert.ok(has(await dumpOf(bg), "ONE ORIGIN"), "and the page still reads what it wrote");
});

test("a page loading after the person deletes the tab's last run is replayed none of it, though an earlier run is still held there", T, async () => {
    const replayed = async (del) => {
        const { bg } = world();
        await bg.context.__mlStartUserRunForTest(7, { task: "the earlier one", surface: "hud" });
        await flush(40);
        const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "the last one", surface: "hud" });
        await flush(40);
        if (del) await deleteSession(bg, hash);
        const since = bg.tabMessages.length;
        void bg.send({ type: "SHELL_LISTENING" }, { ...SA, documentId: "doc-new" });
        await flush(20);
        return kindsOf(bg.tabMessages.slice(since).filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event), hash);
    };
    assert.ok((await replayed(false)).includes("agent-result"), "positive control: a finished run is replayed to the page that loads next");
    assert.deepEqual(await replayed(true), []);
});

test("a full ring that takes an event while the deleted session's key is computed: every entry of that session is still left out", T, async () => {
    const tab = 4242, key = (await import("./helpers.js")).pageKey(OA, "ovl00006");
    const write = (hash, step) => relayDebugEvent(tab, pageWriter(OA), ev("agent-step", hash, { step }));
    try {
        write("ovl00007", 0);
        for (let i = 1; i <= 3; i++) write("ovl00006", i);
        while (debugBuffer.get(tab).length < 500) write("ovl00007", debugBuffer.get(tab).length);
        const forgetting = forgetInRings(key);
        write("ovl00007", 500);   // at the cap: the oldest entry goes, and every later one moves down a place
        assert.equal(debugBuffer.get(tab).length, 500, "positive control: the ring is at its cap");
        await forgetting;
        assert.deepEqual(kindsOf(ringEvents(tab), "ovl00006"), []);
        assert.equal(ringEvents(tab).length, 497, "and only that session's");
    } finally { debugBuffer.delete(tab); }
});
