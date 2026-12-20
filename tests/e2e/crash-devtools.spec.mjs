// crash-devtools.spec.mjs — when a run's tab's renderer crashes, does the extension's DevTools panel for that tab survive, and does it keep receiving the worker's run events over its `ml-devtools` port?
//
// MEASURES today's behaviour (nothing in src/ changes): the assertions pin what was observed, each with a message naming it.
// Method: launch with `--auto-open-devtools-for-tabs`, select our panel in every DevTools window through the front end's own
// module (panel.html loads only once its panel is selected), then, INSIDE the panel.html of the DevTools window whose
// `chrome.devtools.inspectedWindow.tabId` is the page's tab, open a SECOND `ml-devtools` port (same document, same worker
// path as the real panel's) and stamp every message it receives. A worker-hosted run then crashes the tab as its first call is served:
// the call meets the dead renderer and the turn ends on it (#2501), so the worker emits events for the tab AFTER the crash.
//
// OBSERVED (headless, 2026-12-19, four runs): from Playwright's `crash` event, 6-7 messages before and 3-4 after (all
// `__mlDebug`, within 14 ms: the crashed call's result and the answer), logged only; from the second model call, the PINNED
// anchor (step 4), 1 `__mlDebug` (the answer) in the last two runs. `disconnected` false; panel.html still listed; `1+1` is 2.
// Since #2501 a crash ends the turn, so the model is not asked again: the pinned anchor is now the crashed call's DONE
// event on the panel's port. (The turn's result does not arrive there: a page-started run's caller in the page fans it,
// and that page is dead.) Observed then (headless, 2026-12-19): 7 messages before the crash event, 1 after (that DONE event).
// So the DevTools panel is a surface the crash offer can reach: it outlives the renderer, and the worker's events for the tab
// still arrive on its port.

import { test, expect } from "./fake-log-fixture.mjs";
import { createServer } from "node:http";
import { launchExtension, configureExtension, waitForMl, approveOrigin } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

let ext, fake, site;

test.describe.configure({ mode: "default", timeout: 90_000 });

test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    const srv = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><title>health</title></head><body><h1>Healthy page</h1></body></html>`);
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    site = { url: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) };
    ext = await launchExtension({ sidePanel: true, args: ["--auto-open-devtools-for-tabs"] });
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "devtools", agentHudInDevtools: false });
    await approveOrigin(ext.sw, site.url);
});
test.afterAll(async () => { await ext?.close(); await fake?.stop(); await site?.stop(); });

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** The CDP target list of the launched browser. */
async function targets() { return (await (await fetch(`${ext.cdpEndpoint}/json/list`)).json()); }

/**
 * Evaluate `expression` in a CDP target (awaiting a promise, by value) over its WebSocket; `{ error }` on a timeout or a throw.
 * @param {string} wsUrl the target's `webSocketDebuggerUrl`
 * @param {string} expression
 * @param {number} [timeoutMs]
 */
async function cdpEval(wsUrl, expression, timeoutMs = 5000) {
    const ws = new WebSocket(wsUrl);
    try {
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); setTimeout(() => rej(new Error("ws open timeout")), timeoutMs); });
        return await new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ error: "timeout" }), timeoutMs);
            ws.onmessage = (m) => {
                const d = JSON.parse(m.data);
                if (d.id !== 1) return;
                clearTimeout(timer);
                resolve(d.result?.exceptionDetails ? { error: d.result.exceptionDetails.text + " " + (d.result.result?.description ?? "") } : { value: d.result?.result?.value });
            };
            ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
        });
    } catch (e) { return { error: String(e) }; }
    finally { try { ws.close(); } catch { /* gone */ } }
}

/** Select our panel in every DevTools window, so each loads its panel.html. */
async function selectOurPanel() {
    const expr = `(async () => { const L = await import("./ui/legacy/legacy.js"); const iv = L.InspectorView.InspectorView.instance(); const tp = iv.tabbedPane ?? iv.tabbedPaneInternal; const ids = tp?.tabIds?.() ?? []; const mine = ids.find((i) => /chrome-extension/.test(i)); if (mine) await iv.showPanel(mine); return mine ?? null; })()`;
    for (const t of (await targets()).filter((t) => t.url.startsWith("devtools://"))) await cdpEval(t.webSocketDebuggerUrl, expr);
}

/** The panel.html iframe targets now listed. */
async function panelTargets() { return (await targets()).filter((t) => t.url.startsWith(`chrome-extension://${ext.extensionId}/panel.html`)); }

test("D1. a renderer crash: the DevTools panel for that tab survives, and its ml-devtools port goes on receiving the worker's events", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, new URL(page.url()).origin);

    // 1. our panel is selected, so panel.html loads; find the one inspecting our tab
    let mine = null;
    for (let i = 0; i < 20 && !mine; i++) {
        await selectOurPanel();
        await sleep(1500);
        for (const t of await panelTargets()) {
            const r = await cdpEval(t.webSocketDebuggerUrl, "chrome.devtools.inspectedWindow.tabId");
            if (r.value === tabId) { mine = t; break; }
        }
    }
    expect(mine, "panel.html for the page's tab was listed once our panel was selected").not.toBeNull();
    const panelWs = mine.webSocketDebuggerUrl;

    // 2. a second ml-devtools port, inside that panel.html
    const opened = await cdpEval(panelWs, `(() => { const p = globalThis.__crashProbe = { msgs: [], disconnected: false }; const port = chrome.runtime.connect({ name: "ml-devtools" }); port.onMessage.addListener((m) => p.msgs.push({ at: Date.now(), debug: !!m.__mlDebug, replay: Array.isArray(m.replay), kind: m.__mlDebug?.kind ?? null, summary: m.__mlDebug?.summary ?? null, tool: m.__mlDebug?.tool ?? null, text: m.__mlDebug?.tool && !m.__mlDebug.pending && m.__mlDebug.result != null ? String(m.__mlDebug.modelResult ?? m.__mlDebug.result) : null })); port.onDisconnect.addListener(() => { p.disconnected = true; }); port.postMessage({ type: "ml-devtools-init", tabId: ${tabId} }); return true; })()`);
    expect(opened.value, "the probe port opened inside panel.html").toBe(true);

    // 3. a worker-hosted run: the tab crashes as the model's first call is served (as page-health C1 does), the call
    // meets the dead renderer, and the turn ends on it (#2501). "After the crash" is timed from Playwright's own `crash`
    // event, so no event the worker sent before the renderer died is counted.
    const before0 = fake.calls().length;
    let crashedAt = 0;
    page.once("crash", () => { crashedAt = Date.now(); });
    fake.setScript([
        () => {
            page.context().newCDPSession(page).then((cdp) => { cdp.send("Page.crash").catch(() => {}); });   // never answers: the renderer dies
            return { tool: "pageInfo", args: {} };
        },
        () => ({ content: "run went on" }),
    ]);
    page.evaluate(() => { window.ml.agent("Read the page.", { env: false, approvalRouting: "external" }).catch(() => {}); return true; }).catch(() => {});
    const read = async () => { const v = (await cdpEval(panelWs, "JSON.stringify(globalThis.__crashProbe)")).value; return v ? JSON.parse(v) : null; };
    const ended = (p) => (p?.msgs ?? []).find((m) => m.tool === "pageInfo" && m.text != null);
    const deadline = Date.now() + 45_000;
    let parsed = await read();
    while (!ended(parsed) && Date.now() < deadline) { await sleep(250); parsed = await read(); }
    await sleep(3000);   // a model call the crash should prevent would come here; the ring batches
    parsed = await read();
    expect(crashedAt, "Playwright saw the renderer crash").toBeGreaterThan(0);
    const result = ended(parsed);
    expect(result, "the crashed call's DONE event reached the panel's port").toBeTruthy();
    expect(result.text, "the call met the crashed page, so its DONE event was sent after the crash").toMatch(/crash/i);
    expect(fake.calls().length - before0, "the model was not asked again after the crash").toBe(1);

    // 4. measure
    // The PIN is causal: the call's DONE event is sent only after the call met the dead renderer, so it was sent after the
    // crash. The crash-event split below is the measurement, logged, NOT pinned: it is stamped in
    // node when Playwright delivers the event, which a slow runner can deliver after the worker's last event.
    const afterAsk = (parsed?.msgs ?? []).filter((m) => m.at >= result.at);
    const after = (parsed?.msgs ?? []).filter((m) => m.at >= crashedAt);
    const before = (parsed?.msgs ?? []).filter((m) => m.at < crashedAt);
    const alive = await cdpEval(panelWs, "1+1");
    const stillListed = (await panelTargets()).some((t) => t.webSocketDebuggerUrl === panelWs);
    console.log("CRASH-DEVTOOLS " + JSON.stringify({ before: before.length, after: after.length, afterDebug: after.filter((m) => m.debug).length, afterAskDebug: afterAsk.filter((m) => m.debug).length, disconnected: parsed?.disconnected, stillListed, alive, firstAfterMs: after[0] ? after[0].at - crashedAt : null, lastAfterMs: after.length ? after.at(-1).at - crashedAt : null }));

    expect(stillListed, "(a) the panel.html target is still listed after the crash").toBe(true);
    expect(alive.value, "(a) the panel still evaluates 1+1").toBe(2);
    expect(parsed?.disconnected, "(b) the panel's ml-devtools port was not disconnected by the crash").toBe(false);
    expect(afterAsk.filter((m) => m.debug).length, "(b) events reach the panel's port after the crash: the crashed call's result").toBeGreaterThan(0);
    expect((parsed?.msgs ?? []).filter((m) => m.kind === "agent-result").map((m) => m.summary), "(c) exactly one result reached the panel's port, the worker's, with the crash summary (#2527)").toEqual(["The page in this run's tab crashed, so the turn ended."]);
    await page.close({ runBeforeUnload: false }).catch(() => {});
});
