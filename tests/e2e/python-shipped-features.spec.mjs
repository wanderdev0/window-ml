// python-shipped-features.spec.mjs — shipped Python features through the built extension: what a scripted model receives for each cell, what the panel shows, and how many approvals were asked.
//
// Covered: Stop during one long time.sleep, pd.read_csv over /files and an io.StringIO, Decimal as a callback, a returned
// numpy array with bare dir() and np.int64, and ml.fetch from a cell. Self-SKIPS without the fork core.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const NO_FORK = "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const py = (code, more = {}) => ({ tool: "python_exec", args: { code, ...more } });

/** The tool results in the last request the model got, in call order. */
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? [])
    .filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

/** A local server that answers every path with `body` as text and records the paths asked for. */
async function serve(body, type = "text/plain") {
    const hits = [];
    const srv = http.createServer((req, res) => { hits.push(req.url); res.writeHead(200, { "content-type": type }); res.end(body); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => { srv.closeAllConnections(); return new Promise((r) => srv.close(r)); } };
}

/**
 * A worker-built run of `script` on a local page, Python auto-approval on. Every approval that is raised is approved and
 * kept in `asked`, one entry per gate: a cell's gate by its `code`, a fetch's by its `url`. `end` closes everything.
 * @param {any[]} script the fake model's turns
 * @param {{ task: string, agentFiles?: Record<string, string>, stream?: boolean }} o `stream` for live output in the panel
 */
async function startRun(script, { task, agentFiles, stream = false }) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await serve("<!doctype html><title>Python</title><p>hello</p>", "text/html");
    const ext = await launchExtension();
    const asked = [];
    let approving = true, approver;
    const end = async () => { approving = false; await approver; await ext.close(); fake.stop?.(); await site.close(); };
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 950 });
        await page.goto(site.url + "/");
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const { hash } = await ext.sw.evaluate(({ id, task, agentFiles, stream }) => globalThis.__mlStartUserRunForTest(id, { task, stream, hud: "quiet", surface: "overlay" }, { approvalRouting: "both", ...(agentFiles ? { agentFiles } : {}) }), { id: tabId, task, agentFiles, stream });
        const seen = new Set();
        approver = (async () => {
            while (approving) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) {
                    if (!seen.has(g.key)) { seen.add(g.key); asked.push({ tool: g.tool, what: g.arguments?.code ?? g.arguments?.url }); }
                    await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
                }
                await sleep(100);
            }
        })();
        /** Wait until the model has been asked `n` times. */
        const modelAsked = (n, message) => expect.poll(() => fake.calls().filter((c) => c.tools?.length).length, { timeout: 90_000, message }).toBe(n);
        /** Wait until the worker holds no controller for the run, so the turn is over. */
        const turnOver = () => expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        return { fake, page, asked, modelAsked, turnOver, end };
    } catch (e) {
        await end();
        throw e;
    }
}

/** Open tool step `n` of the panel, check that it shows each of `shows`, and save its screenshot. */
async function showStep(frame, n, shows, file) {
    const step = frame.locator(".astep.tool").nth(n);
    if (!(await step.locator(".r-py-in").count())) await step.locator(".astep-head").first().click();
    await expect(step.locator(".r-py-in").first()).toBeVisible();
    for (const s of shows) await expect.soft(step, `the panel's step ${n + 1}`).toContainText(s);
    await step.scrollIntoViewIfNeeded();
    await step.screenshot({ path: file });
}

/** Run one cell per entry to the model's final answer, and check what the model read and what each step shows. */
async function runCells(info, cells, o) {
    const run = await startRun([...cells.map((c) => py(c.code)), { content: "Done." }], o);
    try {
        await run.modelAsked(cells.length + 1, "every cell answered");
        await run.turnOver();
        const out = toolResults(run.fake);
        out.forEach((t, i) => console.log(`--- ${o.task}, cell ${i + 1} ---\n${t.slice(0, 900)}`));
        expect(out.length, "every cell answered").toBe(cells.length);
        const frame = await openRunInSidebar(run.page, { task: o.task });
        await expect(frame.locator(".astep.tool")).toHaveCount(cells.length, { timeout: 20_000 });
        for (let i = 0; i < cells.length; i++) await showStep(frame, i, cells[i].shows, info.outputPath(`cell-${i + 1}.png`));
        await run.page.screenshot({ path: info.outputPath("panel.png") });
        return { out, asked: run.asked };
    } finally { await run.end(); }
}

// --- Stop while a cell sleeps ---

test("Stop during one 90 s time.sleep ends the cell at once, and a later cell of the run still reads an earlier variable", async ({}, info) => {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    const BIND = "kept = 41\nkept";
    // The marker is printed from two arguments, so "SLEEP START" is on screen only as output, never as the cell's code.
    const SLEEP = "import time\nprint('SLEEP', 'START', flush=True)\ntime.sleep(90)\nprint('SLEEP-END')";
    const READ = "print('KEPT', kept + 1)";
    // `expect_ms` keeps the sleeping cell attached: without it the call would detach into a task before the Stop.
    const run = await startRun([py(BIND), py(SLEEP, { expect_ms: 150_000 }), py(READ), { content: "Read it." }], { task: "sleep then stop", stream: true });
    try {
        await run.modelAsked(2, "the sleeping cell was called");
        const frame = await openRunInSidebar(run.page, { task: "sleep then stop" });
        const sleeping = frame.locator(".astep.tool").nth(1);
        await expect(sleeping).toHaveClass(/pending/, { timeout: 30_000 });
        if (!/\bopen\b/.test((await sleeping.getAttribute("class")) ?? "")) await sleeping.locator(".astep-head").first().click();
        await expect(sleeping, "the cell is inside its sleep").toContainText("SLEEP START", { timeout: 60_000 });

        const stop = frame.locator(".composer .cbtn.cstop");
        const pressed = Date.now();
        await stop.click();
        await run.turnOver();
        await expect(stop, "the composer offers Send again").toHaveCount(0);
        await expect(frame.locator(".astep.tool.pending")).toHaveCount(0);
        await expect(frame.locator("body"), "the turn says it was cancelled").toContainText("Cancelled by the caller.");
        await sleeping.screenshot({ path: info.outputPath("cell-2-stopped.png") });
        expect(run.fake.calls().length, "the model was asked nothing after Stop").toBe(2);

        await frame.locator(".composer .cinput").fill("read it back");
        await frame.locator(".composer .cinput").press("Enter");
        await run.modelAsked(4, "the later cell ran and the model read it");
        // A cell queued behind a sleep that was still going would not have answered until the 90 s were up.
        expect(Date.now() - pressed, "ms from Stop to the later cell's answer").toBeLessThan(30_000);
        await run.turnOver();
        const out = toolResults(run.fake);
        out.forEach((t, i) => console.log(`--- stop, result ${i + 1} ---\n${t.slice(0, 900)}`));
        expect(out.length).toBe(3);
        expect(out[1], "the stopped call says so").toContain("the user cancelled the run while this call was running");
        expect(out[1]).not.toContain("SLEEP-END");
        expect(out[2], "the earlier cell's variable is still there").toMatch(/KEPT 42/);
        expect(out[2]).not.toContain("namespace reset");

        // `import time` asks, and after an approved cell the next one asks too (the outside mark).
        expect(run.asked.map((a) => a.what), "two approvals: the sleeping cell and the cell after it").toStrictEqual([SLEEP, READ]);
        await expect(frame.locator(".astep.tool")).toHaveCount(3);
        await showStep(frame, 0, ["41"], info.outputPath("cell-1.png"));
        await showStep(frame, 2, ["KEPT 42"], info.outputPath("cell-3.png"));
        await run.page.screenshot({ path: info.outputPath("panel.png") });
    } finally { await run.end(); }
});

// --- pd.read_csv inside the dialect ---

test("pd.read_csv of a /files/ file and of an io.StringIO give the right values and ask nothing", async ({}, info) => {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    const { out, asked } = await runCells(info, [
        { code: "import pandas as pd\ndf = pd.read_csv('/files/agent/sales.csv')\n[list(df.columns), df['city'].tolist(), int(df['units'].sum())]", shows: ["Bergen", "14"] },
        { code: "import io\nimport pandas as pd\npairs = pd.read_csv(io.StringIO('name;score\\nada;91\\nbo;78\\n'), sep=';')\npairs", shows: ["ada", "91", "bo", "78"] },
    ], { task: "read two tables", agentFiles: { "agent/sales.csv": "city,units\nOslo,3\nBergen,5\nOslo,6\n" } });
    expect(asked, "no approval").toStrictEqual([]);
    expect(out[0].trim()).toBe('[["city","units"],["Oslo","Bergen","Oslo"],14]');
    expect(out[1]).toMatch(/name\s+score/);
    expect(out[1]).toMatch(/ada\s+91/);
    expect(out[1]).toMatch(/bo\s+78/);
});

// --- Decimal as a callback ---

test("Decimal passed to map, sorted(key=) and Series.map gives exact totals and asks nothing", async ({}, info) => {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    // Each total is one that float arithmetic would get wrong: 0.1 + 0.2 + 0.3 is 0.6000000000000001 as floats.
    const { out, asked } = await runCells(info, [
        { code: "from decimal import Decimal\nstr(sum(list(map(Decimal, ['0.10', '0.20', '0.30']))))", shows: ["0.60"] },
        { code: "from decimal import Decimal\nordered = sorted(['10.00', '9.50', '0.10', '0.20'], key=Decimal)\n[ordered, str(Decimal(ordered[0]) + Decimal(ordered[1]))]", shows: ["0.30", "9.50"] },
        { code: "from decimal import Decimal\nimport pandas as pd\ndf = pd.DataFrame({'price': ['19.99', '0.01', '0.10', '0.20']})\nexact = df['price'].map(Decimal)\nstr(sum(exact.tolist()))", shows: ["20.30"] },
    ], { task: "add prices exactly" });
    expect(asked, "no approval").toStrictEqual([]);
    expect(out[0].trim()).toBe("0.60");
    expect(out[1].trim()).toBe('[["0.10","0.20","9.50","10.00"],"0.30"]');
    expect(out[2].trim()).toBe("20.30");
});

// --- numpy values and bare dir() ---

test("bare dir(), np.int64(3) and a returned numpy array, a list to the model, ask nothing", async ({}, info) => {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    const { out, asked } = await runCells(info, [
        // A cell's bindings are globals, so a bare dir() lists nothing (docs/dev/python-sandbox.md).
        { code: "dir()", shows: ["[]"] },
        { code: "import numpy as np\nn = np.int64(3)\nn", shows: ["3"] },
        { code: "import numpy as np\nnp.array([[1, 2], [3, 4]]) * 10", shows: ["[[10,20],[30,40]]"] },
    ], { task: "look at numpy values" });
    expect(asked, "no approval").toStrictEqual([]);
    expect(out[0].trim()).toBe("[]");
    expect(out[1].trim()).toBe("3");
    expect(out[2].trim()).toBe("[[10,20],[30,40]]");
});

// --- ml.fetch from a cell ---

test("ml.fetch of a local URL inside a cell asks for the cell and then for the URL, and the body reaches the cell and its result the model", async ({}, info) => {
    test.skip(!HAS_FORK, NO_FORK);
    test.setTimeout(180_000);
    const data = await serve("alpha 12\nbeta 30\n");
    try {
        const code = `r = ml.fetch('${data.url}/data.txt')\nlines = r['text'].split()\n['FETCHED', lines, int(lines[1]) + int(lines[3])]`;
        const { out, asked } = await runCells(info, [{ code, shows: ["FETCHED", "beta", "42", "Asked to run fetch: allowed"] }], { task: "add up a fetched file" });
        // Approving the cell does not cover a URL the run has not fetched: the worker asks again for that URL (docs/spec/ML_TABLE.md).
        expect(asked.map((a) => [a.tool, a.what]), "two approvals: the cell, then the URL").toStrictEqual([["python_exec", code], ["fetch", `${data.url}/data.txt`]]);
        // The value the cell returned, then the line that tells the model why this cell asked.
        const [value, ...rest] = out[0].trim().split("\n");
        expect(value).toBe('["FETCHED",["alpha","12","beta","30"],42]');
        expect(rest).toEqual(["This cell asked because it is outside the read-only Python dialect (attribute 'fetch' of _Ml (line 1)). A cell inside it runs without asking."]);
        expect(data.hits, "the URL was requested once").toEqual(["/data.txt"]);
    } finally { await data.close(); }
});
