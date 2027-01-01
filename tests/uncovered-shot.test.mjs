// uncovered-shot.test.mjs — a screenshot that privacy mode covered its run, or its tab, for some of the time it was taken: refused on every path a run's screenshot takes, the cover still on or over when the picture comes.
// guards: src/sw/run-covered.ts watchRunCover
// guards: src/sw/run-covered.ts whileUncovered
// guards: src/sw/sw-capture.ts whileTabUncovered

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 20000 };
const PNG = (() => {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii"); b.writeUInt32BE(800, 16); b.writeUInt32BE(600, 20);
    return b.toString("base64");
})();
const IMAGE = `data:image/png;base64,${PNG}`;
const SALT = "a".repeat(64);
const PAGE = "https://run.example/report", BEFORE = "https://run.example/before";
const IN_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const UNAPPROVED = "Refused: https://run.example is not approved to use window.ml. Allow it from the extension's toolbar button.";

const switchOf = (o) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [], urls: {}, pending: [], ...o } });
const OFF = switchOf({});
const holding = (url) => switchOf({ tabs: [77], urls: { 77: createHash("sha256").update(`${SALT}\n${url}`).digest("hex") } });
const TAB = switchOf({ tabs: [3], urls: { 3: "0".repeat(64) } });

/** Tab 3, in front of tab 4 or behind it, with the run `run-1` on it. `during(bg)` runs inside each capture, whichever way it is taken. */
function world({ cdp, front = true, during = () => {} }) {
    const openTabs = [{ id: 3, windowId: 1, active: front, url: PAGE }, { id: 4, windowId: 1, active: !front, url: "https://other.example/" }];
    let bg, taken = 0;
    const capture = async () => { taken++; await during(bg); };
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", cdp }, openTabs,
        onTabMessage: async (_t, m) => (m.type === "SHOT_RECTS" ? { vw: 800, vh: 600, rects: [] } : m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onDebuggerCommand: async (m) => { if (m !== "Page.captureScreenshot") return undefined; await capture(); return { data: PNG }; },
        onCaptureTab: async () => { await capture(); return IMAGE; },
        onFetch: (c) => jsonResponse(c.url.endsWith("/api/models") ? { data: [{ id: "m" }] } : { choices: [{ message: { content: "done" } }] }),
    });
    bg.commit(3, { documentId: "doc-3", url: PAGE });
    return { bg, openTabs, taken: () => taken };
}

/** The switch turned on and off again inside a capture, each change told to the worker. */
const onAndOff = (on) => (bg) => { bg.setLocal(on); bg.setLocal(OFF); };
/** What covers the run, told apart by what the switch holds; the last is the control. */
const COVERS = [["the tab", TAB, true], ["the run's recorded page", holding(PAGE), true], ["every tab", switchOf({ all: true }), true], ["a page no run is on", holding("https://never.example/"), false]];

// --- a run's own screenshot, which look, locate, verify, an answer's images and a python image all take ---

test("a run's screenshot is refused with privacy mode's sentence when its run was covered only while it was taken, on both capture paths, its tab showing or not", T, async () => {
    for (const { cdp, front } of [{ cdp: false, front: true }, { cdp: true, front: true }, { cdp: true, front: false }]) for (const [what, on, refused] of COVERS) {
        const w = world({ cdp, front, during: onAndOff(on) }), wv = w.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.equal(w.taken(), 1, `cdp=${cdp} front=${front}, ${what}: the picture was taken`);
        assert.equal(got, refused ? PRIVACY_REFUSAL : IMAGE, `cdp=${cdp} front=${front}, ${what}`);
    }
});

test("a cover that ends the debugger's pending capture is said as privacy mode's sentence, not as a debugger that failed", T, async () => {
    for (const front of [true, false]) {
        let drop;
        const w = world({ cdp: true, front, during: (bg) => drop ? undefined : new Promise((_, reject) => { drop = () => reject(new Error("Detached while handling command.")); onAndOff(TAB)(bg); }) });
        // The browser rejects what a debugger had pending when it is detached.
        const d = w.bg.context.chrome.debugger, real = d.detach;
        d.detach = async (...x) => { const r = await real(...x); drop?.(); return r; };
        const wv = w.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.ok(drop && w.bg.debuggerCalls.some((c) => c[0] === "detach"), "the cover let go of the debugger");
        assert.equal(got, PRIVACY_REFUSAL, `front=${front}`);
    }
});

test("an address the tab took while the picture was taken is judged too, though the tab left it again", T, async () => {
    for (const [held, refused] of [["https://run.example/vault", true], ["https://never.example/", false]]) {
        const w = world({ cdp: false, during: (bg) => {
            bg.sameDocumentNav(3, { documentId: "doc-3", url: "https://run.example/vault" });
            bg.sameDocumentNav(3, { documentId: "doc-3", url: PAGE });
        } });
        const wv = w.bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        w.bg.setLocal(holding(held));
        const got = await wv.workerShot(3, { runId: "run-1" }).then((s) => s.dataUrl, (e) => e.message);
        assert.equal(got, refused ? PRIVACY_REFUSAL : IMAGE, held);
    }
});

test("a screenshot is refused for a cover of its own time only: the next one, with nothing covered, is given", T, async () => {
    let on = true;
    const w = world({ cdp: false, during: (bg) => { if (on) onAndOff(TAB)(bg); } }), wv = w.bg.context.__mlWorkerVisionForTest;
    wv.seedRun("run-1", 3);
    await assert.rejects(wv.workerShot(3, { runId: "run-1" }), (e) => e.message === PRIVACY_REFUSAL);
    on = false;
    assert.equal((await wv.workerShot(3, { runId: "run-1" })).dataUrl, IMAGE);
});

// --- a device's screenshot of a tab ---

test("tab.screenshot is refused with the person's sentence when the tab, or the page a run on it is recorded at, was covered only while it was taken, in front and behind", T, async () => {
    for (const front of [true, false]) for (const [what, on, refused] of [["the tab", TAB, true], ["the run's recorded page", holding(BEFORE), true], ["a page no run is on", holding("https://never.example/"), false]]) {
        const w = world({ cdp: true, front, during: onAndOff(on) });
        // The run starts on one page and the tab goes on to another, so only the run's row holds the first.
        w.openTabs[0].url = BEFORE;
        w.bg.commit(3, { documentId: "doc-before", url: BEFORE });
        await w.bg.context.__mlStartUserRunForTest(3, { task: "probe", surface: "hud", maxSteps: 1 });
        w.openTabs[0].url = PAGE;
        w.bg.commit(3, { documentId: "doc-3", url: PAGE });
        const port = w.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
        port.send({ type: "cmd", id: 1, command: { type: "tab.screenshot", runtime: "local", target: { tabId: 3 } } });
        let m;
        for (let i = 0; i < 400 && !m; i++) { m = port.messages.find((x) => x.type === "result" && x.id === 1); if (!m) await new Promise((r) => setTimeout(r, 5)); }
        assert.ok(m, "the command was answered");
        assert.equal(w.taken(), 1, `front=${front}, ${what}: the picture was taken`);
        assert.equal(m.result.ok ? m.result.data.image : `${m.result.error.code}: ${m.result.error.message}`, refused ? `forbidden: ${IN_TAB}` : IMAGE, `front=${front}, ${what}`);
    }
});

// --- a page's own screenshot ---

test("a page whose tab was covered while its screenshot was taken gets the answer a page that is not approved gets, the cover still on or over", T, async () => {
    const sender = { tab: { id: 3, windowId: 1, url: PAGE }, frameId: 0, url: PAGE, origin: "https://run.example" };
    const on = (bg) => bg.setLocal(TAB);
    for (const cdp of [false, true]) for (const [what, during, refused] of [["on and off", onAndOff(TAB), true], ["still on", on, true], ["another tab's page", onAndOff(holding(PAGE)), false]]) {
        const w = world({ cdp, during });
        const r = await w.bg.send({ type: "CAPTURE_TAB", payload: {} }, sender);
        assert.ok(w.taken() >= 1, `cdp=${cdp}, ${what}: the picture was taken`);
        assert.deepEqual(JSON.parse(JSON.stringify(r)), refused ? { error: UNAPPROVED } : { data: IMAGE }, `cdp=${cdp}, ${what}`);
    }
});
