// redteam-page-ask-fields.test.mjs — ADVERSARIAL: A page's event says nothing of why a call asks, what a cell's
// variables held or where it is stopped.
//
// Every field those can sit in (the event's own `ask`, each entry of `asks`, `askWhy`, `usesNames`, an ask's `why`),
// with a place alone, values alone, both, or a why / names alone: on the strip function, on the two worker routes a
// page sends events through (ML_DEBUG_EVENT, ML_SESSION_EVENT), and on the sidebar shell's own entry for a page's event
// (src/sidebar/shell.ts feedDebug): what it forwards to the worker and what it hands the card app.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import { withoutPageWhy } from "../src/event-admission.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, FakeMessageChannel, FakeMessageEvent } = require("./helpers");
const { JSDOM } = require("jsdom");

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const T = { timeout: 60000 };

const AT = { line: 2, col: 0, endLine: 2, endCol: 9 };
const VALUES = [{ name: "secretVar", text: "PAGE-VALUE-TEXT" }];
const WHY = { line: "PAGE-WHY-LINE", detail: "PAGE-WHY-DETAIL", cause: "ask-policy" };
const USES = ["x", "y"];
const ASK = { id: "a1", kind: "sh", facts: {}, state: "pending", raisedAt: 1 };
const ASK2 = { ...ASK, id: "a2" };

const base = (tag) => ({
    kind: "agent-step", id: tag, ts: 1, save: false, session: { hash: tag, turn: 0 }, step: 1, seq: 1, localStep: 1,
    tool: "python_exec", pending: true, awaitingApproval: true, arguments: { code: "x = 1" }, result: "KEPT",
});

// The payloads a page could put on an ask: the variables' values, the place it is stopped, both.
const PAYLOADS = [
    ["at only", { at: AT }],
    ["values only", { values: VALUES }],
    ["both", { at: AT, values: VALUES }],
];

/**
 * Every row: the event `ev()` carries the payload in exactly one field; `check(r)` asserts it is gone from the event
 * returned and that everything else the page wrote is kept.
 */
const ROWS = [];
for (const [payloadName, payload] of PAYLOADS) {
    const at = payload.at, values = payload.values;
    const gone = (a, what) => {
        if (at !== undefined) assert.equal("at" in a, false, `${what}: a place survived`);
        if (values !== undefined) assert.equal("values" in a, false, `${what}: values survived`);
    };
    ROWS.push({
        field: "ask", payload: payloadName,
        ev: () => ({ ...base("x"), ask: { ...ASK, ...payload } }),
        check: (r) => { gone(r.ask, "ask"); assert.deepEqual(r.ask, ASK, "the ask's own fields are kept"); },
    });
    for (const i of [0, 1]) {
        ROWS.push({
            field: `asks[${i}]`, payload: payloadName,
            ev: () => {
                const asks = [i === 0 ? { ...ASK, ...payload } : { ...ASK }, i === 1 ? { ...ASK2, ...payload } : { ...ASK2 }];
                return { ...base("x"), asks };
            },
            check: (r) => {
                assert.equal(r.asks.length, 2);
                gone(r.asks[i], `asks[${i}]`);
                const want = [i === 0 ? { ...ASK } : { ...ASK }, i === 1 ? { ...ASK2 } : { ...ASK2 }];
                assert.deepEqual(r.asks, want, "the asks keep their own fields");
            },
        });
    }
    ROWS.push({
        field: "askWhy", payload: payloadName,
        ev: () => ({ ...base("x"), askWhy: { ...WHY, ...payload } }),
        check: (r) => { assert.equal("askWhy" in r, false, "askWhy survived"); },
    });
}
// A `why` alone on an ask, top-level or nested: the extension's voice, not a page's.
ROWS.push({
    field: "ask.why", payload: "why only",
    ev: () => ({ ...base("x"), ask: { ...ASK, why: WHY } }),
    check: (r) => { assert.equal("why" in r.ask, false, "ask.why survived"); assert.deepEqual(r.ask, ASK); },
});
for (const i of [0, 1]) {
    ROWS.push({
        field: `asks[${i}].why`, payload: "why only",
        ev: () => ({ ...base("x"), asks: [i === 0 ? { ...ASK, why: WHY } : { ...ASK }, i === 1 ? { ...ASK2, why: WHY } : { ...ASK2 }] }),
        check: (r) => {
            assert.equal("why" in r.asks[i], false, `asks[${i}].why survived`);
            assert.deepEqual(r.asks, [ASK, ASK2]);
        },
    });
}
// The why object and the names a cell uses, each alone on the event.
ROWS.push({
    field: "askWhy", payload: "why only",
    ev: () => ({ ...base("x"), askWhy: WHY }),
    check: (r) => { assert.equal("askWhy" in r, false, "askWhy survived"); },
});
ROWS.push({
    field: "usesNames", payload: "names only",
    ev: () => ({ ...base("x"), usesNames: [...USES] }),
    check: (r) => { assert.equal("usesNames" in r, false, "usesNames survived"); },
});
for (const r of ROWS) r.id = `${r.field}|${r.payload}`;

const FIELDS = ["ask", "asks[0]", "asks[1]", "askWhy"];
const ALONE = ["ask.why", "asks[0].why", "asks[1].why", "askWhy", "usesNames"];

// --- the strip function and the two worker routes: a page's event keeps nothing an ask can carry ---

test("the table covers every field an ask can sit in, with a place, values and both, and every alone field, and is not empty", () => {
    assert.ok(ROWS.length > 0, "the table has rows");
    const combos = new Set(ROWS.filter((r) => PAYLOADS.some(([n]) => n === r.payload)).map((r) => `${r.field}|${r.payload}`));
    assert.equal(combos.size, FIELDS.length * PAYLOADS.length, "every field times every payload is a row");
    for (const f of ALONE) assert.ok(ROWS.some((r) => r.field === f && !PAYLOADS.some(([n]) => n === r.payload)), `${f} alone is a row`);
    assert.equal(new Set(ROWS.map((r) => r.id)).size, ROWS.length, "two rows share an id");
});

test("A page's event says nothing of why a call asks, what a cell's variables held or where it is stopped: withoutPageWhy strips every row and leaves the page's object untouched", () => {
    // guards: src/event-admission.ts withoutPageWhy; src/event-admission.ts withoutAskValues
    for (const row of ROWS) {
        const ev = row.ev();
        const snap = structuredClone(ev);
        const r = withoutPageWhy(ev);
        assert.deepEqual(ev, snap, `${row.id}: the page's object was changed`);
        row.check(r);
        assert.equal(r.kind, ev.kind);
        assert.equal(r.id, ev.id);
        assert.deepEqual(r.arguments, ev.arguments);
        assert.equal(r.result, "KEPT");
    }
});

test("control: an event with none of these fields, or an ask with none of them, comes back with the same value and the original untouched", () => {
    // guards: src/event-admission.ts withoutPageWhy returns a copy and never edits the event it was given
    const none = base("clean000000001");
    assert.deepEqual(withoutPageWhy(none), none, "an event with no ask field was changed");
    const cleanAsk = { ...base("clean000000002"), ask: { ...ASK }, asks: [{ ...ASK }] };
    assert.deepEqual(withoutPageWhy(cleanAsk), cleanAsk, "a clean ask was changed");
    const snap = structuredClone(cleanAsk);
    void withoutPageWhy(cleanAsk);
    assert.deepEqual(cleanAsk, snap, "the original was changed");
});

test("ML_DEBUG_EVENT and ML_SESSION_EVENT: A page's event says nothing of why a call asks, what a cell's variables held or where it is stopped, whichever field it sits in", T, async () => {
    // guards: src/background.ts route (ML_DEBUG_EVENT, ML_SESSION_EVENT) passes a page's event through withoutPageWhy
    const ORIGIN = "https://site.example", SITEURL = `${ORIGIN}/page`;
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITEURL, title: "Site" }],
        onFetch: () => jsonResponse({ choices: [{ message: { content: "ok" } }] }),
        onTabMessage: async () => undefined,
    });
    const panel = bg.connect("ml-devtools", { url: "chrome-extension://test/sidebar.html" });
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const sess = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    sess.send({ type: "sessions" });
    const sender = { tab: { id: 7, url: SITEURL, title: "Site" }, url: SITEURL, origin: ORIGIN, frameId: 0 };
    const idOf = (i) => `pagefield${String(i).padStart(5, "0")}`;
    const sent = [];
    ROWS.forEach((row, i) => {
        const id = idOf(i);
        sess.send({ type: "events", sub: i + 1, hash: pageKey(ORIGIN, id) });
        const debugEv = { ...row.ev(), id, session: { hash: id, turn: 0 }, seq: 1, result: `KEPT-${id}-1` };
        const sessionEv = { ...row.ev(), id, session: { hash: id, turn: 0 }, seq: 2, result: `KEPT-${id}-2` };
        sent.push({ row, debugEv, sessionEv, snaps: [JSON.stringify(debugEv), JSON.stringify(sessionEv)] });
        void bg.send({ type: "ML_DEBUG_EVENT", event: debugEv }, sender);
        void bg.send({ type: "ML_SESSION_EVENT", event: sessionEv }, sender);
    });
    await new Promise((r) => setTimeout(r, 150));
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));

    const heard = panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? []))).map(plain);
    const stream = sess.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => plain(m.message.event));
    assert.ok(heard.length > 0, "control: the panel heard the page's events");
    assert.ok(stream.length > 0, "control: the session stream carried the page's events");
    const rowsSeen = new Set();
    for (const { row, debugEv, sessionEv, snaps } of sent) {
        assert.deepEqual([JSON.stringify(debugEv), JSON.stringify(sessionEv)], snaps, `${row.id}: the page's objects were changed`);
        const hs = heard.filter((e) => e?.seq === 1 && e?.result === debugEv.result);
        assert.equal(hs.length, 1, `${row.id}: control — the panel heard the page's event once`);
        row.check(hs[0]);
        assert.equal(hs[0].result, debugEv.result);
        rowsSeen.add(`panel|${row.id}`);
        const ss = stream.filter((e) => e?.seq === 2 && e?.result === sessionEv.result);
        assert.equal(ss.length, 1, `${row.id}: control — the session stream carried the page's event once`);
        row.check(ss[0]);
        assert.equal(ss[0].result, sessionEv.result);
        rowsSeen.add(`stream|${row.id}`);
    }
    for (const row of ROWS) for (const route of ["panel", "stream"]) assert.ok(rowsSeen.has(`${route}|${row.id}`), `zero entries for ${route} ${row.id}`);
});

// --- the sidebar shell: its own entry for a page's event, and what it hands the card app ---

/**
 * The BUILT content.js and sidebar-shell.js in one jsdom window (tests/step-edits-page.test.mjs's shellWorld), with the
 * worker's word that the page is open, a stand-in for the app iframe's window (so the shell offers it its private port)
 * and the page channel. `toApp` is what reaches the app in the iframe; `sent` is what the shell sends the worker.
 * `mode` picks the surface: devtools with the corner card beside the panel, or the overlay sidebar.
 * @param {"devtools"|"overlay"} mode
 */
function shellWorld(mode) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://site.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, sent = [], portListeners = [], heard = [], offered = [], toApp = [];
    const settings = mode === "devtools" ? { debugMode: "devtools", agentHudInDevtools: true } : { debugMode: "overlay", agentHudInDevtools: false };
    Object.defineProperty(w.HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        get() { return { postMessage: (m, _o, ports) => { if (m?.__mlHostPort) offered.push({ nonce: m.__mlHostPort, port: ports[0] }); } }; },
    });
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => { sent.push(m); const a = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined; if (cb) queueMicrotask(() => cb(a)); return Promise.resolve(a); },
            onMessage: { addListener: (f) => heard.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, ...settings }; if (cb) cb(r); return Promise.resolve(r); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve() },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const add = w.addEventListener.bind(w);
    w.addEventListener = (t, f, o) => { if (t === "ml-page-port") portListeners.push(f); else add(t, f, o); };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const ch = new FakeMessageChannel();
    for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
    /** The worker sends the tab an event. */
    const worker = (event) => { for (const f of heard) f({ type: "ML_DEBUG_TO_PAGE", event }, { id: "test" }, () => {}); };
    const APP = { id: "test", url: "chrome-extension://test/sidebar.html" };
    /** The app in the iframe says hello, takes the port the shell offers, acks it and says it is ready. */
    const hello = async (nonce) => {
        for (const f of heard) f({ type: "ML_HOST_HELLO", nonce }, APP, () => {});
        await flush(10);
        const o = offered.find((x) => x.nonce === nonce);
        assert.ok(o, "control: the shell offered the app's private port with its nonce");
        o.port.onmessage = (m) => toApp.push(m.data);
        o.port.postMessage({ __mlPortAck: nonce });
        await flush(10);
        o.port.postMessage({ __mlSidebarApp: "ready" });
        await flush(20);
        return o.port;
    };
    return { sent, worker, post: (d) => ch.port1.postMessage(d), hello, toApp, close: () => w.close() };
}

for (const [mode, type] of [["devtools", "ML_DEBUG_EVENT"], ["overlay", "ML_SESSION_EVENT"]]) {
    test(`the sidebar shell (${mode} mode): A page's event says nothing of why a call asks, what a cell's variables held or where it is stopped, in what reaches the app and in what it forwards to the worker`, T, async () => {
        // guards: src/sidebar/shell.ts feedDebug passes a page's event through withoutPageWhy before it reaches the card app (toApp) or the worker route
        const world = shellWorld(mode);
        try {
            await flush(10);
            if (mode === "devtools") {
                // The corner card's frame mounts on the first agent-family event; the app's port needs that frame.
                const mount = { kind: "agent", id: "mountfield0001", ts: 1, save: false, session: { hash: "mountfield0001", turn: 0 }, task: "t" };
                world.post({ __mlDebug: mount });
                await flush(20);
            }
            await world.hello(`nonce-${mode}`);
            const sentBefore = world.sent.length;
            const posts = [];
            ROWS.forEach((row, i) => {
                const id = `shellfield${String(i).padStart(4, "0")}`;
                const ev = { ...row.ev(), id, session: { hash: id, turn: 0 }, seq: 1, result: `KEPT-${id}` };
                // a page's event on its own run: no worker claim, so the shell admits it
                posts.push({ row, ev, snap: JSON.stringify(ev) });
                world.post({ __mlDebug: ev });
            });
            await flush(60);
            const forwardedAll = world.sent.slice(sentBefore).filter((m) => m?.type === type);
            const rowsSeen = new Set();
            for (const { row, ev, snap } of posts) {
                assert.equal(JSON.stringify(ev), snap, `${row.id}: the page's object was changed`);
                const fw = forwardedAll.filter((m) => m?.event?.result === ev.result);
                assert.equal(fw.length, 1, `${row.id}: control — the shell forwarded the page's event to the worker as ${type} once`);
                row.check(plain(fw[0].event));
                assert.equal(fw[0].event.result, ev.result);
                rowsSeen.add(`worker|${row.id}`);
                const ap = world.toApp.filter((m) => m?.__mlDebug?.result === ev.result);
                assert.equal(ap.length, 1, `${row.id}: control — the shell handed the page's event to the app once`);
                row.check(plain(ap[0].__mlDebug));
                assert.equal(ap[0].__mlDebug.result, ev.result);
                rowsSeen.add(`app|${row.id}`);
            }
            for (const row of ROWS) for (const route of ["worker", "app"]) assert.ok(rowsSeen.has(`${route}|${row.id}`), `zero entries for ${route} ${row.id}`);

            // Control: an event the WORKER sends keeps its why, its names and what its asks carry.
            const wh = "workerfed00001";
            const workerEv = { ...base(wh), id: wh, session: { hash: wh, turn: 0 }, seq: 7, result: "WORKER-OWN", askWhy: WHY, usesNames: [...USES], asks: [{ ...ASK, why: WHY, at: AT, values: VALUES }] };
            world.worker(workerEv);
            await flush(20);
            const got = world.toApp.filter((m) => m?.__mlDebug?.id === wh);
            assert.ok(got.length >= 1, "control: the worker's event reached the app");
            for (const m of got) {
                assert.deepEqual(plain(m.__mlDebug.askWhy), WHY, "the worker's own event lost its askWhy on the way to the app");
                assert.deepEqual(plain(m.__mlDebug.usesNames), USES, "the worker's own event lost its usesNames");
                assert.deepEqual(plain(m.__mlDebug.asks), [{ ...ASK, why: WHY, at: AT, values: VALUES }], "the worker's own event's ask lost its why, place or values");
            }
        } finally {
            world.close();
        }
    });
}
