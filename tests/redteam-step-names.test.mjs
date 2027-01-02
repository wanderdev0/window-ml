// redteam-step-names.test.mjs — the red-team pass for a python_exec step's stored `names` (docs/spec/CELL_FACTS.md, "The
// names a cell set"): what a hostile PAGE, a stopped cell, a privacy cover and a hostile stored record (a hub's, a stored
// session's, an import's) must not get of it.
//
// The worker side runs the BUILT worker in node:vm with the offscreen document played (step-names-host.test.mjs's way);
// the reader side drives the panel's reducer, the one check every reader shares. Every row is the deny side of one
// property; the controls say what must stay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { NAME_CHARS, NAME_RECORD_MAX } from "../src/python/name-record.ts";
import { pageMayWrite, withoutPageCuts } from "../src/event-admission.ts";
import { stepNames, withoutStepNames } from "../src/session/step-names.ts";
import { batchReduce, onDebug } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { serializeSessionJson } from "../src/sidebar/export/export-json.ts";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SITE_ORIGIN = "https://site.example";
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
/** A web page's sender on the site's tab. */
const SITE_PAGE = { tab: { id: SITE.id, url: SITE.url, title: SITE.title }, url: SITE.url, origin: SITE_ORIGIN, frameId: 0 };
/** An extension page, as the browser stamps it. */
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, autoApproveReadonly: true };
const SITE_LOCAL = { ml_site_schema: 2, ml_site_always: [SITE_ORIGIN], ml_site_agents: { [SITE_ORIGIN]: "always" } };
const NS = "11111111-2222-3333-4444-555555555555";
const NAMES = { ns: NS, order: 0, set: ["zebra_total"], gone: [] };
const OUTSIDE = "import os\nzebra_total = 1";

/** Every `agent-step-names` event of a list of events, plain. */
const lates = (list) => plain(list).filter((e) => e?.kind === "agent-step-names");

// --- a page cannot write the event or the field ---

test("a page's agent-step-names event is refused for every claim: no session from it, no index write, no panel relay, no dump", T, async () => {
    // guards: src/event-admission.ts pageMayWrite (WORKER_ONLY_KINDS); src/background.ts route; src/session/session-index.ts ingest
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-step-names", claim), false, `claim ${claim}`);
    assert.equal(pageMayWrite("agent-step-names", "none", true), false);
    const bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], local: SITE_LOCAL,
        onFetch: () => jsonResponse({ choices: [{ message: { content: "done" } }] }),
        onTabMessage: async (_t, m) => (m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : m.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: SITE.id });
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const panelEvents = () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    const forged = { kind: "agent-step-names", id: "pgforged01", ts: 100, save: false, session: { hash: "pgforged01", turn: 0 }, step: 4, names: NAMES };
    // An unknown session: it makes none.
    await bg.send({ type: "ML_SESSION_EVENT", event: forged }, SITE_PAGE);
    await bg.send({ type: "ML_DEBUG_EVENT", event: forged }, SITE_PAGE);
    // A session the page itself started on its tab (claim none); its events are filed under its page key.
    const OWN = "pgown00001", KEY = pageKey(SITE_ORIGIN, OWN);
    const start = { kind: "agent", id: OWN, ts: 101, save: false, session: { hash: OWN, turn: 0 }, task: "the page's own", model: "m", maxSteps: 5 };
    await bg.send({ type: "ML_SESSION_EVENT", event: start }, SITE_PAGE);
    await bg.send({ type: "ML_SESSION_EVENT", event: { ...forged, id: OWN, session: { hash: OWN, turn: 0 } } }, SITE_PAGE);
    await bg.send({ type: "ML_DEBUG_EVENT", event: { ...forged, id: OWN, session: { hash: OWN, turn: 0 } } }, SITE_PAGE);
    await sleep(40);
    port.send({ type: "events", sub: 1, hash: KEY });
    await sleep(30);
    const rows = port.messages.filter((m) => m.type === "index").flatMap(({ update: u }) => (u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : []));
    assert.ok(rows.some((r) => r.id.hash === KEY), `control: the page's own start made its row (${JSON.stringify(rows.map((r) => r.id.hash))})`);
    assert.equal(rows.some((r) => JSON.stringify(r).includes("pgforged01")), false, "the unknown session became a row");
    assert.ok(streamed().some((e) => e?.kind === "agent" && e.id === KEY), `control: the page's own start is admitted (${JSON.stringify(streamed().map((e) => e?.kind))})`);
    assert.deepEqual(lates(streamed()), []);
    assert.deepEqual(lates(panelEvents()), []);
    assert.equal(JSON.stringify(panelEvents()).includes("pgforged01"), false, "the unknown session's forged event was relayed to a panel");
    const dump = (await bg.send({ type: "DUMP_EVENTS" }, SITE_PAGE))?.data?.debug ?? [];
    assert.deepEqual(lates(dump), []);
    assert.equal(JSON.stringify(dump).includes("pgforged01"), false, "the forged event was buffered for the page");
});

test("a page's agent-step loses its names field before the index, the panel and the page's own dump", T, async () => {
    // guards: src/event-admission.ts withoutPageCuts; src/background.ts indexPageEvent; src/session/step-names.ts withoutStepNames
    const bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], local: SITE_LOCAL,
        onFetch: () => jsonResponse({ choices: [{ message: { content: "done" } }] }),
        onTabMessage: async (_t, m) => (m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : m.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: SITE.id });
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const panelEvents = () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    const OWN = "pgown00002", KEY = pageKey(SITE_ORIGIN, OWN);
    const base = { id: OWN, ts: 100, save: false, session: { hash: OWN, turn: 0 } };
    await bg.send({ type: "ML_SESSION_EVENT", event: { ...base, kind: "agent", task: "t", model: "m", maxSteps: 5 } }, SITE_PAGE);
    const step = { ...base, kind: "agent-step", step: 1, seq: 4, tool: "python_exec", arguments: { code: "total = 1" }, result: "KEPT", names: NAMES, ts: 1100 };
    await bg.send({ type: "ML_SESSION_EVENT", event: step }, SITE_PAGE);
    await bg.send({ type: "ML_DEBUG_EVENT", event: step }, SITE_PAGE);
    await sleep(40);
    port.send({ type: "events", sub: 1, hash: KEY });
    await sleep(30);
    const got = streamed().find((e) => e?.kind === "agent-step" && e.result === "KEPT");
    assert.ok(got, `control: the page's own step is admitted (${JSON.stringify(streamed().map((e) => e?.kind))})`);
    assert.equal("names" in got, false, "a page's names reached the index");
    assert.equal(JSON.stringify(panelEvents()).includes(NS), false, "a page's names reached a panel");
    const dump = (await bg.send({ type: "DUMP_EVENTS" }, SITE_PAGE))?.data?.debug ?? [];
    assert.equal(JSON.stringify(dump).includes(NS), false, "a page's names were buffered for the page");
    assert.equal("names" in withoutStepNames(step), false);
    assert.equal(withoutStepNames({ ...step, kind: "agent-step-names" }), null);
});

// --- a detached cell's record, sent by the worker ---

/**
 * A worker-built run whose model makes `calls`, each a python_exec cell, then answers. `cell(msg, n)` plays the nth
 * cell outside the dialect; `detach` keeps it past its lease until `end()`. The sessions port and a DevTools panel are
 * open from before the run; `streamed()` is what the index sent the port, `panelEvents()` what the panel was relayed.
 */
async function run(calls, { cell = () => ({}), detach = false, inside, local, whileHeld, commit = false } = {}) {
    const bodies = [], events = [], tabMsgs = [];
    let bg, n = 0, release, id;
    const held = new Promise((r) => { release = r; });
    bg = loadBackground({
        config: CONFIG, siteGate: true, openTabs: [SITE], ...(local ? { local } : {}),
        pyInside: (msg) => msg.code === "pass" ? { ok: true, value: null, stdout: "" } : inside?.(msg) ?? { ok: false, stdout: "", notInDialect: "import 'os'" },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(c.body));
            const call = calls[bodies.length - 1];
            return jsonResponse({ choices: [{ message: call ? { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify(call) } }] } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            if (detach) {
                void bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("offscreen.html") });
                await held;
            }
            return { ok: true, value: "FULL", stdout: "", names: NAMES, ...cell(msg, n++) };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                tabMsgs.push(msg);
                events.push(plain(msg.event)); id = msg.event.id;
                if (msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            }
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: SITE.id });
    if (commit) bg.commit(SITE.id, { documentId: "doc-3", url: SITE.url });
    await bg.context.__mlStartUserRunForTest(SITE.id, { task: "compute", surface: "hud" });
    for (let i = 0; i < 600 && bodies.length <= calls.length; i++) await sleep(5);
    await sleep(20);
    if (id) port.send({ type: "events", sub: 1, hash: id });
    if (detach) { await whileHeld?.(bg, id, events); release(); await sleep(150); }
    const steps = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending && e.result !== undefined);
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const panelEvents = () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    return { bg, id, events, steps, late: events.filter((e) => e.kind === "agent-step-names"), bodies, port, panel, streamed, panelEvents, end: () => bg.context.__mlCancelAllRunsForTest() };
}

test("control: a detached cell's record is emitted once, lands on its step in the panel's stream, and reaches neither the model nor the page's dump", T, async () => {
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.deepEqual(r.late.map((e) => [e.step, e.names]), [[r.steps[0].seq, NAMES]]);
        assert.equal(lates(r.streamed()).length, 1, "the index sent the event to its subscriber");
        assert.equal(lates(r.panelEvents()).length, 1, "the panel was relayed the event");
        assert.ok(!r.bodies.some((b) => b.includes(NS)), "the model read nothing of it");
        const dump = (await r.bg.send({ type: "DUMP_EVENTS" }, SITE_PAGE))?.data?.debug ?? [];
        assert.equal(JSON.stringify(dump).includes(NS), false, "the page's dump carried the record");
        assert.deepEqual(lates(dump), []);
    } finally { await r.end(); }
});

test("a detached cell's record over the size bound is not sent, in any of the bound's three parts", T, async () => {
    // guards: src/session/step-names.ts stepNames; src/sw/sw-step-names.ts sendStepNames
    const many = Array.from({ length: NAME_RECORD_MAX + 1 }, (_, i) => `n${i}`);
    const wide = Array.from({ length: 40 }, (_, i) => `${"w".repeat(NAME_CHARS - 3)}${100 + i}`);
    const long = "x".repeat(NAME_CHARS + 1);
    const cases = [
        ["too many names", { ...NAMES, set: many, gone: [] }, many.map((n) => `${n} = 1`).join("\n")],
        ["too many characters", { ...NAMES, set: wide, gone: [] }, wide.map((n) => `${n} = 1`).join("\n")],
        ["a name too long", { ...NAMES, set: [long], gone: [] }, `${long} = 1`],
    ];
    for (const [why, names, code] of cases) {
        const r = await run([{ code, expect_ms: 20 }], { detach: true, cell: () => ({ names }) });
        try {
            assert.match(r.steps[0].result, /Detached: python_exec/, `positive control: it detached (${why})`);
            assert.deepEqual(r.late, [], `the record was sent: ${why}`);
            assert.deepEqual(lates(r.streamed()), [], `the record reached the index: ${why}`);
            assert.deepEqual(lates(r.panelEvents()), [], `the record reached a panel: ${why}`);
        } finally { await r.end(); }
    }
});

test("a detached cell's record with another key, a position included, is dropped whole and not sent", T, async () => {
    // guards: src/session/step-names.ts stepNames (KEYS); src/sw/sw-step-names.ts sendStepNames
    const withKey = { ...NAMES, set: ["zebra_total"], gone: [], at: [[0, 4]] };
    const withLine = { ...NAMES, line: 1 };
    for (const [why, names] of [["a position key", withKey], ["a line key", withLine]]) {
        const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, cell: () => ({ names }) });
        try {
            assert.match(r.steps[0].result, /Detached: python_exec/, `positive control: it detached (${why})`);
            assert.deepEqual(r.late, [], `the record was sent: ${why}`);
        } finally { await r.end(); }
    }
});

test("a detached cell's record naming a word absent from its step's stored source is dropped whole and not sent", T, async () => {
    // guards: src/session/step-names.ts stepNames (word check); src/sw/sw-step-names.ts sendStepNames
    // `zebra_total` is in the source; `elsewhere` is not: the whole record goes, the valid name with it.
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, cell: () => ({ names: { ...NAMES, set: ["zebra_total", "elsewhere"], gone: [] } }) });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.deepEqual(r.late, []);
        assert.deepEqual(lates(r.streamed()), []);
    } finally { await r.end(); }
});

test("a stopped detached cell sends no record, and none reaches the index or a panel", T, async () => {
    // guards: src/sw/sw-tasks.ts finish (namesListener only on done or failed)
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, whileHeld: async (bg, id, events) => {
        const task = /\btask (t[0-9a-f]{6})\b/.exec(JSON.stringify(events));
        assert.ok(task, "positive control: the detached cell named its task");
        const res = await bg.send({ type: "TASK_CANCEL", payload: { session: `local:${id}`, run: id, id: task[1] } }, EXT);
        assert.ok(!res?.error, `positive control: the stop was accepted (${JSON.stringify(res)})`);
        await sleep(50);
    } });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.deepEqual(r.late, [], "a stopped cell sent its record");
        assert.deepEqual(lates(r.streamed()), []);
        assert.deepEqual(lates(r.panelEvents()), []);
    } finally { await r.end(); }
});
const SALT = "a".repeat(64);
const URL_HASH = createHash("sha256").update(`${SALT}\n${SITE.url}`).digest("hex");
const coverOf = (over = {}) => ({ all: false, tabs: [], urls: {}, pending: [], ...over });

for (const [what, cover] of [
    ["the run's tab", coverOf({ tabs: [SITE.id] })],
    ["the run's recorded page URL alone, held under another tab", coverOf({ tabs: [77], urls: { 77: URL_HASH } })],
    ["all tabs", coverOf({ all: true })],
]) test(`a detached cell's record under a privacy cover by ${what} is not sent`, T, async () => {
    // guards: src/sw/sw-step-names.ts sendStepNames (runCovered)
    const r = await run([{ code: OUTSIDE, expect_ms: 20 }], { detach: true, commit: true, local: { privacyModeSalt: SALT }, whileHeld: async (bg) => {
        await bg.setLocal({ privacyMode: cover });
        await sleep(20);
    } });
    try {
        assert.match(r.steps[0].result, /Detached: python_exec/, "positive control: it detached");
        assert.deepEqual(r.late, [], `covered by ${what}: the record was sent`);
        assert.deepEqual(lates(r.streamed()), []);
        assert.deepEqual(lates(r.panelEvents()), []);
    } finally { await r.end(); }
});

// --- a stored record read by the panel ---

const H = "names-stored-1";
const HA = "names-stored-A", HB = "names-stored-B";
const RN_NS = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const RN_OK = { ns: RN_NS, order: 2, set: ["df", "total"], gone: ["old"], others: 1 };
const RN_CODE = "df = load()\ntotal = 1\ndel old";
const rstarts = (hash = H) => ({ id: hash, ts: 1000, save: false, session: { hash, turn: 0 }, kind: "agent", model: "m", task: "t", maxSteps: 10 });
const rdone = (over = {}, hash = H) => ({ id: hash, ts: 1100, save: false, session: { hash, turn: 0 }, kind: "agent-step", step: 1, seq: 4, tool: "python_exec", arguments: { code: RN_CODE }, result: "ok", ...over });
const rlate = (over = {}, hash = H) => ({ id: hash, ts: 9000, save: false, session: { hash, turn: 0 }, kind: "agent-step-names", step: 4, names: RN_OK, ...over });
/** Reduce `events` into a fresh panel store, live or in a replayed batch, and return the store's sessions. */
const reduceAll = (events, batch = false) => {
    sessionMap.clear();
    const all = () => { for (const e of events) onDebug(e); };
    if (batch) batchReduce(all); else all();
    return sessionMap;
};
const reduce = (events, batch = false) => reduceAll(events, batch).get(H);

const many = Array.from({ length: NAME_RECORD_MAX + 1 }, (_, i) => `n${i}`);
const wide = Array.from({ length: 40 }, (_, i) => `${"w".repeat(NAME_CHARS - 3)}${100 + i}`);
const long = "x".repeat(NAME_CHARS + 1);
const codeOf = (...names) => names.map((n) => `${n} = 1`).join("\n");

for (const batch of [false, true]) test(`a stored step's own record or a late one over the size bound shows no names${batch ? ", in a replayed history" : ""}`, () => {
    for (const [why, set, code] of [
        ["too many names", many, codeOf(...many)],
        ["too many characters", wide, codeOf(...wide)],
        ["a name too long", [long], codeOf(long)],
    ]) {
        const onStep = reduce([rstarts(), rdone({ arguments: { code }, names: { ns: RN_NS, order: 2, set, gone: [] } })], batch);
        assert.equal(onStep.steps[0].names, undefined, `the step's own record: ${why}`);
        assert.equal(onStep.steps[0].result, "ok");
        const late = reduce([rstarts(), rdone({ arguments: { code } }), rlate({ names: { ns: RN_NS, order: 2, set, gone: [] } })], batch);
        assert.equal(late.steps[0].names, undefined, `the late record: ${why}`);
    }
});

for (const batch of [false, true]) test(`control: a stored record at the size bound is kept, one name past it is dropped whole${batch ? ", in a replayed history" : ""}`, () => {
    const max = many.slice(0, NAME_RECORD_MAX);
    const kept = reduce([rstarts(), rdone({ arguments: { code: codeOf(...max) } }), rlate({ names: { ns: RN_NS, order: 2, set: max, gone: [] } })], batch);
    assert.deepEqual(kept.steps[0].names, { ns: RN_NS, order: 2, set: max, gone: [] }, "the most names a record holds");
    const over = reduce([rstarts(), rdone({ arguments: { code: codeOf(...many) } }), rlate({ names: { ns: RN_NS, order: 2, set: many, gone: [] } })], batch);
    assert.equal(over.steps[0].names, undefined, "one name past the most");
    const w33 = wide.slice(0, 33);
    const charsOk = reduce([rstarts(), rdone({ arguments: { code: codeOf(...w33) } }), rlate({ names: { ns: RN_NS, order: 2, set: w33, gone: [] } })], batch);
    assert.deepEqual(charsOk.steps[0].names?.set, w33, "the most characters a record holds");
    const w34 = wide.slice(0, 34);
    const charsOver = reduce([rstarts(), rdone({ arguments: { code: codeOf(...w34) } }), rlate({ names: { ns: RN_NS, order: 2, set: w34, gone: [] } })], batch);
    assert.equal(charsOver.steps[0].names, undefined, "one name past the most characters");
});

for (const batch of [false, true]) test(`a stored record with another key, a position included, or a name absent from the source, is dropped whole${batch ? ", in a replayed history" : ""}`, () => {
    const bad = {
        "a position": { ...RN_OK, at: [[0, 2]] },
        "a line": { ...RN_OK, line: 3 },
        "a position map": { ...RN_OK, position: { df: 1 } },
        "a name not in the source": { ...RN_OK, set: ["df", "secret"] },
        "a part of a word": { ...RN_OK, set: ["tot"] },
        "an object for a name": { ...RN_OK, set: [{ name: "df" }], gone: [] },
    };
    for (const [why, names] of Object.entries(bad)) {
        const late = reduce([rstarts(), rdone(), rlate({ names })], batch);
        assert.equal(late.steps[0].names, undefined, `the late record: ${why}`);
        const onStep = reduce([rstarts(), rdone({ names })], batch);
        assert.equal(onStep.steps[0].names, undefined, `the step's own record: ${why}`);
    }
    const ok = reduce([rstarts(), rdone(), rlate()], batch);
    assert.deepEqual(ok.steps[0].names, RN_OK, "control: the clean record applies");
});

for (const batch of [false, true]) test(`a stored record naming what the scrub masked in the source is dropped whole${batch ? ", in a replayed history" : ""}`, () => {
    // pin: docs/spec/CELL_FACTS.md, "The names a cell set" (a record naming a masked name takes the record with it)
    const masked = "[REDACTED:API_KEY] = load()\ntotal = 1\ndel old";
    const whole = reduce([rstarts(), rdone({ arguments: { code: masked } }), rlate()], batch);
    assert.equal(whole.steps[0].names, undefined, "a record naming the masked name is dropped whole");
    const clean = reduce([rstarts(), rdone({ arguments: { code: masked } }), rlate({ names: { ns: RN_NS, order: 2, set: ["total"], gone: ["old"] } })], batch);
    assert.deepEqual(clean.steps[0].names, { ns: RN_NS, order: 2, set: ["total"], gone: ["old"] }, "control: the unmasked names apply alone");
});

for (const batch of [false, true]) test(`a second record for the same step changes nothing${batch ? ", in a replayed history" : ""}`, () => {
    const second = { ...RN_OK, ns: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff", order: 9, set: ["df"], gone: [], others: 3 };
    const lateTwice = reduce([rstarts(), rdone(), rlate(), rlate({ names: second, ts: 9100 })], batch);
    assert.deepEqual(lateTwice.steps[0].names, RN_OK, "the first late record stands");
    const secondLate = reduce([rstarts(), rdone({ names: RN_OK }), rlate({ names: second })], batch);
    assert.deepEqual(secondLate.steps[0].names, RN_OK, "the step's own record stands");
    // A second record over the bound leaves the first as it was: the step keeps its names.
    const overSecond = reduce([rstarts(), rdone(), rlate(), rlate({ names: { ns: RN_NS, order: 0, set: many, gone: [] }, ts: 9200 })], batch);
    assert.deepEqual(overSecond.steps[0].names, RN_OK, "a bad second record does not clear the first");
});

for (const batch of [false, true]) test(`a record on a seq that is no finished python_exec step, or of another session's step, changes nothing${batch ? ", in a replayed history" : ""}`, () => {
    const exec = reduce([rstarts(), rdone({ tool: "exec", result: "ran" }), rlate()], batch);
    assert.equal(exec.steps[0].names, undefined, "a step that is no python_exec");
    const pending = reduce([rstarts(), rdone({ pending: true, result: undefined }), rlate()], batch);
    assert.equal(pending.steps[0].names, undefined, "a step still running");
    const elsewhere = reduce([rstarts(), rdone(), rlate({ step: 77 })], batch);
    assert.equal(elsewhere.steps[0].names, undefined, "a seq the run has not");
    // Two sessions: A's python_exec step is seq 4 with `alpha_only`; B's is seq 9 with `beta_b`.
    const CODE_A = "alpha_only = 1\ngamma_a = 2", CODE_B = "alpha_only = 1\nbeta_b = 2";
    const two = [
        rstarts(HA), rdone({ arguments: { code: CODE_A } }, HA),
        rstarts(HB), rdone({ step: 1, seq: 9, arguments: { code: CODE_B } }, HB),
        rlate({ step: 4, names: { ns: RN_NS, order: 1, set: ["alpha_only"], gone: [] } }, HB),   // A's seq, in B, a name B's source holds
        rlate({ step: 9, names: { ns: RN_NS, order: 1, set: ["gamma_a"], gone: [] } }, HB),      // B's seq, a name only A's source holds
    ];
    const both = reduceAll(two, batch);
    assert.equal(both.get(HA).steps[0].names, undefined, "another session's record landed on A");
    assert.equal(both.get(HB).steps[0].names, undefined, "a record for another session's step landed on B");
    const control = reduceAll(two.concat([rlate({ step: 4, names: { ns: RN_NS, order: 1, set: ["alpha_only"], gone: [] } }, HA),
        rlate({ step: 9, names: { ns: RN_NS, order: 1, set: ["beta_b"], gone: [] } }, HB)]), batch);
    assert.deepEqual(control.get(HA).steps[0].names?.set, ["alpha_only"], "control: A's own record applies to A");
    assert.deepEqual(control.get(HB).steps[0].names?.set, ["beta_b"], "control: B's own record applies to B");
});

test("a record a reader drops leaves no names in the session's JSON export; a clean one is carried", () => {
    const dropped = reduce([rstarts(), rdone(), rlate({ names: { ...RN_OK, at: [[0, 2]] } })], true);
    assert.equal("names" in JSON.parse(serializeSessionJson(dropped)).session.steps[0], false);
    const clean = reduce([rstarts(), rdone(), rlate()], true);
    assert.deepEqual(JSON.parse(serializeSessionJson(clean)).session.steps[0].names, RN_OK);
    assert.deepEqual(stepNames(RN_OK, RN_CODE), RN_OK, "the check every reader calls returns a clean copy");
});
