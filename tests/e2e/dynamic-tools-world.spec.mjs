// dynamic-tools-world.spec.mjs — the world an exec that names `ml.dynamicTools` runs in, in a real browser (docs/dev/readonly-exec.md).
//
// Real Chromium with the built extension against the scripted fake model, on an approved page that offers one tool, with
// one tool on the server. The run is one the person starts, and every card is approved.
import http from "node:http";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orders</title></head><body><h1>Orders</h1></body></html>`;
const BUNDLE = [{ id: "srv", name: "Srv", description: "d", specs: [{ name: "echo", description: "echo", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
const exec = (js) => ({ tool: "exec", args: { js } });
/** The tool message the model was given by request `i`: the newest one in it. */
const answered = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content);

// --- the world an exec that names ml.dynamicTools runs in ---

test("an exec that names ml.dynamicTools, with no world given, runs in an isolated world and its page tool and server tool answer", async () => {
    test.setTimeout(120_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(HTML); });
    await new Promise((r) => site.listen(0, "127.0.0.1", r));
    const ext = await launchExtension();
    const gates = [];
    let watching = true, watcher = Promise.resolve();
    try {
        fake.setServerTools(BUNDLE);
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", functionSurface: true, autoApproveReadonly: true, commanderServerTools: ["srv"] });
        const page = await ext.context.newPage();
        await page.goto(`http://127.0.0.1:${site.address().port}/`);
        await waitForMl(page);
        await page.evaluate(() => {
            window.__calls = [];
            return window.ml.offerTools([window.ml.defineTool({
                name: "get_order", description: "Reads one order.", capabilities: [], parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
                run: (args) => { window.__calls.push(args.id); return `Order ${args.id} ships on Friday.`; },
            })]);
        });
        watcher = (async () => {
            while (watching) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) {
                    gates.push(g);
                    await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
                }
                await new Promise((r) => setTimeout(r, 100));
            }
        })();
        fake.setScript([
            exec('document.body.dataset.a = "1"; return await ml.dynamicTools["@page"].get_order({ id: "A-101" })'),
            exec('document.body.dataset.b = "1"; return await ml.dynamicTools.srv.echo({ q: "A-102" })'),
            { content: "done" }]);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
        const { hash } = await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "read the orders", surface: "hud", hud: "quiet", stream: true, maxSteps: 10 }, { approvalRouting: "both" }), tabId);
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the model was asked three times" }).toBeGreaterThanOrEqual(3);
        await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);

        const [fromPage, fromServer] = [answered(fake, 1), answered(fake, 2)];
        const NOTE = "Ran in an isolated world because it calls tools through ml.dynamicTools";
        expect(fromPage).toContain("Order A-101 ships on Friday.");
        expect(fromPage).toContain(NOTE);
        expect(await page.evaluate(() => window.__calls)).toEqual(["A-101"]);
        expect(fromServer).toContain(NOTE);
        expect(fromServer).not.toMatch(/^Error/);
        expect(fake.toolCalls().length).toBe(1);
        expect(JSON.stringify(fake.toolCalls()[0])).toContain("A-102");
        // Each exec is a card, and each tool it calls is a card of its own inside it.
        expect(gates.filter((g) => g.tool === "exec").length).toBe(2);
        expect(gates.filter((g) => g.tool !== "exec" && JSON.stringify(g).includes("A-102")).length).toBe(1);
        expect(await page.evaluate(() => ({ ...document.body.dataset }))).toEqual({ a: "1", b: "1" });
    } finally {
        watching = false;
        await watcher;
        await ext.close();
        await fake.stop();
        await new Promise((r) => { site.closeAllConnections(); site.close(r); });
    }
});
