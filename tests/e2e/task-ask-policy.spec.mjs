// task-ask-policy.spec.mjs — a policy added while a DETACHED python cell's ask card waits settles that ask, in a real browser: the card
// leaves the deck, the cell gets the call's answer, and the exports say the policy answered it (docs/spec/ASYNC_CALLS.md,
// "Re-judged when a policy changes", rows 8 and 9; the worker-level version is tests/ask-by.test.mjs).
//
// How the cell detaches while its call still waits on the person: `python_exec` carries `expect_ms: 1000`, so the lease
// (sw-python-task.ts `leaseMs`) ends after 1 s and the call returns `Detached: ... task <id>`, while the cell's `ml.fetch` /
// `ml.sh.run` is still awaiting the ask. A policy is added the way the policy page does, `POLICIES` from an extension page,
// so it goes through the worker's store and re-judges the waiting asks. The exports are the sidebar's own: the Export log
// menu, JSON and Markdown, read from the download. The `sh` tests need a built `wmlhost` and skip without one.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HAS_PYODIDE = existsSync(path.join(HERE, "../../dist/pyodide/pyodide.mjs"));
const BIN = wmlhostBinary();

test.describe.configure({ mode: "default" });

/** Approve the run's own python_exec gate and nothing else: harness.mjs `approveGates` answers a task's ask no, and that
 *  ask is what these rows leave to the card and the policy. @returns {() => void} stops the loop */
function approveCellGate(/** @type {any} */ ext) {
    let on = true;
    (async () => {
        while (on) {
            try {
                for (const g of await ext.sw.evaluate(() => (/** @type {any} */ (globalThis)).__mlApprovals?.list?.() ?? []))
                    if (g.tool === "python_exec" && !g.task && !g.askId) await ext.sw.evaluate((/** @type {string} */ k) => (/** @type {any} */ (globalThis)).__mlApprovals.resolve(k, true), g.key);
            } catch { /* the worker is restarting or the browser closed */ }
            await new Promise((r) => setTimeout(r, 200));
        }
    })();
    return () => { on = false; };
}

// --- the run: a detached cell whose call waits on the person ---

/**
 * One person-started run whose model sends a single detached `python_exec` cell, in a fresh extension, with the sidebar open
 * on it. The cell's call raises a nested ask that waits for the person; its printed outcome reaches the fake model as the
 * task's result. `stop` closes everything.
 * @param {{ code: (site: any) => string, sh?: boolean, before?: (ext: any) => Promise<void> }} o the cell, given the page server (its `crossOrigin` is another site); `sh` for ml.sh; `before` runs before the run starts (a policy already in place)
 */
async function detachedRun({ code, sh = false, before }) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const profile = sh ? tempProfile() : "";
    const ws = sh ? tempWorkspace() : "";
    const ext = await launchExtension(sh ? { userDataDir: profile } : {});
    let stopGates = () => {};
    const stop = async () => {
        stopGates();
        await ext.close();
        await fake.stop?.();
        await site.stop?.();
        if (sh) { fs.rmSync(profile, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }); }
    };
    try {
        if (sh) registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay",
            autoApprovePython: true, ...(sh ? { shellEnabled: true, shellRoots: [ws], shellSandbox: true } : {}) });
        // The cell detaches after 1 s (`expect_ms`) with its call still waiting; the model then ends its turn, and
        // the task's result reaches it as a later message (the extra replies cover that turn).
        fake.setScript([
            { tool: "python_exec", args: { code: code(site), expect_ms: 1000 } },
            { content: "Detached." }, { content: "Done." }, { content: "Done." },
        ]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        // Approves the run's own python_exec gate only: the cell's nested ask is another tool and stays for the card.
        stopGates = approveCellGate(ext);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        if (before) await before(ext);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "read the other page", hud: "quiet", surface: "hud" }, { approvalRouting: "both" }), tabId);
        const sidebar = await openRunInSidebar(page, { task: "read the other page" });
        return { fake, site, ext, page, sidebar, ws, stop };
    } catch (e) { await stop(); throw e; }
}

/** Everything the fake model was sent in a tool result or a task message, as one string. */
const sentToModel = (/** @type {any} */ fake) => fake.calls().flatMap((/** @type {any} */ c) => (c.messages ?? []).filter((/** @type {any} */ m) => m.role === "tool" || m.role === "user").map((/** @type {any} */ m) => typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

/** Wait for the task-ask card in the sidebar, with its Approve and Deny buttons; returns its ask id. */
async function waitForCard(/** @type {any} */ sidebar) {
    const card = sidebar.locator(".task-ask-deck .task-ask-card[data-ask-id]").first();
    await expect(card, "the detached cell's ask shows as a card in the deck").toBeVisible({ timeout: 60_000 });
    await expect(card.locator(".appr-btn.yes")).toBeVisible();
    await expect(card.locator(".appr-btn.no:not(.appr-deny-more)")).toBeVisible();
    return /** @type {string} */ (await card.getAttribute("data-ask-id"));
}

/** Add a global policy as the policy page does (POLICIES from an extension page: the worker's store, which re-judges waiting asks). */
async function addPolicy(/** @type {any} */ ext, /** @type {{ consumer: string, effect: "allow" | "deny", source: string, label: string }} */ policy) {
    const ui = await ext.context.newPage();
    try {
        await ui.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        const r = await ui.evaluate((payload) => chrome.runtime.sendMessage({ type: "POLICIES", payload }), { op: "add", ...policy });
        expect(r?.data?.global?.length ?? 0, `the policy was added (${JSON.stringify(r)})`).toBeGreaterThan(0);
    } finally { await ui.close(); }
}

/** Export the open run through the sidebar's Export log menu and read the file. @param {"JSON" | "Markdown"} format */
async function exportRun(/** @type {any} */ page, /** @type {any} */ sidebar, /** @type {"JSON" | "Markdown"} */ format) {
    await sidebar.getByRole("button", { name: "Export log" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), sidebar.getByRole("menuitem", { name: new RegExp(`^${format}`) }).click()]);
    const to = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wml-task-ask-")), download.suggestedFilename());
    await download.saveAs(to);
    const text = fs.readFileSync(to, "utf8");
    fs.rmSync(path.dirname(to), { recursive: true, force: true });
    return text;
}

/** The deck holds no waiting card: nothing left to answer. */
const deckIsClear = (/** @type {any} */ sidebar) => expect.poll(() => sidebar.locator(".task-ask-card .appr-btn").count(), { timeout: 30_000, message: "the card left the deck" }).toBe(0);

/** The task asks in the JSON export, and the Markdown. */
async function exportsOf(/** @type {any} */ page, /** @type {any} */ sidebar) {
    const json = JSON.parse(await exportRun(page, sidebar, "JSON"));
    const md = await exportRun(page, sidebar, "Markdown");
    return { taskAsks: /** @type {any[]} */ (json.session?.taskAsks ?? []), md };
}

// --- ml.fetch: a policy added while the card waits ---

const OTHER = (/** @type {any} */ site) => `${site.crossOrigin}/other`;
/** How a cell prints its call's outcome, whichever way it ended. @param {string[]} call the lines that set `r` */
const outcome = (/** @type {string[]} */ call, /** @type {string} */ got) => [
    "try:", ...call,
    '    r = (await r) if hasattr(r, "__await__") else r',
    `    print("CELL-GOT", ${got} in str(r))`,
    "except Exception as e:",
    '    print("CELL-DENIED", str(e)[:300].replace("\\n", " "))',
];
// The wait is past the turn on purpose. The cell detaches after its 1 s lease and the turn ends at once; a call raised
// after the detach is the task's ask, the one a card shows and a policy can settle. A call raised BEFORE the detach and
// still waiting moves to the task's asks at the detach (F0; ASYNC_CALLS.md, "What a detached cell can still ask for", (A)).
/** A cell that fetches the other site after its turn has ended. */
const fetchCell = (/** @type {any} */ site) => ["import asyncio", "await asyncio.sleep(4)", ...outcome([`    r = ml.fetch(${JSON.stringify(OTHER(site))})`], '"Another domain"')].join("\n");
/** A cell that fetches the other site at once, before its detach. */
const fetchNowCell = (/** @type {any} */ site) => outcome([`    r = ml.fetch(${JSON.stringify(OTHER(site))})`], '"Another domain"').join("\n");

test("F0: an ml.fetch raised before the cell's detach moves to the task's asks; its card shows, and a policy added after settles it", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
    test.setTimeout(180_000);
    const run = await detachedRun({ code: fetchNowCell });
    try {
        await waitForCard(run.sidebar);
        expect(sentToModel(run.fake), "the turn's end refused nothing").not.toContain("the run's turn ended before anyone answered");
        await addPolicy(run.ext, { consumer: "fetch", effect: "allow", source: `(c) => c.url.startsWith(${JSON.stringify(run.site.crossOrigin + "/")})`, label: "fetch the other page" });
        await deckIsClear(run.sidebar);
        await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the moved ask's fetch ran and the cell read its result" }).toContain("CELL-GOT True");
        const { taskAsks } = await exportsOf(run.page, run.sidebar);
        const ask = taskAsks.find((a) => a.kind === "fetch");
        expect(ask, JSON.stringify(taskAsks)).toBeTruthy();
        expect([ask.state, ask.by]).toEqual(["allowed", { policy: "fetch the other page" }]);
    } finally { await run.stop(); }
});

test("F1: an allow policy added while a detached cell's fetch card waits runs the fetch, settles the card, and the exports name the policy", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
    test.setTimeout(180_000);
    const run = await detachedRun({ code: fetchCell });
    try {
        await waitForCard(run.sidebar);
        await addPolicy(run.ext, { consumer: "fetch", effect: "allow", source: `(c) => c.url.startsWith(${JSON.stringify(run.site.crossOrigin + "/")})`, label: "fetch the other page" });
        await deckIsClear(run.sidebar);
        await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the cell got the fetch's result and the run went on" }).toContain("CELL-GOT True");
        const { taskAsks, md } = await exportsOf(run.page, run.sidebar);
        const ask = taskAsks.find((a) => a.kind === "fetch");
        expect(ask, JSON.stringify(taskAsks)).toBeTruthy();
        expect([ask.state, ask.by]).toEqual(["allowed", { policy: "fetch the other page" }]);
        expect(md).toContain('Answered by a policy: the policy "fetch the other page" allows it.');
    } finally { await run.stop(); }
});

test("F2: a deny policy added while a detached cell's fetch card waits refuses it, the cell reads a denial, and the exports name the policy", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
    test.setTimeout(180_000);
    const run = await detachedRun({ code: fetchCell });
    try {
        await waitForCard(run.sidebar);
        await addPolicy(run.ext, { consumer: "fetch", effect: "deny", source: `(c) => c.url.startsWith(${JSON.stringify(run.site.crossOrigin + "/")})`, label: "no other page" });
        await deckIsClear(run.sidebar);
        await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the cell read the refusal" }).toContain("CELL-DENIED");
        expect(sentToModel(run.fake)).not.toContain("CELL-GOT");
        const { taskAsks, md } = await exportsOf(run.page, run.sidebar);
        const ask = taskAsks.find((a) => a.kind === "fetch");
        expect(ask, JSON.stringify(taskAsks)).toBeTruthy();
        expect([ask.state, ask.by]).toEqual(["denied", { policy: "no other page" }]);
        expect(md).toContain('Answered by a policy: the policy "no other page" refuses it.');
    } finally { await run.stop(); }
});

test("F3: an allow policy for a different host leaves the card waiting; approving it on the card finishes the run, with no `by` in the exports", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
    test.setTimeout(180_000);
    const run = await detachedRun({ code: fetchCell });
    try {
        const id = await waitForCard(run.sidebar);
        await addPolicy(run.ext, { consumer: "fetch", effect: "allow", source: '(c) => c.url.startsWith("https://elsewhere.example/")', label: "a different host" });
        await new Promise((r) => setTimeout(r, 1500));
        const card = run.sidebar.locator(`.task-ask-card[data-ask-id="${id}"]`);
        await expect(card, "the card stays, not answered by a policy that does not match").toBeVisible();
        await expect(card.locator(".appr-btn.yes")).toBeVisible();
        await expect(card.locator(".appr-btn.no:not(.appr-deny-more)")).toBeVisible();
        await card.locator(".appr-btn.yes").click();
        await deckIsClear(run.sidebar);
        await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the approved fetch's result reached the cell" }).toContain("CELL-GOT True");
        const { taskAsks, md } = await exportsOf(run.page, run.sidebar);
        const ask = taskAsks.find((a) => a.kind === "fetch");
        expect(ask, JSON.stringify(taskAsks)).toBeTruthy();
        expect(ask.state).toBe("allowed");
        expect(ask.by, "the person answered, not a policy").toBeUndefined();
        expect(md).not.toContain("Answered by a policy");
    } finally { await run.stop(); }
});

// --- ml.sh: today's stated limits, over a real host ---
// What flips S1-S3: async's plan after WIRING for ml.sh between turns (docs/spec/ASYNC_CALLS.md). Until then a detached
// cell's ml.sh never waits on a card: raised before the detach it is the step's ask and ends with the turn; raised after
// the turn, the shell answers absent, since it needs the turn's controller. So no policy can settle one.

/** A cell that runs `echo hi` through ml.sh: at once (before its detach), or after its turn has ended. */
const shCell = (/** @type {boolean} */ late) => () => [...(late ? ["import asyncio", "await asyncio.sleep(4)"] : []), ...outcome(['    r = ml.sh.run(["echo", "hi"])'], '"hi"')].join("\n");

test.describe("ml.sh on a real host", () => {
    test.skip(!BIN, "needs wmlhost: no built binary (`cargo build --release` in a window-ml-host checkout beside this one, or set E2E_WMLHOST)");

    // A Python cell's ml.sh ask raised before its detach now moves to the task's asks at the detach (ASYNC_CALLS.md, (A)),
    // so this limit no longer holds. Plan (B) rewrites S1-S3; until it lands, S1 is parked rather than asserting the old limit.
    test.fixme("S1 (a stated limit, superseded by (A); (B) rewrites it): an ml.sh raised before the cell's detach is its step's ask, denied at the turn's end, and never a card", async () => {
        test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
        test.setTimeout(180_000);
        const run = await detachedRun({ code: shCell(false), sh: true });
        try {
            await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the cell read the turn's end" }).toContain("CELL-DENIED");
            expect(sentToModel(run.fake)).toContain("ml.sh: the run's turn ended before anyone answered");
            await expect(run.sidebar.locator(".task-ask-deck .task-ask-card"), "a step's ask never reaches the deck").toHaveCount(0);
            const { taskAsks } = await exportsOf(run.page, run.sidebar);
            expect(taskAsks.filter((a) => a.kind === "sh"), "no task ask").toEqual([]);
        } finally { await run.stop(); }
    });

    test("S2 (a stated limit): an ml.sh raised after the turn has ended raises no card; the cell reads a refusal", async () => {
        test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
        test.setTimeout(180_000);
        const run = await detachedRun({ code: shCell(true), sh: true });
        try {
            await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the cell read how its call ended" }).toContain("CELL-DENIED");
            expect(sentToModel(run.fake), "the shell is absent between turns").toContain("CELL-DENIED Absent: ml.sh.run is not available here");
            expect(sentToModel(run.fake)).not.toContain("CELL-GOT");
            await expect(run.sidebar.locator(".task-ask-deck .task-ask-card"), "no card between turns").toHaveCount(0);
            const { taskAsks } = await exportsOf(run.page, run.sidebar);
            expect(taskAsks.filter((a) => a.kind === "sh"), "no task ask").toEqual([]);
        } finally { await run.stop(); }
    });

    test("S3 (a stated limit): with an allow policy for the command already in place, an ml.sh after the turn still does not run", async () => {
        test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
        test.setTimeout(180_000);
        const run = await detachedRun({ code: shCell(true), sh: true, before: (ext) => addPolicy(ext, { consumer: "sh", effect: "allow", source: '(c) => c.argv[0] === "echo"', label: "echo is fine" }) });
        try {
            await expect.poll(() => sentToModel(run.fake), { timeout: 60_000, message: "the cell read how its call ended" }).toContain("CELL-DENIED");
            expect(sentToModel(run.fake), "the shell is absent between turns").toContain("CELL-DENIED Absent: ml.sh.run is not available here");
            expect(sentToModel(run.fake), "the policy did not run it").not.toContain("CELL-GOT");
            await expect(run.sidebar.locator(".task-ask-deck .task-ask-card")).toHaveCount(0);
        } finally { await run.stop(); }
    });
});
