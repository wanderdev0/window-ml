// background-cancel.spec.mjs — what a person's cancel does to work that is still running: the composer's Stop on a call that
// is still attached, the same Stop while a detached cell runs, and the Tasks page's Stop and "Stop all"
// (docs/spec/ASYNC_CALLS.md, docs/dev/async-calls.md, docs/spec/CHAT_PAGE.md "Background tasks"). Real Chromium with the
// built extension against the fake model. The Stops cancel-states.spec.mjs already covers are not repeated here.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";
import { HAS_PYODIDE, NO_PYODIDE, WMLHOST, NO_WMLHOST, chatPage, expectNothingRunning, markedJob, sent, tabRun, taskId, taskRows, toolText } from "./background-helpers.mjs";

/** Output is compared across this long, to tell "stopped growing" from "between two lines": the loops print every 200 ms. */
const WATCH_MS = 2000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A loop of short sleeps: an interrupt does not land inside one long `time.sleep`. */
const tickLoop = (ticks, after = []) => ["import time", `for i in range(${ticks}):`, '    print("tick", i, flush=True)', "    time.sleep(0.2)", ...after].join("\n");
const python = (code, expect_ms = 150_000) => ({ tool: "python_exec", args: { code, expect_ms } });

/** The run's own view on the chat page. */
async function sessionPage(run) {
    const chat = await chatPage(run.ext, run.errors, `#/s/local%3A${run.hash}`);
    const stop = chat.locator(".composer .cbtn.cstop");
    return {
        chat,
        /** Press the composer's Stop, as a person does, and wait for the turn to be over. */
        async stop() {
            await stop.click();
            await run.turnOver();
            await expect(stop, "the composer offers Send again").toHaveCount(0);
        },
        async say(text) {
            await chat.locator(".composer .cinput").fill(text);
            await chat.locator(".composer .cinput").press("Enter");
        },
    };
}

/** The tail of the one running task, as the Tasks page's open detail draws it: the number of the last tick printed. */
async function lastTick(row) {
    const text = await row.locator(".task-out").textContent();
    return Number([...(text ?? "").matchAll(/tick (\d+)/g)].at(-1)?.[1] ?? -1);
}

/** The last tool result of the request the model got last. */
const lastTool = (fake) => String(fake.calls().at(-1).messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");
const CANCELLED_CALL = "the user cancelled the run while this call was running";

// --- cancelled while it runs ---

test("the composer's Stop on an attached Python cell: it ends at once, is never a task, and the kernel keeps its names", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(120_000);
    // The cell stamps a tick every 200 ms for two minutes: only the Stop can end it inside this row.
    const run = await tabRun([
        python("kept = 7", 30_000),
        { content: "Set." },
        python(tickLoop(600)),
        python('print("KEPT", kept)', 30_000),
        { content: "Read it." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the first turn ended" }).toBe(2);
        await run.turnOver();
        const view = await sessionPage(run);
        await view.say("now loop");
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the loop cell was called" }).toBe(3);
        // Python is already up (the first cell), so a few seconds on the step's clock are seconds of the loop running.
        // That its output stops growing is cancel-states.spec.mjs's row, not repeated here.
        await expect(view.chat.locator(".astep.tool.pending"), "it is running").toContainText(/running…\s*\(?[3-9](\.\d)?s/, { timeout: 30_000 });
        await view.stop();
        expect(fake.calls().length, "the model was asked nothing after Stop").toBe(3);
        expect(await taskRows(tasksPage), "no task was made of it").toEqual([]);
        await expect(view.chat.locator(".chat-main"), "the turn reads as cancelled").toContainText(/cancelled/i);

        // The kernel is free at once, and holds the earlier cell's variable.
        await view.say("read it back");
        await expect.poll(() => fake.calls().length, { timeout: 20_000, message: "the next cell ran at once, so the loop is over, and the model read it" }).toBe(5);
        expect(sent(fake, 3), "the stopped step says so").toContain(CANCELLED_CALL);
        expect(lastTool(fake), "an earlier cell's name is still there").toContain("KEPT 7");
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

/** A workspace with a marked job that prints for two minutes, and what a run needs to reach it. */
function shellJob() {
    const profile = tempProfile(), ws = tempWorkspace();
    const job = markedJob(ws);
    return {
        ...job,
        options: {
            profile,
            config: { autoApproveReadonly: false, shellEnabled: true, shellRoots: [ws], shellSandbox: true },
            beforeStart: async (ext) => registerNativeHost(profile, ext.extensionId, WMLHOST),
        },
        remove() {
            // Something is left to kill only when the row failed.
            job.kill();
            fs.rmSync(profile, { recursive: true, force: true });
            fs.rmSync(ws, { recursive: true, force: true });
        },
    };
}

test("the composer's Stop on a cell attached to an ml.sh command: the process is gone and nothing is listed", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.skip(!WMLHOST, NO_WMLHOST);
    test.setTimeout(120_000);
    const job = shellJob();
    const run = await tabRun([python(`await ml.sh.run(${JSON.stringify(job.argv)})`), { content: "never reached" }], job.options);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => job.running(), { timeout: 60_000, message: "the command is running" }).toBe(true);
        const view = await sessionPage(run);
        await view.stop();
        await expect.poll(() => job.processes(), { timeout: 10_000, message: "no process of the command is left on the operating system" }).toEqual([]);
        await expect(view.chat.locator(".chat-main"), "the turn reads as cancelled").toContainText(/cancelled/i);
        expect(await taskRows(tasksPage), "no task was made of it").toEqual([]);
        expect(fake.calls().length, "the model was asked nothing after Stop").toBe(1);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); job.remove(); }
});

// It counts into the document, which both worlds see.
const COUNTING_EXEC = { tool: "exec", args: { js: 'for (let i = 0; i < 300; i++) { document.documentElement.dataset.ticks = String(i); await new Promise((r) => setTimeout(r, 200)); }', world: "isolated", expect_ms: 150_000 } };
/** The count {@link COUNTING_EXEC} has reached in the run's page, -1 before it starts. */
const ticksOf = (ext) => ext.context.pages().find((p) => p.url().startsWith("http")).evaluate(() => Number(document.documentElement.dataset.ticks ?? -1));

test("the composer's Stop on an attached isolated-world exec: cancelled, never a task", async () => {
    test.setTimeout(90_000);
    const run = await tabRun([COUNTING_EXEC, { content: "never reached" }, { content: "Noted." }]);
    const { fake, ext, tasksPage, errors } = run;
    try {
        await expect.poll(() => ticksOf(ext), { timeout: 30_000, message: "the script is running" }).toBeGreaterThanOrEqual(3);
        const view = await sessionPage(run);
        await view.stop();
        await expect(view.chat.locator(".chat-main"), "the turn reads as cancelled").toContainText(/cancelled/i);
        expect(await taskRows(tasksPage), "no task was made of it").toEqual([]);
        expect(fake.calls().length, "the model was asked nothing after Stop").toBe(1);
        await view.say("what happened?");
        await expect.poll(() => fake.calls().length, { timeout: 20_000, message: "the next message started a turn" }).toBe(2);
        expect(toolText(fake.calls()[1]), "the step says it was cancelled").toContain(CANCELLED_CALL);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

/** Two loops of one script, each counting into the document from its own timer. */
const twoLoops = (expect_ms) => ({ tool: "exec", args: { js: 'const count = async (k) => { for (let i = 0; i < 600; i++) { document.documentElement.dataset[k] = String(i); await new Promise((r) => setTimeout(r, 100)); } }; await Promise.all([count("a"), count("b")]);', world: "isolated", expect_ms } });
/** Both loops' counts in the run's page, and the page's own: a ticker, and a `debugger;` statement it gets past. */
const countsOf = (ext) => ext.context.pages().find((p) => p.url().startsWith("http")).evaluate(() => ({ a: Number(document.documentElement.dataset.a ?? -1), b: Number(document.documentElement.dataset.b ?? -1), page: window.pageTicks ?? 0 }));
/** Give the run's page work of its own. The step window's cost to it, over 20 runs of a script: the longest gap of a 20 ms
 *  ticker was 22 ms (median) with the breakpoints on and before them (docs/dev/detection-surface.md, row 29). */
const pageWork = (ext) => ext.context.pages().find((p) => p.url().startsWith("http")).evaluate(() => { window.pageTicks = 0; setInterval(() => { window.pageTicks++; }, 20); setInterval(() => { debugger; window.pageTicks++; }, 100); });

test("the composer's Stop ends the script of an attached isolated-world exec, each of its loops, and the page's own work goes on", async () => {
    test.setTimeout(90_000);
    const run = await tabRun([twoLoops(150_000), { content: "never reached" }]);
    const { ext } = run;
    try {
        await expect.poll(async () => (await countsOf(ext)).b, { timeout: 30_000, message: "the script is running" }).toBeGreaterThanOrEqual(3);
        await pageWork(ext);
        const view = await sessionPage(run);
        await view.stop();
        await expect(view.chat.locator(".chat-main"), "the turn reads as cancelled").toContainText(/cancelled/i);
        await sleep(2 * WATCH_MS);   // the pause and the 2 s step window
        // In front: Chrome slows the timers of a tab that is not, once no debugger is attached to it (with no Stop too).
        await ext.context.pages().find((p) => p.url().startsWith("http")).bringToFront();
        const at = await countsOf(ext);
        await sleep(WATCH_MS);
        const later = await countsOf(ext);
        expect([later.a, later.b], "both counts stand still after the Stop").toEqual([at.a, at.b]);
        expect(later.page, "the page's own work goes on").toBeGreaterThan(at.page + 20);
        // Asked as the extension: `getTargets` also counts the test runner's own attachment.
        const held = await ext.sw.evaluate(async () => {
            const tabs = (await chrome.tabs.query({})).filter((t) => /^http/.test(t.url ?? ""));
            return Promise.all(tabs.map((t) => chrome.debugger.sendCommand({ tabId: t.id }, "Runtime.evaluate", { expression: "1" }).then(() => "attached", (e) => String(e?.message ?? e))));
        });
        expect(held.length, "control: the run's tab is there").toBeGreaterThan(0);
        expect(held.every((h) => /not attached/.test(h)), `the turn's release let go of the debugger once the script was ended: ${held}`).toBe(true);
    } finally { await run.end(); }
});

test("a cancel of a detached isolated-world exec: neither loop runs once the model has read the answer", async () => {
    test.setTimeout(90_000);
    const run = await tabRun([
        twoLoops(1000),
        (body) => ({ tool: "task", args: { op: "cancel", id: taskId(body) } }),
        { content: "Cancelled." },
        { content: "Noted." },
    ]);
    const { fake, ext } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 40_000, message: "the cancel answered" }).toBeGreaterThanOrEqual(3);
        const at = await countsOf(ext);
        expect(toolText(fake.calls()[2])).toContain("It was stopped; the page's state is as the script left it.");
        expect(at.b, "control: the script had run").toBeGreaterThan(3);
        await sleep(WATCH_MS);
        const later = await countsOf(ext);
        expect([later.a, later.b]).toEqual([at.a, at.b]);
    } finally { await run.end(); }
});

test("the composer's Stop on a fetch_url that never gets an answer: cancelled, and the server sees the connection close", async () => {
    test.setTimeout(90_000);
    const server = { hits: 0, closed: 0 };
    const srv = http.createServer((_req, res) => { server.hits++; res.on("close", () => server.closed++); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(undefined)));
    const url = `http://127.0.0.1:${srv.address().port}/never`;
    const run = await tabRun([{ tool: "fetch_url", args: { url, expect_ms: 150_000 } }, { content: "never reached" }]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => server.hits, { timeout: 30_000, message: "the request reached the server" }).toBe(1);
        expect(server.closed, "control: the connection is open before the Stop").toBe(0);
        const view = await sessionPage(run);
        await view.stop();
        await expect.poll(() => server.closed, { timeout: 10_000, message: "the server saw the connection close" }).toBe(1);
        await expect(view.chat.locator(".chat-main"), "the turn reads as cancelled").toContainText(/cancelled/i);
        expect(await taskRows(tasksPage), "no task was made of it").toEqual([]);
        expect(fake.calls().length, "the model was asked nothing after Stop").toBe(1);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally {
        await run.end();
        srv.closeAllConnections();
        await new Promise((r) => srv.close(r));
    }
});

test("the composer's Stop while a detached cell runs ends only the turn; the Tasks page's Stop then ends the cell", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(120_000);
    let release = () => {};
    const run = await tabRun([
        python(tickLoop(600), 300),
        // The model's next reply is held, so the turn is live when Stop is pressed.
        () => new Promise((r) => { release = () => r({ content: "too late" }); }),
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the model is in its turn, after the detach" }).toBe(2);
        const view = await sessionPage(run);
        await view.stop();
        const row = tasksPage.locator(".task-row");
        await expect(row, "still listed as running").toHaveClass(/st-running/);
        await row.getByRole("button", { name: "Show this task's output" }).click();
        await expect.poll(() => lastTick(row), { timeout: 10_000, message: "the output is drawn" }).toBeGreaterThanOrEqual(0);
        const at = await lastTick(row);
        await expect.poll(() => lastTick(row), { timeout: 10_000, message: "the output keeps growing after the Stop" }).toBeGreaterThan(at + 3);
        await row.getByRole("button", { name: "Stop python_exec" }).click();
        await tasksPage.getByRole("alertdialog").getByRole("button", { name: "Stop", exact: true }).click();
        await expect(row).toHaveClass(/st-cancelled/);
        expect(fake.calls().length, "neither Stop asked the model anything").toBe(2);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally {
        release();
        await run.end();
    }
});

test("the Tasks page's Stop on a queued cell: it never runs, the cell in front is untouched, and the model is told who stopped it", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    // The second cell is a task row only past the fixed 15 s it waits attached, so the first one runs about 24 s.
    const run = await tabRun([
        python(tickLoop(120, ['print("FIRST-DONE")']), 300),
        python('side = "ran"', 300),
        { content: "Both are under way." },
        { content: "Noted." },
        python('print("SIDE", "side" in globals())', 30_000),
        { content: "Checked." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        const queued = tasksPage.locator(".task-row", { hasText: "Waiting for “" });
        // Python's start (about 14 s on CI) and the fixed 15 s it waits attached both come first.
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the model was told the second cell is queued" }).toBeGreaterThanOrEqual(3);
        await expect(queued, "the second cell is queued").toBeVisible({ timeout: 10_000 });
        const first = tasksPage.locator(".task-row", { hasText: "import time" });
        const queuedId = await queued.getAttribute("data-task");
        await queued.getByRole("button", { name: "Stop python_exec" }).click();
        await expect(tasksPage.getByRole("alertdialog"), "a queued row's Stop asks nothing").toHaveCount(0);
        await expect(tasksPage.locator(`.task-row[data-task="${queuedId}"]`)).toHaveClass(/st-cancelled/);
        await expect(first, "the running cell is not touched").toHaveClass(/st-running/);
        await expect(first, "it ends by itself").toHaveClass(/st-done/, { timeout: 40_000 });
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the first cell's finish started a turn" }).toBe(4);
        await run.turnOver();
        const told = sent(fake, 3);
        expect(told, "what the model is told about the stopped cell").toMatch(new RegExp(`\\[task ${queuedId} cancelled after [^\\]]*: the person stopped it from the task list`));
        expect(told, "the first cell ran to its end").toContain("FIRST-DONE");
        await run.send("did the second run?");
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "a later cell ran" }).toBe(6);
        expect(lastTool(fake), "the stopped cell's side effect never happened").toContain("SIDE False");
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("Stop all with a Python task and a shell task running: both end, the process is gone, nothing is left running", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.skip(!WMLHOST, NO_WMLHOST);
    test.setTimeout(120_000);
    const job = shellJob();
    const js = `try { await ml.sh.run(${JSON.stringify(job.argv)}, { expectMs: 300 }); return "ENDED"; } catch (e) { return e.code; }`;
    const run = await tabRun([python(tickLoop(600), 300), { tool: "exec", args: { js } }, { content: "Both are under way." }], job.options);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "both detached and the turn ended" }).toBe(3);
        await run.turnOver();
        await expect(tasksPage.locator(".task-row.st-running")).toHaveCount(2);
        expect(job.running(), "control: the command is running").toBe(true);
        await tasksPage.getByRole("button", { name: "Stop all" }).click();
        const confirm = tasksPage.getByRole("alertdialog");
        await expect(confirm).toContainText("Stop 2 running tasks?");
        await expect(confirm).toContainText("1 of them may reset Python");
        await confirm.getByRole("button", { name: /^Stop/ }).click();
        await expect(tasksPage.locator(".task-row.st-cancelled")).toHaveCount(2);
        await expect.poll(() => job.processes(), { timeout: 10_000, message: "no process of the command is left on the operating system" }).toEqual([]);
        await expectNothingRunning(tasksPage);
        expect(fake.calls().length, "a person's Stop starts no turn").toBe(3);
        expect(errors).toEqual([]);
    } finally { await run.end(); job.remove(); }
});

test("a cell that catches the interrupt and goes on is ended anyway, and the model is told the run's names are lost", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(120_000);
    const stubborn = ["import time", "while True:", "    try:", '        print("tick", flush=True)', "        time.sleep(0.2)", "    except KeyboardInterrupt:", '        print("caught", flush=True)'].join("\n");
    const run = await tabRun([
        python("kept = 7", 30_000),
        python(stubborn, 300),
        { content: "Looping." },
        python('print("HAS", "kept" in globals())', 30_000),
        { content: "Checked." },
    ]);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the loop detached and the turn ended" }).toBe(3);
        await run.turnOver();
        const row = tasksPage.locator(".task-row");
        await row.getByRole("button", { name: "Stop python_exec" }).click();
        await tasksPage.getByRole("alertdialog").getByRole("button", { name: "Stop", exact: true }).click();
        await expect(row, "it ended though it caught the interrupt").toHaveClass(/st-cancelled/, { timeout: 15_000 });
        await expectNothingRunning(tasksPage);
        await run.send("is kept still there?");
        await expect.poll(() => fake.calls().length, { timeout: 40_000, message: "a later cell ran" }).toBe(5);
        expect(JSON.stringify(fake.calls()[3]), "the next message says who stopped it and what that cost")
            .toMatch(/\[task t[0-9a-z]+ cancelled after [^\]]*: the person stopped it from the task list; this run's names are lost\.\]/);
        expect(lastTool(fake), "the name really is gone").toContain("HAS False");
        // The run's next cell says it too (async-calls.md, "`nsLoss`").
        expect(lastTool(fake), "and the model is told the namespace was reset").toMatch(/namespace reset at \S+: stopped/);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
