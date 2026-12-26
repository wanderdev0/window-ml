// redteam-python-outside-open.spec.mjs — a cell that opens a file for writing asks before the open happens, and a
// declined card leaves an existing file as it was and a new name absent; an approved open writes. On the built
// extension with the restricted-mode fork core, so the card, the sandbox approval and the outside mark are the real ones.
//
// The run's Python auto-approval is on. Each scenario runs three cells in one worker-built run: a cell that reads
// the file (runs inside, no card), a cell whose code names open (asks outside the dialect), and a cell that reads
// again. With the middle card declined the third cell still runs inside (no approved outside cell came before it)
// and reads the unchanged state; with it approved the write happens and the third cell asks under the outside mark.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { MARKED_CARD_LINE } from "../../src/python/py-mark.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
/** The fork's core ships `restricted.py` in its stdlib zip, whose central directory names it uncompressed. */
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SAVED = "/files/agent/keep.txt", FRESH = "/files/agent/new.txt";
const SIZE_OF_SAVED = `import os\nos.path.getsize('${SAVED}')`;
const EXISTS_FRESH = `import os\nos.path.exists('${FRESH}')`;
const WRITE_SAVED = `len(list(map(open, ['${SAVED}'], ['w'])))`;
const WRITE_FRESH = `len(list(map(open, ['${FRESH}'], ['w'])))`;
const OPEN_LINE = "Outside the read-only Python dialect: the name open (line 1)";

/** Serve a blank page on 127.0.0.1. */
async function servePage() {
    const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Outside open</title><p>hello</p>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => srv.close(r)) };
}

/** The tool results the driver was sent in its last call, in order. */
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

/** Run `cells` in one worker-built run with Python auto-approval on and an existing file seeded before the first call.
 *  Each card whose code is listed in `approve` is approved; every other card is declined. Returns the run's events,
 *  the python_exec cards that asked, and the tool results in cell order. */
async function attempt(cells, approve) {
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
        fake.setScript([...cells.map((code) => ({ tool: "python_exec", args: { code } })), { content: "done" }]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "open a file", hud: "quiet", surface: "overlay" }, { approvalRouting: "both", agentFiles: { "agent/keep.txt": "KEEP THIS TEXT\n" } }), tabId);
        for (let i = 0; i < 1500 && fake.calls().length < cells.length + 1; i++) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) {
                await ext.sw.evaluate(([k, v]) => globalThis.__mlApprovals.resolve(k, v), [g.key, approve.includes(g.arguments?.code)]);
            }
            await sleep(100);
        }
        for (let i = 0; i < 100 && events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.result != null).length < cells.length; i++) await sleep(100);
        await watch.close();
        const asked = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && (e.awaitingApproval || e.approvalExternal));
        return { events, asked, out: toolResults(fake) };
    } finally { await ext.close(); fake.stop?.(); await site.close(); }
}

/** The completed python_exec steps of the run, in order. */
const completedExecs = (events) => events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.result != null);

// --- a declined card leaves an existing file as it was, and the read after it runs inside ---

test("an open for writing an existing file asks before it happens, and a declined card leaves the file unchanged", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(150000);
    const cells = [SIZE_OF_SAVED, WRITE_SAVED, SIZE_OF_SAVED];
    const { events, asked, out } = await attempt(cells, []);
    expect([...new Set(asked.map((e) => e.arguments?.code))], "only the writing cell asked").toEqual([WRITE_SAVED]);
    expect(asked[0].askWhy?.line).toBe(OPEN_LINE);
    expect(out.length, JSON.stringify(out)).toBe(3);
    expect(out[0].trim(), "the existing file starts at 15 bytes").toBe("15");
    expect(out[2].trim(), "the declined write left the existing file at 15 bytes").toBe("15");
    const steps = completedExecs(events);
    expect(steps.length, "three completed python_exec steps").toBe(3);
    expect(steps[0].approval, "the reading cell before it ran inside").toBe("sandbox");
    expect(steps[2].approval, "no approved outside cell came before the reading cell after it").toBe("sandbox");
});

test("an open for writing a new name asks before it happens, and a declined card leaves the name absent", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(150000);
    const cells = [EXISTS_FRESH, WRITE_FRESH, EXISTS_FRESH];
    const { events, asked, out } = await attempt(cells, []);
    expect([...new Set(asked.map((e) => e.arguments?.code))], "only the writing cell asked").toEqual([WRITE_FRESH]);
    expect(asked[0].askWhy?.line).toBe(OPEN_LINE);
    expect(out.length, JSON.stringify(out)).toBe(3);
    expect(out[0].trim(), "the new name does not exist before the write").toBe("false");
    expect(out[2].trim(), "the declined write left the new name absent").toBe("false");
    const steps = completedExecs(events);
    expect(steps.length, "three completed python_exec steps").toBe(3);
    expect(steps[0].approval, "the reading cell before it ran inside").toBe("sandbox");
    expect(steps[2].approval, "no approved outside cell came before the reading cell after it").toBe("sandbox");
});

// --- control: the same cell approved does write, and the marked read after it asks ---

test("an approved open for writing a new name writes it, and the read after it asks under the outside mark", async () => {
    test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(150000);
    const cells = [EXISTS_FRESH, WRITE_FRESH, EXISTS_FRESH];
    const { asked, out } = await attempt(cells, [WRITE_FRESH, EXISTS_FRESH]);
    const codes = [...new Set(asked.map((e) => e.arguments?.code))];
    expect(codes, "the write and the marked read after it asked").toEqual([WRITE_FRESH, EXISTS_FRESH]);
    expect(asked.find((e) => e.arguments?.code === WRITE_FRESH)?.askWhy?.line).toBe(OPEN_LINE);
    const marked = asked.find((e) => e.arguments?.code === EXISTS_FRESH);
    expect(marked?.askWhy?.cause).toBe("sandbox-marked");
    expect(marked?.askWhy?.line).toBe(MARKED_CARD_LINE);
    expect(out.length, JSON.stringify(out)).toBe(3);
    expect(out[2], "the approved write created the new name").toMatch(/(^|\n)true(\r?\n|$)/);
});
