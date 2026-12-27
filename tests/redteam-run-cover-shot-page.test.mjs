// redteam-run-cover-shot-page.test.mjs — the red-team pass for privacy mode judged by the RUN on a worker screenshot
// and page read (src/sw/worker-vision.ts, src/sw/worker-vision-host.ts, src/sw/worker-page-read.ts; PRIVACY_MODE.md,
// gates "capture" and "delegate"): a run whose page the switch holds under another tab must be refused a look, a
// locate and a fetch_url session render with the one fixed sentence, and the covered tab asked nothing on the way.
// Driven through the built worker's test hook `__mlWorkerVisionForTest` and a worker-built run over the real origin
// gate, with the page played by `onTabMessage`, `onCaptureTab` and `onDebuggerCommand`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { pageGeometry, answerGeometry } from "../src/dom/page-geometry.ts";
import { GEOMETRY_UNREACHABLE } from "../src/sw/geometry-check.ts";
import { wireCall } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const P = await import("../src/sw/sw-privacy.ts");
const PRIVACY_REFUSAL = P.PRIVACY_REFUSAL;

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const tick = () => new Promise((r) => setTimeout(r, 0));
const SITE_URL = "https://site.example/report";
const SITE = { id: 3, windowId: 1, active: true, url: SITE_URL, title: "Report" };
const config = (o = {}) => ({ chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: false, ...o });
const REFUSED = `Error: ${PRIVACY_REFUSAL}`;

// --- the switch: the run's page is held under another tab ---
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** The run was placed on SITE_URL; the switch holds that page's hash under tab 77, not the run's tab 3. */
const HELD_RUN_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf(SITE_URL) }, pending: [] });
const HELD_OTHER_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf("https://other.example/x") }, pending: [] });
const LISTED_TAB = () => ({ all: false, tabs: [3], urls: {}, pending: [] });
const OFF = () => ({ all: false, tabs: [], urls: {}, pending: [] });
const hold = (shape) => ({ privacyModeSalt: SALT, privacyMode: shape });

// --- a PNG with a size and a tag ---

/** A PNG's signature + IHDR for a `w`×`h` image, plus `tag` so shots of different sources tell apart. */
function png(w, h, tag = "") {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${Buffer.concat([b, Buffer.from(tag)]).toString("base64")}`;
}
const RUN_PNG = png(1024, 768, "RUN-PNG");
const COVER_MARK = "COVERED-SHOT-MARKER";
const COVER_MARK_B64 = Buffer.from(COVER_MARK).toString("base64");
const COVERED_PNG = png(1024, 768, COVER_MARK);

// --- a raster that draws nothing ---

/** A Raster with no pixels: decode accepts any data URL, the 2D context records nothing, encode mints a token. */
function blankRaster() {
    let n = 0;
    const ctx = new Proxy({}, {
        get(t, p) {
            if (p in t) return t[p];
            if (p === "getImageData") return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h });
            if (p === "measureText") return (s) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            if (typeof p === "symbol") return undefined;
            return () => {};
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return {
        decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }),
        canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }),
        encode: async () => `data:image/png;base64,RASTER${++n}`,
    };
}

// --- the page: a jsdom document with a Save and a Delete button ---

/** Put the page on the globals the page geometry reads for `fn`. */
async function onPage(fn) {
    const dom = new JSDOM(`<!doctype html><html><body><button id="save">Save</button><button id="del">Delete</button></body></html>`, { pretendToBeVisual: true });
    const win = dom.window, doc = win.document;
    const placed = [];
    const rect = (r) => ({ ...r, right: r.left + r.width, bottom: r.top + r.height });
    for (const [sel, r] of [["#save", { left: 300, top: 200, width: 120, height: 40 }], ["#del", { left: 500, top: 200, width: 120, height: 40 }]]) {
        const el = doc.querySelector(sel);
        el.getBoundingClientRect = () => ({ ...rect(r), x: r.left, y: r.top, toJSON() {} });
        el.getClientRects = () => [el.getBoundingClientRect()];
        placed.push(el);
    }
    doc.elementFromPoint = (x, y) => placed.find((el) => { const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }) || doc.body;
    doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y)];
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 2000, configurable: true });
    win.scrollTo = () => {};
    const globals = { window: win, document: doc, getComputedStyle: win.getComputedStyle.bind(win), Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, ShadowRoot: win.ShadowRoot, NodeFilter: win.NodeFilter, HTMLIFrameElement: win.HTMLIFrameElement, HTMLImageElement: win.HTMLImageElement, CSS: win.CSS, location: win.location };
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try { return await fn(); }
    finally {
        for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        win.close();
    }
}

// --- the worker's vision host, wired to the page ---

const READER = { driverSees: false, visionModel: "reader-vl" };
const NATIVE = { driverSees: true, visionModel: "vlm-driver" };
const L_READER = { driverSees: false, visionModel: "reader-vl", groundingModel: null, groundingRange: 1000 };
const sq = (v) => Math.round(v * 1000 / 1024);
const gbox = (l, t, r, b) => `${sq(l)},${sq(t)},${sq(r)},${sq(b)}`;
/** A model that answers each of locate's prompts by its kind: a grounding box, a grid cell, a badge, a description. */
const answers = ({ box = gbox(305, 205, 415, 235), cell = "2", badge = "1", describe = "A blue Save button." } = {}) => (prompt) =>
    prompt.startsWith("Locate") ? box : prompt.startsWith("This image is divided") ? cell : prompt.startsWith("The screenshot has numbered badges") ? badge : describe;
/** The text prompt of a model request body (its last message's text). */
const promptIn = (body) => { const m = body.messages.at(-1); return typeof m.content === "string" ? m.content : m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n"); };

/**
 * The built worker with the run's tab 3 on SITE_URL (document `doc-3`), the switch as `before` sets it, its capture
 * `RUN_PNG`, and the page answering geometry with its real page geometry. `page(geometry)` answers first when given
 * (return undefined to fall through). Every message the worker sent the tab is in `bg.tabMessages`; every model call
 * in `chats`.
 */
function shotWorld({ cdp = false, reply = "ok", capture, debuggerCmd, onTabMessage } = {}) {
    const geo = pageGeometry();
    const chats = [];
    const bg = loadBackground({
        config: config({ cdp }),
        openTabs: [{ ...SITE }],
        onCaptureTab: capture ?? (async () => RUN_PNG),
        onDebuggerCommand: debuggerCmd ?? ((m) => (m === "Page.captureScreenshot" ? { data: RUN_PNG.split(",")[1] } : undefined)),
        onFetch: (c) => {
            if (c.body?.messages) chats.push(c.body);
            const text = typeof reply === "function" ? reply(promptIn(c.body)) : reply;
            return jsonResponse({ model: "reader-vl", choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 1 } });
        },
        onTabMessage: async (_tabId, msg) => {
            const own = onTabMessage ? await onTabMessage(_tabId, msg) : undefined;
            if (own !== undefined) return own;
            if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
            if (msg.type !== "RUN_TOOL_IN_PAGE" || !msg.payload?.geometry) return undefined;
            const q = plain(msg.payload.geometry);
            const a = await answerGeometry(geo, q);
            return plain(a ? { result: "", geometry: a } : { result: "Error: unknown op" });
        },
    });
    bg.commit(3, { documentId: "doc-3", url: SITE_URL });
    const wv = bg.context.__mlWorkerVisionForTest;
    wv.seedRun("run-1", 3);
    const look = (args, vision = NATIVE, opts = {}) => wv.workerLook("run-1", 3, "doc-3", args, vision, () => SITE_URL, { raster: blankRaster(), ...opts });
    const locate = (args, vision = L_READER, opts = {}) => wv.workerLocate("run-1", 3, "doc-3", args, vision, () => SITE_URL, { raster: blankRaster(), ...opts });
    /** Every message the worker sent the run's tab: a shot-rect query, a geometry question or a page read. */
    const asked = () => bg.tabMessages.filter(([tab, m]) => tab === 3 && (m.type === "SHOT_RECTS" || (m.type === "RUN_TOOL_IN_PAGE" && (m.payload?.geometry || m.payload?.pageRead)))).map(([, m]) => plain(m));
    return { bg, wv, look, locate, asked, chats };
}

/** The refusal a covered run's vision call must be: the fixed sentence, no image, the tab asked nothing, no capture, no model call. */
function refusedQuietly(w, env, label) {
    assert.equal(env.result, REFUSED, `${label}: the model read ${JSON.stringify(String(env.result).slice(0, 180))}`);
    assert.equal(env.image, undefined, `${label}: an image was handed back`);
    assert.deepEqual(w.asked(), [], `${label}: a message reached the covered tab`);
    assert.deepEqual(w.bg.debuggerCalls, [], `${label}: the debugger was used on the covered tab`);
    assert.deepEqual(w.bg.captures, [], `${label}: the tab was captured`);
    assert.equal(w.chats.length, 0, `${label}: a vision model was called`);
}

/** The refused pixels appear in no storage the worker keeps and in no run-log record. */
async function pixelsNowhere(w, marker, label) {
    const log = await w.bg.context.__mlRunLog.all();
    for (const [name, v] of [["local storage", w.bg.localStore], ["session storage", w.bg.sessionStore], ["the run log", log]]) {
        assert.ok(!JSON.stringify(v).includes(marker), `${label}: the refused pixels are in ${name}`);
    }
}

const SHOT_ARGS = {};

// --- (item 5) a look or a locate of a covered run: the fixed sentence, and the tab asked nothing ---

test("RED TEAM: a look of a run whose page the switch holds under another tab is refused with the fixed sentence on the debugger capture path, and its tab is asked nothing", T, async () => {
    // guards: capture gate (worker-vision.ts captureRunTab/workerShot, worker-vision-host.ts shoot) judged by the run
    await onPage(async () => {
        const w = shotWorld({ cdp: true });
        w.bg.setLocal(hold(HELD_RUN_PAGE()));
        refusedQuietly(w, await w.look(SHOT_ARGS), "look, debugger");
    });
});

test("RED TEAM: a look of a run whose page the switch holds under another tab is refused with the fixed sentence on the tab capture path, and its tab is asked nothing", T, async () => {
    // guards: capture gate (worker-vision.ts captureRunTab/workerShot, worker-vision-host.ts shoot) judged by the run
    await onPage(async () => {
        const w = shotWorld({ cdp: false });
        w.bg.setLocal(hold(HELD_RUN_PAGE()));
        refusedQuietly(w, await w.look(SHOT_ARGS), "look, tab capture");
    });
});

test("RED TEAM: a locate of a run whose page the switch holds under another tab is refused with the fixed sentence on the debugger capture path, and its tab is asked nothing", T, async () => {
    // guards: capture gate (worker-vision.ts captureRunTab/workerShot, worker-vision-host.ts shoot) judged by the run
    await onPage(async () => {
        const w = shotWorld({ cdp: true, reply: answers() });
        w.bg.setLocal(hold(HELD_RUN_PAGE()));
        refusedQuietly(w, await w.locate({ description: "a blue button labelled Save", strategy: "marks" }), "locate, debugger");
    });
});

test("RED TEAM: a locate of a run whose page the switch holds under another tab is refused with the fixed sentence on the tab capture path, and its tab is asked nothing", T, async () => {
    // guards: capture gate (worker-vision.ts captureRunTab/workerShot, worker-vision-host.ts shoot) judged by the run
    await onPage(async () => {
        const w = shotWorld({ cdp: false, reply: answers() });
        w.bg.setLocal(hold(HELD_RUN_PAGE()));
        refusedQuietly(w, await w.locate({ description: "a blue button labelled Save", strategy: "marks" }), "locate, tab capture");
    });
});

test("RED TEAM: a look at an element of a run whose page the switch holds under another tab is refused with the fixed sentence, and its tab is asked nothing", T, async () => {
    // guards: capture gate (worker-vision.ts captureRunTab/workerShot, worker-vision-host.ts ask/send) judged by the run
    await onPage(async () => {
        const w = shotWorld({ cdp: false, reply: "A blue Save button." });
        w.bg.setLocal(hold(HELD_RUN_PAGE()));
        refusedQuietly(w, await w.look({ selector: "#save", question: "is it blue?" }, READER), "look at an element");
    });
});

test("a run covered while its screenshot is taken is refused with the fixed sentence, and the pixels are never handed back or kept", T, async () => {
    // guards: capture gate (worker-vision.ts workerShot: the check after the capture) judged by the run
    await onPage(async () => {
        for (const cdp of [false, true]) {
            let w;
            w = shotWorld({
                cdp,
                capture: async () => { w.bg.setLocal(hold(HELD_RUN_PAGE())); return COVERED_PNG; },
                debuggerCmd: (m) => { if (m === "Page.captureScreenshot") { w.bg.setLocal(hold(HELD_RUN_PAGE())); return { data: COVERED_PNG.split(",")[1] }; } return undefined; },
            });
            const env = await w.look(SHOT_ARGS, NATIVE);
            assert.equal(env.result, REFUSED, `cdp=${cdp}: the model read ${JSON.stringify(String(env.result).slice(0, 180))}`);
            assert.equal(env.image, undefined, `cdp=${cdp}: the covered document's pixels were handed back`);
            assert.ok(!JSON.stringify(env).includes(COVER_MARK_B64), `cdp=${cdp}: the covered document's pixels are in the envelope`);
            // Positive control: the capture was taken, and the cover began as it was.
            if (cdp) assert.ok(w.bg.debuggerCalls.some(([, , method]) => method === "Page.captureScreenshot"), `cdp=${cdp}: control, the debugger captured`);
            else assert.equal(w.bg.captures.length, 1, `cdp=${cdp}: control, the tab was captured`);
            assert.equal(w.chats.length, 0, `cdp=${cdp}: a vision model was called`);
            await pixelsNowhere(w, COVER_MARK_B64, `cdp=${cdp}`);
        }
    });
});

test("a switch holding the run's page hash with no usable salt covers the run: a look is refused with the fixed sentence", T, async () => {
    // guards: capture gate judged by the run (run-covered.ts runCovered: urlCovered fails closed with no usable salt)
    await onPage(async () => {
        for (const local of [{ privacyMode: HELD_RUN_PAGE() }, { privacyModeSalt: "short", privacyMode: HELD_RUN_PAGE() }]) {
            const w = shotWorld({ cdp: false });
            w.bg.setLocal(local);
            const env = await w.look(SHOT_ARGS);
            const label = JSON.stringify(Object.keys(local));
            assert.equal(env.result, REFUSED, `${label}: the model read ${JSON.stringify(String(env.result).slice(0, 180))}`);
            assert.deepEqual(w.asked(), [], `${label}: a message reached the covered tab`);
            assert.equal(w.bg.captures.length, 0, `${label}: the tab was captured`);
        }
    });
});

test("a run whose tab the switch lists is refused its look and its locate and its tab is asked nothing", T, async () => {
    // guards: capture gate judged by the run (run-covered.ts refuseIfRunCovered: coveredBy the listed tab)
    // pin: the tab-covered shot is asserted in tests/redteam-privacy-mode.test.mjs ("a shot of a covered tab never asks its shell for SHOT_RECTS and never attaches the debugger")
    await onPage(async () => {
        for (const cdp of [false, true]) {
            const w = shotWorld({ cdp, reply: answers() });
            w.bg.setLocal(hold(LISTED_TAB()));
            refusedQuietly(w, await w.look(SHOT_ARGS), `cdp=${cdp} look`);
            refusedQuietly(w, await w.locate({ description: "a blue button labelled Save", strategy: "marks" }), `cdp=${cdp} locate`);
        }
    });
});

test("a look and a locate of a run the switch does not cover return as before", T, async () => {
    // guards: capture gate judged by the run (run-covered.ts runCovered: an uncovered run is not refused)
    await onPage(async () => {
        for (const cdp of [false, true]) {
            for (const [label, shape] of [["switch off", OFF()], ["another page held", HELD_OTHER_PAGE()]]) {
                const w = shotWorld({ cdp, reply: answers() });
                w.bg.setLocal(hold(shape));
                const looked = await w.look(SHOT_ARGS);
                assert.equal(looked.image, RUN_PNG, `${label}, cdp=${cdp}: the run's own capture`);
                assert.notEqual(looked.result, REFUSED, `${label}, cdp=${cdp}: look refused`);
                const located = await w.locate({ description: "a blue button labelled Save", strategy: "marks" });
                assert.match(String(located.result), /Save/, `${label}, cdp=${cdp}: locate's result: ${String(located.result).slice(0, 160)}`);
                assert.notEqual(located.result, REFUSED, `${label}, cdp=${cdp}: locate refused`);
                assert.ok(!String(located.result).startsWith("Error:"), `${label}, cdp=${cdp}: locate's result: ${String(located.result).slice(0, 160)}`);
            }
        }
    });
});

// --- (item 6) a page read (fetch_url's session render) of a covered run ---
// pin: a run whose tab the switch lists reads as no page (gate 6), so fetch_url's session render is not taken; PRIVACY_MODE.md, "What it does not do": "It covers a TAB, not a site, in \"this tab\" ... a rendered or credentialed fetch of that site's URL is decided by the fetch gate as today" (gate 8: "all tabs" only). The tab-covered page read is asserted in tests/redteam-privacy-mode.test.mjs ("a page read that names a URL is refused on a covered tab before the tab's URL is compared").

/**
 * A worker-built run on `site` whose driver makes `calls` in order, each one tool call, then answers. `page(p, bg)`
 * answers the tab's RUN_TOOL_IN_PAGE sends (a `pageRead` included). `beforeCall[i]` runs as the model asks for call i
 * (before the call reaches the page); `afterCall[i]` runs as the model asks for call i+1 (after call i returned).
 * `cell[i]` is the `ml.table` source list a python_exec call reads. Returns what reached the tab, the sandbox, the
 * backend, each table answer, and what the driver was told.
 */
async function pageRun(calls, { site = SITE, page = () => undefined, before = () => {}, beforeCall = {}, afterCall = {}, cell = {} } = {}) {
    let reqs = 0, last = null;
    const sends = [], subs = [], answers = [], pyRuns = [];
    let bg;
    bg = loadBackground({
        config: config({ cdp: true }), siteGate: true, openTabs: [site],
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (!c.body?.tools?.length) { subs.push(c.body); return jsonResponse({ choices: [{ message: { content: "the reader says 42" } }] }); }
            last = c.body.messages;
            if (reqs > 0) afterCall[reqs - 1]?.(bg);
            const call = calls[reqs];
            beforeCall[reqs]?.(bg);
            const idx = reqs++;
            return call
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${idx + 1}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            pyRuns.push(plain(msg));
            const n = pyRuns.length - 1;
            for (const src of cell[n] ?? []) {
                const a = await wireCall(bg, plain(msg.wire), "table", [src]);
                answers.push({ src, ...a });
                if (a.error) return { ok: false, stdout: "", error: `MlError: ${a.error.message}` };
            }
            return { ok: true, value: "sandbox ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            const r = await page(p, bg);
            return r !== undefined ? r : { result: "FROM THE PAGE" };
        },
    });
    before(bg);
    await bg.context.__mlStartUserRunForTest(site.id, { task: "read the report", surface: "hud" });
    for (let i = 0; i < 4000 && reqs < calls.length + 1; i++) await tick();
    await new Promise((r) => setTimeout(r, 30));
    const sent = bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => plain(m.payload)).filter((p) => !p.finish && !p.renderOnly && !p.precheck && !p.readonlyTry);
    return {
        bg, subs, sends: sent, answers, pyRuns,
        toolResults: (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
        result: (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n"),
        reads: () => sent.filter((p) => p.pageRead).map((p) => p.pageRead),
    };
}

const READ_CALL = { name: "fetch_url", args: { url: SITE_URL, credentials: true, rendered: true, ask: "what is the total?" } };
const COVER_DOC_MARK = "PAGE-COVER-SECRET";
const OPEN_DOC_MARK = "PAGE-OPEN-SECOND";
const COVER_DOC = `<!DOCTYPE html>\n<html><body><h1>Report</h1><p>${COVER_DOC_MARK}</p></body></html>`;
const OPEN_DOC = `<!DOCTYPE html>\n<html><body><h1>Report</h1><p>${OPEN_DOC_MARK} Total: 42</p></body></html>`;
const docRead = (html) => ({ result: "", pageRead: { html } });

test("RED TEAM: a fetch_url session render of a covered run is refused with the fixed sentence and its tab is asked nothing", T, async () => {
    // guards: delegate gate (worker-page-read.ts ask: refuseIfRunCovered before the page is asked)
    const w = await pageRun([READ_CALL], { beforeCall: { 0: (bg) => bg.setLocal(hold(HELD_RUN_PAGE())) }, page: () => docRead(OPEN_DOC) });
    assert.equal(w.toolResults[0], REFUSED, `the model read ${JSON.stringify(String(w.toolResults[0]).slice(0, 180))}`);
    assert.deepEqual(w.reads(), [], "the covered page was asked for its document");
    assert.equal(w.subs.length, 0, "a reader model was called");
});

test("RED TEAM: a covered run's session render of a page its tab has moved away from is refused with the fixed sentence, not the wrong-page sentence", T, async () => {
    // guards: delegate gate (worker-page-read.ts ask: refuseIfRunCovered before askPage's URL compare)
    const w = await pageRun([READ_CALL], {
        before: (bg) => bg.commit(3, { documentId: "doc-3", url: SITE_URL }),
        beforeCall: { 0: (bg) => { bg.setLocal(hold(HELD_RUN_PAGE())); bg.activate(3, { documentId: "doc-evil", url: "https://evil.test/forged" }); } },
        page: () => docRead(OPEN_DOC),
    });
    assert.equal(w.toolResults[0], REFUSED, `the model read ${JSON.stringify(String(w.toolResults[0]).slice(0, 180))}`);
    assert.ok(!String(w.toolResults[0]).includes("not on that page"), "the wrong-page sentence, which says whether a covered tab is on the URL");
    assert.deepEqual(w.reads(), [], "the covered page was asked for its document");
});

test("the fixed sentence a covered session render reads is the same bytes for two different pages", T, async () => {
    // guards: delegate gate (worker-page-read.ts ask: one fixed sentence, whatever the covered page)
    const got = [];
    for (const url of ["https://a.example/report", "https://b.example/report"]) {
        const local = { all: false, tabs: [77], urls: { 77: hashOf(url) }, pending: [] };
        const w = await pageRun([{ name: "fetch_url", args: { url, credentials: true, rendered: true, ask: "what is the total?" } }], {
            site: { ...SITE, url },
            beforeCall: { 0: (bg) => bg.setLocal(hold(local)) },
            page: () => docRead(OPEN_DOC),
        });
        got.push(w.toolResults[0]);
        assert.deepEqual(w.reads(), [], `${url}: the covered page was asked for its document`);
    }
    assert.equal(got[0], REFUSED, `the model read ${JSON.stringify(String(got[0]).slice(0, 180))}`);
    assert.equal(got[1], got[0], "the two pages' refusals differ");
});

test("a run covered while its page's document is read is refused, the document is never shown, and a later read after the cover ends asks the page again", T, async () => {
    // guards: delegate gate (worker-page-read.ts ask: refuseIfRunCovered on what came back), and the fetch cache (worker-tools.ts: a live session render is never cached)
    let docs = 0;
    const w = await pageRun([READ_CALL, READ_CALL, { name: "python_exec", args: { code: `return ml.table(${JSON.stringify(SITE_URL)})` } }], {
        afterCall: { 0: (bg) => bg.setLocal(hold(OFF())) },
        page: (p, bg) => {
            if (p.pageRead?.kind !== "document") return undefined;
            docs++;
            if (docs === 1) { bg.setLocal(hold(HELD_RUN_PAGE())); return docRead(COVER_DOC); }
            return docRead(OPEN_DOC);
        },
        cell: [[SITE_URL]],
    });
    assert.equal(w.toolResults[0], REFUSED, `the covered read: the model read ${JSON.stringify(String(w.toolResults[0]).slice(0, 180))}`);
    assert.ok(!String(w.toolResults[0]).includes(COVER_DOC_MARK), "the covered document reached the model");
    assert.deepEqual(w.reads(), [{ kind: "document" }, { kind: "document" }], "the page was asked once under cover and once after");
    assert.equal(w.subs.length, 1, `one reader call, for the second read: ${w.subs.length}`);
    assert.ok(!JSON.stringify(w.subs).includes(COVER_DOC_MARK), "the covered document reached a reader's prompt");
    assert.ok(JSON.stringify(w.subs[0]).includes(OPEN_DOC_MARK), "the second read's document did not reach the reader");
    assert.ok(w.toolResults[1].includes("reader says 42"), `the second read: ${String(w.toolResults[1]).slice(0, 160)}`);
    assert.equal(w.answers.length, 1, "the cell's ml.table read ran once");
    const msg = String(w.answers[0].error?.message ?? "");
    assert.ok(msg.includes("not among this run's fetches held now"), `ml.table after the cover: ${JSON.stringify(msg.slice(0, 200))}`);
    assert.ok(!msg.includes("was fetched but is not a table"), `the covered document is in the run's fetch cache: ${JSON.stringify(msg.slice(0, 200))}`);
    for (const [name, v] of [["local storage", w.bg.localStore], ["session storage", w.bg.sessionStore], ["the run log", await w.bg.context.__mlRunLog.all()]]) {
        assert.ok(!JSON.stringify(v).includes(COVER_DOC_MARK), `the covered document is in ${name}`);
    }
});

test("a switch holding the run's page hash with no usable salt refuses the session render with the fixed sentence", T, async () => {
    // guards: delegate gate (run-covered.ts runCovered: urlCovered fails closed with no usable salt)
    for (const local of [{ privacyMode: HELD_RUN_PAGE() }, { privacyModeSalt: "short", privacyMode: HELD_RUN_PAGE() }]) {
        const w = await pageRun([READ_CALL], { beforeCall: { 0: (bg) => bg.setLocal(local) }, page: () => docRead(OPEN_DOC) });
        const label = JSON.stringify(Object.keys(local));
        assert.equal(w.toolResults[0], REFUSED, `${label}: the model read ${JSON.stringify(String(w.toolResults[0]).slice(0, 180))}`);
        assert.deepEqual(w.reads(), [], `${label}: the covered page was asked for its document`);
    }
});

test("a fetch_url session render of a run the switch does not cover reads the page and the reader answers", T, async () => {
    // guards: delegate gate (worker-page-read.ts ask: an uncovered run's page read goes on)
    for (const [label, shape] of [["switch off", OFF()], ["another page held", HELD_OTHER_PAGE()]]) {
        const w = await pageRun([READ_CALL], { beforeCall: { 0: (bg) => bg.setLocal(hold(shape)) }, page: () => docRead(OPEN_DOC) });
        assert.deepEqual(w.reads(), [{ kind: "document" }], `${label}: the page was asked for its document`);
        assert.equal(w.subs.length, 1, `${label}: positive control: the reader was asked`);
        assert.ok(JSON.stringify(w.subs[0]).includes(OPEN_DOC_MARK), `${label}: the document did not reach the reader`);
        assert.ok(w.toolResults[0].includes("reader says 42"), `${label}: the result: ${String(w.toolResults[0]).slice(0, 160)}`);
    }
});

// A reference so the wrong sentence, named in one row, is imported and never confused with the fixed one.
assert.notEqual(GEOMETRY_UNREACHABLE, PRIVACY_REFUSAL);
