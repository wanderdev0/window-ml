// worker-vision.test.mjs — the worker's vision pieces (src/sw/worker-vision.ts), not yet used by any tool: a capture of
// a run's own tab by id (the debugger first, bounded, then the own-tab capture, which refuses a tab not showing), the
// sidebar hidden through the extension's shell around it, and the vision sub-call the worker sends itself, metered
// into the run. Driven through the built worker's test hook `__mlWorkerVisionForTest` (background.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { oneShotRequest } from "../src/ml/ml-chat.ts";
import { hintSession } from "../src/contract/contract-run.ts";
import { NOT_SHOWING } from "../src/sw/sw-capture.ts";
import { TURN_STOPPED } from "../src/sw/sw-call-dispatch.ts";
import { SHOT_ASK_AGAIN_MS, SHOT_ASKS_MAX } from "../src/sw/sw-cdp.ts";
import { CDP_SHOT_MS } from "../src/sw/worker-vision.ts";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const baseConfig = (o = {}) => ({ chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", ...o });

/** A PNG's first 24 bytes (signature + IHDR) for a `w`×`h` image, plus `tag` so two shots tell apart. */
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

/** The run's tab 3 and another tab 4 in window 1; `showing` says which one the window shows. */
function world({ cdp, showing = 3, onDebuggerCommand, onCaptureTab, onTabMessage, onFetch } = {}) {
    const openTabs = [
        { id: 3, windowId: 1, active: showing === 3, url: "https://run.example/" },
        { id: 4, windowId: 1, active: showing === 4, url: "https://other.example/" },
    ];
    const bg = loadBackground({
        config: baseConfig({ cdp }), openTabs,
        onDebuggerCommand: onDebuggerCommand ?? ((m) => (m === "Page.captureScreenshot" ? { data: CDP_PNG } : undefined)),
        onCaptureTab: onCaptureTab ?? (async (windowId) => {
            const t = openTabs.find((x) => x.windowId === windowId && x.active);
            return t.id === 3 ? dataUrl(OWN_PNG) : dataUrl(png(800, 600, "OTHER"));
        }),
        onTabMessage, onFetch: onFetch ?? (() => jsonResponse({})),
    });
    return { bg, wv: bg.context.__mlWorkerVisionForTest };
}
const cdpShots = (bg) => bg.debuggerCalls.filter((c) => c[0] === "sendCommand" && c[2] === "Page.captureScreenshot");

// --- captureRunTab: the run's own tab, by id ---

test("with the debugger on, the run's tab is shot by id even when its window shows another tab, sized from the PNG header", async () => {
    const { bg, wv } = world({ cdp: true, showing: 4 });
    const shot = await wv.captureRunTab(3);
    assert.deepEqual({ ...shot }, { dataUrl: dataUrl(CDP_PNG), w: 1600, h: 1200 });
    assert.deepEqual(cdpShots(bg).map((c) => JSON.stringify(c[1])), [JSON.stringify({ tabId: 3 })], "the debugger's shot is of tab 3");
    assert.equal(bg.captures.length, 0, "captureVisibleTab, which shoots whatever the window shows, is never called");
});

test("a debugger shot that never finishes gives way to the own-tab capture after the bound: the run's tab when it shows, a refusal when it doesn't", async () => {
    const hang = (m) => (m === "Page.captureScreenshot" ? new Promise(() => {}) : undefined);
    const showing = world({ cdp: true, showing: 3, onDebuggerCommand: hang });
    const t0 = Date.now();
    const shot = await showing.wv.captureRunTab(3, { cdpTimeoutMs: 60 });
    assert.ok(Date.now() - t0 < 2000, "bounded by the timeout, not by the debugger");
    assert.deepEqual({ ...shot }, { dataUrl: dataUrl(OWN_PNG), w: 800, h: 600 });
    assert.deepEqual(showing.bg.captures.map((a) => a[0]), [1], "captureVisibleTab of the run tab's window");

    const hidden = world({ cdp: true, showing: 4, onDebuggerCommand: hang });
    await assert.rejects(hidden.wv.captureRunTab(3, { cdpTimeoutMs: 60 }), /debugger's screenshot failed \(it did not finish in time\).*isn't/);
    assert.equal(hidden.bg.captures.length, 0, "the window's other tab is never shot");
});

test("a debugger shot that fails falls back the same way, and the refusal names the debugger's failure rather than telling the person to turn it on", async () => {
    const fail = (m) => { if (m === "Page.captureScreenshot") throw new Error("Another debugger is already attached"); };
    const showing = world({ cdp: true, showing: 3, onDebuggerCommand: fail });
    assert.equal((await showing.wv.captureRunTab(3)).dataUrl, dataUrl(OWN_PNG));
    const hidden = world({ cdp: true, showing: 4, onDebuggerCommand: fail });
    const err = await hidden.wv.captureRunTab(3).then(() => null, (e) => e.message);
    assert.match(err, /Another debugger is already attached/);
    assert.doesNotMatch(err, /turn on/);
    assert.equal(hidden.bg.captures.length, 0);
});

test("with the debugger off, the run's tab is shot only while it shows: refused otherwise, and never by switching tabs", async () => {
    const showing = world({ cdp: false, showing: 3 });
    assert.deepEqual({ ...(await showing.wv.captureRunTab(3)) }, { dataUrl: dataUrl(OWN_PNG), w: 800, h: 600 });
    assert.equal(cdpShots(showing.bg).length, 0, "no debugger when it is off");

    const hidden = world({ cdp: false, showing: 4 });
    await assert.rejects(hidden.wv.captureRunTab(3), (e) => e.message === NOT_SHOWING);
    assert.equal(hidden.bg.captures.length, 0);
    assert.equal(hidden.bg.debuggerCalls.length, 0);
});

test("a capture that is not a readable image is refused rather than returned without its size", async () => {
    const { wv } = world({ cdp: false, onCaptureTab: async () => "data:image/png;base64,SHOT" });
    await assert.rejects(wv.captureRunTab(3), /not an image/);
});

// --- a debugger shot is asked for again while none of its asks has answered ---

/** A hidden tab 3 whose captures answer as `answers[n]` says (a value, a promise, a function called for it, or undefined for never), the wait between two asks being `gap` ms. */
function askedAgain(answers, { gap = 10, ...o } = {}) {
    let asks = 0;
    const w = world({ cdp: true, showing: 4, ...o, onDebuggerCommand: async (m) => {
        if (m !== "Page.captureScreenshot") return undefined;
        const a = answers[asks++] ?? new Promise(() => {});
        return typeof a === "function" ? a() : a;
    } });
    const wait = w.bg.context.setTimeout;
    w.bg.context.setTimeout = (f, ms, ...x) => wait(f, ms === SHOT_ASK_AGAIN_MS ? gap : ms, ...x);
    return { ...w, asks: () => cdpShots(w.bg).length };
}
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait until world `w` was asked `n` times; fails when it is not. */
async function until(w, n) {
    for (let i = 0; i < 1000 && w.asks() < n; i++) await pause(1);
    assert.ok(w.asks() >= n, `asked ${w.asks()} times, not ${n}`);
}
/** An answer given by hand: `give()` sends the picture tagged `tag`. */
function byHand(tag) {
    let give;
    const p = new Promise((r) => { give = () => r({ data: png(1600, 1200, tag) }); });
    return Object.assign(p, { give });
}

test("a shot whose first ask gets no answer is asked for again, and the first answer is the shot's", async () => {
    const w = askedAgain([undefined, { data: png(1600, 1200, "second") }]);
    assert.equal((await w.wv.captureRunTab(3)).dataUrl, dataUrl(png(1600, 1200, "second")));
    assert.equal(w.asks(), 2);
    await pause(50);
    assert.equal(w.asks(), 2, "nothing is asked once one has answered");
    const quick = askedAgain([{ data: CDP_PNG }]);
    await quick.wv.captureRunTab(3);
    await pause(50);
    assert.equal(quick.asks(), 1, "a shot answered at once is asked for once");
});

test("an answer that comes after its shot has ended is never a later shot's picture", async () => {
    const late = byHand("A, late"), b = byHand("B");
    const w = askedAgain([late, { data: png(1600, 1200, "A") }, b]);
    assert.equal((await w.wv.captureRunTab(3)).dataUrl, dataUrl(png(1600, 1200, "A")));
    const second = w.wv.captureRunTab(3);
    await until(w, 3);
    late.give();
    await pause(0);
    b.give();
    assert.equal((await second).dataUrl, dataUrl(png(1600, 1200, "B")));
});

test("a shot is asked for at most once for each wait in its bound", async () => {
    assert.equal(SHOT_ASKS_MAX, Math.ceil(CDP_SHOT_MS / SHOT_ASK_AGAIN_MS));
    const w = askedAgain([], { gap: 1 });
    await assert.rejects(w.wv.captureRunTab(3, { cdpTimeoutMs: 300 }), /did not finish in time/);
    assert.equal(w.asks(), SHOT_ASKS_MAX);
});

test("a shot is not asked for again once its turn is stopped, its tab is covered, its bound has passed, or the browser refused", async () => {
    let stop = false;
    const stopped = askedAgain([]);
    const shot = stopped.wv.captureRunTab(3, { stopped: () => stop });
    await until(stopped, 2);
    stop = true;
    await assert.rejects(shot, (e) => e.message === TURN_STOPPED);

    const covered = askedAgain([]);
    const hidden = covered.wv.workerShot(3);
    await until(covered, 2);
    await covered.bg.context.chrome.storage.local.set({ privacyModeSalt: "a".repeat(64), privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
    await pause(0);
    const atCover = covered.asks();
    await assert.rejects(hidden, (e) => e.message === PRIVACY_REFUSAL);
    assert.equal(covered.asks(), atCover, "no ask once the tab is covered");

    const bound = askedAgain([], { gap: 40 });
    await assert.rejects(bound.wv.captureRunTab(3, { cdpTimeoutMs: 60 }), /did not finish in time/);

    const refused = askedAgain([undefined, () => { throw new Error("the target closed"); }]);
    await assert.rejects(refused.wv.captureRunTab(3), /the target closed/);

    const all = [stopped, covered, bound, refused], then = all.map((w) => w.asks());
    await pause(120);
    assert.deepEqual(all.map((w) => w.asks()), then, "no ask after the end");
    assert.deepEqual([then[2], then[3]], [2, 2]);
});

// --- workerShot: the extension's UI masked out, nothing on the page changed ---

const NO_UI = { vw: 800, vh: 600, rects: [] };

test("the shell is asked where the extension's UI is before and after the capture, in the run's document and top frame only; with none, the capture is returned as taken", async () => {
    const order = [];
    const { bg, wv } = world({
        cdp: false,
        onTabMessage: async (_t, msg) => { order.push(msg.type); return NO_UI; },
        onCaptureTab: async () => { order.push("capture"); return dataUrl(OWN_PNG); },
    });
    const shot = await wv.workerShot(3);
    assert.deepEqual({ ...shot }, { dataUrl: dataUrl(OWN_PNG), w: 800, h: 600 });
    assert.deepEqual(order, ["SHOT_RECTS", "capture", "SHOT_RECTS"]);
    const sent = bg.tabMessages.map((a) => JSON.parse(JSON.stringify(a)));
    // A read that starts the shell's watch, and the one that ends it, both for this shot's id: nothing that changes the page.
    const id = sent[0][1].id;
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.deepEqual(sent.map((a) => a[1]), [{ type: "SHOT_RECTS", watch: "begin", id }, { type: "SHOT_RECTS", watch: "end", id }], "a read, and nothing that changes the page");
    assert.ok(sent.every((a) => a[0] === 3 && a[2]?.frameId === 0 && a[2]?.documentId === "doc-3"), "to the run's tab, top frame, pinned to its document");
});

test("a tab with no content script (the send rejects) has no extension UI on it: captured at once, unmasked", async () => {
    const { wv } = world({ cdp: false, onTabMessage: async () => { throw new Error("Could not establish connection. Receiving end does not exist."); } });
    const t0 = Date.now();
    assert.equal((await wv.workerShot(3)).dataUrl, dataUrl(OWN_PNG));
    assert.ok(Date.now() - t0 < 150);
});

test("a shell that is there and does not answer in time (a page holding its main thread) is refused a shot, not shot unmasked", async () => {
    const { bg, wv } = world({ cdp: false, onTabMessage: () => new Promise(() => {}) });
    await assert.rejects(wv.workerShot(3, { rectsMs: 50 }), /^Error: Can't screenshot this tab right now: window\.ml could not locate its own panels on it in time\. Retry; do not change the page to get around this\.$/);
    assert.equal(bg.captures.length, 0, "refused before anything was captured");
    // And when only the second answer is late: the capture taken is not returned.
    let n = 0;
    const late = world({ cdp: false, onTabMessage: () => (n++ === 0 ? NO_UI : new Promise(() => {})) });
    await assert.rejects(late.wv.workerShot(3, { rectsMs: 50 }), /could not locate its own panels/);
    assert.equal(late.bg.captures.length, 1);
});

test("an answer that is not the shell's shape is refused rather than read as no UI", async () => {
    for (const bad of [undefined, null, "x", { rects: [] }, { vw: 800, vh: 600, rects: [{ x: NaN, y: 0, w: 1, h: 1, kind: "card" }] }]) {
        const { wv } = world({ cdp: false, onTabMessage: async () => bad });
        await assert.rejects(wv.workerShot(3), /can't be read/, JSON.stringify(bad));
    }
    // A send that fails other than "nothing is listening" (the shell threw, its port closed) is not "no UI here".
    const { wv } = world({ cdp: false, onTabMessage: async () => { throw new Error("The message port closed before a response was received."); } });
    await assert.rejects(wv.workerShot(3), /can't be read/);
});

test("an extension surface covering most of the viewport (the image viewer) is refused with a sentence, not masked into a grey image", async () => {
    const { wv } = world({ cdp: false, onTabMessage: async () => ({ vw: 800, vh: 600, rects: [{ x: 0, y: 0, w: 800, h: 600, kind: "lightbox" }] }) });
    await assert.rejects(wv.workerShot(3), /image viewer is open over the page: close it \(Esc\)/);
});

test("a shot of a run whose page is held once the capture is taken is refused with the fixed sentence, on both capture paths", async () => {
    const SALT = "a".repeat(64), PAGE = "https://run.example/report";
    const holding = (url) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [77], urls: { 77: createHash("sha256").update(`${SALT}\n${url}`).digest("hex") }, pending: [] } });
    for (const cdp of [false, true]) for (const [held, refused] of [["https://other.example/x", false], [PAGE, true]]) {
        let bg, taken = 0;
        const cover = () => { taken++; bg.setLocal(holding(held)); };
        const w = world({
            cdp, onTabMessage: async () => NO_UI,
            onDebuggerCommand: (m) => { if (m !== "Page.captureScreenshot") return undefined; cover(); return { data: OWN_PNG }; },
            onCaptureTab: async () => { cover(); return dataUrl(OWN_PNG); },
        });
        bg = w.bg;
        bg.commit(3, { documentId: "doc-3", url: PAGE });
        w.wv.seedRun("run-1", 3);
        const got = await w.wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.equal(taken, 1, `cdp=${cdp}: control, the capture was taken`);
        assert.equal(got, refused ? PRIVACY_REFUSAL : dataUrl(OWN_PNG), `cdp=${cdp}, held ${held}`);
    }
});

// --- which capture a begin with no painted frame is good for ---

const UNPAINTED = { ...NO_UI, unpainted: true };
const CANT_LOCATE = /could not locate its own panels on it in time/;
/** A world whose shell answers each begin with `begins(n)` (n from 1); `log` lists the shell's questions and the captures, in order, each question with the number of its id. */
function shotLog({ begins, onCapture, onDebugger, ...o }) {
    const log = [], ids = [];
    let n = 0;
    const w = world({
        ...o,
        onTabMessage: async (_t, m) => {
            if (m.type !== "SHOT_RECTS") return undefined;
            if (!ids.includes(m.id)) ids.push(m.id);
            log.push(`${m.watch} ${ids.indexOf(m.id) + 1}`);
            return m.watch === "begin" ? begins(++n) : NO_UI;
        },
        onDebuggerCommand: async (m) => { if (m !== "Page.captureScreenshot") return undefined; log.push("debugger"); await onDebugger?.(w); return { data: CDP_PNG }; },
        onCaptureTab: async () => { log.push("own tab"); await onCapture?.(w); return dataUrl(OWN_PNG); },
    });
    return { ...w, log };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

test("a tab that is not showing is shot by the debugger on a begin with no painted frame, and that begin's rects are masked", async () => {
    const plain = shotLog({ cdp: true, showing: 4, begins: () => UNPAINTED });
    assert.equal((await plain.wv.workerShot(3)).dataUrl, dataUrl(CDP_PNG));
    assert.deepEqual(plain.log, ["begin 1", "debugger", "end 1"]);
    const covered = shotLog({ cdp: true, showing: 4, begins: () => ({ ...UNPAINTED, rects: [{ x: 0, y: 0, w: 800, h: 600, kind: "lightbox" }] }) });
    await assert.rejects(covered.wv.workerShot(3), /image viewer is open over the page/, "the begin's rects reach the mask");
});

test("an own-tab capture needs a begin answered after painted frames: after one with none, a new begin of its own id is asked, and its answer is the one used", async () => {
    // The debugger fails on a tab that shows by then, so what is left is the own-tab capture.
    const turn = () => { throw new Error("the debugger failed"); };
    const full = { ...UNPAINTED, rects: [{ x: 0, y: 0, w: 800, h: 600, kind: "lightbox" }] };
    const again = shotLog({ cdp: true, showing: 3, begins: (n) => (n === 1 ? full : NO_UI), onDebugger: turn });
    assert.equal((await again.wv.workerShot(3)).dataUrl, dataUrl(OWN_PNG), "judged by the second begin, not by the first one's rects");
    assert.deepEqual(again.log, ["begin 1", "debugger", "end 1", "begin 2", "own tab", "end 2"]);
    // And with no painted frame the second time either, nothing is captured and both watches are ended.
    const never = shotLog({ cdp: true, showing: 3, begins: () => UNPAINTED, onDebugger: turn });
    await assert.rejects(never.wv.workerShot(3), CANT_LOCATE);
    await settle();
    assert.deepEqual(never.log, ["begin 1", "debugger", "end 1", "begin 2", "end 2"]);
    assert.equal(never.bg.captures.length, 0);
});

test("the second begin is judged as the first is: a tampered UI is refused, and a Stop during it captures nothing", async () => {
    const tampered = shotLog({ cdp: false, begins: (n) => (n === 1 ? UNPAINTED : { ...NO_UI, tampered: true }) });
    await assert.rejects(tampered.wv.workerShot(3));
    assert.equal(tampered.bg.captures.length, 0);
    let stop = false;
    const stopped = shotLog({ cdp: false, begins: (n) => { if (n === 2) stop = true; return n === 1 ? UNPAINTED : NO_UI; } });
    await assert.rejects(stopped.wv.workerShot(3, { stopped: () => stop }));
    assert.equal(stopped.bg.captures.length, 0);
});

test("a tab that is not showing whose debugger shot fails is refused with the debugger's failure, and its shell is not asked again", async () => {
    const w = shotLog({ cdp: true, showing: 4, begins: () => UNPAINTED, onDebugger: () => { throw new Error("Another debugger is already attached"); } });
    await assert.rejects(w.wv.workerShot(3), /debugger's screenshot failed \(.*Another debugger is already attached.*\).*this one isn't/);
    await settle();
    assert.deepEqual(w.log, ["begin 1", "debugger", "end 1"]);
    assert.equal(w.bg.captures.length, 0);
});

test("with the debugger off, a tab that is not showing is refused as that before its shell is asked anything", async () => {
    const w = shotLog({ cdp: false, showing: 4, begins: () => UNPAINTED });
    await assert.rejects(w.wv.workerShot(3), (e) => e.message === NOT_SHOWING);
    await settle();
    assert.deepEqual(w.log, []);
});

test("a covered tab's shot is privacy mode's refusal, before the one for a tab that is not showing, and neither its shell nor the debugger is asked", async () => {
    for (const cdp of [false, true]) for (const showing of [3, 4]) {
        const w = shotLog({ cdp, showing, begins: () => NO_UI });
        const cover = (all) => w.bg.context.chrome.storage.local.set({ privacyModeSalt: "a".repeat(64), privacyMode: { all, tabs: [], urls: {}, pending: [] } });
        await cover(true);
        await assert.rejects(w.wv.workerShot(3), (e) => e.message === PRIVACY_REFUSAL, `cdp=${cdp}, showing ${showing}`);
        await settle();
        assert.deepEqual(w.log, [], `cdp=${cdp}, showing ${showing}: nothing asked, nothing captured`);
        await cover(false);
        await w.wv.workerShot(3).catch(() => undefined);
        assert.equal(w.log.length > 0, cdp || showing === 3, "control: uncovered, the shell is asked wherever a shot is possible");
    }
});

test("the active tab of a window that paints no frames is refused with the debugger off, not shot", async () => {
    const w = shotLog({ cdp: false, showing: 3, begins: () => UNPAINTED });
    await assert.rejects(w.wv.workerShot(3), CANT_LOCATE);
    await settle();
    assert.deepEqual(w.log, ["begin 1", "end 1", "begin 2", "end 2"]);
    assert.equal(w.bg.captures.length, 0);
});

test("two shots of one tab at once: each capture is held to the begin it asked, whichever is answered first", async () => {
    // The first shot's begins (1, then 3) have no painted frame and are answered late; the second's (2) has one.
    const w = shotLog({ cdp: false, showing: 3, begins: async (n) => { if (n === 1) await new Promise((r) => setTimeout(r, 40)); return n === 2 ? NO_UI : UNPAINTED; } });
    const [a, b] = await Promise.allSettled([w.wv.workerShot(3), w.wv.workerShot(3)]);
    assert.match(String(a.reason?.message), CANT_LOCATE);
    assert.equal(b.value?.dataUrl, dataUrl(OWN_PNG));
    assert.equal(w.bg.captures.length, 1);
});

// --- workerVisionChat: the page's request, sent by the worker, counted into the run ---

/** The wire bodies a world sends, with the per-request id (minted by the worker for each call) left out. */
const noRequestId = (body) => JSON.parse(JSON.stringify(body, (k, v) => (k === "request" ? undefined : v)));

test("the worker's vision request is the one oneShotRequest builds for the same inputs, on the wire byte for byte, and its usage lands in the run's spend", async () => {
    const bodies = [];
    const { bg, wv } = world({ onFetch: (c) => { if (c.body?.messages) bodies.push(c.body); return jsonResponse({ model: "reader-vl", choices: [{ message: { content: "A blue button." } }], usage: { prompt_tokens: 812, completion_tokens: 9 } }); } });
    const prompt = "Describe the current page concisely — what is shown and what stands out.";
    const o = { images: [dataUrl(OWN_PNG)], model: "reader-vl", maxTokens: 512, numCtx: 8192 };
    wv.seedRun("run-1", 3);
    assert.equal(await wv.workerVisionChat("run-1", prompt, o), "A blue button.");
    await bg.send({ type: "FETCH_LLM", payload: oneShotRequest(prompt, { ...o, session: hintSession("run-1") }) });
    assert.equal(bodies.length, 2);
    assert.equal(JSON.stringify(noRequestId(bodies[0])), JSON.stringify(noRequestId(bodies[1])));
    assert.ok(JSON.stringify(bodies[0]).includes(OWN_PNG), "the image is in the request");
    const { calls_: one, ...total1 } = JSON.parse(JSON.stringify(wv.spend("run-1")));
    assert.deepEqual(total1, { prompt: 812, completion: 9, calls: 1, byModel: [{ model: "reader-vl", prompt: 812, completion: 9, calls: 1 }] });
    assert.deepEqual(one.map((c) => [c.model, c.prompt, c.completion]), [["reader-vl", 812, 9]], "the call itself is kept, for spend");
});

test("a second call adds to the same run's spend; a run the worker holds no state for sends nothing", async () => {
    let n = 0;
    const { wv } = world({ onFetch: () => { n++; return jsonResponse({ model: "reader-vl", choices: [{ message: { content: "x" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }); } });
    wv.seedRun("run-1", 3);
    await wv.workerVisionChat("run-1", "a", { images: [], model: "reader-vl", maxTokens: 64, numCtx: null });
    await wv.workerVisionChat("run-1", "b", { images: [], model: "reader-vl", maxTokens: 64, numCtx: null });
    const { calls_: two, ...total2 } = JSON.parse(JSON.stringify(wv.spend("run-1")));
    assert.deepEqual(total2, { prompt: 20, completion: 4, calls: 2, byModel: [{ model: "reader-vl", prompt: 20, completion: 4, calls: 2 }] });
    assert.equal(two.length, 2);
    await assert.rejects(wv.workerVisionChat("run-unknown", "c", { images: [], model: null, maxTokens: 64, numCtx: null }), /no worker state/);
    assert.equal(n, 2, "the unknown run's call was never sent");
});
