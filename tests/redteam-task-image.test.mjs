// redteam-task-image.test.mjs — what a hostile page, a paired client, a hub and a hostile Python result can do with the
// picture on a background task's result (`agent-task-say`'s `image`): the worker alone sets it, from the bytes the model
// was given, under a step image's own checks; the transcript, HUD card and both exports draw it through `rasterDataUrl`;
// a page, a hub or a paired client cannot add one; a refused shape draws and fetches nothing anywhere a person reads;
// and the store, the exports and privacy mode treat it as a step's image.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;

const session = {};
let budgetMB = 50;
let room = Infinity;   // the most characters a task table may take, as a full quota refuses a larger one
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => null },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { for (const [k, v] of Object.entries(o)) if (k.startsWith("ml_tasks:") && JSON.stringify(v).length > room) throw new Error("QUOTA_BYTES quota exceeded"); Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}), valueStoreBudgetMB: budgetMB }), onChanged: { addListener() {} } },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};

const { digestHold, jsonResponse, loadBackground, pageKey, closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");
const { rasterDataUrl } = await import("../src/raster.ts");
const { PAGE_TABLE_CAPS } = await import("../src/table/page-table-caps.ts");
const { pageMayWrite } = await import("../src/event-admission.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { measureEvents } = await import("../src/session/session-storage-stats.ts");
const { collectPngs, replaceImages } = await import("../src/session/image-compact.ts");
const { SessionStore, carryNsDropped, planEviction } = await import("../src/session/session-store.ts");
const { detachTask, dropAllTaskMemory, endTasks, hydrateTasks, openTasks, taskDrained } = await import("../src/sw/sw-tasks.ts");
const { releaseFileKeys, releaseSessionValues } = await import("../src/sw/sw-values.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
_setRegistryForTest([]);

after(closeSidebarWorlds);

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000, msg) {
    if (typeof cap === "string") { msg = cap; cap = 4000; }
    for (let i = 0; i < cap && !(await done()); i++) await tick();
    const ok = await done();
    if (!ok && msg) assert.fail(msg);
    return ok;
}
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A real PNG data URL of `bytes` decoded bytes, whose base64 is canonical and padded. */
function pngBytes(bytes, fill = 0x41) {
    const b = Buffer.alloc(bytes, fill);
    Buffer.from(PNG_SIG).copy(b);
    return "data:image/png;base64," + b.toString("base64");
}
const PNG = pngBytes(36);
const PNG_A = pngBytes(64, 1);
const PNG_B = pngBytes(64, 2);
const STEP_PNG = pngBytes(24, 3);
const SAID = "[task t1a2b3c done after 47 s: Returned an image.]";
const taskSay = (hash, over = {}) => ({ kind: "agent-task-say", id: hash, ts: Date.now() + 1, save: false, session: { hash, turn: 0 }, text: SAID, task: "t1a2b3c", status: "done", ms: 47000, code: 0, ...over });

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const SVG_SCRIPT = b64('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const SVG_REF = b64('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.test/x.png"/></svg>');
const HTML_BYTES = b64('<html><body><script>alert(1)</script><img src="https://evil.test/h.png"></body></html>');
const SVG_TEXT = b64("<svg/>");

/** Every shape a task's picture may be given that is not one a surface admits (row 3). */
const REFUSED = {
    "an http URL": "http://evil.test/a.png",
    "an https URL": "https://evil.test/a.png",
    "a protocol-relative URL": "//evil.test/a.png",
    "a blob URL": "blob:https://site.example/9f5e2a1b",
    "an SVG data URL with a script": `data:image/svg+xml;base64,${SVG_SCRIPT}`,
    "an SVG data URL with an external reference": `data:image/svg+xml;base64,${SVG_REF}`,
    "an SVG data URL": `data:image/svg+xml;base64,${SVG_TEXT}`,
    "a non-image data URL": "data:text/html;base64,PHNjcmlwdD4=",
    "a PNG-typed data URL whose bytes are SVG": `data:image/png;base64,${SVG_SCRIPT}`,
    "a PNG-typed data URL whose bytes are HTML": `data:image/png;base64,${HTML_BYTES}`,
    "a JPEG-typed data URL whose bytes are SVG": `data:image/jpeg;base64,${SVG_SCRIPT}`,
    "a data URL with a quote in its base64": `data:image/png;base64,iVBORw0KGgo=" onerror="alert(1)`,
    "a data URL with a tag in its base64": `data:image/png;base64,iVBORw0KGgo="><script>alert(1)</script>`,
    "a bmp data URL": "data:image/bmp;base64,Qk0AAAAA",
    "an avif data URL": "data:image/avif;base64,AAAAIGZ0eXA=",
    "a tiff data URL": "data:image/tiff;base64,SUkqAAg=",
    "an x-icon data URL": "data:image/x-icon;base64,AAABAAEA",
    "a PNG data URL with a second URL after the base64": `${PNG} https://evil.test/b.png`,
    "a PNG data URL with a markup tag after the base64": `${PNG}"><img src="https://evil.test/c.png">`,
};

let shown = 0;
/** The session the reducer holds after a run's start and one task result. */
function reduced(over) {
    const h = `rtaskpic${++shown}`;
    onDebug(agentStart(h, "build it", "m"));
    onDebug(taskSay(h, { text: SAID, ...over }));
    return sessionMap.get(h);
}
/** The transcript of a run with one task result, its quiet line opened. */
async function drawn(h, over) {
    const w = await loadSidebarWorld({});
    await w.dispatch(agentStart(h, "build it", "m"));
    await w.dispatch(taskSay(h, { text: SAID, ...over }));
    await w.flush();
    w.shadow.querySelector(".row").click();
    await w.flush();
    w.window.document.querySelector(".task-say .task-line .disc-head").click();
    await w.flush();
    const say = w.window.document.querySelector(".task-say");
    const srcs = (sel) => [...say.querySelectorAll(sel)].map((i) => i.getAttribute("src"));
    return { w, line: srcs(":scope > .task-line img"), bubble: srcs(":scope > .task-dev img"), all: [...w.window.document.querySelectorAll("img")].map((i) => i.getAttribute("src")), text: say.textContent };
}

// --- row 1: a page writes agent-task-say with an image, for its own run and for another session's ---

test("row 1: a page's agent-task-say with an image is refused whole, for its own run and for another session's: nothing drawn, nothing stored", T, async () => {
    for (const claim of ["none", "hosts", "owns"]) for (const held of [false, true]) assert.equal(pageMayWrite("agent-task-say", claim, held), false, `${claim} ${held}`);
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0011";
    assert.equal(ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 7, trusted: true }).accepted, true);
    assert.equal(ix.ingest(taskSay(h, { image: PNG, text: "FORGED-TASK-SAY" }), { tabId: 7, trusted: false, page: { url: "https://site.example/page", title: "x" } }).accepted, false, "a page wrote a task's result");
    assert.equal(ix.ingest(taskSay("otherrun", { image: PNG, text: "FORGED-OTHER-RUN" }), { tabId: 7, trusted: false, page: { url: "https://site.example/page", title: "x" } }).accepted, false, "a page wrote into another session");

    const ORIGIN = "https://site.example", SITE = `${ORIGIN}/page`, OWN = "page0011", KEY = pageKey(ORIGIN, OWN);
    const page = { tab: { id: 7, url: SITE, title: "Site title" }, url: SITE, origin: ORIGIN, frameId: 0 };
    const ev = (hash, kind, over) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
    const digests = digestHold();
    const bg = loadBackground({
        digests, siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site title" }],
        onFetch: (call) => jsonResponse(call.url.includes("/chat/completions") ? { choices: [{ message: { content: "the real answer" } }] } : {}),
        onTabMessage: async (_t, m) => (m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : m.type === "RUN_TOOL_IN_PAGE" && m.payload.finish ? { result: "" } : undefined),
    });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const rowOf = (hash) => { let r; for (const m of port.messages) if (m.type === "index") { const u = m.update; if (u.type === "snapshot") r = u.sessions.find((s) => s.id.hash === hash) ?? r; else if (u.type === "upsert" && u.session.id.hash === hash) r = u.session; } return r; };
    // The page's own session first, so its own key is indexed and a later event could have been taken.
    void bg.send({ type: "ML_SESSION_EVENT", event: ev(OWN, "agent", { task: "the page's own", model: "m", maxSteps: 5, config: null }) }, page);
    assert.ok(await until(() => rowOf(KEY)?.task === "the page's own"), "positive control: the page's own start was indexed");
    // A worker-started run on the same tab.
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud" });
    assert.ok(await until(() => rowOf(hash)?.status === "done"), "the worker run settled");
    for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) {
        void bg.send({ type, event: taskSay(OWN, { image: PNG, text: "FORGED-OWN" }) }, page);
        void bg.send({ type, event: taskSay(hash, { image: PNG, text: "FORGED-RUN" }) }, page);
    }
    for (let i = 0; i < 10; i++) await tick();
    const dump = plain(await bg.send({ type: "DUMP_EVENTS" }, page));
    for (const seen of [panel.messages, port.messages, dump, bg.sessionStore]) {
        const s = JSON.stringify(seen ?? null);
        assert.equal(s.includes("FORGED-OWN") || s.includes("FORGED-RUN"), false, "a forged task result got in");
        assert.equal(s.includes("agent-task-say"), false, "a task result event got in");
    }
    assert.ok(rowOf(KEY), "the page's own row is still there");
});

// --- row 2: a paired client, or the hub itself, sends an event of that kind with an image ---

test("row 2: an agent-task-say with an image arriving over the hub is neither drawn nor republished by the runtime, while the runtime's own side still relays its event", T, async () => {
    const { device } = await import("./fixtures/hub-harness.mjs");
    const { generateIdentity } = await import("../src/hub/keys.ts");
    const { Kind, Role } = await import("../src/hub/wire.ts");
    const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const hash = "aaaa0022";
    const forged = { kind: "agent-task-say", id: hash, ts: 1, save: true, session: { hash, turn: 0 }, text: "FORGED-TASK-IMAGE", task: "t1", status: "done", ms: 1, code: 0, image: PNG };
    const live = { kind: "agent-task-say", id: hash, ts: 2, save: true, session: { hash, turn: 0 }, text: "Returned an image.", task: "t1", status: "done", ms: 1, code: 0, image: PNG };
    const fabricated = new TextEncoder().encode(JSON.stringify({ type: "event", v: 1, session: { runtime: rt.principal, hash }, epoch: "h1.0", cursor: 1, event: forged }));
    const frames = [], commands = [], statuses = [], fed = [];
    let runtime, sink, atOnline = -1, served = 0;
    const client = {
        principal: rt.principal,
        limits: { maxPayloadBytes: 64 * 1024 },
        publish: (channel, kind, payload) => { frames.push({ channel, kind, payload }); },
        sender: () => ({ identity: rt.identity, chain: rt.chain }),
        next: async () => {
            if (!served++) return { kind: "published", stream: { publisher: rt.principal, channel: new Uint8Array(32) }, envelopeKind: Kind.KIND_SESSION_EVENTS, sender: rt.principal, seq: 1, epoch: 1, payload: fabricated };
            for (let i = 0; i < 30; i++) await tick();
            runtime.stop();
            return { kind: "closed", reason: "test done" };
        },
        close() {},
        result: async () => {},
    };
    const membership = { hubUrl: "ws://hub.test", hubName: "hub.test", accountRoot: new Uint8Array(32), chain: [], channelKey: crypto.getRandomValues(new Uint8Array(32)), pairedAtMs: 1 };
    runtime = new HubRuntime({
        membership,
        side: {
            localIds: [],
            list: () => [],
            watch: (s) => {
                sink = s;
                return () => {};
            },
            command: async (c) => { commands.push(c); return { ok: true, data: null }; },
        },
        connect: async () => client,
        onStatus: (s) => {
            statuses.push(s);
            if (s.state === "online") {
                atOnline = frames.length;
                fed.push(live);
                sink.stream(hash, { type: "event", v: 1, session: { runtime: "local", hash }, epoch: "e1", cursor: 1, event: live });
            }
        },
    });
    await runtime.run();
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(statuses.at(-1)?.state, "stopped", "the runtime stopped");
    assert.ok(statuses.some((s) => s.state === "online"), "positive control: the runtime served its connection");
    assert.deepEqual(commands, [], "a hub-published event ran a command");
    assert.equal(fed.length, 1, "the side fed its one stream message");
    assert.equal(frames.length - atOnline, 1, "only the runtime's own side's event was published; the hub's published frame was ignored");
    const sent = JSON.stringify(frames.slice(atOnline).map((f) => Array.from(f.payload ?? [])));
    assert.equal(sent.includes("FORGED-TASK-IMAGE"), false, "the forged hub event was republished");
    assert.equal(sent.includes(Buffer.from(PNG.slice(0, 24)).toString("base64")), false, "the forged image was republished");
});

// --- row 3: hostile picture shapes ---

for (const [shape, value] of Object.entries(REFUSED)) {
    test(`row 3: ${shape} as a task's picture draws and fetches nothing: nothing on screen, none in Markdown, HTML or JSON`, async () => {
        assert.equal(rasterDataUrl(value), null, "rasterDataUrl admitted it");
        const s = reduced({ image: value });
        assert.equal(s.says[0].images, undefined, "the reducer kept it");
        const { md, images } = serializeSession(s);
        assert.deepEqual(images, []);
        assert.doesNotMatch(md, /!\[|<img|evil\.test|alert\(1\)|onerror/i);
        const html = sessionToHtml(s, "t");
        assert.doesNotMatch(html, /<img|evil\.test|alert\(1\)|onerror/i);
        const json = sessionToJson(s);
        const msg = json.session.messages.find((m) => m.task);
        assert.equal(msg.images, undefined);
        assert.equal(msg.text, SAID, "the text is still there");
        const { all, text } = await drawn(`rtaskpicno${++shown}`, { image: value });
        assert.deepEqual(all, [], "an img was drawn");
        assert.ok(text.includes("Returned an image."), "the text is still shown");
    });
}

test("row 3: the worker's event carries no picture for any refused shape, and the text reaches every surface alike", T, async () => {
    const r = await settled({ taskTurnChainMax: 20 });
    const shapes = Object.entries(REFUSED);
    for (let i = 0; i < shapes.length; i++) {
        r.detach().finish({ text: `shape ${i}`, image: shapes[i][1] });
        assert.ok(await until(() => says(r).length === i + 1 && !r.live() && !r.starting()), `${shapes[i][0]}: the result was read`);
    }
    for (const say of says(r)) {
        const i = Number(/shape (\d+)/.exec(say.text)[1]);
        assert.equal("image" in say, false, `${shapes[i][0]} was put on the event`);
        assert.match(say.text, new RegExp(`shape ${i}`));
    }
    // A positive control in the same path: a real PNG is on the event and in both exports.
    r.detach().finish({ text: "a real picture", image: PNG });
    assert.ok(await until(() => says(r).length === shapes.length + 1 && !r.live() && !r.starting()), "the control result was read");
    const real = says(r).at(-1);
    assert.equal(real.image, PNG);
    const h = "rtaskpicworker";
    onDebug(agentStart(h, "build it", "m"));
    for (const say of says(r)) onDebug({ ...say, save: false, session: { hash: h, turn: 0 } });
    const s = sessionMap.get(h);
    assert.deepEqual(s.says.map((x) => x.images?.[0]), [...shapes.map(() => undefined), PNG]);
    const { images } = serializeSession(s);
    assert.deepEqual(images.map((i) => i.name), [`images/say-${shapes.length}-task-img.png`]);
    const withPics = sessionToJson(s).session.messages.filter((m) => m.task).filter((m) => m.images?.length);
    assert.equal(withPics.length, 1);
    assert.deepEqual(withPics[0].images, [PNG]);
});

// --- row 4: a non-string picture ---

test("row 4: an object with toString, an array, a number, null, undefined and true draw nothing, throw nothing, and keep the text", async () => {
    const objectWithToString = { toString: () => PNG, length: 0 };
    const arr = [PNG];
    for (const v of [objectWithToString, arr, 7, null, undefined, true]) assert.equal(rasterDataUrl(v), null, `rasterDataUrl(${String(v)})`);
    for (const [name, v] of [["an object with toString", objectWithToString], ["an array", arr]]) {
        const s = reduced({ image: v });
        assert.equal(s.says[0].images, undefined, name);
        assert.equal(s.says[0].text, SAID);
        const { all, text } = await drawn(`rtaskpicnonstr${++shown}`, { image: v });
        assert.deepEqual(all, []);
        assert.ok(text.includes("Returned an image."));
        const json = sessionToJson(s).session.messages.find((m) => m.task);
        assert.equal(json.images, undefined);
        assert.equal(json.text, SAID);
        assert.deepEqual(serializeSession(s).images, []);
    }
});

test("row 4: the worker's event carries no picture for an array, nothing throws, and the text is drawn", T, async () => {
    const r = await settled();
    r.detach().finish({ text: "an array image", image: [PNG] });
    assert.ok(await until(() => says(r).length === 1), "the result was read");
    const say = says(r)[0];
    assert.equal("image" in say, false);
    assert.match(say.text, /an array image/);
    const h = "rtaskpicarr";
    onDebug(agentStart(h, "build it", "m"));
    onDebug({ ...say, save: false, session: { hash: h, turn: 0 } });
    const s = sessionMap.get(h);
    assert.equal(s.says[0].images, undefined);
    assert.deepEqual(serializeSession(s).images, []);
    const { all, text } = await drawn("rtaskpicarrdom", { image: [PNG] });
    assert.deepEqual(all, []);
    assert.ok(text.includes("Returned an image."));
});

// --- row 5: the size cap and the session store ---

test("row 5: a task picture past a step image's size cap is dropped as a step's is; the longest one under the cap is kept", () => {
    const atCap = pngBytes(11_999_982);   // 15,999,998 characters: the longest canonical PNG URL the cap admits
    const overCap = pngBytes(11_999_985); // 16,000,002 characters
    assert.ok(atCap.length <= PAGE_TABLE_CAPS.html && overCap.length > PAGE_TABLE_CAPS.html);
    assert.equal(rasterDataUrl(atCap), atCap, "under the cap");
    assert.equal(rasterDataUrl(overCap), null, "past the cap");
    assert.deepEqual(reduced({ image: atCap }).says[0].images, [atCap]);
    const s = reduced({ image: overCap });
    assert.equal(s.says[0].images, undefined);
    assert.equal(s.says[0].text, SAID);
    assert.deepEqual(serializeSession(s).images, []);
    assert.equal(sessionToJson(s).session.messages.find((m) => m.task).images, undefined);
});

test("row 5: many task pictures in a turn are counted, compacted and evicted exactly as step pictures are", async () => {
    const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const png = (n) => `data:image/png;base64,iVBORw0KGgo${"A".repeat(401 + 4 * (n - 1))}${B64[(n >> 6) & 63]}${B64[n & 63]}AA`;
    const webpOf = (url) => `data:image/webp;base64,UklGR${url.slice(-4)}`;
    const N = 12;
    const stepEv = (hash, n, url) => ({ kind: "agent-step", id: hash, ts: 1000 + n, save: true, session: { hash, turn: 0 }, step: n, seq: n, tool: "look", renderOut: [{ type: "look", image: url }] });
    const taskEv = (hash, n, url) => ({ ...taskSay(hash, { image: url, text: `result ${n}` }), ts: 1000 + n, save: true, session: { hash, turn: 0 }, task: `t${n}` });
    const list = Array.from({ length: N }, (_, i) => taskEv("aaaa0055", i + 1, png(i + 1)));
    const steps = Array.from({ length: N }, (_, i) => stepEv("aaaa0055", i + 1, png(i + 1)));
    const a = measureEvents(list), b = measureEvents(steps);
    assert.equal(a.images, b.images, "the task pictures count as the same image bytes");
    assert.equal(a.imageCount, N);
    assert.deepEqual(collectPngs(list), collectPngs(steps));
    const swap = new Map(collectPngs(list).map((u) => [u, webpOf(u)]));
    assert.deepEqual(replaceImages(list, swap).map((e) => e.image), Array.from({ length: N }, (_, i) => webpOf(png(i + 1))));

    // The store compacts them under its lock, and its budget evicts a session of task pictures as it does a session of steps.
    const be = (() => {
        const rows = new Map(), events = new Map(), history = new Map(), meta = new Map();
        return {
            rows: async () => [...rows.values()],
            append: async (row, from, l, hw) => {
                if (hw) {
                    const hist = history.get(row.hash) ?? [];
                    if (hw.cut != null) hist.length = Math.min(hist.length, hw.cut);
                    for (const [pos, m] of hw.puts) hist[pos] = m;
                    history.set(row.hash, hist);
                    if (hw.meta) meta.set(row.hash, carryNsDropped(meta.get(row.hash), hw.meta));
                }
                rows.set(row.hash, row); const have = events.get(row.hash) ?? []; l.forEach((e, i) => { have[from + i] = e; }); events.set(row.hash, have);
            },
            events: async (hash) => [...(events.get(hash) ?? [])],
            historyRange: async (hash, from, to) => (history.get(hash) ?? []).slice(from, to),
            runMeta: async (hash) => meta.get(hash) ?? null,
            noteNsDropped: async (hash, rec) => { const old = meta.get(hash); if (old?.kind !== "chat") meta.set(hash, { ...(old ?? { kind: "agent" }), nsDropped: rec }); },
            remove: async (hs) => { for (const h of hs) { rows.delete(h); events.delete(h); history.delete(h); meta.delete(h); } },
            _rows: rows,
        };
    })();
    const summary = (hash, lastTs = 1000) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: lastTs, lastTs, pendingApprovals: 0, saved: true });
    const store = new SessionStore(be, { flushMs: 5 });
    for (const e of list) store.put(summary("aaaa0055"), e);
    await store.flush();
    const before = { ...be._rows.get("aaaa0055") };
    const r = await store.compactImages("aaaa0055", async (u) => webpOf(u));
    assert.deepEqual({ found: r.found, compacted: r.compacted }, { found: N, compacted: N });
    const after = be._rows.get("aaaa0055");
    assert.equal(after.bytes, before.bytes - (r.bytesBefore - r.bytesAfter), "the budget sees smaller task pictures");
    assert.equal(after.split.total, after.bytes);
    assert.equal(after.split.imageCount, before.split.imageCount);
    assert.ok(after.split.images < before.split.images);
    assert.equal(after.split.other, before.split.other, "only image bytes move");
    const read = await store.read("aaaa0055");
    assert.deepEqual(read.map((e) => e.image), Array.from({ length: N }, (_, i) => webpOf(png(i + 1))));

    // Many tasks in one turn cannot escape the store's bound: a session of task-say pictures is one row of row.bytes,
    // and the budget drops it oldest-first as it drops a session of the same step pictures.
    const row = (hash, lastTs, bytes) => ({ hash, summary: summary(hash, lastTs), lastTs, createdTs: lastTs, bytes, count: 1 });
    const many = list.reduce((n, e) => n + JSON.stringify(e).length, 0);
    const stepsBytes = steps.reduce((n, e) => n + JSON.stringify(e).length, 0);
    assert.deepEqual(planEviction([row("tasks111", 1, many), row("steps222", 2, stepsBytes)], { budgetBytes: many + stepsBytes }), []);
    assert.deepEqual(planEviction([row("tasks111", 1, many), row("steps222", 2, stepsBytes)], { budgetBytes: many + stepsBytes - 1 }), ["tasks111"]);
    assert.deepEqual(planEviction([row("steps222", 1, stepsBytes), row("tasks111", 2, many)], { budgetBytes: many + stepsBytes - 1 }), ["steps222"]);
    assert.deepEqual(planEviction([row("tasks111", 1, many), row("steps222", 2, stepsBytes)], { budgetBytes: Math.min(many, stepsBytes) - 1 }), ["tasks111", "steps222"]);
    assert.deepEqual(planEviction([row("steps222", 1, stepsBytes), row("tasks111", 2, many)], { budgetBytes: Math.min(many, stepsBytes) - 1 }), ["steps222", "tasks111"]);
});

// --- row 6: a task whose result is released, cancelled or withheld ---

test("row 6: a released task's result carries no picture on any event, in the task store or in either export", T, async () => {
    const r = await settled({ taskNotifyOnly: true });
    const t = r.detach();
    t.finish({ text: "drew it", image: PNG });
    assert.ok(await until(async () => (await r.logOf()).some((e) => e.subsystem === "task" && e.kind === "parked"), "the result parked"));
    assert.deepEqual(says(r), [], "a parked result drew an event");
    const row = () => (r.bg.sessionStore[`ml_tasks:${r.hash}`] ?? []).find((x) => x.id === t.id);
    assert.equal(row()?.image, PNG, "positive control: the parked row holds the picture");
    const port = r.bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar.html" });
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.release", session: { runtime: "local", hash: r.hash } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 1)), "the release answered");
    assert.equal(plain(port.messages.find((m) => m.type === "result" && m.id === 1).result)?.ok, true);
    for (let i = 0; i < 20; i++) await tick();
    const after = row();
    assert.ok(after, "the released row is still there, its result undelivered");
    assert.equal(JSON.stringify(after).includes(PNG), false, "the released row kept the picture");
    assert.equal("image" in after || "imageKey" in after, false);
    assert.ok(JSON.stringify(after).includes("drew it"), "the released row kept its text");
    assert.deepEqual(says(r).filter((s) => "image" in s), [], "an event after release carried a picture");
    // The released result is delivered to the next turn with its text and no picture.
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "what happened", surface: "hud" });
    assert.ok(await until(() => says(r).length === 1 && !r.live() && !r.starting()), "the next turn read the released result");
    const say = says(r)[0];
    assert.match(say.text, /drew it/);
    assert.equal("image" in say, false, "the released result's event carried a picture");
    assert.equal(JSON.stringify(r.lastBody()).includes(PNG), false, "the released picture reached the model");
    const h = "rtaskpicrel";
    onDebug(agentStart(h, "build it", "m"));
    for (const s of says(r)) onDebug({ ...s, save: false, session: { hash: h, turn: 0 } });
    const s = sessionMap.get(h);
    assert.deepEqual(serializeSession(s).images, []);
    assert.equal(sessionToJson(s).session.messages.some((m) => m?.images?.length), false);
    assert.match(serializeSession(s).md, /drew it/);
});

test("row 6: a cancelled task's late result with a picture is dropped: no event, no stored picture, no export picture", T, async () => {
    const r = await settled();
    const t = r.detach();
    const port = r.bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar.html" });
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.release", session: { runtime: "local", hash: r.hash } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 1)), "the release answered");
    assert.equal(plain(port.messages.find((m) => m.type === "result" && m.id === 1).result)?.ok, true);
    assert.ok(await until(async () => (await r.logOf()).some((e) => e.subsystem === "task" && e.kind === "cancelled"), "the task was cancelled"), "the task was cancelled");
    t.finish({ text: "late picture", image: PNG });
    assert.ok(await until(async () => (await r.logOf()).some((e) => e.subsystem === "task" && e.kind === "dropped" && e.reason === "late-result"), "the late result was recorded as dropped"));
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(says(r), [], "a cancelled task drew a result event");
    assert.equal(JSON.stringify(r.bg.sessionStore).includes(PNG), false, "the picture was stored");
    assert.equal(r.events().some((e) => e?.kind === "agent-task-say"), false);
    const h = "rtaskpiccancel";
    onDebug(agentStart(h, "build it", "m"));
    for (const say of says(r)) onDebug({ ...say, save: false, session: { hash: h, turn: 0 } });
    const s = sessionMap.get(h);
    assert.deepEqual(serializeSession(s).images, []);
    assert.equal(sessionToJson(s).session.messages.some((m) => m?.images?.length), false);
});

test("row 6: a withheld result (released before a turn read it, or its stored image gone) hands the surfaces no picture when the model finally reads it", T, async () => {
    const run = () => `run-image-${++shown}`;
    const storedRow = (r, id) => (session[`ml_tasks:${r}`] ?? []).find((x) => x.id === id);
    const valuesOf = async (r) => (await globalThis.__mlValues.rows()).filter((v) => v.sessions.includes(r));
    const waitFor = async (f, what) => { for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } assert.fail(`never: ${what}`); };
    const task = (runId) => {
        let end;
        const settled = new Promise((r) => { end = r; });
        const id = detachTask(runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 1, ref: { kind: "sh" },
            exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", tailAbsent: "", settled } });
        return { id, end };
    };
    const ended = async (runId, outcome) => {
        const t = task(runId);
        t.end({ status: "done", text: "drew it", result: null, ...outcome });
        await waitFor(() => storedRow(runId, t.id)?.status === "done", "the row is stored as ended");
        return t.id;
    };
    const pictures = (runId) => {
        runInboxes.set(runId, { tabId: 7, queue: [] });
        const got = [];
        openTasks(runId, (_text, id, _end, picture) => got.push([id, picture]));
        for (const m of [...runInboxes.get(runId).queue]) taskDrained(runId, m.task, m.text, m.images?.[0]);
        runInboxes.delete(runId);
        return got;
    };
    const restart = async (runId) => { dropAllTaskMemory(); await hydrateTasks(runId); for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
    const over = async (runId) => { budgetMB = 50; room = Infinity; await endTasks(runId); releaseSessionValues(runId); await waitFor(async () => !(await valuesOf(runId)).length, "the run's values are released"); };
    const large = `data:image/png;base64,${"A".repeat(100_000 - 22)}`;
    const kept = run(), gone = run(), released = run();
    try {
        const k = await ended(kept, { image: PNG });
        assert.deepEqual(pictures(kept), [[k, PNG]], "positive control: a result with its image hands it over");
        // Stored outside the row and evicted before a worker reads it back.
        const b = await ended(gone, { image: large });
        assert.ok(storedRow(gone, b).imageKey, "positive control: the large picture was stored outside the row");
        await releaseFileKeys(gone, [storedRow(gone, b).imageKey]);
        await restart(gone);
        assert.match(storedRow(gone, b).text, /Its image is no longer kept\./);
        assert.equal("imageKey" in storedRow(gone, b) || "image" in storedRow(gone, b), false);
        const picsGone = pictures(gone);
        assert.deepEqual(picsGone, [[b, undefined]], "the surfaces were handed the picture of a withheld result");
        // Ended, released with the row kept, and handed over by the next turn.
        const c = await ended(released, { image: PNG });
        await endTasks(released, "released:person", { keepUndelivered: true });
        assert.ok(storedRow(released, c).releasedAt, "the kept row is stored as released");
        assert.equal("imageKey" in storedRow(released, c) || "image" in storedRow(released, c), false);
        assert.match(storedRow(released, c).text, /drew it/);
        const picsReleased = pictures(released);
        assert.deepEqual(picsReleased, [[c, undefined]]);
        const h = "rtaskpicwithheld";
        onDebug(agentStart(h, "build it", "m"));
        for (const [id, picture] of picsGone) onDebug(taskSay(h, { task: id, image: picture, text: `[task ${id} done after 1 s: drew it Its image is no longer kept.]` }));
        for (const [id, picture] of picsReleased) onDebug(taskSay(h, { task: id, image: picture, text: `[task ${id} done after 1 s: drew it]` }));
        const s = sessionMap.get(h);
        assert.deepEqual(serializeSession(s).images, []);
        assert.equal(sessionToJson(s).session.messages.some((m) => m?.images?.length), false);
        assert.equal(serializeSession(s).md.includes("Its image is no longer kept."), true);
    } finally {
        await over(kept);
        await over(gone);
        await over(released);
    }
});

// --- row 7: privacy mode ---

test("row 7: a task that ends while its tab is covered starts no turn, so neither its text nor its picture reaches an event or the model", T, async () => {
    const r = await settled();
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await new Promise((res) => setTimeout(res, 50));
    r.detach().finish({ text: "Returned an image.", image: PNG });
    assert.ok(await until(async () => (await r.logOf()).some((e) => e.kind === "not-started" && e.reason === "privacy")), "the covered tab stopped the turn");
    await new Promise((res) => setTimeout(res, 100));
    assert.deepEqual(says(r), []);
    assert.equal(r.events().some((e) => e?.kind === "agent-task-say" && JSON.stringify(e).includes(PNG)), false);
    assert.equal(r.completions().length, 1);
    assert.equal(sentPictures(r.lastBody()).includes(PNG), false, "the picture reached the model with no turn started");
});

test("row 7: a result a live turn reads after its tab was covered goes to the event and the model alike: the picture follows the text", T, async () => {
    const { r, release } = await liveStartedTurn();
    const before = says(r).length;
    // The answer the turn is waiting on calls a tool, so there is a next step to read the inbox at.
    r.hold.reply = [{ content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "pageInfo", arguments: "{}" } }] }];
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await new Promise((res) => setTimeout(res, 50));
    r.detach().finish({ text: "Returned an image.", image: PNG });
    await new Promise((res) => setTimeout(res, 50));
    release();
    assert.ok(await until(() => says(r).length === before + 1), "the live turn read the task's result after the cover");
    const say = says(r).at(-1);
    assert.match(say.text, /Returned an image\./);
    assert.equal(say.image, PNG, "the picture went where the text went");
    assert.ok(await until(() => sentPictures(r.lastBody()).includes(PNG)), "the model was given the picture with the text");
    for (const s of says(r)) assert.equal("image" in s && !s.text, false, "an event with no result text carried a picture");
});

// --- row 8: two runs holding tasks of the same id ---

test("row 8: with two runs holding tasks of the same id, each run's task picture stays in its own session and exports", () => {
    const a = `rtaskpicA${++shown}`, b = `rtaskpicB${++shown}`;
    onDebug(agentStart(a, "run A", "m"));
    onDebug(agentStart(b, "run B", "m"));
    onDebug(taskSay(a, { task: "same", image: PNG_A, text: "run A's result" }));
    onDebug(taskSay(b, { task: "same", image: PNG_B, text: "run B's result" }));
    assert.deepEqual(sessionMap.get(a).says[0].images, [PNG_A]);
    assert.deepEqual(sessionMap.get(b).says[0].images, [PNG_B]);
    const ea = serializeSession(sessionMap.get(a)), eb = serializeSession(sessionMap.get(b));
    assert.equal(JSON.stringify(ea).includes(PNG_B), false, "run A's export held run B's picture");
    assert.equal(JSON.stringify(eb).includes(PNG_A), false, "run B's export held run A's picture");
    assert.equal(ea.md.includes("run A's result"), true);
    assert.equal(eb.md.includes("run B's result"), true);
    assert.deepEqual(sessionToJson(sessionMap.get(a)).session.messages.filter((m) => m.task).map((m) => m.images), [[PNG_A]]);
    assert.deepEqual(sessionToJson(sessionMap.get(b)).session.messages.filter((m) => m.task).map((m) => m.images), [[PNG_B]]);
});

test("row 8: two worker runs, each finishing a task with its own picture, share no event's image", T, async () => {
    const ra = await settled(), rb = await settled();
    ra.detach().finish({ text: "run A's result", image: PNG_A });
    rb.detach().finish({ text: "run B's result", image: PNG_B });
    assert.ok(await until(() => says(ra).length === 1 && says(rb).length === 1), "both results were read");
    const sa = says(ra)[0], sb = says(rb)[0];
    assert.equal(sa.image, PNG_A);
    assert.equal(sb.image, PNG_B);
    assert.equal(sa.id, ra.hash);
    assert.equal(sa.session.hash, ra.hash);
    assert.equal(sb.id, rb.hash);
    assert.equal(sb.session.hash, rb.hash);
    assert.equal(JSON.stringify(sa).includes(PNG_B), false);
    assert.equal(JSON.stringify(sb).includes(PNG_A), false);
    onDebug(agentStart("runA", "build it", "m"));
    onDebug(agentStart("runB", "build it", "m"));
    onDebug({ ...sa, save: false, session: { hash: "runA", turn: 0 } });
    onDebug({ ...sb, save: false, session: { hash: "runB", turn: 0 } });
    assert.deepEqual(sessionMap.get("runA").says[0].images, [PNG_A]);
    assert.deepEqual(sessionMap.get("runB").says[0].images, [PNG_B]);
});

// --- row 9: a pin of the stated limit (SECRET_HANDLES.md: images go unchanged) ---

// pin: SECRET_HANDLES.md states images go unchanged and are not decoded; the task's picture adds no new reader — the same
// person's surfaces and exports a step image reaches, and no page event.
test("row 9: a registered secret's value inside a task's picture goes unchanged, on the same surfaces and exports a step's picture reaches", T, async () => {
    const MARK = "SECRETVALUE0123456789";
    const secretPng = "data:image/png;base64," + Buffer.concat([Buffer.from(PNG_SIG), Buffer.from(MARK), Buffer.alloc(21, 0x41)]).toString("base64");
    const r = await settled({}, { local: { ml_secret_registry: [{ name: "TOKEN", value: MARK }] } });
    r.detach().finish({ text: `saw ${MARK}`, image: secretPng });
    assert.ok(await until(() => says(r).length === 1, 800), "the result was read");
    const say0 = says(r)[0];
    assert.ok(say0.text.includes("[REDACTED:TOKEN]"), `the text was scrubbed: ${say0.text}`);
    assert.equal(say0.text.includes(MARK), false);
    assert.equal(say0.image, secretPng, "the task picture was scrubbed or dropped");
    assert.equal(JSON.stringify(r.lastBody()).includes(MARK), false, "the secret reached the model in text");
    assert.ok(sentPictures(r.lastBody()).includes(secretPng), "the model was given the picture as the person's surfaces are");

    const h = `rtaskpicsecret${++shown}`;
    onDebug(agentStart(h, "build it", "m"));
    onDebug(agentStep(h, 1, { seq: 1, tool: "python_exec", arguments: { code: "1" }, result: "step", renderOut: { type: "python-out", image: secretPng } }));
    onDebug(taskSay(h, { image: secretPng, text: SAID }));
    const s = sessionMap.get(h);
    assert.equal(s.says[0].images[0], secretPng, "the task picture was scrubbed");
    assert.equal(s.steps[0].renderOut.image, secretPng, "control: a step's image is not scrubbed either");
    const { md, images } = serializeSession(s);
    assert.ok(md.includes("![image from task t1a2b3c](images/say-0-task-img.png)"));
    assert.equal(images.length, 2, "both pictures are sidecars");
    const sidecar = images.find((i) => i.name === "images/say-0-task-img.png");
    assert.ok(sidecar, "the task picture made a sidecar");
    assert.ok(Buffer.from(sidecar.bytes).toString("utf8").includes(MARK), "the image's bytes went unchanged: the secret was not decoded and removed");
    assert.deepEqual(sessionToJson(s).session.messages.find((m) => m.task).images, [secretPng], "the JSON export keeps the picture unchanged");
    assert.ok(sessionToHtml(s, "t").includes(secretPng), "the HTML export keeps the picture unchanged");

    const dom = await drawn(`rtaskpicsecretdom${++shown}`, { image: secretPng, text: SAID });
    assert.deepEqual(dom.line, [secretPng], "the transcript draws it as a step's image");
    assert.deepEqual(dom.bubble, [secretPng], "the dev view draws it as a step's image");
    assert.deepEqual(dom.all, [secretPng, secretPng], "the same person's surfaces, and no other image");

    const page = { tab: { id: 7, url: "https://site.example/page", title: "Site" }, url: "https://site.example/page", origin: "https://site.example", frameId: 0 };
    const dump = plain(await r.bg.send({ type: "DUMP_EVENTS" }, page));
    const ds = JSON.stringify(dump);
    assert.equal(ds.includes(secretPng), false, "the page's event dump carried the task picture");
    assert.equal(ds.includes(MARK), false, "the page's event dump carried the secret");
    assert.equal(ds.includes("agent-task-say"), false, "the page's event dump carried the task event");
});

// --- row 10: the event as relayed to the page's own surfaces ---

test("row 10: the task event reaches the tab's page surfaces with its picture exactly where a step's picture is carried", T, async () => {
    const r = await settled();
    const panel = r.bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const feed = () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    r.detach().finish({ text: "Returned an image.", image: PNG });
    assert.ok(await until(() => says(r).length === 1), "the task result was read");
    const toTab = r.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    assert.equal(toTab.find((e) => e?.kind === "agent-task-say" && e.id === r.hash)?.image, PNG, "the tab page surface's task event lost the picture");
    const otherTabs = r.bg.tabMessages.filter(([t, m]) => t !== 7 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === r.hash);
    assert.deepEqual(otherTabs, [], "a task event went to another tab");
    assert.ok(await until(() => feed().some((e) => e?.kind === "agent-task-say" && e?.id === r.hash), 200), "the devtools panel's feed carried the event");
    assert.equal(feed().filter((e) => e?.kind === "agent-task-say" && e?.id === r.hash).at(-1)?.image, PNG, "the devtools panel's feed lost the picture");
    // The page's own script cannot read a worker run's task event.
    const page = { tab: { id: 7, url: "https://site.example/page", title: "Site" }, url: "https://site.example/page", origin: "https://site.example", frameId: 0 };
    const dump = plain(await r.bg.send({ type: "DUMP_EVENTS" }, page));
    assert.equal(JSON.stringify(dump).includes(PNG), false, "the page's event dump carried the task picture");
    assert.equal(JSON.stringify(dump).includes("agent-task-say"), false, "the page's event dump carried the task event");

    // A page-built run's step with a renderOut image: the same relay carries the step's picture, and the page sees it.
    const stepRun = await pageRunWithStepImage();
    const stepToTab = stepRun.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    assert.equal(stepToTab.filter((e) => e?.kind === "agent-step" && e.id === stepRun.hash && e.renderOut).at(-1)?.renderOut?.image, STEP_PNG, "control: the step's picture reaches the same page surface");
    const stepDump = plain(await stepRun.bg.send({ type: "DUMP_EVENTS" }, stepRun.sender));
    assert.equal(JSON.stringify(stepDump).includes(STEP_PNG), true, "control: the page's own run hands its page the step's picture");
});

/** A page-built run on tab 7 whose one step's renderOut carries an image (the page answers its own tool call). */
async function pageRunWithStepImage() {
    let n = 0, bg, hash;
    bg = loadBackground({
        siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_schema: 2, ml_site_always: ["https://site.example"], ml_site_selfapprove: ["https://site.example"] },
        openTabs: [{ id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (n++ === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "probe", arguments: "{}" } }] } }] });
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "looked", renderOut: { type: "look", image: STEP_PNG, output: "a page", label: "the screen" } };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: "https://site.example/page" });
    hash = "pagerun1";
    const sender = { tab: { id: 7, url: "https://site.example/page" }, url: "https://site.example/page", origin: "https://site.example", frameId: 0, documentId: "doc-1" };
    const tool = { name: "probe", description: "probe", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] };
    void bg.send({ type: "START_RUN", payload: { runId: hash, task: "probe", systemPrompt: "sys", tools: [tool], model: "m", think: null, maxSteps: 10, surface: "off", toolTokens: true,
        rebuild: { toolNames: ["probe"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, sender);
    const ended = () => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash);
    for (let i = 0; i < 4000 && !ended(); i++) await tick();
    return { bg, hash, sender };
}

// --- row 11: what the hub and a paired phone receive, asserted on the sent frame ---

test("row 11: a paired phone receives a task result's picture on the sent frame as it receives a step's image: the same bytes when it fits, nothing and omitted:images when it does not", T, async () => {
    const { device } = await import("./fixtures/hub-harness.mjs");
    const { generateIdentity } = await import("../src/hub/keys.ts");
    const { ChannelKey, StreamReader } = await import("../src/hub/seal.ts");
    const { Kind, Role } = await import("../src/hub/wire.ts");
    const { SessionPublisher } = await import("../src/hub/runtime/session-publisher.ts");
    const { decodeStreamFrame } = await import("../src/hub/runtime/session-relay.ts");
    const LIMIT = 64 * 1024;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [];
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now);
    const picture = (n) => pngBytes(n);
    let cursor = 0;
    for (const n of [1_000, 80_000]) {
        for (const event of [
            { kind: "agent-step", step: 1, seq: 1, tool: "python_exec", renderOut: { type: "python-out", image: picture(n) } },
            { kind: "agent-task-say", task: "t1", text: "Returned an image.", image: picture(n) },
        ]) {
            await pub.publish("aaaa0011", { type: "event", v: 1, session: { runtime: "rt", hash: "aaaa0011" }, epoch: "w1.0", cursor: ++cursor, event: { id: "aaaa0011", ts: 1, save: true, session: { hash: "aaaa0011", turn: 0 }, ...event } });
        }
    }
    const s = pub["sessions"].get("s:aaaa0011");
    const reader = new StreamReader({ publisher: rt.principal, publisherKey: rt.identity.publicKey, channel: s.events, key: s.key, fromCounter: 1 });
    const sent = [];
    for (const f of frames) sent.push(decodeStreamFrame((await reader.open(f)).batch).event);
    assert.deepEqual(sent.map((e) => [e.kind, e.kind === "agent-step" ? e.renderOut?.image : e.image, e.omitted]), [
        ["agent-step", picture(1_000), undefined], ["agent-task-say", picture(1_000), undefined],
        ["agent-step", undefined, ["images"]], ["agent-task-say", undefined, ["images"]],
    ]);
});

// --- row 12: the JSON export and our own viewer ---

test("row 12: the JSON export holds every refused shape as inert text or drops it, as a step's, and our viewer draws and fetches nothing", T, async () => {
    const h = "rtaskpicviewer";
    onDebug(agentStart(h, "build it", "m"));
    const refused = Object.values(REFUSED);
    for (let i = 0; i < refused.length; i++) {
        onDebug(agentStep(h, i + 1, { seq: i + 1, tool: "python_exec", arguments: { code: "1" }, result: `step ${i}`, renderOut: { type: "python-out", image: refused[i] } }));
    }
    onDebug(agentStep(h, refused.length + 1, { seq: refused.length + 1, tool: "python_exec", arguments: { code: "1" }, result: "step svg", renderOut: { type: "python-out", image: `data:image/svg+xml;base64,${SVG_SCRIPT}` } }));
    onDebug(agentStep(h, refused.length + 2, { seq: refused.length + 2, tool: "python_exec", arguments: { code: "1" }, result: "step png", renderOut: { type: "python-out", image: PNG } }));
    onDebug(taskSay(h, { image: `data:image/png;base64,${SVG_SCRIPT}`, text: SAID }));
    onDebug(taskSay(h, { image: "https://evil.test/a.png", task: "t2", text: SAID }));
    onDebug(taskSay(h, { image: PNG, task: "t3", text: SAID }));
    const json = sessionToJson(sessionMap.get(h));
    const tasks = json.session.messages.filter((m) => m.task);
    assert.equal(tasks[0].images, undefined, "the PNG-typed SVG bytes were exported as a picture");
    assert.equal(tasks[1].images, undefined, "an https URL was exported as a picture");
    assert.deepEqual(tasks[2].images, [PNG], "control: the one admitted picture is exported");
    for (const m of tasks) assert.equal(m.text, SAID, "the text stays");
    const steps = json.session.steps;
    assert.equal(steps.length, refused.length + 2, "control: every step is in the export");
    for (let i = 0; i <= refused.length; i++) {
        assert.equal(steps[i].renderOut?.image, undefined, `step ${i} exported a refused picture`);
        assert.equal(steps[i].imageRefused, "type", `step ${i} does not say a picture was left out`);
    }
    assert.equal(steps[refused.length + 1].renderOut?.image, PNG, "control: a step's admitted picture is exported");
    assert.equal(steps[refused.length + 1].imageRefused, undefined, "control: an admitted picture is not called refused");
    const exported = JSON.stringify(json);
    for (const [shape, value] of Object.entries(REFUSED)) {
        assert.equal(exported.includes(JSON.stringify(value).slice(1, -1)), false, `the export holds ${shape}`);
    }

    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    const win = dom.window;
    const prev = { window: globalThis.window, document: globalThis.document, Node: globalThis.Node, HTMLElement: globalThis.HTMLElement };
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, HTMLElement: win.HTMLElement });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => {} }, platform: "Test" } });
    try {
        const { h: ph, render } = require("preact");
        const JT = await import("../src/sidebar/transcript/json-tree.tsx");
        const host = win.document.getElementById("root");
        render(ph(JT.JsonNode, { v: json, allOpen: true }), host);
        await tick();
        const found = [...host.querySelectorAll("*")];
        assert.ok(found.length > 0, "the viewer drew the export");
        for (const tag of ["img", "svg", "script", "iframe", "object", "embed", "link", "video", "audio", "source", "form"]) {
            assert.equal(host.querySelectorAll(tag).length, 0, `the viewer rendered a <${tag}>`);
        }
        for (const el of found) {
            for (const name of el.getAttributeNames()) {
                assert.equal(/^(src|href|srcset|srcdoc|poster|background|formaction|xlink:href|data)$|^on/i.test(name), false, `the viewer set ${name} on <${el.tagName.toLowerCase()}>`);
            }
        }
        assert.equal(win.document.querySelectorAll("img").length, 0);
        const text = host.textContent;
        assert.ok(text.includes("Returned an image."), "the text does not show");
        assert.equal(text.includes("evil.test"), false, "a refused address is drawn in the viewer");
        assert.equal(text.includes("PHNjcmlwdD4"), false, "a refused data URL is drawn in the viewer");
        assert.ok(text.includes("imageRefused"), "the export does not say a step's picture was left out");
    } finally {
        Object.assign(globalThis, prev);
        if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc); else delete globalThis.navigator;
        dom.window.close();
    }
});

// --- upgrade rows ---

test("UPGRADE: a stored event with no picture reads as before; one stored with a picture shows its text to a reader of the old fields", () => {
    const before = reduced({}), after = reduced({ image: PNG });
    assert.equal("images" in before.says[0], false);
    assert.equal("omitted" in before.says[0], false);
    assert.deepEqual(serializeSession(before).images, []);
    assert.ok(serializeSession(before).md.includes(SAID));
    const { images: _images, ts: _a, ...old } = after.says[0];
    const { ts: _b, ...was } = before.says[0];
    assert.deepEqual(old, was, "the picture changed something an older reader reads");
    assert.ok(serializeSession(after).md.includes(SAID), "an old reader still shows the text");
    assert.equal(sessionToJson(after).session.messages.find((m) => m.task).text, SAID);
});

test("UPGRADE: an agent-task-say event stored before the field (no image key) is drawn as today, and one with an unknown image field still shows its text", async () => {
    const h = "rtaskpicold";
    onDebug(agentStart(h, "build it", "m"));
    const { image: _i, ...stored } = taskSay(h, { text: SAID, image: PNG });
    onDebug(stored);
    const s = sessionMap.get(h);
    assert.equal("images" in s.says[0], false);
    assert.equal(s.says[0].text, SAID);
    const old = await drawn("rtaskpicupgradeold", {});
    assert.ok(old.text.includes(SAID), "the stored text is shown");
    assert.deepEqual(old.all, []);
    const { all, text } = await drawn("rtaskpicupgrade", { image: PNG });
    assert.ok(text.includes(SAID), "the stored text is shown with the new field present");
    assert.deepEqual(all, [PNG, PNG]);
});

// --- the worker harness (`settled`, as tests/task-starts-turn.test.mjs) ---

const SITE_URL = "https://site.example/page";

/** A worker-built run on tab 7 whose first turn has ended. `hold.adopt` (a promise) holds the page's answer to an adopt;
 *  `hold.model` holds the model's next answer. */
async function settled(config = {}, more = {}, { firstTurnLive = false } = {}) {
    const hold = { adopt: null, model: null };
    // The first turn held at its model call: the run is live and has not settled once (no bgRuns entry yet).
    if (firstTurnLive) hold.model = new Promise((res) => { hold.releaseModel = () => { hold.model = null; res(); }; });
    const openTabs = [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...config },
        openTabs, ...more,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (hold.model) await hold.model;
            return jsonResponse({ choices: [{ message: hold.reply?.shift() ?? { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") { if (hold.adopt) await hold.adopt; return { pageInfo: "" }; }
            return undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    const events = () => bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    const turns = () => events().filter((e) => e?.kind === "agent-result" && e.id === hash).length;
    const completions = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const lastBody = () => completions().at(-1)?.body;
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const starting = () => bg.context.__mlRunStateForTest().starting.includes(hash);
    const idle = (n) => () => turns() >= n && !live() && !starting();
    if (!firstTurnLive) assert.ok(await until(idle(1)), "the first turn settles");
    else assert.ok(await until(live), "the first turn is live");
    const logOf = async () => (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash);
    const notes = () => events().filter((e) => e?.kind === "agent-note").map((e) => e.text);
    const detach = () => bg.context.__mlDetachTaskForTest(hash, "ml.sh");
    return { bg, hash, hold, openTabs, events, turns, completions, lastBody, live, starting, idle, logOf, notes, detach };
}
const says = (r) => r.events().filter((e) => e?.kind === "agent-task-say");
const sentPictures = (body) => (body?.messages ?? []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p) => p.type === "image_url").map((p) => p.image_url.url);

/** The person's word reaches a LIVE started turn (as task-starts-turn.test.mjs `liveStartedTurn`). */
async function liveStartedTurn() {
    const r = await settled();
    let release;
    r.hold.model = new Promise((res) => { release = res; });
    r.detach().finish({ text: "built" });
    assert.ok(await until(() => r.live() && r.completions().length === 2), "the started turn is live, at its model call");
    assert.equal(r.bg.sessionStore[`ml_task_chain:${r.hash}`], 1);
    return { r, release };
}
