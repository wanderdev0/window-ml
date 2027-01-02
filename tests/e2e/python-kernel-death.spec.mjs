// python-kernel-death.spec.mjs — a cell that kills Pyodide in real Chromium: the fatal error is answered at once as the
// kernel's death, and the run's next cell gets a fresh interpreter that says its namespace was reset. Real Chromium,
// because where a parse overflows the stack depends on the engine's stack: Node overflows near 2,000 attributes, a
// Chromium worker compiles 3,000 and dies at 10,000 (measured 2026-11-18, docs/dev/python-sandbox.md). The second row
// is a value nested past the stack, built by a cell inside the read-only dialect, which has no depth check. Self-skips
// without the bundled Pyodide, the second row also without the fork core.
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launchExtension, configureExtension, waitForMl, approveGates, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HAS_PYODIDE = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs"));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
/** The fork's core ships `restricted.py` in its stdlib zip, whose central directory names it uncompressed. Only that
 *  core runs a cell unasked. */
const HAS_FORK = HAS_PYODIDE && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");

/** A cell whose compile overflows the JS stack inside Pyodide's parser: a fatal error, never a Python exception. */
const KILLER = `compile("obj" + ".a" * 30000 + "()", "k", "exec")`;

test("a cell that kills Pyodide is answered as the kernel's death, not a timeout, and the next cell runs in a fresh interpreter", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(120_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        fake.setScript([
            { tool: "python_exec", args: { code: "x = 41\nprint('BEFORE')" } },
            { tool: "python_exec", args: { code: "print('KEPT', 'x' in globals())" } },
            { tool: "python_exec", args: { code: KILLER } },
            { tool: "python_exec", args: { code: "print('AFTER', 'x' in globals())" } },
            { content: "Done." },
        ]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        approveGates(ext);
        // A worker-hosted run: its cells share one namespace (`run:<id>`), which is what a dead kernel loses.
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "run the code", hud: "quiet", surface: "hud" }, { approvalRouting: "both" }), tabId);
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBeGreaterThanOrEqual(5);
        const tools = (fake.calls()[4].messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
        expect(tools.length, JSON.stringify(tools).slice(0, 600)).toBe(4);
        const [, kept, died, after] = tools;
        expect(kept, "the control: the run's cells share one namespace").toMatch(/KEPT True/);
        expect(died, "the cell's own answer names the kernel's death").toMatch(/Python interpreter crashed/);
        expect(died, "and says what was lost").toMatch(/defined before .* gone/);
        expect(died, "never the watchdog's timeout").not.toMatch(/exceeded \d+s/);
        expect(after, "the next cell ran").toMatch(/AFTER False/);
        expect(after, "in a fresh interpreter that says its namespace was reset").toMatch(/namespace reset at .*the interpreter crashed/);
    } finally {
        await ext.close();
        fake.stop?.();
        site.stop?.();
    }
});

/** How deep the value is nested: `repr` in the browser's worker answers at 5,000 and dies at 6,000 (measured,
 *  docs/dev/python-sandbox.md). */
const DEPTH = 20_000;
const DEEP = `x = []\nfor i in range(${DEPTH}):\n    x = [x]\nlen(repr(x))`;
/** Reads the first cell's name after the restart. */
const READ_GONE = "print('OLD', x)";

test("repr of a deeply nested value ends the interpreter from a cell nobody was asked about, and another run keeps its names", async () => {
    test.skip(!HAS_FORK, "needs the fork's Pyodide core (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(120_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    let watch;
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        // Run `keeper` binds a name and its next reply is held until run `breaker` has lost its interpreter.
        let release;
        const broken = new Promise((r) => { release = r; });
        const cells = {
            keeper: ["kept = 7\nprint('BOUND')", "print('STILL', kept)"],
            breaker: ["x = 41\nprint('BEFORE')", DEEP, "print('AFTER', 6 * 7)", READ_GONE],
        };
        const results = {};
        const answer = async (req) => {
            const who = JSON.stringify(req.messages.find((m) => m.role === "user")?.content).includes("task-keeper") ? "keeper" : "breaker";
            const tools = req.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
            results[who] = tools;
            if (who === "keeper" && tools.length === 1) await broken;
            const code = cells[who][tools.length];
            return code ? { tool: "python_exec", args: { code } } : { content: "Done." };
        };
        fake.setScript(Array(12).fill(answer));
        const open = async (path) => {
            const page = await ext.context.newPage();
            await page.goto(site.url + path);
            await waitForMl(page);
            const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
            return { page, tabId };
        };
        const start = (tabId, task) => ext.sw.evaluate((a) => globalThis.__mlStartUserRunForTest(a.tabId, { task: a.task, hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), { tabId, task });

        const keeper = await open("/?run=keeper");
        const breaker = await open("/?run=breaker");
        const events = [];
        watch = await watchRunEvents(ext, breaker.page, (ev) => events.push(ev));
        // A cell that asked would be approved here, so the row fails on the card's event and not on a stalled run.
        approveGates(ext);
        await start(keeper.tabId, "task-keeper");
        await expect.poll(() => results.keeper?.length, { timeout: 60_000 }).toBe(1);
        await start(breaker.tabId, "task-breaker");
        await expect.poll(() => results.breaker?.length, { timeout: 60_000 }).toBe(4);
        release();
        await expect.poll(() => results.keeper?.length, { timeout: 60_000 }).toBe(2);

        const steps = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec");
        expect(steps.some((e) => e.arguments?.code === DEEP), "the control: the watcher saw the deep cell's step").toBe(true);
        // The last cell reads the gone name, which asks (and is approved), so it is left out here.
        expect(steps.filter((e) => e.pending && (e.awaitingApproval || e.approvalExternal) && e.arguments?.code !== READ_GONE).map((e) => e.arguments?.code), "no approval card").toEqual([]);

        const [before, died, after, old] = results.breaker;
        expect(before).toMatch(/BEFORE/);
        expect(died, "the existing crash-and-restart sentence").toMatch(/Python interpreter crashed \(.*Maximum call stack size exceeded.*\) and was restarted for the next cell; the same code crashes it again/);
        expect(died, "and says what was lost").toMatch(/defined before .* gone/);
        expect(after, "the next cell ran in a fresh interpreter").toMatch(/AFTER 42/);
        expect(after).toMatch(/namespace reset at .*the interpreter crashed/);
        expect(old, "the first cell's name is gone").toMatch(/name 'x' is not defined/);
        expect(results.keeper[1], "the other run's interpreter was not touched").toMatch(/STILL 7/);
        expect(results.keeper[1]).not.toMatch(/namespace reset/);

        const log = await keeper.page.evaluate(() => window.ml.__housekeeping());
        const kills = log.filter((e) => e.subsystem === "pyodide" && e.kind === "kill");
        expect(kills.map((e) => e.reason), "one kill on record, for the kernel's death").toEqual(["kernel-death"]);
    } finally {
        await watch?.close();
        await ext.close();
        fake.stop?.();
        site.stop?.();
    }
});
