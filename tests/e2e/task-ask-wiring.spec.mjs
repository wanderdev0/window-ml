// task-ask-wiring.spec.mjs — a detached Python cell's call to another site asks as its TASK, on the sidebar's deck, after the
// turn that started the cell has ended (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell"). Real Chromium with the built
// extension against the fake backend. The run's SECOND turn starts the cell, so the cumulative step it detached from (the
// event's `task.step`) differs from the turn's own (`task.localStep`, the number on the card): the card's link must reach the
// step by the cumulative one. The cell sleeps past its lease, then reads a URL on a second local server (another site, so
// the call needs the person): nothing reaches that server until the person approves the card. Self-skips without the
// bundled Pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launchExtension, configureExtension, waitForMl, watchRunEvents, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HAS_PYODIDE = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs"));
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
const BODY = "TASK-ASK-BODY-7731";

/** A second local server on another host name than the page's: what the cell reads, with every request it got. */
async function serveData() {
    /** @type {string[]} */
    const hits = [];
    const srv = http.createServer((req, res) => { hits.push(req.url ?? ""); res.writeHead(200, { "content-type": "text/plain" }); res.end(BODY); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(undefined)));
    const port = /** @type {any} */ (srv.address()).port;
    return { url: `http://127.0.0.1:${port}/data.txt`, hits, close: () => new Promise((r) => srv.close(r)) };
}

// --- a continued turn's detached cell: its ask on the deck ---

/**
 * The scenario. `answer` is who approves the call: the deck's own Approve button on the page's overlay, or an external
 * approver (`__mlApprovals`, which the run opts into with `approvalRouting: "both"`): the same worker-side gate either way.
 * @param {"card" | "external"} answer
 */
async function scenario(answer) {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(240_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const data = await serveData();
    const ext = await launchExtension();
    let stop = false;
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        // Turn 1 answers at once. Turn 2 detaches a cell that outlives its lease, and ends. The cell's finish wakes the run: that
        // turn reads the cell's output, so the fetched body is in its request iff the call ran.
        const code = ["import asyncio", "await asyncio.sleep(4)", `r = ml.fetch(${JSON.stringify(data.url)})`, 'print("FETCHED", r["text"])'].join("\n");
        fake.setScript([
            { content: "Ready." },
            { tool: "python_exec", args: { code, expect_ms: 300 } },
            { content: "The cell is running." },
            (/** @type {any} */ body) => ({ content: `Saw: ${JSON.stringify(body.messages.at(-1)?.content ?? "").slice(0, 400)}` }),
        ]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        const events = [];
        const watch = await watchRunEvents(ext, page, (/** @type {any} */ ev) => events.push(ev));
        // The person answers the cell's own gate only: the task ask is left to its card.
        (async () => {
            while (!stop) {
                try {
                    for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []))
                        if (g.tool === "python_exec" && !g.task && !g.askId) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
                } catch { /* the page is closing */ }
                await sleep(200);
            }
        })();
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const { hash } = await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "say ready", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "turn 1 ended" }).toBeGreaterThanOrEqual(1);
        await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "turn 1's run settled" }).toBe(false);
        await ext.sw.evaluate((h) => globalThis.__mlUserRunActionForTest(h, "send", { text: "now run the cell", surface: "overlay" }), hash);
        // Turn 2 is over once the model has answered after the cell's detach: no tool is pending, and the cell is still running.
        await expect.poll(() => fake.calls().length, { timeout: 120_000, message: "turn 2 ended" }).toBeGreaterThanOrEqual(3);
        await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "turn 2's run settled" }).toBe(false);
        expect(data.hits, "the cell has not read the URL yet").toEqual([]);

        // The ask arrives after the turn: an event of its own, naming its task, never one on a step.
        await expect.poll(() => events.some((e) => e.kind === "agent-task-ask" && e.ask?.state === "pending"), { timeout: 120_000, message: "the cell's ml.fetch raised a task ask" }).toBe(true);
        const ask = events.find((e) => e.kind === "agent-task-ask" && e.ask?.state === "pending").ask;
        expect(ask.kind).toBe("fetch");
        expect(ask.task.localStep, "turn 2's first step").toBe(1);
        expect(ask.task.step, "the cumulative step differs from the turn's own").toBeGreaterThan(ask.task.localStep);
        expect(events.filter((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.id === ask.id)), "no step carries the ask").toEqual([]);

        // The card is on the sidebar's deck; its link goes to the step that detached the cell.
        const frame = await openRunInSidebar(page, { task: "say ready" });
        const card = frame.locator(".task-ask-deck .task-ask-card");
        await expect(card).toHaveCount(1, { timeout: 30_000 });
        await expect(card.locator(".task-ask-sub")).toContainText(`Detached from step ${ask.task.localStep} at`);
        await card.locator(".task-ask-step-link").click();
        const stepEv = events.find((e) => e.kind === "agent-step" && e.tool === "python_exec");
        expect(stepEv, "the detaching step's event").toBeTruthy();
        await expect(frame.locator(`[data-astep-seq="${stepEv.seq}"]`), "the link reached the detaching step").toBeVisible();
        await expect(frame.locator(`[data-astep-seq="${stepEv.seq}"]`).first()).toContainText(`detached as task ${ask.task.id}`);
        expect(data.hits, "a look at the card ran nothing").toEqual([]);

        // Approve: the call runs, and the cell's output reaches the model on the wake that follows.
        if (answer === "card") {
            const approve = frame.locator(".task-ask-deck .task-ask-card .appr-btn.yes:not(.held)");
            await expect(approve).toBeVisible({ timeout: 10_000 });
            await approve.click();
        } else {
            const key = `${hash}:${ask.task.seq}#${ask.id}`;
            expect(await ext.sw.evaluate((k) => globalThis.__mlApprovals.list().find((g) => g.key === k)?.task?.id, key), "the external approver's descriptor names the task").toBe(ask.task.id);
            await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), key);
        }
        await expect.poll(() => data.hits, { timeout: 60_000, message: "the approved call reached the server" }).toEqual(["/data.txt"]);
        await expect.poll(() => fake.calls().length, { timeout: 120_000, message: "the cell's finish woke the run" }).toBeGreaterThanOrEqual(4);
        const woke = JSON.stringify(fake.calls().at(-1).messages);
        expect(woke, "the cell's output reached the model").toContain(`FETCHED ${BODY}`);
        await expect(frame.locator(".task-ask-deck"), "the answered card left the deck").toHaveCount(0, { timeout: 15_000 });
        await watch.close();
    } finally {
        stop = true;
        await ext.close();
        await fake.stop?.();
        await site.stop?.();
        await data.close();
    }
}

test("a detached cell of a continued turn raises a task ask: the deck shows its card, the card's link reaches the detaching step, and an external approval lets the fetch run", async () => {
    await scenario("external");
});

// The page's overlay sends the answer as SET_APPROVAL from the page's tab, which the worker accepts only for the tab its run INBOX is on
// (`senderOwnsRun`, sw-runs.ts); the inbox closes with the turn (sw-run-host.ts, `runInboxes.delete`), so between turns the card's
// answer is dropped and the cell's call waits out its five minutes. An expected failure until that is repaired, in this PR.
test("a detached cell of a continued turn raises a task ask: the deck's own Approve button, pressed after the turn has ended, lets the fetch run", async () => {
    test.fail(true, "the overlay's answer between turns is dropped by senderOwnsRun (repaired in a later commit)");
    test.setTimeout(150_000);
    await scenario("card");
});
