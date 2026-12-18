// ask-after-restart.spec.mjs — a nested ask that is waiting on the person when the service worker stops: the cell that
// raised it is told, at once, that the extension restarted before the call answered, and carries on; Chrome's own
// transport message never reaches it (docs/spec/ASYNC_CALLS.md, "After a worker eviction"). Real Chromium, because the stop is the browser's own
// (CDP `ServiceWorker.stopAllWorkers`, what DevTools' Stop and the ~30 s idle eviction do). Self-skips without the
// bundled Pyodide.
//
// Every nested ask is awaited inside the worker's ML_CALL handler, so the offscreen document's sendMessage is still
// pending when the worker stops; it rejects at once. Before the fix the relay passed Chrome's rejection text to the cell.
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launchExtension, configureExtension, waitForMl, approveGates } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HAS_PYODIDE = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs"));

/** What the cell reads, as offscreen.ts `restartedCallText` words it for `ml.fetch`. */
const RESTARTED = "ml.fetch: the extension restarted before this call answered. It may not have run.";
/** The cell's kill: `detachedTaskMaxMin` as the test sets it. Any correct fix answers the cell before its kill. */
const CAP_MIN = 2;
/** How soon after the worker's stop the cell must have read the text and ended: the rejection is immediate (about 50 ms
 *  measured), so 5 s is margin for the cell to print and the offscreen document to report it, not a wait for a timer. */
const BOUND_MS = 5_000;

// --- a waiting ask after the worker restarts ---

// The fix turns this row: it deletes the `test.fail` line. Marked so the suite is green while the cell reads Chrome's text;
// `SHOW_PENDING=1` runs it as a plain test, to read the real failure (the pointer-values.spec.mjs convention).
test("a Python cell waiting on a nested ask reads that the extension restarted, within 5 s of the worker stopping, never Chrome's transport text, and ends", async () => {
    test.fail(!process.env.SHOW_PENDING, "the relay passes Chrome's rejection text to the cell");
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(150_000);
    // The ask: ml.fetch of a URL the cell was not approved for raises a nested `fetch` ask in an approved cell
    // (sw-ml-fetch.ts, `raiseAsk`), before any network. The cell's own gate is approved; nobody answers the nested ask.
    const target = "https://ask-restart.example/data.json";
    const code = [
        "import json",
        "try:",
        `    await ml.fetch(${JSON.stringify(target)})`,
        '    print("NOT-REFUSED")',
        "except Exception as e:",
        `    m = str(e)`,
        `    print("CAUGHT" if ${JSON.stringify(RESTARTED)} in m and "message channel" not in m and "listener" not in m else "OTHER " + m)`,
    ].join("\n");
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    let stopApprover = () => {};
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true, detachedTaskMaxMin: CAP_MIN });
        fake.setScript([{ tool: "python_exec", args: { code } }, { content: "Done." }]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        // An extension page outlives the worker: it records every PY_DONE the offscreen document broadcasts for a leased cell.
        const watcher = await ext.context.newPage();
        await watcher.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        await watcher.evaluate(() => {
            /** @type {any} */ (window).__done = [];
            chrome.runtime.onMessage.addListener((m) => {
                if (m?.type !== "PY_DONE") return undefined;
                const e = { cell: m.cell, ok: m.ok, bytes: m.bytes, at: Date.now(), result: null };
                /** @type {any} */ (window).__done.push(e);
                // Diagnostic only: the worker may take the held result first, then this reads null.
                chrome.runtime.sendMessage({ type: "PY_RESULT", cell: m.cell }).then((r) => { e.result = r?.result ?? null; }).catch(() => {});
                return undefined;
            });
        });
        // Approves the run's own python_exec gate only; the nested `sheet` ask is another tool and stays unanswered.
        stopApprover = approveGates(ext);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "read the sheet", hud: "quiet", surface: "hud" }, { approvalRouting: "both" }), tabId);

        // The nested ask is up and unanswered: a gate with an askId for the sheet.
        await expect.poll(
            () => ext.sw.evaluate(() => (/** @type {any} */ (globalThis).__mlApprovals?.list?.() ?? []).filter((/** @type {any} */ g) => g.askId).map((/** @type {any} */ g) => g.tool)),
            { timeout: 60_000, message: "the cell's ml.fetch call raised a nested ask" },
        ).toContain("fetch");

        const askSeenAt = Date.now();   // the cell's own PY_DONE after this is its end
        // Stop the worker the way DevTools' Stop does. Everything it held (the ask's timers, the card) is gone.
        const cdp = await ext.context.newCDPSession(page);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        const stoppedAt = Date.now();

        // The cell ends: visible (the dialect's own read-only try of the cell ends earlier, with its own PY_DONE: skipped by time) as the offscreen document's own PY_DONE. The wait breaks on that, not on a sleep.
        let done = null;
        while (!done && Date.now() - stoppedAt < BOUND_MS) {
            done = await watcher.evaluate((from) => /** @type {any} */ (window).__done.find((/** @type {any} */ d) => d.at >= from) ?? null, askSeenAt);
            if (!done) await new Promise((r) => setTimeout(r, 500));
        }
        if (done) { await new Promise((r) => setTimeout(r, 1000)); done = await watcher.evaluate((from) => /** @type {any} */ (window).__done.find((/** @type {any} */ d) => d.at >= from), askSeenAt); }
        const waited = Date.now() - stoppedAt;
        // "CAUGHT\n" is 7 bytes of stdout; Chrome's text, any other text, or NOT-REFUSED is a different count.
        expect(done, `the cell ended within ${BOUND_MS} ms of the worker's stop (waited ${waited} ms)`).not.toBeNull();
        expect(done.ok, `the cell ended by being killed, not by catching the refusal (PY_DONE ${JSON.stringify(done)}, result ${JSON.stringify(done.result)}, ask seen at ${askSeenAt}, worker stopped at ${stoppedAt}, ${waited} ms later)`).toBe(true);
        expect(done.bytes, `stdout was exactly "CAUGHT" (${JSON.stringify(done)}; ask seen ${askSeenAt}, stop ${stoppedAt}, result ${JSON.stringify(done.result)})`).toBe("CAUGHT\n".length);
    } finally {
        stopApprover();
        await ext.close();
        await fake.stop?.();
        await site.stop?.();
    }
});
