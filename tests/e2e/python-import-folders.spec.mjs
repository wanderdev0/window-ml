// python-import-folders.spec.mjs — in the built extension, a Python worker's start-up and its first inside cell import
// from the library folders only, whatever files the run's own folder holds.
//
// python-import-path.ts; docs/dev/python-sandbox.md, "Where an import looks". tests/python-import-folders.test.mjs holds
// the rules one by one on the worker alone. Here a first run lists every module a worker has loaded, and a second run
// starts with a file of each of those names in `/files/agent/`, each of which says when it runs. Self-SKIPS without the
// fork core in dist/pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
/** The fork's core ships `restricted.py` in its stdlib zip, whose central directory names it uncompressed. */
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SAYS = "import sys\nsys._ran = getattr(sys, '_ran', []) + [__name__]\nVALUE = 7\n";
const INSIDE = "1 + 1";
const LIST = "import sys\nprint('NAMES', ' '.join(sorted({m.split('.')[0] for m in sys.modules} - {'__main__'})), 'END')";
const SAW = "import sys\nbefore = list(getattr(sys, '_ran', []))\nimport zz_own\nprint('BEFORE', before, 'THEN', zz_own.VALUE)";

/** Serve a blank page on 127.0.0.1. */
async function servePage() {
    const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Folders</title><p>hello</p>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => srv.close(r)) };
}
/** The tool results the driver was sent in its last call, in order. */
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

// --- the start-up and the first inside cell, in the browser ---

test("with a file of every loaded module's name in the run's folder, none of them runs before an approved cell imports one", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(240000);
    const site = await servePage();
    /** One run in a browser of its own: the cells in order, every card approved; what the model read, and which cells asked. */
    const run = async (cells, agentFiles) => {
        const fake = await startFakeLlm({ model: "fake-model" });
        const ext = await launchExtension();
        try {
            await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
            const page = await ext.context.newPage();
            await page.goto(site.url);
            await waitForMl(page);
            const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
            const events = [];
            const watch = await watchRunEvents(ext, page, (ev) => events.push(ev));
            fake.setScript([...cells.map((code) => ({ tool: "python_exec", args: { code } })), { content: "done" }]);
            await ext.sw.evaluate(([id, files]) => globalThis.__mlStartUserRunForTest(id, { task: "look at the modules", hud: "quiet", surface: "overlay" }, { approvalRouting: "both", ...(files ? { agentFiles: files } : {}) }), [tabId, agentFiles]);
            for (let i = 0; i < 1000 && fake.calls().length < cells.length + 1; i++) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
                await sleep(100);
            }
            await watch.close();
            const asked = [...new Set(events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && (e.awaitingApproval || e.approvalExternal)).map((e) => e.arguments?.code))];
            return { out: toolResults(fake), asked };
        } finally { await ext.close(); fake.stop?.(); }
    };
    try {
        const first = await run([INSIDE, LIST]);
        const names = (/NAMES (.*?) END/s.exec(first.out[1] ?? "")?.[1] ?? "").split(" ").filter((n) => /^\w+$/.test(n));
        expect(names.length, JSON.stringify(first.out).slice(0, 2000)).toBeGreaterThan(100);
        const files = Object.fromEntries([...names, "zz_own"].map((n) => [`agent/${n}.py`, SAYS]));
        const second = await run([INSIDE, SAW], files);
        expect(second.asked, "the first cell runs with no card").toEqual([SAW]);
        expect(second.out[0]).toContain("2");
        // The control is in the same line: the approved cell's own import does run the run's file.
        expect(second.out[1]).toContain("BEFORE [] THEN 7");
    } finally { await site.close(); }
});
