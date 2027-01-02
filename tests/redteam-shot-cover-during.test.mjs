// redteam-shot-cover-during.test.mjs — the red-team pass for a screenshot whose run, or whose tab, privacy mode covered
// only while the picture was being taken (src/sw/run-covered.ts watchRunCover/whileUncovered, src/sw/sw-capture.ts
// whileTabUncovered, src/sw/worker-vision.ts workerShot, src/sw/shot-behind.ts uncoveredShot, src/sw/worker-vision-host.ts
// stitch, src/background.ts CAPTURE_TAB).
// A screenshot is refused when privacy mode covered its run at any time while it was taken.
// A cover that began and ended during the take is refused with the path's own sentence on every path a run's, a
// device's and a page's screenshot takes, and nothing is handed back.
// guards: src/sw/run-covered.ts watchRunCover
// guards: src/sw/run-covered.ts whileUncovered
// guards: src/sw/sw-capture.ts whileTabUncovered
// pin: a cover that begins and ends after the last change the worker was told of before the picture is decided is not seen
// (docs/spec/PRIVACY_MODE.md); it cannot be scheduled from outside the worker, so no row here probes it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = () => pause(20);

const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const PAGE = "https://run.example/report", BEFORE = "https://run.example/before";
const SITE = "https://run.example";
const IN_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const UNAPPROVED = `Refused: ${SITE} is not approved to use window.ml. Allow it from the extension's toolbar button.`;

// The switch shapes: OFF, the tab listed, one page held under another tab, every tab.
const switchOf = (o = {}) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [], urls: {}, pending: [], ...o } });
const OFF = switchOf({});
const TAB = switchOf({ tabs: [3], urls: { 3: "0".repeat(64) } });
const holding = (url) => switchOf({ tabs: [77], urls: { 77: hashOf(url) } });
const ALL = switchOf({ all: true });
/** The switch turned on and off again while a picture is being taken, each change told to the worker. */
const onAndOff = (on) => (bg) => { bg.setLocal(on); bg.setLocal(OFF); };

/** A PNG's signature + IHDR for an 800×600 image, plus `tag` so different shots tell apart. */
function png(tag = "") {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(800, 16); b.writeUInt32BE(600, 20);
    return Buffer.concat([b, Buffer.from(tag)]).toString("base64");
}
const PNG_B64 = png("shot");
const IMAGE = `data:image/png;base64,${PNG_B64}`;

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
        decode: async () => ({ source: {}, width: 800, height: 600, close() {} }),
        canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }),
        encode: async () => `data:image/png;base64,RASTER${++n}`,
    };
}

const NO_UI = { vw: 800, vh: 600, rects: [] };
const VIEW = { w: 800, h: 600, dpr: 1, sx: 0, sy: 0 };

/**
 * The built worker with tab 3 on PAGE (document `doc-3`), in front of tab 4 or behind it. `during(bg, n)` runs inside
 * every capture, whichever way it is taken; `geometry` turns on the answers of the vision host's geometry questions
 * (view and the three stitch ops). Every picture taken increments `taken()`.
 */
function world({ cdp = false, front = true, during = () => {}, geometry = false } = {}) {
    const openTabs = [
        { id: 3, windowId: 1, active: front, url: PAGE },
        { id: 4, windowId: 1, active: !front, url: "https://other.example/" },
    ];
    let bg, taken = 0, lastOp = null;
    const capture = async () => { const n = ++taken; await during(bg, n); };
    const geometryReply = (q) => {
        lastOp = q.op;
        const reply = q.op === "view" ? VIEW
            : q.op === "stitchBegin" ? { vh: 600, total: 1200, dpr: 1, startY: 0 }
                : q.op === "stitchTile" ? { actualY: q.y, isLast: false }
                    : undefined;
        return plain({ result: "", geometry: { seq: q.seq, ...(q.stitch !== undefined ? { stitch: q.stitch } : {}), reply } });
    };
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", cdp },
        openTabs,
        onTabMessage: async (_t, m) => {
            if (m.type === "SHOT_RECTS") return NO_UI;
            if (m.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (geometry && m.type === "RUN_TOOL_IN_PAGE" && m.payload?.geometry) return geometryReply(m.payload.geometry);
            return undefined;
        },
        onDebuggerCommand: async (m) => { if (m !== "Page.captureScreenshot") return undefined; await capture(); return { data: PNG_B64 }; },
        onCaptureTab: async () => { await capture(); return IMAGE; },
        onFetch: (c) => jsonResponse(c.url.endsWith("/api/models") ? { data: [{ id: "m" }] } : { choices: [{ message: { content: "done" } }] }),
    });
    bg.commit(3, { documentId: "doc-3", url: PAGE });
    return { bg, openTabs, taken: () => taken, lastGeometryOp: () => lastOp };
}

/** The result of a device's `tab.screenshot` command on tab 3: its image, or `code: message`. */
async function deviceShot(w) {
    const port = w.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "cmd", id: 1, command: { type: "tab.screenshot", runtime: "local", target: { tabId: 3 } } });
    let m;
    for (let i = 0; i < 400 && !m; i++) { m = port.messages.find((x) => x.type === "result" && x.id === 1); if (!m) await pause(5); }
    assert.ok(m, "the command was answered");
    return m.result.ok ? m.result.data.image : `${m.result.error.code}: ${m.result.error.message}`;
}

/** Start a run on tab 3 at BEFORE, then move the tab on to PAGE: only the run's row holds BEFORE now. */
async function runLeftAtBefore(w) {
    w.openTabs[0].url = BEFORE;
    w.bg.commit(3, { documentId: "doc-before", url: BEFORE });
    const run = await w.bg.context.__mlStartUserRunForTest(3, { task: "probe", surface: "hud", maxSteps: 1 });
    w.openTabs[0].url = PAGE;
    w.bg.commit(3, { documentId: "doc-3", url: PAGE });
    return run.hash;
}

const PAGE_SENDER = { tab: { id: 3, windowId: 1, url: PAGE }, frameId: 0, url: PAGE, origin: SITE };

// --- a run's own screenshot (workerShot), covered only while it was taken ---

test("RED TEAM: a run's own screenshot is refused with privacy mode's sentence when its tab, its recorded page or every tab was covered only while it was taken, and not for a page no run is on", T, async () => {
    // guards: worker-vision.ts workerShot, run-covered.ts whileUncovered/watchRunCover
    const COVERS = [["its tab", TAB, true], ["its recorded page", holding(PAGE), true], ["every tab", ALL, true], ["a page no run is on", holding("https://never.example/"), false]];
    for (const { cdp, front } of [{ cdp: false, front: true }, { cdp: true, front: true }, { cdp: true, front: false }]) {
        for (const [what, on, refused] of COVERS) {
            const w = world({ cdp, front, during: (bg) => onAndOff(on)(bg) });
            const wv = w.bg.context.__mlWorkerVisionForTest;
            wv.seedRun("run-1", 3);
            const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
            const label = `cdp=${cdp} front=${front}, ${what}`;
            assert.equal(w.taken(), 1, `${label}: the picture was taken`);
            assert.equal(got, refused ? PRIVACY_REFUSAL : IMAGE, label);
        }
    }
});

test("RED TEAM: a run's own screenshot is refused for the page it is recorded at when the tab has moved on, though the cover began and ended while the picture was taken", T, async () => {
    // guards: worker-vision.ts workerShot, run-covered.ts runPageUrls/whileUncovered
    for (const [what, on, refused] of [["its recorded page", holding(BEFORE), true], ["a page no run is on", holding("https://never.example/"), false]]) {
        const w = world({ cdp: false, front: true, during: (bg) => onAndOff(on)(bg) });
        const runId = await runLeftAtBefore(w);
        const got = await w.bg.context.__mlWorkerVisionForTest.workerShot(3, { runId }).then((s) => s.dataUrl, (e) => e.message);
        assert.equal(w.taken(), 1, `${what}: the picture was taken`);
        assert.equal(got, refused ? PRIVACY_REFUSAL : IMAGE, what);
    }
});

test("RED TEAM: an address the tab takes while a run's picture is taken is judged by the run, though the tab left it again", T, async () => {
    // guards: worker-vision.ts workerShot, run-covered.ts watchRunCover (watchAddress), tab-address.ts
    for (const [what, held, refused] of [["the held address", "https://run.example/vault", true], ["an address the switch does not hold", "https://never.example/", false]]) {
        const w = world({ cdp: false, front: true, during: (bg) => {
            bg.sameDocumentNav(3, { documentId: "doc-3", url: "https://run.example/vault" });
            bg.sameDocumentNav(3, { documentId: "doc-3", url: PAGE });
        } });
        const wv = w.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        w.bg.setLocal(holding(held));
        const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.equal(got, refused ? PRIVACY_REFUSAL : IMAGE, what);
    }
});

test("RED TEAM: two pictures taken at once are both refused when a cover fell while both were in flight, and a picture begun after the cover ended is given", T, async () => {
    // guards: worker-vision.ts workerShot, run-covered.ts whileUncovered (one watch per picture)
    let releaseAll;
    const barrier = new Promise((r) => { releaseAll = r; });
    let arrived = 0, bothIn;
    const both = new Promise((r) => { bothIn = r; });
    const w = world({ cdp: false, front: true, during: async () => { if (++arrived === 2) bothIn(); await barrier; } });
    const wv = w.bg.context.__mlWorkerVisionForTest;
    wv.seedRun("run-1", 3);
    const first = wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
    const second = wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
    await both;
    onAndOff(TAB)(w.bg);
    await settle();
    releaseAll();
    assert.deepEqual(await Promise.all([first, second]), [PRIVACY_REFUSAL, PRIVACY_REFUSAL], "a picture in flight when the cover fell");
    assert.equal((await wv.workerShot(3, { runId: "run-1" })).dataUrl, IMAGE, "a picture begun after the cover ended");
});

// --- a device's screenshot (tab.screenshot) ---

test("RED TEAM: a device's screenshot of a tab is refused with the person's sentence when the tab was covered only while it was taken, in front and behind", T, async () => {
    // guards: shot-behind.ts uncoveredShot, sw-sessions.ts captureTab/shotBehind, run-covered.ts whileUncovered
    for (const front of [true, false]) {
        for (const [what, on, refused] of [["its tab", TAB, true], ["every tab", ALL, true], ["a page no run is on", holding("https://never.example/"), false]]) {
            const w = world({ cdp: true, front, during: (bg) => onAndOff(on)(bg) });
            const got = await deviceShot(w);
            const label = `front=${front}, ${what}`;
            assert.equal(w.taken(), 1, `${label}: the picture was taken`);
            assert.equal(got, refused ? `forbidden: ${IN_TAB}` : IMAGE, label);
        }
    }
});

test("RED TEAM: a device's screenshot of a tab is refused when only the recorded page of a run on it is covered, though the tab has moved on and the cover began and ended while it was taken", T, async () => {
    // guards: shot-behind.ts uncoveredShot, run-covered.ts runPageUrls/whileUncovered
    for (const front of [true, false]) {
        for (const [what, on, refused] of [["the run's recorded page", holding(BEFORE), true], ["a page no run is on", holding("https://never.example/"), false]]) {
            const w = world({ cdp: true, front, during: (bg) => onAndOff(on)(bg) });
            await runLeftAtBefore(w);
            const got = await deviceShot(w);
            const label = `front=${front}, ${what}`;
            assert.equal(w.taken(), 1, `${label}: the picture was taken`);
            assert.equal(got, refused ? `forbidden: ${IN_TAB}` : IMAGE, label);
        }
    }
});

// --- a page's own screenshot (CAPTURE_TAB) ---

test("RED TEAM: a page's screenshot is refused with the unapproved-origin answer when its tab was covered only while the picture was taken, and not for another tab's page", T, async () => {
    // guards: background.ts CAPTURE_TAB, sw-capture.ts whileTabUncovered, sw-site-access.ts coveredPageRefusal
    for (const cdp of [false, true]) {
        for (const [what, on, refused] of [["on and off during the take", TAB, true], ["every tab for a moment", ALL, true], ["another tab's page", holding(PAGE), false]]) {
            const w = world({ cdp, front: true, during: (bg) => onAndOff(on)(bg) });
            const r = await w.bg.send({ type: "CAPTURE_TAB", payload: {} }, PAGE_SENDER);
            const label = `cdp=${cdp}, ${what}`;
            assert.ok(w.taken() >= 1, `${label}: the picture was taken`);
            assert.deepEqual(plain(r), refused ? { error: UNAPPROVED } : { data: IMAGE }, label);
        }
    }
});

// --- a cover that fails the capture it is taking ---

test("RED TEAM: a cover that ends a debugger capture is refused with privacy mode's sentence, not a debugger failure, for a run's own screenshot and for a device's", T, async () => {
    // guards: worker-vision.ts workerShot, shot-behind.ts uncoveredShot, run-covered.ts whileUncovered (covered wins over a failure)
    // pin: the debugger mock does not reject a pending command when it is detached; the row arms the pending capture to reject, as the browser does when the debugger is let go.
    const detachWorld = (front) => {
        let drop;
        const w = world({ cdp: true, front, during: (bg) => drop ? undefined : new Promise((_, reject) => {
            drop = () => reject(new Error("Detached while handling command."));
            onAndOff(TAB)(bg);
        }) });
        const d = w.bg.context.chrome.debugger, real = d.detach;
        d.detach = async (...x) => { const r = await real(...x); drop?.(); return r; };
        return { ...w, dropped: () => !!drop, detached: () => w.bg.debuggerCalls.some((c) => c[0] === "detach") };
    };
    for (const front of [true, false]) {
        const own = detachWorld(front);
        const wv = own.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.ok(own.dropped() && own.detached(), `front=${front}: the cover let go of the debugger`);
        assert.equal(got, PRIVACY_REFUSAL, `front=${front}: a run's own screenshot`);
    }
    const behind = detachWorld(false);
    const got = await deviceShot(behind);
    assert.ok(behind.dropped() && behind.detached(), "behind: the cover let go of the debugger");
    assert.equal(got, `forbidden: ${IN_TAB}`, "behind: a device's screenshot");
});

// --- a full-page picture is one picture ---

test("RED TEAM: a full-page picture is refused when the run was covered only between two of its tiles, though by a page held under another tab, and the page is put back", T, async () => {
    // guards: worker-vision-host.ts stitchBegin/stitchEnd (watchRunCover), run-covered.ts watchRunCover
    for (const [what, on, refused] of [["the run's recorded page", holding(PAGE), true], ["every tab", ALL, true], ["a page no run is on", holding("https://never.example/"), false]]) {
        const w = world({ cdp: false, front: true, geometry: true });
        const wv = w.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        const h = wv.workerVisionHost("run-1", 3, "doc-3", { raster: blankRaster() });
        try {
            await h.geo.stitchBegin();
            await h.geo.stitchTile({ y: 0 });
            await h.capture();
            // Between two tiles, with no capture in flight: the cover is on and off again.
            w.bg.setLocal(on);
            w.bg.setLocal(OFF);
            await settle();
            await h.geo.stitchTile({ y: 768 });
            await h.capture();
            await h.geo.stitchEnd();
            assert.equal(h.refusal(), refused ? PRIVACY_REFUSAL : null, what);
            assert.equal(w.lastGeometryOp(), "stitchEnd", `${what}: the page is put back either way`);
        } finally { h.end(); }
    }
});
