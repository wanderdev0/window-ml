// An `.xlsx` workbook opened in the chat page's file overlay, in the real extension: a run's Python leaves the file in
// the session's folder, the offscreen document's worker reads it, and the overlay draws one sheet of cell values
// (docs/spec/XLSX_PREVIEW.md). The parser's own cases are in tests/xlsx-read.test.mjs; this proves the worker starts from
// the built extension, and that picking a sheet reaches it again.
import { test, expect } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

/** `XLSX_MEASURE=<file.xlsx>` opens that workbook instead and prints how long the grid took, for the spec's figures. */
const MEASURE = process.env.XLSX_MEASURE;
const FIXTURE = new URL("../fixtures/xlsx/openpyxl.xlsx", import.meta.url);

test("a workbook a run wrote opens as a table of its cell values, says what is left out, and shows the hidden sheet when picked", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const b64 = fs.readFileSync(MEASURE || FIXTURE).toString("base64");
        fake.setScript([
            { tool: "python_exec", args: { code: `import base64\nwith open('/files/agent/book.xlsx', 'wb') as f:\n    f.write(base64.b64decode('${b64}'))` } },
            { content: "done" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "write a workbook", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 60000 }).toBe(2);

        const frame = await openRunInSidebar(page, { task: "write a workbook" });
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("done", { timeout: 20000 });
        const edits = frame.locator(".stedits");
        if (!await edits.count()) await frame.locator(".astep.tool").first().click();
        const link = frame.locator(".stedits-path", { hasText: "agent/book.xlsx" });
        if (!await link.isVisible()) await edits.getByText(/1 file/).click();
        await link.click({ modifiers: ["ControlOrMeta"] });
        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(`chrome-extension://${ext.extensionId}/chat.html`));
        await expect.poll(() => chats().length, { timeout: 20000 }).toBe(1);
        const chat = chats()[0];
        const box = chat.locator(".chat-lightbox");
        const grid = box.getByRole("region", { name: "Cell values" });

        if (MEASURE) {
            await expect(grid).toBeVisible({ timeout: 60000 });
            const times = [];
            for (let i = 0; i < 5; i++) {
                await chat.keyboard.press("Escape");
                await expect(box).toHaveCount(0);
                const t = Date.now();
                await chat.locator('[data-sel="agent/book.xlsx"]').dblclick();
                await expect(grid).toBeVisible({ timeout: 60000 });
                times.push(Date.now() - t);
            }
            console.log(`${MEASURE.split("/").pop()}: open to grid ${times.join(", ")} ms; ${await grid.locator("tbody tr").count()} rows`);
            console.log(await box.innerText().then((s) => s.match(/Cell values only[^\n]*/)?.[0]));
            return;
        }

        await expect(grid).toBeVisible({ timeout: 20000 });
        await expect(box).toContainText("Cell values only. Formatting, formulas and charts are not shown.");
        await expect(grid).toContainText("Tea <green>");
        await expect(grid.getByText("2026-12-24", { exact: true })).toBeVisible();
        await expect(grid.getByText("not calculated").first()).toBeVisible();   // openpyxl saves a formula with no result

        // Another sheet is a second request to the runtime: its one cell sits at its own row and column.
        const names = box.getByRole("group", { name: "Sheets" });
        await expect(names.getByRole("button")).toHaveCount(3);
        await names.getByRole("button", { name: /^Hidden/ }).click();
        await expect(grid.locator("tbody tr")).toHaveCount(1);
        await expect(grid.locator("tbody th")).toHaveText("4");
        await expect(grid.locator("tbody td").nth(2)).toHaveText("deep");
        await names.getByRole("button", { name: "Empty" }).click();
        await expect(box).toContainText("No cell values in this sheet.");
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});
