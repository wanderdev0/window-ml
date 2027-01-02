// python-returned-values.spec.mjs — a run that works on what its Python cells return: a groupby's keys, a value_counts and a table past the preview, each read back by a later cell through its pointer.
//
// The whole route through the built extension: the Python worker, the value store, the pointer the model is told, and the
// table the person sees. tests/python-returned-table.test.mjs covers the worker's half of it. Self-SKIPS without the fork core.
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LOAD = `import pandas as pd
sales = pd.DataFrame({'city': ['Oslo', 'Bergen', 'Oslo', 'Tromso', 'Bergen', 'Oslo'], 'units': [3, 5, 4, 1, 2, 6]})
sales.groupby('city').sum()`;
const BIG = `orders = pd.DataFrame({'order': ['A%03d' % i for i in range(300)], 'units': range(300)})
orders.groupby('order').sum()`;

/** What each cell is for, its code, and what the model must read back. */
const CELLS = [
    { args: { code: LOAD, token: "units by city" }, says: [/Bergen\s+7/, /Oslo\s+13/, /Tromso\s+1/] },
    { args: { code: "t = ml.table('@tool:\"units by city\"')\nbest = t.sort_values('units', ascending=False)\n[list(t.columns), best['city'].tolist()[0], best['units'].tolist()[0]]" },
        says: [/\["city","units"\],\s*"Oslo",\s*13/] },
    { args: { code: "sales['city'].value_counts()", token: "rows by city" }, says: [/Oslo\s+3/, /Bergen\s+2/] },
    { args: { code: "t = ml.table('@tool:\"rows by city\"')\n[list(t.columns), t['city'].tolist()]" }, says: [/\["city","count"\]/, /"Oslo","Bergen","Tromso"/] },
    { args: { code: BIG, token: "every order" }, says: [/A000/, /300 rows/] },
    { args: { code: "t = ml.table('@tool:\"every order\"')\n[list(t.columns), len(t), t['order'].tolist()[-1], int(t['units'].sum())]" }, says: [/\["order","units"\],\s*300,\s*"A299",\s*44850/] },
];

// --- a returned table keeps its labels, for the model's next cell and for the person ---

test("a run reads back its groupby, its counts and a 300-row table with their labels, and the panel shows them", async ({}, info) => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        fake.setScript([...CELLS.map(({ args }) => ({ tool: "python_exec", args })), { content: "Oslo sold the most: 13 units." }]);
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 950 });
        await page.goto(`${fake.url}/api/version`);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, fake.url);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "which city sold the most", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        const asked = [];
        const withTools = () => fake.calls().filter((c) => c.tools?.length);
        for (let i = 0; i < 1200 && withTools().length <= CELLS.length; i++) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) { asked.push(g.key); await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key); }
            await sleep(100);
        }
        const out = (withTools().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
        out.forEach((t, i) => console.log(`--- cell ${i + 1} ---\n${t.slice(0, 900)}`));
        expect(out.length, "every cell answered").toBe(CELLS.length);
        expect.soft(asked, "every cell is inside the read-only dialect, so none asks").toEqual([]);

        const frame = await openRunInSidebar(page, { task: "which city sold the most" });
        const steps = frame.locator(".astep.tool");
        await expect(steps).toHaveCount(CELLS.length, { timeout: 20000 });
        for (const n of [0, 2, 4]) {
            const step = steps.nth(n);
            if (!(await step.locator(".r-py-in").count())) await step.locator(".astep-head").click();
            await expect(step.locator(".r-py-in").first()).toBeVisible();
            await step.scrollIntoViewIfNeeded();
            await step.screenshot({ path: info.outputPath(`cell-${n + 1}.png`) });
        }
        await page.screenshot({ path: info.outputPath("panel.png") });
        CELLS.forEach(({ says }, i) => { for (const re of says) expect.soft(out[i], `cell ${i + 1}`).toMatch(re); });
        const texts = async (n, what) => (await steps.nth(n).locator(`table ${what}`).allInnerTexts()).map((t) => t.trim()).filter(Boolean);
        const heads = (n) => texts(n, "th");
        expect.soft((await heads(0)).join(" ")).toMatch(/city.*units/);
        expect.soft((await heads(2)).join(" ")).toMatch(/city.*count/);
        // Past the preview the panel opens on the summary, one row a column.
        expect.soft((await texts(4, "td")).filter((t) => t === "order" || t === "units")).toEqual(["order", "units"]);
        await expect.soft(steps.nth(4)).toContainText("300 rows × 2 columns");
    } finally { await ext.close(); fake.stop?.(); }
});
