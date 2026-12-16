// drain.spec.mjs — the wired per-test fake drain fails the test that leaves a model call behind.
import { test, expect } from "./fake-log-fixture.mjs";
import { drainTestFakes } from "./fake-log.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { createServer } from "node:http";

let ext, fake, site;

test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    // A page whose /slow.json answers after a beat, so the run's next model call lands after the test body ends.
    const server = createServer((req, res) => {
        if (req.url === "/slow.json") {
            setTimeout(() => {
                res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
                res.end(JSON.stringify({ ok: true }));
            }, 800);
            return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end("<!doctype html><title>drain</title><p>drain page</p>");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    site = { url: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((r) => server.close(r)) };
    ext = await launchExtension();
    await configureExtension(ext.sw, {
        chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model",
        modelFilter: "", debugMode: "off",
    });
});

test.afterAll(async () => {
    await ext?.close();
    await fake?.stop();
    await site?.stop();
});

// --- the wired drain fails a test that leaves a model call behind ---
test("the drain fails a test whose run makes its next model call after the body ends", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    fake.setScript([{ tool: "fetch_url", args: { url: site.url + "/slow.json" } }, { content: "done" }]);
    const before = fake.calls().length;
    await page.evaluate(() => { window.ml.agent("read the slow file", { env: false, approvalRouting: "external" }).catch(() => {}); return true; });
    await expect.poll(() => fake.calls().length - before, { timeout: 10000 }).toBe(1);   // first turn answered; fetch_url is in flight
    // Ask the drain here so the late-call message is pinned; then the body ends and the fixture's own drain sees the
    // run's second turn finish (its answer is scripted) without a late call.
    await expect(drainTestFakes(test.info().title)).rejects.toThrow(/left a late model call after it ended/);
});

// --- a default "ui" gate parked at the drain is reported as parked ---
test("the drain reports a default \"ui\" gate parked at the end as parked", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    fake.setScript([
        { tool: "exec", args: { js: "document.title = 'UI-PARKED'; 'x'" } },
        { content: "done" },
    ]);
    const before = fake.calls().length;
    // Default routing ("ui"): a human-only gate, invisible to __mlApprovals.list().
    await page.evaluate(() => {
        window.__gatedRun = window.ml.createAgent({ env: false });
        window.__gatedRunP = window.__gatedRun.run("Set the title.").catch(() => {});
        return true;
    });
    await expect.poll(() => fake.calls().length - before, { timeout: 15000 }).toBeGreaterThanOrEqual(1);
    // Wait for the gate to open in the worker without relying on the external channel, which cannot see "ui" gates.
    await expect.poll(() => ext.sw.evaluate(() => globalThis.__mlRunStateForTest().pendingApprovals), { timeout: 10000 }).toBe(1);
    expect(await ext.sw.evaluate(() => globalThis.__mlApprovals.list())).toHaveLength(0);
    await expect(drainTestFakes(test.info().title))
        .rejects.toThrow(/left a run parked at an approval gate \(1 pending gate\(s\), 1 active run\(s\)\)/);
    // Cancel the parked run before the fixture's own drain, so this row ends idle and clean.
    await page.evaluate(async () => { window.__gatedRun.cancel(); await window.__gatedRunP; return true; });
    await expect.poll(() => ext.sw.evaluate(() => globalThis.__mlRunStateForTest().pendingApprovals), { timeout: 10000 }).toBe(0);
    await expect.poll(() => ext.sw.evaluate(() => {
        const s = globalThis.__mlRunStateForTest?.();
        return !s || (s.controllers.length === 0 && s.starting.length === 0 && s.activeRuns.every(([, ids]) => ids.length === 0));
    }), { timeout: 10000, message: "the cancelled run left the worker's state" }).toBe(true);
    await page.close();
});
