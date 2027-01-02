// redteam-hidden-tab-shot.test.mjs — the red-team pass for the worker's screenshot of a tab that is not showing or paints
// no frames (src/sw/worker-vision.ts maskedShot/captureRunTab/workerShot, src/sidebar/shell-shot.ts afterPaint and
// answerShotRects): a screenshot of a tab that is not showing is taken through the debugger, or refused; a screenshot
// covers our own panels as they stand in the frame it shows. The page is played by `onTabMessage` (its shell's answer),
// `onCaptureTab`/`onDebuggerCommand` (the browser's captures) and fake raster globals in the worker's realm (what the
// mask fills).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { deviceRects } from "../src/sw/shot-mask.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

globalThis.requestAnimationFrame ??= (fn) => setTimeout(fn, 0);
globalThis.chrome ??= { runtime: { id: "ext-id" } };
const { answerShotRects, endWatch } = await import("../src/sidebar/shell-shot.ts");

const config = (o = {}) => ({ chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", ...o });

/** A PNG's signature + IHDR for a `w`×`h` image, plus `tag` so shots tell apart. */
function png(w, h, tag = "") {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return Buffer.concat([b, Buffer.from(tag)]).toString("base64");
}
const CDP_PNG = png(1600, 1200, "cdp");
const OWN_PNG = png(800, 600, "own");
const dataUrl = (b64) => `data:image/png;base64,${b64}`;

/** Tab 3 (the run's tab) and tab 4 in window 1; `showing` says which one the window shows. */
function world({ cdp = false, showing = 3, onTabMessage, onCaptureTab, onDebuggerCommand } = {}) {
    const openTabs = [
        { id: 3, windowId: 1, active: showing === 3, url: "https://run.example/", title: "Run" },
        { id: 4, windowId: 1, active: showing === 4, url: "https://other.example/", title: "Other" },
    ];
    const bg = loadBackground({
        config: config({ cdp }), openTabs,
        onDebuggerCommand: onDebuggerCommand ?? ((m) => (m === "Page.captureScreenshot" ? { data: CDP_PNG } : undefined)),
        onCaptureTab: onCaptureTab ?? (async () => dataUrl(OWN_PNG)),
        onTabMessage: (...a) => (onTabMessage ? onTabMessage(...a) : a[1]?.type === "SHOT_RECTS" ? NO_UI : undefined),
        onFetch: () => jsonResponse({}),
    });
    bg.commit(3, { documentId: "doc-3", url: "https://run.example/" });
    return { bg, wv: bg.context.__mlWorkerVisionForTest };
}

const NO_UI = { vw: 800, vh: 600, rects: [] };
const UNPAINTED = { ...NO_UI, unpainted: true };
const FULL_LIGHTBOX = { vw: 800, vh: 600, rects: [{ x: 0, y: 0, w: 800, h: 600, kind: "lightbox" }] };
const CANT_LOCATE = /could not locate its own panels on it in time/;
const settle = () => new Promise((r) => setTimeout(r, 20));

/** A world whose shell answers each begin with `begin(n, msg)` (n from 1) and each end with `end(msg)`. `log` lists the shell's questions and the captures, in order, each question with the number of its id. */
function shotLog({ begin, end, onCapture, onDebugger, ...o } = {}) {
    const log = [], ids = [];
    let n = 0;
    const w = world({
        ...o,
        onTabMessage: async (_t, m) => {
            if (m.type !== "SHOT_RECTS") return undefined;
            if (!ids.includes(m.id)) ids.push(m.id);
            log.push(`${m.watch} ${ids.indexOf(m.id) + 1}`);
            return m.watch === "begin" ? (begin ? await begin(++n, m) : NO_UI) : (end ? await end(m) : NO_UI);
        },
        onDebuggerCommand: async (m) => { if (m !== "Page.captureScreenshot") return undefined; log.push("debugger"); await onDebugger?.(w); return { data: CDP_PNG }; },
        onCaptureTab: async () => { log.push("own tab"); await onCapture?.(w); return dataUrl(OWN_PNG); },
    });
    return { ...w, log, ids };
}

// --- an unpainted begin and the own-tab route ---

test("after a begin with no painted frame, an own-tab capture is held to a new begin of its own id: the first begin's rects never reach the mask, and a second unpainted begin is refused with nothing captured", async () => {
    // First begin: unpainted, with rects that would refuse the shot (the image viewer over the whole viewport). The own-tab route asks again and goes by the new answer.
    const again = shotLog({ cdp: false, begin: (n) => (n === 1 ? { ...UNPAINTED, rects: FULL_LIGHTBOX.rects } : NO_UI) });
    assert.equal((await again.wv.workerShot(3)).dataUrl, dataUrl(OWN_PNG), "the old begin's rects reached the mask");
    await settle();
    assert.deepEqual(again.log, ["begin 1", "end 1", "begin 2", "own tab", "end 2"]);
    assert.equal(new Set(again.ids).size, 2, "the second begin reuses the first one's id");
    // The other way: the old begin says no UI, the new one answers the full-viewport surface: refused by the new answer's rects.
    const flipped = shotLog({ cdp: false, begin: (n) => (n === 1 ? UNPAINTED : FULL_LIGHTBOX) });
    await assert.rejects(flipped.wv.workerShot(3), /image viewer is open over the page/, "the new begin's rects did not reach the mask");
    // No painted frame the second time either: refused, nothing captured, both watches ended.
    const never = shotLog({ cdp: false, begin: () => UNPAINTED });
    await assert.rejects(never.wv.workerShot(3), CANT_LOCATE);
    await settle();
    assert.deepEqual(never.log, ["begin 1", "end 1", "begin 2", "end 2"]);
    assert.equal(never.bg.captures.length, 0, "an own-tab capture was taken on an unpainted begin");
    assert.equal(new Set(never.ids).size, 2);
});

// --- a tab that is active but whose window paints no frames ---

test("the tab the browser calls active but whose window paints no frames is refused with the debugger off and captured not at all; with the debugger on, an unpainted begin serves only the debugger's capture", async () => {
    const off = shotLog({ cdp: false, showing: 3, begin: () => UNPAINTED });
    await assert.rejects(off.wv.workerShot(3), CANT_LOCATE);
    await settle();
    assert.deepEqual(off.log, ["begin 1", "end 1", "begin 2", "end 2"]);
    assert.equal(off.bg.captures.length, 0, "an own-tab capture was taken with no painted frame");
    assert.equal(off.bg.debuggerCalls.length, 0, "the debugger was attached with it off");
    // Control: the debugger's capture draws a frame of its own, so an unpainted begin serves it.
    const on = shotLog({ cdp: true, showing: 4, begin: () => UNPAINTED });
    assert.equal((await on.wv.workerShot(3)).dataUrl, dataUrl(CDP_PNG));
    await settle();
    assert.deepEqual(on.log, ["begin 1", "debugger", "end 1"]);
    assert.equal(on.bg.captures.length, 0);
    // The debugger fails on that tab: the fallback does not capture on the unpainted begin, and refuses after asking again.
    const failed = shotLog({ cdp: true, showing: 3, begin: () => UNPAINTED, onDebugger: () => { throw new Error("Another debugger is already attached"); } });
    await assert.rejects(failed.wv.workerShot(3), CANT_LOCATE);
    await settle();
    assert.equal(failed.bg.captures.length, 0, "an own-tab capture followed a failed debugger shot on an unpainted begin");
    assert.deepEqual(failed.log, ["begin 1", "debugger", "end 1", "begin 2", "end 2"]);
});

// --- the unpainted flag and racing begins ---

test("an unpainted begin's flag cannot be dropped: no own-tab capture is taken until the new begin answers after painted frames", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const w = shotLog({ cdp: false, showing: 3, begin: async (n) => (n === 1 ? UNPAINTED : held) });
    const p = w.wv.workerShot(3);
    await settle();
    assert.deepEqual(w.log, ["begin 1", "end 1", "begin 2"], "the own-tab capture waits for the new begin's answer");
    assert.equal(w.bg.captures.length, 0, "an own-tab capture was taken while the new begin was unanswered");
    release(NO_UI);
    assert.equal((await p).dataUrl, dataUrl(OWN_PNG));
    assert.deepEqual(w.log, ["begin 1", "end 1", "begin 2", "own tab", "end 2"]);
});

test("a second begin racing the first: each capture is paired with the begin it asked, whichever answer arrives first", async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    // Shot A's first begin is held; its answer is unpainted with the full-viewport surface. Shot B's begin answers painted at once.
    // A's second begin answers no UI: A's capture is the new begin's, not the held one's rects.
    const w = shotLog({
        cdp: false, showing: 3,
        begin: async (n) => {
            if (n === 1) { await held; return { ...UNPAINTED, rects: FULL_LIGHTBOX.rects }; }
            return NO_UI;
        },
    });
    const a = w.wv.workerShot(3).then((s) => ({ s }), (e) => ({ e }));
    const b = w.wv.workerShot(3).then((s) => ({ s }), (e) => ({ e }));
    await settle();
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(ra.e, undefined, `shot A refused: ${ra.e?.message}`);
    assert.equal(rb.e, undefined, `shot B refused: ${rb.e?.message}`);
    assert.equal(ra.s?.dataUrl, dataUrl(OWN_PNG), "shot A's capture was not masked by its own new begin");
    assert.equal(rb.s?.dataUrl, dataUrl(OWN_PNG), "shot B's capture was masked by another shot's begin");
    await settle();
    assert.equal(new Set(w.ids).size, 3, "three begins, three ids");
    assert.deepEqual(w.log, ["begin 1", "begin 2", "own tab", "end 2", "end 1", "begin 3", "own tab", "end 3"]);
    assert.equal(w.bg.captures.length, 2, "one own-tab capture per shot, none for an unpainted begin itself");
});

test("a hidden document's begin carries the unpainted flag at once, and a sender with a tab gets no begin answer or watch", () => {
    const saved = { document: globalThis.document, window: globalThis.window, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
    const queued = [];
    globalThis.requestAnimationFrame = (fn) => { queued.push(fn); return queued.length; };
    globalThis.document = { visibilityState: "hidden", querySelectorAll: () => [], documentElement: null };
    globalThis.window = { innerWidth: 1000, innerHeight: 700 };
    globalThis.getComputedStyle = () => ({ visibility: "visible" });
    const roots = () => ({ hosts: [], lightboxId: "ml-lightbox", highlightId: "ml-highlight", extensionOrigin: "chrome-extension://ext-id/" });
    const WORKER = { id: "ext-id" };
    try {
        let got = null;
        answerShotRects(WORKER, roots, (a) => { got = a; }, { watch: "begin", id: "flag-1" });
        assert.equal(got?.unpainted, true, "a hidden document's begin answer carried no unpainted flag, or was not answered at once");
        // A sender with a tab is not the worker: the shell gives it no answer and starts no watch for it.
        for (const sender of [{ id: "ext-id", tab: { id: 3 } }, { id: "ext-id", tab: { id: 3 }, frameId: 0 }, { id: "other" }, undefined]) {
            assert.equal(answerShotRects(sender, roots, () => assert.fail(`answered a begin for ${JSON.stringify(sender)}`), { watch: "begin", id: "forged" }), false);
        }
        assert.equal(queued.length, 1, "only the watch's own sampling frame was asked for; the answer waited on none");
    } finally {
        endWatch("flag-1", roots);
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
    }
});

// --- the debugger's shot of a tab that is not showing: our panels masked where they stood ---

test("repeated debugger shots of a tab that is not showing fill where our panels were seen in the begin and end answers, also when a panel moved between them, and refuse a tampered or covering move", async () => {
    const fills = [];
    /** Give the worker's realm a raster that records each fill, so what the mask painted is readable here. */
    const withRaster = (bg) => {
        bg.context.fetch = async () => ({ blob: async () => null });
        bg.context.createImageBitmap = async () => ({ width: 1600, height: 1200, close() {} });
        bg.context.OffscreenCanvas = class {
            constructor(w, h) { this.width = w; this.height = h; }
            getContext() { return { fillStyle: "", drawImage() {}, fillRect: (x, y, w, h) => fills.push([x, y, w, h]) }; }
            async convertToBlob() { return { arrayBuffer: async () => new ArrayBuffer(0) }; }
        };
    };
    const rect = (x, y, w, h, kind = "sidebar") => ({ x, y, w, h, kind });
    const MOVES = [
        [rect(600, 0, 200, 600), rect(0, 0, 200, 600)],
        [rect(0, 0, 200, 600), rect(400, 100, 200, 200, "card")],
        [rect(650, 50, 150, 150, "card"), rect(650, 400, 150, 200, "sidebar")],
        [rect(10, 10, 80, 80, "highlight"), rect(10, 10, 400, 80, "card")],
        [rect(0, 0, 100, 100), rect(0, 0, 100, 100)],
    ];
    for (const [at, to] of MOVES) {
        fills.length = 0;
        const beginAns = { ...UNPAINTED, rects: [at] };
        const endAns = { ...NO_UI, moved: true, rects: [at, to] };
        const w = shotLog({ cdp: true, showing: 4, begin: () => beginAns, end: () => endAns });
        withRaster(w.bg);
        const shot = await w.wv.workerShot(3);
        assert.equal(shot.dataUrl, "data:image/png;base64,", "the masked capture was not the encoded one");
        assert.deepEqual(w.log, ["begin 1", "debugger", "end 1"]);
        const expected = deviceRects([beginAns, endAns], 1600, 1200).map((r) => [r.x, r.y, r.w, r.h]);
        assert.deepEqual(fills, expected, `fills for a panel at ${JSON.stringify(at)} moved to ${JSON.stringify(to)}`);
    }
    // A page that restyled or moved our panel so it can't be told where it paints: refused, nothing filled.
    fills.length = 0;
    const tampered = shotLog({ cdp: true, showing: 4, begin: () => UNPAINTED, end: () => ({ ...NO_UI, tampered: true }) });
    withRaster(tampered.bg);
    await assert.rejects(tampered.wv.workerShot(3), /moved or restyled window\.ml's own panels/);
    assert.deepEqual(fills, []);
    // A panel moved so that every place it was covers most of the shot: refused with the move's own sentence.
    const wide = rect(0, 0, 790, 600);
    const covers = shotLog({ cdp: true, showing: 4, begin: () => UNPAINTED, end: () => ({ ...NO_UI, moved: true, rects: [wide] }) });
    withRaster(covers.bg);
    await assert.rejects(covers.wv.workerShot(3), /moved while it was taken/);
    assert.deepEqual(fills, []);
});

// --- a debugger shot asked for again while none of its asks has answered ---

const cdp = await import("../src/sw/sw-cdp.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");
const { TURN_STOPPED } = await import("../src/sw/sw-call-dispatch.ts");

/** A hidden tab 3 (tab 4 showing) whose Page.captureScreenshot asks are answered by `answers[n]` (the n-th ask, from 0): a promise, a value, a function called for it, or undefined for never; `gap` replaces the wait between asks. */
function reasking(answers, { gap = 5, ...o } = {}) {
    let asks = 0;
    const w = world({ cdp: true, showing: 4, ...o, onDebuggerCommand: async (m) => {
        if (m !== "Page.captureScreenshot") return undefined;
        const a = answers[asks++] ?? new Promise(() => {});
        return typeof a === "function" ? a() : a;
    } });
    const wait = w.bg.context.setTimeout;
    w.bg.context.setTimeout = (f, ms, ...x) => wait(f, ms === cdp.SHOT_ASK_AGAIN_MS ? gap : ms, ...x);
    return { ...w, asks: () => asks };
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** An answer given by hand: `give()` sends the browser's picture tagged `tag`. */
function byHand(tag) {
    let give;
    const p = new Promise((r) => { give = () => r({ data: png(1600, 1200, tag) }); });
    return Object.assign(p, { give });
}
/** Turn privacy mode on for every tab while a shot is in flight. */
const coverAll = (bg) => bg.context.chrome.storage.local.set({ privacyModeSalt: "a".repeat(64), privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });

test("a late answer to an earlier debugger shot that arrives while a later shot waits is never the later shot's picture", async () => {
    const aLate = byHand("A, late"), bHand = byHand("B");
    const w = reasking([aLate, { data: png(1600, 1200, "A") }, bHand]);
    // Shot A: its first ask is never answered; a second ask gives A's picture, so A ends while its first ask is still out.
    assert.equal((await w.wv.workerShot(3, { cdpTimeoutMs: 250 })).dataUrl, dataUrl(png(1600, 1200, "A")));
    // Shot B starts and waits on its own first ask.
    const b = w.wv.workerShot(3, { cdpTimeoutMs: 250 });
    while (w.asks() < 3) await pause(1);
    // A's first ask answers now, during B, with a picture of its own; then B's answer comes.
    aLate.give();
    await pause(1);
    bHand.give();
    assert.equal((await b).dataUrl, dataUrl(png(1600, 1200, "B")), "a late answer of an earlier shot became the later shot's picture");
});

// pin: holds before and after the repair.
test("no debugger screenshot is asked for again once privacy mode covers the tab, and the shot is refused", async () => {
    const w = reasking([byHand("first")], { gap: 40 });
    const shot = w.wv.workerShot(3, { cdpTimeoutMs: 250 });
    while (w.asks() < 1) await pause(1);
    await coverAll(w.bg);
    await assert.rejects(shot, (e) => e.message === PRIVACY_REFUSAL, "a shot of a covered tab was not refused with the privacy refusal");
    await pause(120);
    assert.equal(w.asks(), 1, "the debugger was asked for a picture after a cover began");
});

// pin: holds before and after the repair.
test("an answer that arrives after privacy mode began covering the tab is refused, never returned as the shot", async () => {
    const late = byHand("covered");
    const w = reasking([late], { gap: 60 });
    const shot = w.wv.workerShot(3, { cdpTimeoutMs: 250 });
    while (w.asks() < 1) await pause(1);
    await coverAll(w.bg);
    late.give();
    await assert.rejects(shot, (e) => e.message === PRIVACY_REFUSAL, "the covered tab's picture was returned as the shot");
    await pause(120);
    assert.equal(w.asks(), 1, "an ask followed the answer");
});

test("a page that delays every answer gets no more debugger asks than the shot allows, and none after the shot's bound", async () => {
    const w = reasking([], { gap: 0 });
    await assert.rejects(w.wv.workerShot(3, { cdpTimeoutMs: 250 }), /did not finish in time/);
    assert.ok(w.asks() <= cdp.SHOT_ASKS_MAX, `the shot asked for more pictures than it allows (${w.asks()})`);
    assert.equal(w.asks(), cdp.SHOT_ASKS_MAX, `the shot asked ${w.asks()} times`);
    await pause(120);
    assert.equal(w.asks(), cdp.SHOT_ASKS_MAX, "an ask followed the shot's bound");
    // A page slower than the gap is asked again only while the shot is still waiting.
    const slow = reasking([], { gap: 30 });
    await assert.rejects(slow.wv.workerShot(3, { cdpTimeoutMs: 100 }), /did not finish in time/);
    const asked = slow.asks();
    assert.ok(asked < cdp.SHOT_ASKS_MAX, `the slow shot asked ${asked} times before its bound`);
    await pause(150);
    assert.equal(slow.asks(), asked, "an ask followed the shot's bound");
});

// pin: holds before and after the repair.
test("a Stop between two debugger asks sends no further Page.captureScreenshot and ends the shot as a stopped call's", async () => {
    let stop = false;
    const w = reasking([], { gap: 5 });
    const shot = w.wv.workerShot(3, { stopped: () => stop, cdpTimeoutMs: 250 });
    while (w.asks() < 1) await pause(1);
    stop = true;
    await assert.rejects(shot, (e) => e.message === TURN_STOPPED, "the stopped shot did not end as a stopped call's");
    await pause(40);
    assert.equal(w.asks(), 1, "the debugger was asked for a picture after the turn was stopped");
});

test("the picture returned from a later debugger ask covers our own panels as they stand in the frame it shows, also when a panel moved or opened between the asks", async () => {
    const fills = [];
    const rect = (x, y, w, h, kind = "sidebar") => ({ x, y, w, h, kind });
    const at = rect(600, 0, 200, 600), to = rect(0, 0, 200, 600), opened = rect(400, 100, 200, 200, "card");
    /** Give the worker's realm a raster that records each fill, so what the mask painted is readable here. */
    const record = (bg) => {
        bg.context.fetch = async () => ({ blob: async () => null });
        bg.context.createImageBitmap = async () => ({ width: 1600, height: 1200, close() {} });
        bg.context.OffscreenCanvas = class {
            constructor(w, h) { this.width = w; this.height = h; }
            getContext() { return { fillStyle: "", drawImage() {}, fillRect: (x, y, w, h) => fills.push([x, y, w, h]) }; }
            async convertToBlob() { return { arrayBuffer: async () => new ArrayBuffer(0) }; }
        };
    };
    const SECOND = png(1600, 1200, "second");
    const cases = [
        ["a panel moved between the asks", { ...UNPAINTED, rects: [at] }, { ...NO_UI, moved: true, rects: [at, to] }],
        ["a panel opened between the asks", NO_UI, { ...NO_UI, moved: true, rects: [opened] }],
    ];
    for (const [name, beginAns, endAns] of cases) {
        fills.length = 0;
        const w = reasking([new Promise(() => {}), { data: SECOND }], { onTabMessage: (_t, m) => (m?.type === "SHOT_RECTS" ? (m.watch === "begin" ? beginAns : endAns) : undefined) });
        record(w.bg);
        const shot = await w.wv.workerShot(3, { cdpTimeoutMs: 250 });
        assert.equal(shot.dataUrl, "data:image/png;base64,", `${name}: the later ask's picture was not the masked one`);
        assert.deepEqual(fills, deviceRects([beginAns, endAns], 1600, 1200).map((r) => [r.x, r.y, r.w, r.h]), `${name}: fills`);
        assert.ok(fills.length > 0, `${name}: nothing of our own panels was masked`);
    }
});
