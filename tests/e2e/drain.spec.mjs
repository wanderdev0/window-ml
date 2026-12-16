// drain.spec.mjs — the wired per-test fake drain fails the test that leaves a model call behind.
import { test, expect } from "./fake-log-fixture.mjs";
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
test.fail("the drain fails a test whose run makes its next model call after the body ends", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    fake.setScript([{ tool: "fetch_url", args: { url: site.url + "/slow.json" } }, { content: "done" }]);
    const before = fake.calls().length;
    await page.evaluate(() => { window.ml.agent("read the slow file", { env: false, approvalRouting: "external" }).catch(() => {}); return true; });
    await expect.poll(() => fake.calls().length - before, { timeout: 10000 }).toBe(1);   // first turn answered; fetch_url is in flight
    // The body ends here: the fetch returns during the drain and the run's SECOND model call arrives after the test.
});
