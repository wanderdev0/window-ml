// session-notes-worker.test.mjs — the worker's one-line notes (`agent-note`) in the real bundle (`dist/background.js` in
// node:vm, tests/helpers.js `loadBackground`): every writer's line reaches a client subscribed to the session, masked,
// is stored once with a saved session, is in both exports, and is never in what the model reads.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below

const require = createRequire(import.meta.url);
// The CommonJS build: the worker is given its key range (tests/helpers.js), which the ESM build's database refuses.
const { IDBFactory, IDBObjectStore } = require("fake-indexeddb");
const { jsonResponse, loadBackground, pageKey } = require("./helpers");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");

const T = { timeout: 25000 };
const SITE_URL = "https://site.example/page";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const CHAT = { url: "chrome-extension://test/chat.html" };
const SIDEBAR = { url: "chrome-extension://test/sidebar.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const fromTab = (id) => ({ tab: { id, url: SITE_URL }, url: SITE_URL, origin: "https://site.example" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(done, ms = 8000) { const end = Date.now() + ms; while (!done() && Date.now() < end) await sleep(5); return done(); }
/** Long enough for a line that is going to be said to have been said. */
const settle = () => sleep(150);

const SECRET = "hunter2-Zq9-SeCrEt-value";
const MARKER = "[REDACTED:PW]";
const PDF = (name) => ({ name, type: "application/pdf", data: Buffer.from("%PDF-1.4 x").toString("base64") });
const IMG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A worker, a run it built on tab 7 whose first turn has ended (`start: false` for none), and tab 8 beside it. */
async function world({ cfg = {}, more = {}, keep = false, start = true } = {}) {
    const bg = loadBackground({
        config: { ...config, ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }, { id: 8, windowId: 3, active: false, url: SITE_URL, title: "Other" }],
        onFetch: (call) => call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({ data: [{ id: "m" }] }),
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        ...more,
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const hash = start ? (await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, keep ? { keep: true } : undefined)).hash : null;
    const w = { bg, hash };
    w.live = () => bg.context.__mlRunStateForTest().controllers.includes(w.hash) || bg.context.__mlRunStateForTest().starting.includes(w.hash);
    w.completions = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    /** The notes a tab's own surfaces were sent. */
    w.onTab = (id) => bg.tabMessages.filter(([t, m]) => t === id && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note").map(([, m]) => m.event.text);
    if (start) assert.ok(await until(() => w.completions().length >= 1 && !w.live()), "the first turn settles");
    return w;
}
/** A client of the session index subscribed to one session, as the chat page is. */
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
const reap = (bg, run) => void bg.send({ type: "PY_REAPED", run, live: true, idleMs: 600_000 }, OFFSCREEN);
const REAPED = "Python namespace dropped after 10 min idle: names from earlier python_exec cells are gone.";

/** The session as a client's sidebar reduces it from the events it was sent, and both exports of it. */
function exportsOf(events) {
    sessionMap.clear();
    for (const e of events) onDebug(structuredClone(e));
    const [s] = [...sessionMap.values()];
    return { md: serializeSession(s).md, html: sessionToHtml(s, "run"), json: serializeSessionJson(s) };
}

/** Makes every write of a saved session's events fail with `why`, until the returned function is called. */
function failEventWrites(why, times = Infinity) {
    const real = { put: IDBObjectStore.prototype.put, add: IDBObjectStore.prototype.add };
    let failed = 0;
    for (const op of ["put", "add"]) {
        IDBObjectStore.prototype[op] = function (...args) {
            if (failed < times && this.name === "events" && this.transaction.db.name === "ml-saved-sessions") { failed++; throw new Error(why); }
            return real[op].apply(this, args);
        };
    }
    const restore = () => { Object.assign(IDBObjectStore.prototype, real); };
    restore.count = () => failed;
    return restore;
}
/** `factory` with the registry's key held back until `letGo`: a worker given it has not read the registry before then. */
function holdVault(factory) {
    let letGo, asked = 0;
    const gate = new Promise((r) => { letGo = r; });
    const open = (name, version) => {
        if (name !== "ml-secret-vault") return factory.open(name, version);
        asked++;
        const held = {};
        void gate.then(() => {
            const real = factory.open(name, version);
            for (const on of ["onupgradeneeded", "onsuccess", "onerror", "onblocked"]) real[on] = (e) => { held.result = on === "onerror" ? undefined : real.result; held.error = real.error; held.transaction = real.transaction; held[on]?.(e); };
        });
        return held;
    };
    return { factory: { open }, letGo, asked: () => asked };
}
/** Every record of one store of the saved-sessions database. */
const stored = (factory, store) => new Promise((resolve, reject) => {
    const open = factory.open("ml-saved-sessions");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const all = open.result.transaction(store, "readonly").objectStore(store).getAll();
        all.onsuccess = () => { open.result.close(); resolve(all.result); };
        all.onerror = () => reject(all.error);
    };
});
/** A follow-up from the run's own tab, its turn waited for. */
async function followUp(w, text) {
    const n = w.completions().length;
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text, surface: "hud" } }, fromTab(7));
    assert.ok(await until(() => w.completions().length > n && !w.live()), "the follow-up's turn ran");
}

// --- each writer's line reaches a subscribed client ---

test("the Python idle drop reaches a subscribed client, for a run on a tab", T, async () => {
    const w = await world();
    const c = client(w.bg, w.hash);
    reap(w.bg, w.hash);
    assert.ok(await until(() => c.notes().length === 1), "a note arrived");
    assert.deepEqual(c.notes(), [REAPED]);
    assert.deepEqual(w.onTab(7), [REAPED], "and the tab's own surfaces");
});

test("the Python idle drop reaches a subscribed client, for a run whose tab was closed", T, async () => {
    const w = await world();
    const c = client(w.bg, w.hash);
    w.bg.closeTab(7);
    await settle();
    reap(w.bg, w.hash);
    assert.ok(await until(() => c.notes().length === 1), "a note arrived");
    assert.deepEqual(c.notes(), [REAPED]);
    assert.deepEqual(w.onTab(7), [], "there is no tab to tell");
});

test("a line about a session the worker holds no run for reaches a subscribed client", T, async () => {
    const w = await world({ start: false });
    const H = "aaaa0001", key = pageKey("https://site.example", H);
    const c = client(w.bg, key);
    await w.bg.send({ type: "ML_SESSION_EVENT", event: { kind: "agent", id: H, ts: 1, save: false, session: { hash: H, turn: 0 }, task: "look", model: "m", maxSteps: 5, config: null } }, fromTab(8));
    assert.ok(await until(() => c.events().length > 0), "control: the page's run is in the index");
    reap(w.bg, key);
    assert.ok(await until(() => c.notes().length === 1), "a note arrived");
    assert.deepEqual(c.notes(), [REAPED]);
});

test("a task-host line reaches a subscribed client", T, async () => {
    const w = await world({ cfg: { taskNotifyOnly: true } });
    const c = client(w.bg, w.hash);
    const t = w.bg.context.__mlDetachTaskForTest(w.hash, "ml.sh");
    t.finish({ text: "built" });
    assert.ok(await until(() => c.notes().length === 1), "a note arrived");
    assert.equal(c.notes()[0], `task ${t.id} done; its result is read at your next message (Settings: finished tasks only notify).`);
});

test("a turn refused on the run's own tab reaches a subscribed client", T, async () => {
    const w = await world();
    const c = client(w.bg, w.hash);
    const r = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "and this?", images: [IMG], surface: "hud" } }, fromTab(7));
    assert.ok(r.refused, "control: it was refused");
    assert.ok(await until(() => c.notes().length === 1), "a note arrived");
    assert.equal(c.notes()[0], `Your message was not sent: ${r.refused}`);
});

test("a turn refused on a tab the run is not on is said there and does not enter the index", T, async () => {
    const w = await world();
    const c = client(w.bg, w.hash);
    const r = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "hello", surface: "hud" } }, fromTab(8));
    assert.ok(r.refused, "control: it was refused");
    assert.ok(await until(() => w.onTab(8).length === 1), "control: tab 8 is told");
    await settle();
    assert.deepEqual(c.notes(), []);
    assert.deepEqual(client(w.bg, w.hash).notes(), [], "and none is held for a later subscriber");
});

test("a turn refused on a tab the run is not on is said there with a registered secret masked, in the page and the DevTools panel", T, async () => {
    // A chat a page built on tab 8, which no run is on: its refusal is said on that tab alone, and quotes the file's name.
    const H = "aaaa0002";
    const w = await world({ start: false, more: { indexedDB: new IDBFactory(), local: { ml_site_always: ["https://site.example"] }, session: { ml_pagebuilt: { [H]: { tabId: 8, origin: "https://site.example", kind: "chat", ts: 1 } } } } });
    await addSecret(w.bg);
    const panel = w.bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 8 });
    const relayed = () => panel.messages.filter((m) => m.__mlDebug?.kind === "agent-note").map((m) => m.__mlDebug.text);
    void w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 8, action: "send", hash: H, text: "read it", files: [PDF(`${SECRET}.pdf`)] }, SIDEBAR);
    assert.ok(await until(() => w.onTab(8).length === 1 && relayed().length === 1), "control: the note reached the tab and its panel");
    for (const said of [w.onTab(8)[0], relayed()[0]]) {
        assert.ok(said.startsWith(`Your message was not sent: ${MARKER}.pdf is a PDF`), said);
        assert.ok(!said.includes(SECRET));
    }
});

// --- a failed write: one note; read back after a restart once, in its place ---

test("a store that keeps failing yields one note", T, async () => {
    const restore = failEventWrites("the disk is full");
    try {
        const w = await world({ keep: true, more: { indexedDB: new IDBFactory() } });
        const c = client(w.bg, w.hash);
        assert.ok(await until(() => c.notes().length === 1), "a failed write is said");
        assert.match(c.notes()[0], /^Not saved: .* of this session could not be written to disk \(the disk is full\)\.$/);
        const before = restore.count();
        await followUp(w, "and again");
        assert.ok(await until(() => restore.count() > before), "control: a later write failed too");
        await settle();
        assert.equal(c.notes().length, 1, "one note for the whole failing stretch");
    } finally { restore(); }
});

test("a saved session read back after a worker restart has its note once, in its place", T, async () => {
    const indexedDB = new IDBFactory();
    const w = await world({ keep: true, more: { indexedDB } });
    const c = client(w.bg, w.hash);
    await sleep(600);
    assert.ok((await stored(indexedDB, "events")).length > 0, "control: the first turn is stored before any write fails");
    const restore = failEventWrites("the disk is full", 1);
    try {
        await followUp(w, "once more");
        assert.ok(await until(() => c.notes().length === 1), "the one failed write is said");
        await sleep(600);
        await followUp(w, "and once more");
        await sleep(600);
    } finally { restore(); }
    assert.equal(restore.count(), 1, "control: one write failed, and the later ones did not");

    const after = await world({ start: false, more: { indexedDB, local: w.bg.localStore } });
    const later = client(after.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1), "read back");
    await settle();
    assert.deepEqual(later.notes(), c.notes());
    const mark = (e) => `${e.kind} ${e.ts} ${e.id}`;
    const liveOrder = c.events().map(mark), readOrder = later.events().map(mark);
    const at = readOrder.map((m) => liveOrder.indexOf(m));
    assert.ok(at.every((i) => i >= 0), "every event read back was sent live");
    assert.deepEqual(at, [...at].sort((a, b) => a - b), "in the order it was sent live, the note among them");
    const i = readOrder.findIndex((m) => m.startsWith("agent-note "));
    assert.ok(i > 0 && i < readOrder.length - 1, `control: the note has events before and after it: ${readOrder.join(", ")}`);
});

// --- masked, and in both exports ---

test("a registered secret in a storage error's text reads as its marker to a client and in both exports", T, async () => {
    const w0 = { more: { indexedDB: new IDBFactory() }, keep: true, start: false };
    const w = await world(w0);
    await addSecret(w.bg);
    const restore = failEventWrites(`write refused for ${SECRET}`);
    try {
        w.hash = (await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true })).hash;
        const c = client(w.bg, w.hash);
        assert.ok(await until(() => c.notes().length === 1 && !w.live()), "a failed write is said");
        await settle();
        assert.ok(c.notes()[0].includes(`write refused for ${MARKER}`), c.notes()[0]);
        assert.ok(!JSON.stringify(c.events()).includes(SECRET));
        const out = exportsOf(c.events());
        for (const [name, text] of Object.entries(out)) {
            assert.ok(!text.includes(SECRET), `${name} holds the value`);
            assert.match(text, /write refused for \\?\[REDACTED:PW\\?\]/, name);
        }
    } finally { restore(); }
});

test("a note leaves masked by the values registered when it is sent: a new subscription, a page of history, a DevTools panel, both exports", T, async () => {
    const w = await world({ keep: true, more: { indexedDB: new IDBFactory(), onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }) } });
    const first = client(w.bg, w.hash);
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", files: [PDF(`${SECRET}.pdf`)], surface: "hud" } }, fromTab(7));
    assert.ok(await until(() => first.notes().length === 1), "the refusal is said");
    assert.ok(first.notes()[0].includes(SECRET), "control: nothing was registered when it was written");
    await sleep(600);
    await addSecret(w.bg);

    const want = `Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`;
    const c = client(w.bg, w.hash);
    assert.ok(await until(() => c.notes().length === 1), "the note is in what a new subscription is sent");
    assert.deepEqual(c.notes(), [want]);
    c.port.send({ type: "cmd", id: 9, command: { type: "session.backfill", session: { runtime: "local", hash: w.hash } } });
    const page = () => c.port.messages.find((m) => m.type === "result" && m.id === 9)?.result;
    assert.ok(await until(() => page()), "the page of history is answered");
    assert.deepEqual([...page().data.events].filter((e) => e.kind === "agent-note").map((e) => e.text), [want]);
    const panel = w.bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const replayed = () => panel.messages.find((m) => m.replay)?.replay;
    assert.ok(await until(() => replayed()), "the panel is sent the tab's ring");
    assert.deepEqual([...replayed()].filter((e) => e.kind === "agent-note").map((e) => e.text), [want]);
    for (const [name, text] of Object.entries(exportsOf(c.events()))) {
        assert.match(text, /REDACTED:PW\\?\]\.pdf: This PDF is encrypted/, name);
        assert.ok(!text.includes(`${SECRET}.pdf: This PDF`), name);
    }
});

test("a page that loads during a run is replayed the run's note masked by the values registered since", T, async () => {
    let hold = false, release;
    const answer = () => jsonResponse({ choices: [{ message: { content: "done" } }] });
    const w = await world({ more: { indexedDB: new IDBFactory(), onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }),
        onFetch: (call) => !call.url.includes("/chat/completions") ? jsonResponse({ data: [{ id: "m" }] }) : hold ? new Promise((r) => { release = () => r(answer()); }) : answer() } });
    const act = (more) => w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", surface: "hud", ...more } }, fromTab(7));
    await act({ files: [PDF(`${SECRET}.pdf`)] });
    assert.ok(await until(() => w.onTab(7).length === 1), "the refusal is said");
    assert.ok(w.onTab(7)[0].includes(SECRET), "control: nothing was registered when it was written");
    hold = true;
    void act({ text: "go on" });
    assert.ok(await until(() => release), "a turn is running");
    try {
        await addSecret(w.bg);
        w.bg.tabMessages.length = 0;
        const page = { ...fromTab(7), documentId: "doc-7b", frameId: 0 };
        await w.bg.send({ type: "CONTENT_READY" }, page);
        void w.bg.send({ type: "SHELL_LISTENING" }, page);
        assert.ok(await until(() => w.onTab(7).length), "control: the note is in the replay");
        assert.deepEqual(w.onTab(7), [`Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`]);
    } finally { release(); }
});

test("a saved note read back by a later worker leaves masked by the values registered since", T, async () => {
    const indexedDB = new IDBFactory();
    const w = await world({ keep: true, more: { indexedDB, onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }) } });
    const c = client(w.bg, w.hash);
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", files: [PDF(`${SECRET}.pdf`)], surface: "hud" } }, fromTab(7));
    assert.ok(await until(() => c.notes().length === 1), "the refusal is said");
    await sleep(600);
    assert.ok(JSON.stringify(await stored(indexedDB, "events")).includes(`${SECRET}.pdf: This PDF`), "control: it is stored as written");
    const after = await world({ start: false, more: { indexedDB, local: w.bg.localStore } });
    await addSecret(after.bg);
    const later = client(after.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1), "read back");
    assert.deepEqual(later.notes(), [`Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`]);
});

test("a saved note asked for before a later worker has read the registry waits for it, and is served as its masked line", T, async () => {
    const indexedDB = new IDBFactory();
    const w = await world({ keep: true, more: { indexedDB, onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }) } });
    const c = client(w.bg, w.hash);
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", files: [PDF(`${SECRET}.pdf`)], surface: "hud" } }, fromTab(7));
    assert.ok(await until(() => c.notes().length === 1), "the refusal is said");
    await addSecret(w.bg);
    await sleep(600);
    assert.ok(JSON.stringify(await stored(indexedDB, "events")).includes("This PDF is encrypted"), "control: it is stored");
    const vault = holdVault(indexedDB);
    const after = await world({ start: false, more: { indexedDB: vault.factory, local: w.bg.localStore } });
    const later = client(after.bg, w.hash);
    assert.ok(await until(() => vault.asked() > 0), "control: the registry's read waits for its key");
    await settle();
    assert.deepEqual(later.notes(), [], "nothing is said of the note while the registry is unread");
    vault.letGo();
    assert.ok(await until(() => later.notes().length === 1), "read back");
    assert.deepEqual(later.notes(), [`Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`]);
});

test("a registered secret in an attached file's name reads as its marker to a client, the tab and both exports", T, async () => {
    const w = await world({ more: { indexedDB: new IDBFactory(), onPdfRead: () => ({ ok: false, code: "encrypted", refusal: "This PDF is encrypted." }) } });
    await addSecret(w.bg);
    const c = client(w.bg, w.hash);
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: w.hash, action: "send", text: "read it", files: [PDF(`${SECRET}.pdf`)], surface: "hud" } }, fromTab(7));
    assert.ok(await until(() => c.notes().length === 1), "the refusal is said");
    assert.equal(c.notes()[0], `Your message was not sent: ${MARKER}.pdf: This PDF is encrypted.`);
    assert.deepEqual(w.onTab(7), c.notes(), "the tab's surfaces get the same text");
    const out = exportsOf(c.events());
    for (const [name, text] of Object.entries(out)) {
        assert.ok(!text.includes(SECRET), `${name} holds the value`);
        assert.match(text, /REDACTED:PW\\?\]\.pdf: This PDF is encrypted/, name);
    }
});

// --- the model never reads one ---

test("no model request, in the same worker or after a restart, and no stored history carries a note", T, async () => {
    const indexedDB = new IDBFactory();
    const w = await world({ keep: true, more: { indexedDB } });
    const c = client(w.bg, w.hash);
    reap(w.bg, w.hash);
    assert.ok(await until(() => c.notes().length === 1), `control: there is a note: ${JSON.stringify(c.events().map((e) => e.kind))} ${JSON.stringify(c.notes())} ${JSON.stringify(w.onTab(7))}`);
    await followUp(w, "and now?");
    assert.ok(!JSON.stringify(w.completions().map((x) => x.body)).includes("namespace dropped"), "the next turn's request");
    await sleep(600);
    assert.ok(JSON.stringify(await stored(indexedDB, "events")).includes("namespace dropped"), "control: the note is stored with the session");
    const history = JSON.stringify(await stored(indexedDB, "history"));
    assert.ok(history.includes("and now?"), "control: the history is stored");
    assert.ok(!history.includes("namespace dropped"), "what a resume, and any range read, is built from");

    const after = await world({ start: false, more: { indexedDB, local: w.bg.localStore } });
    after.hash = w.hash;
    const later = client(after.bg, w.hash);
    assert.ok(await until(() => later.notes().length === 1), "control: the restarted worker holds the note");
    // The restarted worker knows no tab for the run: it is resumed with none, then sent its next message.
    const session = { runtime: "local", hash: w.hash };
    const results = () => later.port.messages.filter((m) => m.type === "result");
    later.port.send({ type: "cmd", id: 1, command: { type: "session.resume", session, target: { kind: "detached" } } });
    assert.ok(await until(() => results().length === 1), "control: the resume is answered");
    assert.equal(results()[0].result.ok, true, JSON.stringify(results()[0]));
    later.port.send({ type: "cmd", id: 2, command: { type: "session.send", session, text: "after the restart" } });
    assert.ok(await until(() => after.completions().length >= 1), `the resumed turn asked the model: ${JSON.stringify(results())}`);
    const body = JSON.stringify(after.completions()[0].body);
    assert.ok(body.includes("after the restart") && body.includes("and now?"), "control: it is the resumed history");
    assert.ok(!body.includes("namespace dropped"));
});
