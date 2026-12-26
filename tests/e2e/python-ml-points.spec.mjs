// python-ml-points.spec.mjs — `ml.Point` and `ml.Box` through the built extension: an unasked cell returns one, the model
// is handed a token, and a click on that token lands on the page where the numbers say.
//
// docs/spec/ML_PYTHON.md, "ml.Point and ml.Box". The whole route (python worker, offscreen document, service worker, the
// tab's token registry), which tests/python-ml-points.test.mjs covers only in halves. Self-SKIPS without the fork core.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { POINTS_DESCRIPTION, POINTS_NOT_JSON } from "../../src/python/ml-points.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A page with one button at (100, 100) to (300, 200) that counts its clicks. */
async function servePage() {
    const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Points</title><body style='margin:0;height:600px'><button style='position:absolute;left:100px;top:100px;width:200px;height:100px' onclick='document.title = \"clicked\"'>Go</button>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => srv.close(r)) };
}

// --- a returned point is a token the run can click ---

test("an unasked cell's ml.Point becomes a token, one kept for the next cell too, and clicking it hits the page there", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await servePage();
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const events = [];
        const watch = await watchRunEvents(ext, page, (ev) => events.push(ev));
        fake.setScript([
            { tool: "python_exec", args: { code: "p = ml.Point(200, 150)\nreturn p" } },
            { tool: "python_exec", args: { code: "return {'go': p, 'area': ml.Box(100, 100, 300, 200)}" } },
            { tool: "python_exec", args: { code: "return [p, float('nan')]" } },
            { tool: "python_exec", args: { code: "import numpy as np\nreturn {'p': p, 'a': np.array([1, 2])}" } },
            (body) => ({ tool: "click", args: { selector: JSON.stringify(body.messages).match(/@pt:[0-9a-f]+/g)?.at(-1) ?? "none" } }),
            { content: "done" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "click the button", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        for (let i = 0; i < 900 && fake.calls().length < 6; i++) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            await sleep(100);
        }
        await watch.close();
        const calls = fake.calls().filter((c) => c.tools?.length);
        const out = (calls.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
        expect(out.length, JSON.stringify(out)).toBe(5);
        expect(out[0]).toMatch(/→ @pt:[0-9a-f]+ at \(200, 150\)/);
        expect(out[1]).toMatch(/\{"go":"@pt:[0-9a-f]+ \(200, 150\)","area":"@box:[0-9a-f]+ \(100, 100, 300, 200\)"\}/);
        // Beside a value JSON cannot carry, no token and one line. An array is a JSON list, so a point beside one gets its token.
        expect(out[2]).toContain(POINTS_NOT_JSON); expect(out[2]).not.toMatch(/@pt:/);
        expect(out[3]).toMatch(/\{"p":"@pt:[0-9a-f]+ \(200, 150\)","a":\[1,2\]\}/); expect(out[3]).not.toContain(POINTS_NOT_JSON);
        console.log("beside a NaN:", out[2], "| beside an array:", out[3]);
        expect(events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && (e.awaitingApproval || e.approvalExternal)), "no cell asked").toEqual([]);
        await expect(page).toHaveTitle("clicked");
        const described = calls[0].tools.map((t) => (t.function ?? t).description ?? "").find((d) => d.startsWith("Run SANDBOXED Python"));
        expect(described).toContain(POINTS_DESCRIPTION);
    } finally { await ext.close(); fake.stop?.(); await site.close(); }
});

// --- a run whose loop is in the page ---

// The page's own `ml.pythonExec` answer carries `points` for this path: the tool runs in the page and mints there.
test("an agent run hosted in the page mints a returned ml.Point in the page, and its click on the token lands", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await servePage();
    const ext = await launchExtension();
    try {
        // No debug surface, and an origin that approves its own calls: the loop stays in the page.
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", pageApprovalDomains: [new URL(site.url).origin] });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        fake.setScript([
            { tool: "python_exec", args: { code: "return [ml.Point(200, 150), 7]" } },
            (body) => ({ tool: "click", args: { selector: JSON.stringify(body.messages).match(/@pt:[0-9a-f]+/g)?.at(-1) ?? "none" } }),
            { content: "done" },
        ]);
        const answer = await page.evaluate(async () => {
            const direct = await window.ml.pythonExec("return [ml.Point(200, 150), 7]");
            await window.ml.agent("click the button", { env: false, approve: () => true, extraTools: [window.ml.pythonTool(), window.ml.clickTool()] });
            return direct;
        });
        expect(answer.value).toEqual([{ x: 200, y: 150 }, 7]);
        expect(answer.points).toEqual({ points: [[[0], [200, 150]]], total: 1, cut: false });
        const out = fake.calls().at(-1).messages.filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
        expect(out[0]).toMatch(/\["@pt:[0-9a-f]+ \(200, 150\)",7\]/);
        await expect(page).toHaveTitle("clicked");
        expect(await ext.sw.evaluate(() => globalThis.__mlApprovals.list().length), "nothing was hosted by the worker").toBe(0);
    } finally { await ext.close(); fake.stop?.(); await site.close(); }
});
