// background-tasks.spec.mjs — background tasks end to end, as a person would try them (docs/spec/ASYNC_CALLS.md, mode 1;
// docs/dev/async-calls.md): a detached Python cell that is listed and wakes its run, a second cell queued behind it, a
// detached ml.sh command tailed and cancelled by the model, and the person's Stop on the Tasks page. Real Chromium with
// the built extension against the fake model. Python rows self-skip without the bundled Pyodide, the shell row without a
// built `wmlhost`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HAS_PYODIDE = fs.existsSync(fileURLToPath(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)));
const NO_PYODIDE = "needs the bundled Pyodide (npm run fetch-pyodide, then build)";
const WMLHOST = wmlhostBinary();

/** An extension page on the chat page at `hash`, failing the test on a page error. */
async function chatPage(ext, errors, hash = "") {
    const page = await ext.context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${ext.extensionId}/chat.html${hash}`);
    await page.locator(".chat").waitFor();
    return page;
}

/** The worker's task list, read as the Tasks page reads it (an extension-page message). */
const taskRows = async (extPage) => extPage.evaluate(async () => (await chrome.runtime.sendMessage({ type: "TASK_LIST" }))?.data?.rows ?? []);

/** No task is left running or queued. */
async function expectNothingRunning(extPage) {
    await expect.poll(async () => (await taskRows(extPage)).filter((r) => r.status === "running").map((r) => `${r.id} ${r.summary}`),
        { timeout: 20_000, message: "a task is still running at the end of the row" }).toEqual([]);
}

// --- a long cell in a run with no tab, started on the chat page ---

/**
 * Start an agent run with NO TAB from the chat page's start box, approve its cell's card, and watch the two lists a person
 * has: the session's information dialog on its Tasks tab, and the Tasks page.
 * @param {{ code: string, args?: object, listedWithin: number }} o the cell, extra `python_exec` arguments, and how long to
 *   wait for both lists to show it, in ms from the approval. `unlistedFor`: how long after the approval both lists must
 *   still hold no task
 */
async function noTabCell(o) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    const errors = [];
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: false });
        fake.setScript([
            { tool: "python_exec", args: { code: o.code, ...o.args } },
            { content: "The cell is running." },
            { content: "Read it." },
        ]);
        const chat = await chatPage(ext, errors);
        const where = chat.getByRole("button", { name: /^Where it runs:/ });
        await where.click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await expect(where).toHaveAccessibleName("Where it runs: no tab");
        await chat.locator(".chat-start-box textarea").fill("run the slow cell");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat).toHaveURL(/#\/s\/local%3A/);
        const session = decodeURIComponent(new URL(chat.url()).hash.slice("#/s/".length));

        // The person's approval, on the card the chat page draws. The cell starts at this click (plus Python's start).
        const approve = chat.locator(".appr-btn.yes:not(.held)").first();
        await expect(approve, "the cell asked for approval").toBeVisible({ timeout: 20_000 });
        const tasksPage = await chatPage(ext, errors, "#/tasks");
        await chat.bringToFront();
        await approve.click();
        const approvedMs = Date.now();

        // The row's menu is beside the row, and this profile holds one session. The list re-renders as the run starts,
        // which can take the open menu with it, so the two clicks are retried as one.
        const dialog = chat.getByRole("dialog");
        await expect(async () => {
            await chat.keyboard.press("Escape");
            await chat.locator(`.chat-row[data-session="${session}"]`).hover();
            await chat.getByRole("button", { name: /^Options for/ }).click({ timeout: 2000 });
            await chat.getByRole("menuitem", { name: "Summary" }).click({ timeout: 2000 });
            await expect(dialog).toBeVisible({ timeout: 2000 });
        }, "the session's information dialog opens").toPass({ timeout: 12_000 });
        await dialog.getByRole("tab", { name: "Tasks" }).click();

        if (o.unlistedFor) {
            await expect(dialog.locator(".sum-tasks")).toHaveText("No background tasks in this session.");
            await expect.poll(async () => {
                expect(await dialog.locator(".task-row").count() + await tasksPage.locator(".task-row").count(), "no task is listed while the cell is attached").toBe(0);
                return Date.now() - approvedMs;
            }, { timeout: o.unlistedFor + 5000, intervals: [500], message: "the unlisted stretch passed" }).toBeGreaterThanOrEqual(o.unlistedFor);
        }
        /** When each list first showed a task row, in ms since the epoch. */
        const seen = { dialog: 0, page: 0 };
        await expect.poll(async () => {
            if (!seen.dialog && await dialog.locator(".task-row").count()) seen.dialog = Date.now();
            if (!seen.page && await tasksPage.locator(".task-row").count()) seen.page = Date.now();
            return !!(seen.dialog && seen.page);
        }, { timeout: o.listedWithin, intervals: [250], message: "the cell is listed in the session dialog's Tasks tab and on the Tasks page" }).toBe(true)
            .catch(async (e) => {
                const rows = await taskRows(tasksPage);
                throw new Error(`${e.message}\ndialog listed: ${!!seen.dialog}, page listed: ${!!seen.page}\ndialog says: ${await dialog.locator(".sum-tasks").textContent()}\nTASK_LIST: ${JSON.stringify(rows)}`);
            });
        return { fake, ext, errors, chat, tasksPage, dialog, session, approvedMs, seen };
    } catch (e) {
        await ext.close();
        await fake.stop();
        throw e;
    }
}

/** The cell stamps its own start, so the figure does not include Python's cold start. */
const stampedCell = (seconds) => ["import time", 'print("CELL-START", int(time.time() * 1000), flush=True)', `time.sleep(${seconds})`, 'print("CELL-END", 6 * 7)'].join("\n");
const startStamp = (text) => Number(/CELL-START (\d+)/.exec(text)?.[1] ?? 0);
const toolText = (body) => (body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");

test("a run with no tab: a cell the person approved, past the default lease, is listed in the session dialog and on the Tasks page; its result is read at the next message", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const { fake, ext, errors, chat, tasksPage, dialog, seen } = await noTabCell({ code: stampedCell(25), listedWithin: 30_000 });
    try {
        await expect.poll(() => fake.calls().length, { timeout: 20_000, message: "the turn ended after the detach" }).toBe(2);
        const started = startStamp(toolText(fake.calls()[1]));
        expect(started, "the detached answer holds the cell's first line").toBeGreaterThan(0);
        const after = { dialog: (seen.dialog - started) / 1000, page: (seen.page - started) / 1000 };
        console.log(`[1a] listed after the cell's start: session dialog ${after.dialog}s, Tasks page ${after.page}s`);
        // The default lease is 15 s; the list polls every 2 s.
        for (const [where, secs] of Object.entries(after)) {
            expect(secs, `${where}: listed once the 15 s lease ran out`).toBeGreaterThanOrEqual(14);
            expect(secs, `${where}: listed within a poll or two of the lease`).toBeLessThan(20);
        }
        await expect(dialog.locator(".task-row.st-running")).toContainText("Python · running for");
        await expect(tasksPage.locator(".task-row.st-running")).toContainText("Python · running for");

        // A run with no tab starts no turn by itself (ASYNC_CALLS.md): the result waits for the person's next message.
        await expect(dialog.locator(".task-row.st-done"), "the cell ended").toBeVisible({ timeout: 30_000 });
        await dialog.getByRole("button", { name: "Close" }).click();
        await chat.locator(".composer .cinput").fill("what did it print?");
        await chat.locator(".composer .cinput").press("Enter");
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the next message started a turn" }).toBe(3);
        expect(JSON.stringify(fake.calls()[2].messages), "the cell's result reached the model").toContain("CELL-END 42");
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await ext.close(); await fake.stop(); }
});

test("a run with no tab: a cell the model gave an estimate for stays in the turn until the estimate has passed", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const { fake, ext, errors, tasksPage, dialog, approvedMs, seen } = await noTabCell({ code: stampedCell(40), args: { expect_ms: 25_000 }, listedWithin: 45_000,
        // 20 s after the cell was let run is past the 15 s default whatever Python's start took.
        unlistedFor: 20_000 });
    try {
        await expect.poll(() => fake.calls().length, { timeout: 20_000, message: "the turn ended after the detach" }).toBe(2);
        const started = startStamp(toolText(fake.calls()[1]));
        expect(started, "the detached answer holds the cell's first line").toBeGreaterThanOrEqual(approvedMs);
        for (const [where, at] of Object.entries(seen)) {
            const secs = (at - started) / 1000;
            expect(secs, `${where}: not listed before the 25 s estimate`).toBeGreaterThanOrEqual(24);
            expect(secs, `${where}: listed within a poll or two of the estimate`).toBeLessThan(30);
        }
        await expect(dialog.locator(".task-row.st-done"), "the cell ended").toBeVisible({ timeout: 40_000 });
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await ext.close(); await fake.stop(); }
});

// --- runs on a tab ---

/**
 * One worker-built run on a tab of a local site, started with `script` for the fake model, and the real Tasks page open
 * beside it. `end` closes everything.
 * @param {any[]} script the fake model's turns
 * @param {{ config?: object, profile?: string, beforeStart?: (ext: any) => Promise<void> }} [o]
 */
async function tabRun(script, o = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension(o.profile ? { userDataDir: o.profile } : {});
    const errors = [];
    // The person says yes to every card: these rows are about what happens after a call is let run.
    let approving = true;
    const approver = (async () => {
        while (approving) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
            await new Promise((r) => setTimeout(r, 150));
        }
    })();
    const end = async () => { approving = false; await approver; await ext.close(); await fake.stop(); await site.stop(); };
    try {
        await o.beforeStart?.(ext);
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: true, ...o.config });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        const tasksPage = await chatPage(ext, errors, "#/tasks");
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const { hash } = await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "run it in the background", surface: "hud", hud: "quiet" }, { approvalRouting: "both" }), tabId);
        /** The run's turn is over: the worker holds no controller for it. */
        const turnOver = () => expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        const send = (text) => ext.sw.evaluate(({ h, text }) => globalThis.__mlUserRunActionForTest(h, "send", { text, surface: "hud" }), { h: hash, text });
        return { fake, ext, errors, tasksPage, hash, turnOver, send, end };
    } catch (e) {
        await end();
        throw e;
    }
}

/** The messages of every request the model got, as one string each. */
const sent = (fake, i) => JSON.stringify(fake.calls()[i]?.messages ?? []);
/** The task id a detached or queued answer named, newest first. */
const taskId = (body) => [...toolText(body).matchAll(/task (t[0-9a-f]{6})\b/g)].at(-1)?.[1];

// --- a long cell and the wake ---

test("a cell past its lease: listed as running with its output, and its end starts a turn that holds the result", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(120_000);
    const code = ["import time", "for i in range(3):", '    print("tick", i, flush=True)', "time.sleep(10)", 'print("TOTAL", sum(range(1000)))'].join("\n");
    const run = await tabRun([
        { tool: "python_exec", args: { code, expect_ms: 300 } },
        { content: "The cell is running." },
        { content: "It finished." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the model ended its turn" }).toBe(2);
        await run.turnOver();
        const row = tasksPage.locator(".task-row");
        await expect(row, "listed as running").toHaveClass(/st-running/);
        await row.getByRole("button", { name: "Show this task's output" }).click();
        await expect(row.locator(".task-out"), "a printed line in the open detail").toContainText("tick 2");
        expect(sent(fake, 1), "control: the result is not known before the cell ends").not.toContain("499500");

        await expect.poll(() => fake.calls().length, { timeout: 40_000, message: "the finished cell started a turn by itself" }).toBe(3);
        expect(sent(fake, 2), "that turn's request holds the cell's result").toContain("TOTAL 499500");
        await expect(row).toHaveClass(/st-done/);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- a second cell queued behind the first ---

test("a second cell sent while the first runs waits, shown as waiting, then starts by itself and reads what the first left", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    // The second cell waits ATTACHED for the fixed 15 s lease before it is a task row (its expect_ms does not shorten that),
    // so the first one has to outlive it.
    const first = ["import time", "x = 41", "time.sleep(21)", "x = 42", 'print("FIRST-END", int(time.time() * 1000))'].join("\n");
    const second = ["import time", 'print("SECOND-START", int(time.time() * 1000))', 'print("X-IS", x)'].join("\n");
    const run = await tabRun([
        { tool: "python_exec", args: { code: first, expect_ms: 300 } },
        { tool: "python_exec", args: { code: second, expect_ms: 300 } },
        { content: "Both are under way." },
        { content: "Noted." },
        { content: "Noted again." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        const waiting = tasksPage.locator(".task-row", { hasText: "Waiting for “" });
        await expect(waiting, "the second cell is shown as waiting").toBeVisible({ timeout: 30_000 });
        await expect(tasksPage.locator(".task-row.st-running")).toHaveCount(2);
        await waiting.getByRole("button", { name: "Show this task's output" }).click();
        await expect(tasksPage.locator(".task-row .task-out"), "nothing of it has run").toHaveText("Nothing of it has run yet.");
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the model got the queued answer" }).toBeGreaterThanOrEqual(3);
        const queuedAnswer = toolText(fake.calls()[2]);
        expect(queuedAnswer).toContain("Queued: python_exec is task");
        const secondId = /Queued: python_exec is task (t[0-9a-f]{6})/.exec(queuedAnswer)?.[1];
        expect(queuedAnswer, "the second had printed nothing before the first ended").not.toContain("SECOND-START ");

        // No message, no task call: the first ends, the second starts, and both results reach the model on their own.
        await expect.poll(() => fake.calls().map((c) => JSON.stringify(c.messages)).some((m) => m.includes("X-IS 42")),
            { timeout: 60_000, message: "the second cell's output reached the model, reading x = 42" }).toBe(true);
        const all = JSON.stringify(fake.calls().at(-1).messages);
        expect(all, "it is the second task's message").toContain(`[task ${secondId} done`);
        const ended = Number(/FIRST-END (\d+)/.exec(all)?.[1]), began = Number(/SECOND-START (\d+)/.exec(all)?.[1]);
        expect(ended, "the first cell's result reached the model too").toBeGreaterThan(0);
        expect(began, "the second started only after the first ended").toBeGreaterThanOrEqual(ended);
        await expect(tasksPage.locator(".task-row.st-done")).toHaveCount(2);
        await run.turnOver();
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- an ml.sh command: tailed and cancelled by the model ---

/** Whether the operating system still has a process `pid`. Signal 0 sends nothing. */
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { if (e.code === "ESRCH") return false; throw e; } };

test("a detached ml.sh command: the model tails a line of it and cancels it, and its process is gone", async () => {
    test.skip(!WMLHOST, "no built wmlhost: `npm run fetch-host`, or set E2E_WMLHOST");
    test.setTimeout(120_000);
    const profile = tempProfile(), ws = tempWorkspace();
    // It writes its own pid, then prints for two minutes: long past the row, so only the cancel can end it.
    fs.writeFileSync(path.join(ws, "job.sh"), 'echo $$ > pid.txt\ni=0\nwhile [ $i -lt 600 ]; do i=$((i+1)); echo "line $i"; sleep 0.2; done\n');
    const js = 'try { await ml.sh.run(["bash", "job.sh"], { expectMs: 300 }); return "ENDED"; } catch (e) { return e.code + " " + e.message; }';
    /** Read when the model is about to cancel, so "gone" is not a process that had never run. */
    let pid = 0, aliveBeforeCancel = false;
    let id = "";
    const run = await tabRun([
        { tool: "exec", args: { js } },
        (body) => { id = taskId(body) ?? ""; return { tool: "task", args: { op: "tail", id, lines: 5 } }; },
        () => {
            pid = Number(fs.readFileSync(path.join(ws, "pid.txt"), "utf8"));
            aliveBeforeCancel = alive(pid);
            return { tool: "task", args: { op: "cancel", id } };
        },
        { content: "Cancelled it." },
        // The cancelled task's own result is delivered too, at the next step boundary (async-calls.md): one more step.
        { content: "Noted." },
    ], {
        profile,
        config: { autoApproveReadonly: false, shellEnabled: true, shellRoots: [ws], shellSandbox: true },
        beforeStart: async (ext) => registerNativeHost(profile, ext.extensionId, WMLHOST),
    });
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "detach, tail, cancel, answer" }).toBeGreaterThanOrEqual(4);
        const last = (i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1).content);
        expect(last(1), "the call detached").toContain("Detached");
        expect(id, "the detached answer named its task").toMatch(/^t/);
        expect(last(2), "the tail gave the model a printed line").toMatch(/line \d+/);
        expect(aliveBeforeCancel, `control: process ${pid} was running before the cancel`).toBe(true);
        expect(last(3), "the cancel's answer").toContain("cancelled");
        await expect.poll(() => alive(pid), { timeout: 20_000, message: `process ${pid} is gone from the operating system` }).toBe(false);
        await expect(tasksPage.locator(`.task-row[data-task="${id}"]`), "the task reads as cancelled").toHaveClass(/st-cancelled/);
        await run.turnOver();
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally {
        await run.end();
        // Left running only when the row failed: the pid is the one this test's own script wrote.
        if (pid && alive(pid)) process.kill(pid, "SIGKILL");
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

// --- the person's Stop, on the Tasks page ---

test("the person stops a cell from the Tasks page: no turn starts, and the next message tells the model the person stopped it", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(120_000);
    const code = ["import time", 'print("waiting", flush=True)', "time.sleep(90)", 'print("NEVER")'].join("\n");
    const run = await tabRun([
        { tool: "python_exec", args: { code, expect_ms: 300 } },
        { content: "The cell is running." },
        { content: "You stopped it." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the model ended its turn" }).toBe(2);
        await run.turnOver();
        const row = tasksPage.locator(".task-row");
        await expect(row).toHaveClass(/st-running/);
        await row.getByRole("button", { name: "Stop python_exec" }).click();
        // Python's Stop may lose the run's names, so it asks (CHAT_PAGE.md, "Background tasks").
        await tasksPage.getByRole("alertdialog").getByRole("button", { name: "Stop", exact: true }).click();
        await expect(row, "the row ends as stopped").toHaveClass(/st-cancelled/);
        await expectNothingRunning(tasksPage);
        // async-calls.md, "The person's task list": it starts NO turn; the next turn reads it.
        await run.turnOver();
        expect(fake.calls().length, "the stop started no turn").toBe(2);
        await run.send("what happened?");
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the person's message started a turn" }).toBe(3);
        const next = sent(fake, 2);
        expect(next, "the turn is the person's").toContain("what happened?");
        expect(next).toMatch(/\[task t[0-9a-z]+ cancelled after [^\]]*: the person stopped it from the task list/);
        await run.turnOver();
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
