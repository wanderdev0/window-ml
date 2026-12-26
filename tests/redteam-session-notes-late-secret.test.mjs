// redteam-session-notes-late-secret.test.mjs — ADVERSARIAL (#2905): a registered secret whose value sits in a session
// note written BEFORE the value was registered, at every egress from the worker: a new subscriber's backfill, a client
// already connected to the port that subscribes after registration, the Markdown export and the JSON export. Plus the
// control that a value registered BEFORE the write is masked on every one of those egresses.
//
// Every exit masks a note as it leaves the worker (`forEventEgress`, sw-scrub.ts), as a session row is masked. The
// worker rows run the real bundle (dist/background.js in node:vm, tests/helpers.js loadBackground).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { jsonResponse, loadBackground } = require("./helpers");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");

const T = { timeout: 25000 };
const SITE_URL = "https://site.example/page";
const CHAT = { url: "chrome-extension://test/chat.html" };
const SIDEBAR = { url: "chrome-extension://test/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const fromTab = (id) => ({ tab: { id, url: SITE_URL }, url: SITE_URL, origin: "https://site.example" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(done, ms = 8000) { const end = Date.now() + ms; while (!done() && Date.now() < end) await sleep(5); return done(); }
const SECRET = "hunter2-Zq9-SeCrEt-value";
const MARKER = "[REDACTED:PW]";
const PDF = (name) => ({ name, type: "application/pdf", data: Buffer.from("%PDF-1.4 x").toString("base64") });
const WANT = `Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`;

async function world() {
    const bg = loadBackground({
        config,
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: (call) => call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({ data: [{ id: "m" }] }),
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        indexedDB: new IDBFactory(),
        onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }),
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const hash = (await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 })).hash;
    const w = { bg, hash };
    w.live = () => bg.context.__mlRunStateForTest().controllers.includes(hash) || bg.context.__mlRunStateForTest().starting.includes(hash);
    w.completions = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    assert.ok(await until(() => w.completions().length >= 1 && !w.live()), "the first turn settles");
    return w;
}
function client(bg, hash) {
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    port.send({ type: "events", sub: 1, hash });
    const events = () => port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
    const notes = () => events().filter((e) => e.kind === "agent-note").map((e) => e.text);
    return { port, events, notes };
}
const addSecret = async (bg) => {
    const added = await bg.send({ type: "SECRET_REGISTRY", payload: { op: "add", name: "PW", value: SECRET } }, SIDEBAR);
    assert.ok(!added.error, JSON.stringify(added));
};
function exportsOf(events) {
    sessionMap.clear();
    for (const e of events) onDebug(structuredClone(e));
    const [s] = [...sessionMap.values()];
    return { md: serializeSession(s).md, html: sessionToHtml(s, "run"), json: serializeSessionJson(s) };
}
/** Refuses a turn with an encrypted PDF whose name holds SECRET; waits for the note on the tab's own surfaces. */
async function refuseWithSecret(w) {
    const before = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note").length;
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", files: [PDF(`${SECRET}.pdf`)], surface: "hud" } }, fromTab(7));
    const onTab = () => w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note").map(([, m]) => m.event.text);
    assert.ok(await until(() => onTab().length > before), `the refusal note is said: ${JSON.stringify(onTab())}`);
    return onTab().at(-1);
}
/** A port connected to the sessions list before the write, subscribed to the session's events only after registration. */
function connected(bg) {
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    const events = () => port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
    const subscribe = (hash) => port.send({ type: "events", sub: 1, hash });
    return { port, events, subscribe, notes: () => events().filter((e) => e.kind === "agent-note").map((e) => e.text) };
}

// --- guards: a value registered before the write is masked on every egress ---

// guards: sw-scrub.ts forEventEgress; sw-sessions.ts live stream and backfill; export.ts and export-json.ts
test("control: a value registered before the write is masked on the live event, a new subscriber's backfill and both exports", T, async () => {
    const w = await world();
    await addSecret(w.bg);
    const live = client(w.bg, w.hash);
    assert.equal(await refuseWithSecret(w), WANT);
    assert.ok(await until(() => live.notes().length === 1), "control: live note arrives masked");
    assert.deepEqual(live.notes(), [WANT]);
    const later = client(w.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1), "control: backfilled note arrives masked");
    assert.deepEqual(later.notes(), [WANT]);
    for (const events of [live.events(), later.events()]) {
        assert.ok(!JSON.stringify(events).includes(SECRET));
        const out = exportsOf(events);
        for (const [name, text] of Object.entries(out)) {
            assert.ok(!text.includes(SECRET), `${name} holds the value`);
            assert.match(text, /REDACTED:PW\\?\]\.pdf: This PDF is encrypted/, name);
        }
    }
});

// --- guards: a value registered after the note was written is masked at every egress ---

// guards: sw-scrub.ts forEventEgress; sw-sessions.ts backfill for a new subscriber
test("late: a new subscriber's backfill after registration masks a note written before it", T, async () => {
    const w = await world();
    const pre = client(w.bg, w.hash);   // written and delivered before registration: raw is expected then
    const said = await refuseWithSecret(w);
    assert.ok(await until(() => pre.notes().length === 1));
    assert.ok(said.includes(SECRET), `control: the note was written before registration: ${said}`);
    await addSecret(w.bg);
    const later = client(w.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1), "the backfill carries the note");
    assert.deepEqual(later.notes(), [WANT], "a new subscriber's backfill after registration");
    assert.ok(!JSON.stringify(later.events()).includes(SECRET));
});

// guards: sw-scrub.ts forEventEgress; session-server.ts backfill for a port that subscribes after registration
test("late: a client already connected to the port, subscribing after registration, is sent the note masked", T, async () => {
    const w = await world();
    const conn = connected(w.bg);
    const pre = client(w.bg, w.hash);
    await refuseWithSecret(w);
    assert.ok(await until(() => pre.notes().length === 1));
    await addSecret(w.bg);
    conn.subscribe(w.hash);
    assert.ok(await until(() => conn.notes().length === 1), "the connected client's stream carries the note");
    assert.deepEqual(conn.notes(), [WANT], "an already-connected client's stream after registration");
    assert.ok(!JSON.stringify(conn.events()).includes(SECRET));
});

// guards: sw-scrub.ts forEventEgress; export.ts serializeSession / sessionToHtml
test("late: the Markdown export of events delivered after registration masks the note", T, async () => {
    const w = await world();
    const pre = client(w.bg, w.hash);
    await refuseWithSecret(w);
    assert.ok(await until(() => pre.notes().length === 1));
    await addSecret(w.bg);
    const later = client(w.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1));
    assert.deepEqual(later.notes(), [WANT]);
    const out = exportsOf(later.events());
    assert.ok(!out.md.includes(SECRET), "the Markdown export holds the value");
    assert.match(out.md, /REDACTED:PW/, "the Markdown export lost the marker");
});

// guards: sw-scrub.ts forEventEgress; export-json.ts serializeSessionJson
test("late: the JSON export of events delivered after registration masks the note", T, async () => {
    const w = await world();
    const pre = client(w.bg, w.hash);
    await refuseWithSecret(w);
    assert.ok(await until(() => pre.notes().length === 1));
    await addSecret(w.bg);
    const later = client(w.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1));
    assert.deepEqual(later.notes(), [WANT]);
    const out = exportsOf(later.events());
    assert.equal(JSON.parse(out.json).session.notes?.length, 1, "control: the JSON export carries the note");
    assert.ok(!out.json.includes(SECRET), "the JSON export holds the value");
    assert.match(out.json, /REDACTED:PW/, "the JSON export lost the marker");
});
