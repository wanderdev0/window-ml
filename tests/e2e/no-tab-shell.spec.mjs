// no-tab-shell.spec.mjs — `ml.sh` from a run with NO TAB (docs/spec/TABLESS_RUN.md, "`ml.sh` with no page"): a detached
// run reaches the process host only through a `python_exec` cell outside the dialect, over the wire (sw-ml-wire.ts).
// These rows pin that path against a REAL `wmlhost` and the fake model, before the bench (no-tab-shell.bench.ts) asks
// whether it is enough. Skips without a built `wmlhost`.
//
// The run is started on the sentinel host (`NO_TAB`, no-tab.ts) through `__mlStartUserRunForTest`, which is what
// `agent.start` with a detached target does (`startDetached` is `startUserRun` on `NO_TAB`). No tab is opened for it.
//
// The approver rules as an unattended harness must: it approves the run's own python_exec cell and DENIES every nested
// ask, so only a call the built-in default lets run without asking (inside the temp workspace) ever runs.
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";

test.describe.configure({ mode: "default" });

const BIN = wmlhostBinary();
const NO_TAB = -1;   // no-tab.ts `NO_TAB`, the browser's chrome.tabs.TAB_ID_NONE
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One run with no tab on a fresh profile with `wmlhost` registered and ml.sh on over a temp workspace holding `hello.txt`
 * and an empty `out/`. The fake model plays `script`; every python_exec gate is approved and every nested ask denied.
 * @param {any[]} script the fake model's turns
 * @param {{ name: string, type: string, text: string }[]} [files] attached to the first message, as from the HUD
 * @param {{ shell?: boolean }} [opts] `shell: false` registers no host and leaves ml.sh off: a row CI runs without `wmlhost`
 * @returns {Promise<{ tools: string[], denied: any[], tabsBefore: number, tabsAfter: number, wsFiles: Record<string, string> }>}
 */
async function noTabRun(script, files, { shell = true } = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const profile = tempProfile(), ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "hello.txt"), "hi\n");
    fs.mkdirSync(path.join(ws, "out"));
    const ext = await launchExtension({ userDataDir: profile });
    let stop = false;
    const denied = [];
    try {
        if (shell) registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model",
            ...(shell ? { shellEnabled: true, shellRoots: [ws], shellSandbox: true } : {}) });
        const approver = (async () => {
            while (!stop) {
                const gates = await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => []);
                for (const g of gates) {
                    // A nested ml.sh ask carries the call's facts (`tool: "sh"`, an askId): never approved here.
                    const yes = g.tool === "python_exec" && !g.askId;
                    if (!yes) denied.push({ tool: g.tool, argv: g.facts?.argv ?? g.arguments?.argv });
                    await ext.sw.evaluate(({ key, yes }) => globalThis.__mlApprovals.resolve(key, yes), { key: g.key, yes }).catch(() => {});
                }
                await sleep(100);
            }
        })();
        fake.setScript(script);
        const tabsBefore = await ext.sw.evaluate(async () => (await chrome.tabs.query({})).length);
        await ext.sw.evaluate(({ NO_TAB, files }) => globalThis.__mlStartUserRunForTest(NO_TAB, { task: "work on the files", surface: "hud", hud: "quiet", ...(files ? { files } : {}) }, { approvalRouting: "both" }), { NO_TAB, files });
        await expect.poll(() => fake.calls().length, { timeout: 60000 }).toBeGreaterThanOrEqual(script.length);
        stop = true;
        await approver;
        const tabsAfter = await ext.sw.evaluate(async () => (await chrome.tabs.query({})).length);
        const last = fake.calls()[script.length - 1];
        const tools = (last.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
        /** @type {Record<string, string>} */
        const wsFiles = {};
        for (const f of fs.readdirSync(ws, { recursive: true })) {
            const p = path.join(ws, String(f));
            if (fs.statSync(p).isFile()) wsFiles[String(f)] = fs.readFileSync(p, "utf8");
        }
        return { tools, denied, tabsBefore, tabsAfter, wsFiles };
    } finally {
        stop = true;
        await ext.close();
        await fake.stop?.();
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    }
}

/** The `@file:` handle the first message names, read off the fake model's request. */
const handleIn = (body) => JSON.stringify(body.messages ?? []).match(/@file:[A-Za-z0-9_.:-]+/)?.[0] ?? null;

test.describe("a run with no tab, no process host", () => {
    // A worker-realm tool of a run with no tab, called once each: none of them needs a page, so each answers as on a tab.
    // Found 2026-12-08: every one failed with "webNavigation.getFrame … tabId … must be at least 0" (sw-run-host.ts
    // `documentOn` on the delegated-call path), so a shipped "No tab" run failed on its first tool call.
    for (const [label, call, ok] of /** @type {[string, any, RegExp][]} */ ([
        ["a Python cell that names no ml.sh", { tool: "python_exec", args: { code: 'print("SUM", 2 + 3)' } }, /SUM 5/],
        ["agent_api_docs", { tool: "agent_api_docs", args: {} }, /\S/],
    ])) {
        test(`${label} answers in a run with no tab`, async () => {
            const { tools, tabsBefore, tabsAfter } = await noTabRun([call, { content: "done" }], undefined, { shell: false });
            expect(tabsAfter).toBe(tabsBefore);
            expect(tools.join("\n")).not.toContain("getFrame");
            expect(tools.join("\n")).not.toMatch(/failed inside the extension/);
            expect(tools.join("\n")).toMatch(ok);
        });
    }
});

test.describe("ml.sh from a run with no tab", () => {
    test.skip(!BIN, "no built wmlhost: `npm run fetch-host`, `cargo build --release` in a window-ml-host checkout beside this one, or set E2E_WMLHOST");

    test("a Python cell reaches the host with no tab open for the run, and what it printed reaches the model", async () => {
        const code = 'r = await ml.sh.run(["ls"])\nprint("LS", repr(r))';
        const { tools, denied, tabsBefore, tabsAfter } = await noTabRun([{ tool: "python_exec", args: { code } }, { content: "done" }]);
        expect(denied).toEqual([]);
        expect(tabsAfter).toBe(tabsBefore);
        expect(tools.join("\n")).toContain("LS");
        expect(tools.join("\n")).toContain("hello.txt");
    });

    test("ml.sh.put from a run with no tab, started on this machine, writes the attachment's bytes inside the root", async () => {
        const text = "summary: 3 files, 42 lines\n";
        const script = [
            (body) => ({ tool: "python_exec", args: { code: `r = await ml.sh.put(${JSON.stringify(handleIn(body))}, "out/summary.txt")\nprint("PUT", repr(r))` } }),
            { content: "done" },
        ];
        const { tools, denied, wsFiles } = await noTabRun(script, [{ name: "summary.txt", type: "text/plain", text }]);
        expect(denied).toEqual([]);
        expect(tools.join("\n")).toContain("PUT");
        expect(tools.join("\n")).not.toContain("cannot be told");
        expect(wsFiles[path.join("out", "summary.txt")]).toBe(text);
    });
});
