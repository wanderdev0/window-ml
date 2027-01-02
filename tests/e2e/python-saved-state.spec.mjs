// python-saved-state.spec.mjs — a run's Python state saved when its idle worker is shut, and given back: in the next turn, and after the whole browser was closed (docs/spec/PYTHON_SNAPSHOT.md).

// Real Chromium, because what is saved is the memory of a real worker, the key that signs it is kept by the browser, and
// only a browser that was closed shows that both are still there. Self-skips without the bundled Pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launchExtension, configureExtension, waitForMl, approveGates } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HAS_PYODIDE = existsSync(join(dirname(fileURLToPath(import.meta.url)), "../../dist/pyodide/pyodide.mjs"));

/** Send commands to the session as the chat page's client does, each after the one before it was answered. */
const commands = (ext, page, list) => page.evaluate((list) => new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: "ml-sessions" }), got = [];
    const next = () => (list.length > got.length ? port.postMessage({ type: "cmd", id: got.length + 1, command: list[got.length] }) : resolve(got));
    port.onMessage.addListener((m) => { if (m.type === "result") { got.push(m.result.ok || m.result); next(); } });
    next();
}), list);
/** The saved states the file store holds, as `[session, bytes]`. */
const images = (page) => page.evaluate(() => new Promise((resolve) => {
    const open = indexedDB.open("ml-agent-files");
    open.onerror = () => resolve([]);
    open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("system")) { db.close(); resolve([]); return; }
        const all = db.transaction("system").objectStore("system").getAll();
        all.onsuccess = () => { db.close(); resolve(all.result.map((n) => [n.session, n.size])); };
    };
}));
const extPage = async (ext) => { const p = await ext.context.newPage(); await p.goto(await ext.sw.evaluate(() => chrome.runtime.getURL("popup.html"))); return p; };
/** What the model read from the last tool call of its latest request. */
const lastTool = (fake) => String((fake.calls().at(-1).messages ?? []).filter((m) => m.role === "tool").at(-1)?.content);

// --- saved, given back, deleted: one run from its first cell to its loss ---

test("names come back in the next turn and after the browser was closed, and a deleted state leaves the loss line", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(240_000);
    const profile = mkdtempSync(join(tmpdir(), "wml-saved-state-"));
    const fake = await startFakeLlm({ model: "fake-model" }), site = await startPageServer({});
    // 0.03 minutes: the worker is shut about two seconds after its turn.
    const config = { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true, pythonIdleMinutes: 0.03, pythonSaveState: true };
    const READ = "print('READ', x, P(20).twice(), int(arr.sum()), next(gen))";
    let ext = await launchExtension({ userDataDir: profile });
    try {
        await configureExtension(ext.sw, config);
        fake.setScript([
            { tool: "python_exec", args: { code: "import numpy as np\nx = [1, 2]\nclass P:\n    def __init__(self, n): self.n = n\n    def twice(self): return self.n * 2\narr = np.arange(1000)\ngen = iter(range(7, 99))\nprint('MADE', next(gen))" } },
            { content: "Made." },
            { tool: "python_exec", args: { code: READ } }, { content: "Read." },
            { tool: "python_exec", args: { code: READ } }, { content: "Read again." },
            { tool: "python_exec", args: { code: "print('GONE', 'x' in globals())" } }, { content: "Gone." },
        ]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        approveGates(ext);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const hash = await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "keep some names", hud: "quiet", surface: "hud" }, { approvalRouting: "both", keep: true }), tabId).then((r) => (typeof r === "string" ? r : r?.runId ?? r?.id ?? r?.hash));
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBe(2);
        expect(lastTool(fake)).toContain("MADE 7");

        // --- the next turn, in another worker
        let own = await extPage(ext);
        await expect.poll(() => images(own), { timeout: 60_000 }).toEqual([[hash, expect.any(Number)]]);
        const session = { runtime: "local", hash };
        expect(await commands(ext, own, [{ type: "session.send", session, text: "read them" }])).toEqual([true]);
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBe(4);
        expect(lastTool(fake)).toMatch(/Python names restored as of \S+Z\. Files outside \/files and open file handles are not restored\.\nREAD \[1, 2\] 40 499500 8/);

        // --- the browser closed, and opened again over the same profile
        const before = (await images(own))[0];
        await expect.poll(async () => JSON.stringify(await images(own)) !== JSON.stringify([before]), { timeout: 60_000 }).toBe(true);   // the second turn's own state
        await ext.close();
        ext = await launchExtension({ userDataDir: profile });
        approveGates(ext);
        own = await extPage(ext);
        expect((await images(own)).length).toBe(1);
        // The new worker lists its stored sessions a moment after it starts.
        await expect.poll(() => commands(ext, own, [{ type: "session.resume", session, target: { kind: "detached" } }]), { timeout: 20_000 }).toEqual([true]);
        expect(await commands(ext, own, [{ type: "session.send", session, text: "and now" }])).toEqual([true]);
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBe(6);
        expect(lastTool(fake)).toMatch(/Python names restored as of [^\n]*\nREAD \[1, 2\] 40 499500 9/);

        // --- deleted by the person: the run is told only that its names are gone
        await expect.poll(async () => (await ext.sw.evaluate(() => chrome.runtime.sendMessage({ type: "PY_HELD_RUNS" })))?.runs?.length, { timeout: 60_000 }).toBe(0);
        await expect.poll(() => images(own).then((i) => i.length)).toBe(1);
        expect(await commands(ext, own, [{ type: "files.delete", session, path: "system/python-state" }, { type: "session.send", session, text: "once more" }])).toEqual([true, true]);
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBe(8);
        expect(lastTool(fake)).toMatch(/namespace reset at [^\n]*\nGONE False/);
        expect(lastTool(fake)).not.toContain("restored");
    } finally {
        await ext.close();
        fake.stop?.(); site.stop?.();
        rmSync(profile, { recursive: true, force: true });
    }
});
