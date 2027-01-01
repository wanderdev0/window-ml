// page-session-origin.test.mjs — a page's origin is the one the browser reports: an `origin` a page writes into a
// session event or a steer is never read, and a run id another origin holds reads the one refusal even after the index
// has dropped its row (docs/dev/state.md, "One refusal").
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, runIdOf } = require("./helpers");
const STEER_RUN = runIdOf("steerorg1"), FLOOD_RUN = runIdOf("floodrun1"), ORD1 = runIdOf("runord01"), ORD3 = runIdOf("runord03"), CLOSED_RUN = runIdOf("closedrun1");

// The debug relays never call sendResponse, so their `bg.send` never settles: never await one.
const T = { timeout: 20000 };
const A = "https://alpha.test", B = "https://beta.test";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const TABS = [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }, { id: 9, url: `${A}/`, title: "A2" }];
const PAGE = { url: "chrome-extension://test/chat.html" };
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(fn, cap = 400) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }
const state = (bg) => bg.context.__mlRunStateForTest();
const live = (bg, runId) => state(bg).controllers.includes(runId);
const indexed = (bg, id) => state(bg).sessions.includes(id);
const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const startEv = (hash, over = {}) => pageEv("agent", hash, { task: "t", model: "m", maxSteps: 3, config: null, ...over });
const startReq = (runId, surface = "off") => ({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface, autoApprovePython: false, autoApproveReadonly: false } });
/** The say events the worker showed a tab (`pageInject` fans each to the page's own UI). */
const says = (bg) => bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && /say$/.test(m.event?.kind ?? "")).map((m) => m.event);

/** The index as an extension page reads it over the `ml-sessions` port, by id. */
function indexRows(bg) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    return () => {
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
}

/** A session's events as an extension page reads them over the `ml-sessions` port (the ring's backfill). */
function eventsOf(bg, hash) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "events", sub: 1, hash });
    return port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
}

/** A worker whose first model call is held, so a run a row starts stays live while the row looks at it. */
function heldWorker(onTabMessage = async () => undefined, openTabs = TABS) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first = true;
    const bodies = [];
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists }, openTabs,
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(call.body ?? ""));
            if (first) { first = false; await held; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage,
    });
    return { bg, bodies, release: () => release() };
}

/** Origin A's page on tab 7 starts run `runId`; its first model call is held, so the run is live when a row acts. */
async function livePageRun(runId) {
    const { bg, bodies, release } = heldWorker();
    const done = bg.send(startReq(runId), pageOf(7, A));
    assert.ok(await until(() => live(bg, runId)), "the page's run is live");
    return { bg, bodies, finish: async () => { release(); await done.catch(() => undefined); } };
}

// --- the origin is the sender's, never the payload's ---

test("a page's session event is filed under the sender's origin, whatever origin the event or the message names", T, async () => {
    const bg = loadBackground({ siteGate: true, config, local: { ...lists }, openTabs: TABS });
    const rows = indexRows(bg);
    // Both relays reach indexPageEvent (background.ts), and both carry a forged origin, on the event and on the message.
    void bg.send({ type: "ML_SESSION_EVENT", origin: B, event: startEv("forged01", { origin: B }) }, pageOf(7, A));
    void bg.send({ type: "ML_DEBUG_EVENT", origin: B, event: pageEv("chat", "forged02", { origin: B, request: { model: "m", messages: [{ role: "user", content: "hi" }] } }) }, pageOf(7, A));
    await until(() => rows().has(pageKey(A, "forged01")) && rows().has(pageKey(A, "forged02")));
    for (const h of ["forged01", "forged02"]) {
        assert.ok(rows().has(pageKey(A, h)), `${h} is filed under the sender's key`);
        assert.equal(rows().has(pageKey(B, h)), false, `${h} was filed under the origin its payload named`);
        assert.equal(rows().has(h), false, `${h} was filed under its raw name`);
    }
    // Positive control: the origin the payload named files under its own key when it is the sender.
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv("forged01") }, pageOf(8, B));
    assert.ok(await until(() => rows().has(pageKey(B, "forged01"))), "positive control: B's own event is filed under B's key");
});

test("a steer's payload origin is never read as its site: the next origin's page naming the previous one is refused byte-equal with an unknown id, and queues nothing", T, async () => {
    const r = await livePageRun(STEER_RUN);
    // A steer's `origin` is a PromptOrigin (where a message was typed, contract-messages.ts), an object. The object form
    // passes the payload check and reaches pageInject, which must take the site from the sender alone.
    const typed = { surface: "panel" };
    // Positive control, before the navigation: A's own page steers with that field, and the steer is taken as A's.
    const own = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: STEER_RUN, text: "OWN STEER", origin: typed } }, pageOf(7, A));
    assert.equal(JSON.stringify(own), JSON.stringify({ data: true }), `positive control: the run's own page could not steer it: ${JSON.stringify(own)}`);
    assert.equal(says(r.bg).find((e) => String(e.text).includes("OWN STEER"))?.site, A, "the steer is shown as the sender's");
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    const ask = (runId, origin) => r.bg.send({ type: "INJECT_MESSAGE", origin: A, payload: { runId, text: "FORGED STEER", origin } }, pageOf(7, B));
    // The object form from the next origin's page: the plain `{ data: false }`, byte-equal with an unknown id's.
    const forged = await ask(STEER_RUN, typed);
    assert.equal(JSON.stringify(forged), JSON.stringify({ data: false }), `the next origin's page steered A's run: ${JSON.stringify(forged)}`);
    assert.equal(JSON.stringify(forged), JSON.stringify(await ask("deadbeef02", typed)), "byte-equal with an unknown id's answer");
    // A site named as a string is refused by the payload check before any id is looked at: the same answer for both ids.
    const named = await ask(STEER_RUN, A);
    assert.match(named?.error ?? "", /origin must be an object/, `a string origin reached pageInject: ${JSON.stringify(named)}`);
    assert.equal(JSON.stringify(named), JSON.stringify(await ask("deadbeef02", A)), "the shape refusal says nothing about the id");
    await r.finish();
    await until(() => !live(r.bg, STEER_RUN));
    assert.equal(says(r.bg).some((e) => String(e.text).includes("FORGED STEER")), false, "the forged steer was shown");
    assert.equal(r.bodies.some((b) => b.includes("FORGED STEER")), false, "the forged steer reached the model");
});

// --- another origin's run id after its index row is gone ---
// pageMayClaim (sw-sessions.ts) refuses an id whose index row is another origin's. The index forgets unsaved rows past
// its cap, oldest first, and a page can fill it with its own sessions; the run itself stays live. The per-tab check in
// the START path (sw-run-host.ts) is then the gate, and it must give the one refusal too, or "belongs to another tab"
// tells the flooding page the id is live.

test("another origin's START_RUN under a live run id whose index row a flood dropped reads the one refusal", T, async () => {
    const r = await livePageRun(FLOOD_RUN);
    assert.ok(indexed(r.bg, FLOOD_RUN), "the run has its index row");
    for (let i = 0; i < 301; i++) void r.bg.send({ type: "ML_SESSION_EVENT", event: startEv(`flood${String(i).padStart(4, "0")}`) }, pageOf(8, B));
    assert.ok(await until(() => !indexed(r.bg, FLOOD_RUN), 5000), "precondition: B's own sessions pushed A's run's row out of the index");
    assert.ok(live(r.bg, FLOOD_RUN), "precondition: A's run is still live on tab 7");
    const got = await r.bg.send(startReq(FLOOD_RUN), pageOf(8, B));
    assert.equal(got?.error, WORKER_RUN_REFUSED, `another origin learned where the run is: ${JSON.stringify(got)}`);
    // The same origin on another tab still reads the older per-tab text: the holder is told from the approval record.
    const mine = await r.bg.send(startReq(FLOOD_RUN), pageOf(9, A));
    assert.match(mine?.error ?? "", /belongs to another tab/, `A's own page on another tab: ${JSON.stringify(mine)}`);
    assert.ok(live(r.bg, FLOOD_RUN), "A's run is untouched");
    await r.finish();
});

// --- a page's own start event for a run the worker is about to host ---
// The page announces its run (`agent`, ml-agent-run.ts) before its START_RUN reaches the worker. While the worker has no
// claim on the hash, that event is the page's own and is filed under its origin's key; once the run is the worker's, it
// belongs in the run's row. Found by CI e2e (chat-page.spec.mjs:982, stream-watch.spec.mjs:73), not by a unit row: the
// chat list showed the run twice, once under its id and once under the page's key, stuck "In flight".

/** The page's start events for `hash` carrying `task`, in the run's row. */
const startsIn = (bg, hash, task) => eventsOf(bg, hash).filter((e) => e.kind === "agent" && e.task === task).length;

for (const [order, before] of [["before", true], ["after", false]]) {
    test(`a page's start event sent ${order} its START_RUN lands in the run's row once, and no row is left under the page's key`, T, async () => {
        const { bg, release } = heldWorker();
        const rows = indexRows(bg);
        const announce = () => void bg.send({ type: "ML_SESSION_EVENT", event: startEv(ORD1, { task: `PAGE START ${order}` }) }, pageOf(7, A));
        let done;
        if (before) {
            announce();
            assert.ok(await until(() => rows().has(pageKey(A, ORD1))), "precondition: the start was filed under the page's key while the worker had no claim");
            done = bg.send(startReq(ORD1, "devtools"), pageOf(7, A));
        } else {
            done = bg.send(startReq(ORD1, "devtools"), pageOf(7, A));
            announce();
        }
        assert.ok(await until(() => live(bg, ORD1)), "the run is live");
        await until(() => startsIn(bg, ORD1, `PAGE START ${order}`) > 0 && !rows().has(pageKey(A, ORD1)));
        assert.ok(rows().has(ORD1), "the run has its row under its id");
        assert.equal(rows().has(pageKey(A, ORD1)), false, "a second row for the run stayed under the page's key");
        assert.equal(startsIn(bg, ORD1, `PAGE START ${order}`), 1, "the page's start event is in the run's row exactly once");
        release(); await done.catch(() => undefined);
    });
}

test("another origin's event naming a run's id stays in its own namespace: the run's start does not take it, and it never enters the run", T, async () => {
    const { bg, release } = heldWorker();
    const rows = indexRows(bg);
    // B's page names the id first, A's page then starts a run under it: A's START_RUN moves only A's own key's row.
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv(ORD3, { task: "B START" }) }, pageOf(8, B));
    assert.ok(await until(() => rows().has(pageKey(B, ORD3))), "precondition: B's event is filed under B's key");
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv(ORD3, { task: "A START" }) }, pageOf(7, A));
    const done = bg.send(startReq(ORD3, "devtools"), pageOf(7, A));
    assert.ok(await until(() => live(bg, ORD3)), "A's run is live");
    await until(() => startsIn(bg, ORD3, "A START") > 0);
    // And B again, while A's run is live and the worker hosts the id.
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv(ORD3, { task: "B LATE" }) }, pageOf(8, B));
    void bg.send({ type: "ML_DEBUG_EVENT", event: startEv(ORD3, { task: "B LATE" }) }, pageOf(8, B));
    for (let i = 0; i < 50; i++) await tick();
    assert.equal(startsIn(bg, ORD3, "A START"), 1, "A's own start is in its run");
    assert.ok(rows().has(pageKey(B, ORD3)), "B's own row was taken by A's run start");
    assert.equal(startsIn(bg, pageKey(B, ORD3), "B START"), 1, "B's own row lost its event");
    for (const t of ["B START", "B LATE"]) assert.equal(startsIn(bg, ORD3, t), 0, `B's event "${t}" entered A's run`);
    assert.equal(rows().has(pageKey(A, ORD3)), false, "A's start stayed under A's key");
    release(); await done.catch(() => undefined);
});

// --- the run state of a run the page hosts ---

test("the Run state panel asks a page-hosted run's page with the page's own hash, and shows what the page answers", T, async () => {
    const asked = [];
    const { bg } = heldWorker(async (tabId, m) => {
        if (m?.type !== "RUN_STATE_IN_PAGE") return undefined;
        asked.push(m.payload?.runId);
        return m.payload?.runId === "pagehost1" ? { members: [{ id: "run.messages", describe: "the page loop's context", audience: "human" }], entries: [{ id: "run.messages", value: ["FROM THE PAGE"] }] } : null;
    });
    const rows = indexRows(bg);
    // A run the page hosts: its events reach the index from the page's own bus, and the worker holds nothing for it.
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv("pagehost1", { task: "count in the page" }) }, pageOf(7, A));
    const key = pageKey(A, "pagehost1");
    assert.ok(await until(() => rows().has(key)), "the page's run has its row");
    const dump = await bg.send({ type: "DUMP_RUN_STATE", payload: { run: key } }, PAGE);
    assert.deepEqual(asked, ["pagehost1"], `the page was asked under ${JSON.stringify(asked)}`);
    assert.equal(dump?.data?.pageError, undefined, `the page's answer was lost: ${JSON.stringify(dump?.data?.pageError)}`);
    assert.deepEqual(dump?.data?.entries.find((e) => e.id === "run.messages")?.value, ["FROM THE PAGE"]);
    // Another origin's tab is never asked about it: B's tab holds a page-hosted run of its own under the same raw hash.
    asked.length = 0;
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv("pagehost1", { task: "B's own" }) }, pageOf(8, B));
    assert.ok(await until(() => rows().has(pageKey(B, "pagehost1"))));
    await bg.send({ type: "DUMP_RUN_STATE", payload: { run: key } }, PAGE);
    assert.deepEqual(asked, ["pagehost1"], "only A's tab, under A's hash");
});

test("the Run state panel says the run's tab is closed once it is gone, for a run the page built and announced", T, async () => {
    // Found by CI e2e (chat-page.spec.mjs:608). The page announces its run before START_RUN, and that start, filed into the
    // run's row, makes the row the page's (`hostedBy: "page"`, as on main): the panel then reads the page's own hash from
    // the tab, which a closed tab has none of. The tab's state is still the answer.
    const tabs = TABS.map((t) => ({ ...t }));
    const asked = [];
    const { bg, release } = heldWorker(async (tabId, m) => { if (m?.type === "RUN_STATE_IN_PAGE") asked.push(m.payload?.runId); return null; }, tabs);
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv(CLOSED_RUN, { task: "count the widgets" }) }, pageOf(7, A));
    const done = bg.send(startReq(CLOSED_RUN), pageOf(7, A));
    assert.ok(await until(() => live(bg, CLOSED_RUN)), "the run is live");
    release(); await done.catch(() => undefined);
    await until(() => !live(bg, CLOSED_RUN));
    tabs.splice(tabs.findIndex((t) => t.id === 7), 1);
    bg.closeTab(7);
    for (let i = 0; i < 20; i++) await tick();
    const dump = await bg.send({ type: "DUMP_RUN_STATE", payload: { run: CLOSED_RUN } }, PAGE);
    assert.equal(dump?.data?.pageError, "the run's tab is closed", `the panel was told ${JSON.stringify(dump?.data?.pageError)}`);
    assert.deepEqual(asked, [], "a closed tab was asked");
});
