// shot-behind.test.mjs — `tab.screenshot` of a tab that is not in front (src/sw/shot-behind.ts), sent to the built worker over a sessions port: the debugger's attach and detach around it, who keeps the debugger, and each refusal.
// guards: src/sw/shot-behind.ts shotBehind
// guards: src/sw/shot-behind.ts uncoveredShot
// guards: src/sw/sw-cdp.ts borrowDebugger

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { SHOT_CDP_NOT_ATTACHED, SHOT_CDP_NOT_HELD, SHOT_CDP_OFF } from "../src/sw/shot-behind.ts";
import { CDP_SHOT_MS } from "../src/sw/worker-vision.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const PNG = (() => {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii"); b.writeUInt32BE(800, 16); b.writeUInt32BE(600, 20);
    return b.toString("base64");
})();
const NO_UI = { vw: 800, vh: 600, rects: [] };
const IN_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const COVERS = { privacyMode: { all: false, tabs: [3], urls: {}, pending: [] } };

/** Tab 3 behind tab 4 in one window, and a sessions port to ask on. `shell` answers for tab 3's content script. */
function world({ cdp = true, front = false, own, capture = () => ({ data: PNG }), shell = () => NO_UI, ...o } = {}) {
    const openTabs = o.openTabs ?? [{ id: 3, windowId: 1, active: front, url: "https://run.example/" }, { id: 4, windowId: 1, active: !front, url: "https://other.example/" }];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", cdp },
        openTabs,
        onTabMessage: async (_t, m) => (m.type === "SHOT_RECTS" ? shell(m) : m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onDebuggerCommand: async (m) => (m === "Page.captureScreenshot" ? capture(bg) : undefined),
        onCaptureTab: async () => (own ? own(bg) : assert.fail("the window shows another tab")),
        onFetch: (c) => jsonResponse(c.url.endsWith("/api/models") ? { data: [{ id: "m" }] } : { choices: [{ message: { content: "done" } }] }), ...o,
    });
    bg.commit(3, { documentId: "doc-3", url: "https://run.example/" });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    let id = 0;
    const shoot = async (c = {}) => {
        const mine = ++id;
        port.send({ type: "cmd", id: mine, command: { type: "tab.screenshot", runtime: "local", target: { tabId: 3 }, ...c } });
        for (let i = 0; i < 400; i++) {
            const m = port.messages.find((x) => x.type === "result" && x.id === mine);
            if (m) return m.result;
            await new Promise((r) => setTimeout(r, 5));
        }
        return assert.fail("the command was not answered");
    };
    const debuggerSaw = () => bg.debuggerCalls.map((c) => (c[0] === "sendCommand" ? c[2] : c[0]));
    return { bg, openTabs, shoot, debuggerSaw };
}
const said = (r) => (r.ok ? "ok" : `${r.error.code}: ${r.error.message}`);

// --- the debugger is attached for the shot and let go after it ---

test("a tab behind another is shot through the debugger: one attach, one capture, one detach, and the tab stays behind", async () => {
    const w = world();
    const r = await w.shoot();
    assert.equal(r.ok && r.data.image, `data:image/png;base64,${PNG}`);
    assert.deepEqual([r.data.width, r.data.height], [800, 600]);
    assert.deepEqual(w.debuggerSaw(), ["attach", "Page.captureScreenshot", "detach"]);
    assert.ok(w.bg.debuggerCalls.every((c) => c[1].tabId === 3));
});

test("two shots of one tab at once share one attach, and the detach comes after the second", async () => {
    const w = world();
    assert.deepEqual((await Promise.all([w.shoot(), w.shoot()])).map(said), ["ok", "ok"]);
    assert.deepEqual(w.debuggerSaw(), ["attach", "Page.captureScreenshot", "Page.captureScreenshot", "detach"]);
});

test("a debugger that something else holds is left attached: held before the shot, or taken while it was under way", async () => {
    const before = world();
    await before.bg.context.__mlWorkerVisionForTest.captureRunTab(3);
    assert.equal(said(await before.shoot()), "ok");
    assert.deepEqual(before.debuggerSaw(), ["attach", "Page.captureScreenshot", "Page.captureScreenshot"]);
    let other;
    const during = world({ capture: (bg) => { other ??= bg.context.__mlWorkerVisionForTest.captureRunTab(3); return { data: PNG }; } });
    assert.equal(said(await during.shoot()), "ok");
    await other;
    assert.ok(!during.debuggerSaw().includes("detach"), during.debuggerSaw().join());
});

/** Hold the `nth` attach of a world until the returned `go` runs; `asked` answers once it is reached. */
function holdAttach(w, nth) {
    const d = w.bg.context.chrome.debugger, real = d.attach;
    let n = 0, go, reached;
    const asked = new Promise((r) => { reached = r; }), opened = new Promise((r) => { go = r; });
    d.attach = async (...x) => { if (++n === nth) { reached(); await opened; } return real(...x); };
    return { asked, go };
}

test("a run whose attach had not answered when the shot began keeps the debugger", async () => {
    let held, endRun, runCaptures;
    const began = new Promise((r) => { runCaptures = r; });
    let n = 0;
    const w = world({ capture: async () => {
        if (++n === 1) { held.go(); await began; return { data: PNG }; }   // the shot's: the run's attach answers inside it
        runCaptures();
        await new Promise((r) => { endRun = r; });
        return { data: PNG };
    } });
    held = holdAttach(w, 1);
    const run = w.bg.context.__mlWorkerVisionForTest.captureRunTab(3);
    await held.asked;
    assert.equal(said(await w.shoot()), "ok");
    assert.equal(n, 2, "the run's capture is under way");
    assert.ok(!w.debuggerSaw().includes("detach"), w.debuggerSaw().join());
    endRun();
    assert.ok((await run).dataUrl);
});

test("a debugger a run used and let go of before the shot began is the shot's to let go of", async () => {
    const w = world(), wait = w.bg.context.setTimeout;
    // The idle timer that lets go of the run's attachment comes at once here.
    w.bg.context.setTimeout = (f, ms, ...x) => wait(f, ms === 20_000 ? 0 : ms, ...x);
    await w.bg.context.__mlWorkerVisionForTest.captureRunTab(3);
    for (let i = 0; i < 100 && !w.debuggerSaw().includes("detach"); i++) await new Promise((r) => setTimeout(r, 5));
    w.bg.context.setTimeout = wait;
    const run = ["attach", "Page.captureScreenshot", "detach"];
    assert.deepEqual(w.debuggerSaw(), run, "the fixture: used, and let go of");
    assert.equal(said(await w.shoot()), "ok");
    assert.deepEqual(w.debuggerSaw(), [...run, ...run]);
});

test("an attach that answers after the shot was given up is let go of, and nothing is captured", async () => {
    const w = world(), held = holdAttach(w, 1);
    // The shot's bound comes at 50 ms here.
    const wait = w.bg.context.setTimeout;
    w.bg.context.setTimeout = (f, ms, ...x) => wait(f, ms === CDP_SHOT_MS ? 50 : ms, ...x);
    const shot = w.shoot();
    await held.asked;
    assert.match(said(await shot), /^failed: .*did not finish in time/);
    assert.deepEqual(w.debuggerSaw(), []);
    held.go();
    for (let i = 0; i < 100 && !w.debuggerSaw().includes("detach"); i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(w.debuggerSaw(), ["attach", "detach"]);
    assert.equal(said(await w.shoot()), "ok", "the next shot attaches again");
    assert.deepEqual(w.debuggerSaw(), ["attach", "detach", "attach", "Page.captureScreenshot", "detach"]);
});

test("a capture that fails is `failed`, and the debugger is let go all the same", async () => {
    const w = world({ capture: () => { throw new Error("the target crashed"); } });
    assert.match(said(await w.shoot()), /^failed: .*the target crashed/);
    assert.deepEqual(w.debuggerSaw().at(-1), "detach");
});

// --- what is refused ---

test("refused before any debugger command: the debugger off, its permission not held, a covered tab, and a tab that cannot say where our panels are", async () => {
    const none = () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
    for (const [o, want] of [
        [{ cdp: false }, `conflict: ${SHOT_CDP_OFF}`],
        [{ debuggerPermission: false }, `conflict: ${SHOT_CDP_NOT_HELD}`],
        [{ local: COVERS }, `forbidden: ${IN_TAB}`],
        [{ shell: none }, /^failed: .*could not locate its own panels/],
    ]) {
        const w = world(o), got = said(await w.shoot());
        if (want instanceof RegExp) assert.match(got, want); else assert.equal(got, want);
        assert.deepEqual(w.debuggerSaw(), [], got);
    }
});

test("a tab the debugger cannot attach to is refused, and is not brought to the front", async () => {
    const w = world();
    w.bg.context.chrome.debugger.attach = async () => { throw new Error("Cannot access a chrome:// URL"); };
    assert.equal(said(await w.shoot()), `conflict: ${SHOT_CDP_NOT_ATTACHED}`);
    assert.deepEqual(w.debuggerSaw(), []);
});

test("a cover that begins during the capture gives no picture, neither to that shot nor to the one waiting behind it", async () => {
    let taken = 0;
    const w = world({ capture: (bg) => { taken++; bg.setLocal(COVERS); return { data: PNG }; } });
    assert.deepEqual((await Promise.all([w.shoot(), w.shoot()])).map(said), [`forbidden: ${IN_TAB}`, `forbidden: ${IN_TAB}`]);
    assert.equal(taken, 1);
    assert.equal(w.debuggerSaw().filter((c) => c === "detach").length, 1);
});

test("a tab covered right before the debugger would attach is not attached to", async () => {
    let located = false, covered = false;
    const w = world({ shell: () => { located = true; return NO_UI; } });
    // The settings are the last thing the capture reads before it attaches.
    const sync = w.bg.context.chrome.storage.sync, get = sync.get;
    sync.get = async (...x) => { const got = await get.apply(sync, x); if (located && !covered) { covered = true; w.bg.setLocal(COVERS); } return got; };
    assert.equal(said(await w.shoot()), `forbidden: ${IN_TAB}`);
    assert.ok(covered, "the fixture: covered after our panels were located");
    assert.deepEqual(w.debuggerSaw(), []);
});

test("a covered tab in front is refused the same way: before the capture, and when the cover begins during it", async () => {
    let taken = 0;
    const own = (bg) => { taken++; bg.setLocal(COVERS); return `data:image/png;base64,${PNG}`; };
    assert.equal(said(await world({ front: true, own, local: COVERS }).shoot()), `forbidden: ${IN_TAB}`);
    assert.equal(taken, 0);
    assert.equal(said(await world({ front: true, own }).shoot()), `forbidden: ${IN_TAB}`);
    assert.equal(taken, 1);
    assert.equal(said(await world({ front: true, own: () => `data:image/png;base64,${PNG}` }).shoot()), "ok", "control: with no cover it is captured");
});

test("a tab is refused as a covered one, in front or behind, when a run on it is recorded at a covered page", async () => {
    const SALT = "a".repeat(64), PAGE = "https://run.example/report";
    const holding = (url) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [77], urls: { 77: createHash("sha256").update(`${SALT}\n${url}`).digest("hex") }, pending: [] } });
    for (const front of [true, false]) for (const [held, want] of [[PAGE, `forbidden: ${IN_TAB}`], ["https://other.example/x", "ok"]]) {
        const w = world({ front, own: () => `data:image/png;base64,${PNG}` });
        w.openTabs[0].url = PAGE;
        w.bg.commit(3, { documentId: "doc-3", url: PAGE });
        await w.bg.context.__mlStartUserRunForTest(3, { task: "probe", surface: "hud", maxSteps: 1 });
        // The tab goes on to a page nothing covers, and the first page is covered after that.
        w.openTabs[0].url = "https://run.example/";
        w.bg.commit(3, { documentId: "doc-4", url: "https://run.example/" });
        w.bg.setLocal(holding(held));
        assert.equal(said(await w.shoot()), want, `front ${front}, held ${held}`);
    }
});

test("a tab that is not a web page is no such tab, in front or behind", async () => {
    for (const front of [true, false]) for (const url of ["chrome://settings/", "chrome-extension://abc/popup.html", "file:///etc/hosts", "about:blank"]) {
        const w = world({ front, openTabs: [{ id: 3, windowId: 1, active: front, url }, { id: 4, windowId: 1, active: !front, url: "https://other.example/" }] });
        assert.equal(said(await w.shoot()), "not-found: no such tab", url);
        assert.deepEqual(w.debuggerSaw(), []);
    }
});
