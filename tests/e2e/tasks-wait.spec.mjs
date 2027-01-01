// tasks-wait.spec.mjs — `ml.tasks.wait` end to end: a script or a Python cell waits on a call that detached, reads its
// result, runs out of time on one still running, or is waiting when the person stops it from the Tasks page
// (docs/spec/ASYNC_CALLS.md "(b)", item 2). Real Chromium with the built extension against the fake model. Rows with a
// Python cell self-skip without the bundled Pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import { HAS_PYODIDE, NO_PYODIDE, chatPage, expectNothingRunning, sent, tabRun, taskId } from "./background-helpers.mjs";

/** The newest tool answer in the model's request `i`. */
const toolAnswer = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");
/** A task's result as the run inbox hands it to the model. A detach answer's "[task <id> …]" does not match. */
const INBOX = /\[task t[0-9a-f]{6} (done|failed|cancelled|orphaned)/;
/** A cell that prints, sleeps `seconds`, and prints a figure its source does not hold. */
const slowCell = (seconds) => ["import time", 'print("CELL-START", flush=True)', `time.sleep(${seconds})`, 'print("CELL-END", 6 * 7)'].join("\n");

/**
 * A script whose first step is a call that detaches and whose second waits on it, with the task's id read from the detach.
 * @param {any} first the first step
 * @param {(id: string) => any} wait the second step, from the id
 */
function waitScript(first, wait) {
    const seen = { id: "" };
    const script = [first, (body) => { seen.id = taskId(body) ?? ""; return wait(seen.id); },
        { content: "Read it." }, { content: "Noted." }, { content: "Noted again." }];
    return { seen, script };
}
/** An `exec` step that stays attached for as long as its wait takes. */
const waitExec = (js) => ({ tool: "exec", args: { js, expect_ms: 120_000 } });

/** The run on the chat page, and its `n`th tool step's card, opened: the calm view folds the steps into a group first. */
async function stepCard(run, n) {
    const chat = await chatPage(run.ext, run.errors, `#/s/local%3A${run.hash}`);
    await chat.locator(".astreak-head").first().click();
    const card = chat.locator(".astreak-body .astep.tool").nth(n);
    await card.locator(".astep-head").first().click();
    return { chat, card };
}

/**
 * The second step's Out block as the model got it, which holds the lines the rendered view leaves out. The calm view has
 * no rendered/raw switch, so this turns Calm view off first; the detailed view draws each step on its own, unfolded.
 */
async function rawOut(chat) {
    await chat.locator(".chat-gear-btn").first().click();
    await chat.getByRole("menuitemcheckbox", { name: /^Calm view/ }).click();
    await chat.keyboard.press("Escape");
    await expect(chat.locator(".astreak-head"), "the detailed view folds nothing").toHaveCount(0);
    const card = chat.locator(".astep.tool").nth(1);
    await expect(card).toBeVisible();
    if (!await card.locator(".astep-body").count()) await card.locator(".astep-head").first().click();
    await card.getByRole("button", { name: "raw", exact: true }).last().click();
    return card;
}

/** The person's next message starts a turn whose request holds no inbox copy of any task's result. */
async function nothingParked(run) {
    const before = run.fake.calls().length;
    await run.send("anything else?");
    await expect.poll(() => run.fake.calls().length, { timeout: 30_000, message: "the person's message started a turn" }).toBe(before + 1);
    expect(sent(run.fake, before), "no task's result reaches the model a second time").not.toMatch(INBOX);
    await run.turnOver();
}

// --- a script and a cell that wait on a detached call ---

test("an exec waits on a detached Python cell: it reads the result, which reaches the model once and starts no turn", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const { seen, script } = waitScript(
        { tool: "python_exec", args: { code: slowCell(8), expect_ms: 300 } },
        (id) => waitExec(`const at = Date.now(); const r = await ml.tasks.wait(${JSON.stringify(id)}); return { status: r.status, id: r.id, waitedMs: Date.now() - at, text: r.text };`));
    const run = await tabRun(script);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 90_000, message: "detach, wait, answer" }).toBe(3);
        await run.turnOver();
        expect(seen.id, "the detach answer named its task").toMatch(/^t/);
        const answer = toolAnswer(fake, 2);
        expect(answer, "the script read the cell's result").toContain("CELL-END 42");
        expect(answer).toMatch(/"status":\s*"done"/);
        expect(answer).toContain(seen.id);
        expect(Number(/"waitedMs":\s*(\d+)/.exec(answer)?.[1]), "control: the script waited for a cell still running").toBeGreaterThan(3000);
        // ASYNC_CALLS.md "(b)": the cell that claimed it names it in a last line, and it does not go to the inbox.
        expect(answer.trim().split("\n").at(-1)).toMatch(new RegExp(`^collected task ${seen.id}: done(, @tool:[0-9a-f]{7})?$`));
        const row = tasksPage.locator(`.task-row[data-task="${seen.id}"]`);
        await expect(row).toHaveClass(/st-done/);
        await expect(row.locator(".task-waiting"), "its result is not shown as unread").toHaveCount(0);
        await expectNothingRunning(tasksPage);
        const { chat, card } = await stepCard(run, 1);
        await expect(card, "the step's card holds what the script read").toContainText("CELL-END 42");
        await expect(await rawOut(chat), "and, as the model got it, the line that names the task").toContainText(`collected task ${seen.id}: done`);
        await expect(chat.locator(".task-line"), "no result line of its own in the transcript").toHaveCount(0);
        expect(fake.calls().length, "the finished task started no turn").toBe(3);
        await nothingParked(run);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a Python cell waits on a detached exec: it reads the result, which reaches the model once", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(180_000);
    // The exec has to outlive Python's first start, so that the cell's wait finds it running.
    const slowExec = `await new Promise((r) => setTimeout(r, 45000)); return "SLOW-" + 6 * 7;`;
    const { seen, script } = waitScript(
        { tool: "exec", args: { js: slowExec, world: "isolated", expect_ms: 300 } },
        (id) => ({ tool: "python_exec", args: { expect_ms: 150_000, code: ["import time", "at = time.time()", `r = ml.tasks.wait("${id}")`,
            'print("WAITED-MS", int((time.time() - at) * 1000))', 'print("GOT", r["status"], r["text"])'].join("\n") } }));
    const run = await tabRun(script);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 120_000, message: "detach, wait, answer" }).toBe(3);
        await run.turnOver();
        expect(seen.id, "the detach answer named its task").toMatch(/^t/);
        const answer = toolAnswer(fake, 2);
        expect(answer, "the cell read the exec's result").toContain("SLOW-42");
        expect(answer).toContain("GOT done");
        expect(Number(/WAITED-MS (\d+)/.exec(answer)?.[1]), "control: the cell waited for an exec still running").toBeGreaterThan(3000);
        expect(answer).toMatch(new RegExp(`collected task ${seen.id}: done`));
        await expect(tasksPage.locator(`.task-row[data-task="${seen.id}"]`)).toHaveClass(/st-done/);
        await expectNothingRunning(tasksPage);
        const { chat, card } = await stepCard(run, 1);
        await expect(card, "the step's card holds what the cell read").toContainText("SLOW-42");
        await expect(await rawOut(chat), "and, as the model got it, the line that names the task").toContainText(`collected task ${seen.id}: done`);
        expect(fake.calls().length, "the finished task started no turn").toBe(3);
        await nothingParked(run);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- a wait that runs out of time ---

test("a wait with timeoutMs on a running cell throws StillRunning; the cell runs on, and its end starts a turn that holds the result", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const { seen, script } = waitScript(
        { tool: "python_exec", args: { code: slowCell(15), expect_ms: 300 } },
        (id) => waitExec(`try { await ml.tasks.wait(${JSON.stringify(id)}, { timeoutMs: 500 }); return "ENDED"; } catch (e) { return { code: e.code, task: e.task, message: e.message }; }`));
    const run = await tabRun(script);
    const { fake, tasksPage, errors } = run;
    try {
        await expect.poll(() => fake.calls().length, { timeout: 90_000, message: "detach, wait, answer" }).toBe(3);
        await run.turnOver();
        const answer = toolAnswer(fake, 2);
        expect(answer).toMatch(/"code":\s*"StillRunning"/);
        expect(answer).toMatch(new RegExp(`"task":\\s*"${seen.id}"`));
        expect(answer).toMatch(new RegExp(`task ${seen.id} is still running, \\d+ s after it started\\.`));
        expect(answer, "a wait that ran out claims nothing").not.toContain("collected task");
        const row = tasksPage.locator(`.task-row[data-task="${seen.id}"]`);
        await expect(row, "the cell runs on").toHaveClass(/st-running/);
        const { chat, card } = await stepCard(run, 1);
        await expect(card, "the step's card holds the error").toContainText("StillRunning");

        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the finished cell started a turn by itself" }).toBe(4);
        const next = sent(fake, 3);
        expect(next).toContain(`[task ${seen.id} done`);
        expect(next).toContain("CELL-END 42");
        await run.turnOver();
        await expect(row).toHaveClass(/st-done/);
        await expect(chat.locator(`.task-line[data-task="${seen.id}"]`), "the result has its line in the transcript").toHaveCount(1);
        await expectNothingRunning(tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- the person stops the task a script is waiting on ---

test("the person stops a cell from the Tasks page while a script waits on it: the wait answers cancelled, in the person's name", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const code = ["import time", "for i in range(450):", '    print("tick", i, flush=True)', "    time.sleep(0.2)", 'print("NEVER", 6 * 7)'].join("\n");
    const { seen, script } = waitScript(
        { tool: "python_exec", args: { code, expect_ms: 300 } },
        // The mark is on the page's DOM, which the isolated world shares: the row stops the cell only once the script is at its wait.
        (id) => waitExec(`document.body.dataset.waiting = "yes"; const r = await ml.tasks.wait(${JSON.stringify(id)}); return { status: r.status, text: r.text };`));
    const run = await tabRun(script);
    const { fake, tasksPage, errors } = run;
    try {
        const site = () => run.ext.context.pages().find((p) => p.url().startsWith("http://"));
        await expect(site().locator("body"), "the script is at its wait").toHaveAttribute("data-waiting", "yes", { timeout: 90_000 });
        const row = tasksPage.locator(".task-row");
        await expect(row).toHaveClass(/st-running/);
        expect(fake.calls().length, "control: the waiting script has not answered").toBe(2);
        await tasksPage.bringToFront();
        await row.getByRole("button", { name: "Stop python_exec" }).click();
        // Python's Stop may lose the run's names, so it asks (CHAT_PAGE.md, "Background tasks").
        await tasksPage.getByRole("alertdialog").getByRole("button", { name: "Stop", exact: true }).click();
        await expect(row).toHaveClass(/st-cancelled/);
        await expect.poll(() => fake.calls().length, { timeout: 30_000, message: "the wait ended and the script answered" }).toBe(3);
        await run.turnOver();
        const answer = toolAnswer(fake, 2);
        expect(answer).toMatch(/"status":\s*"cancelled"/);
        expect(answer).toContain("the person stopped it from the task list");
        expect(answer).toMatch(new RegExp(`collected task ${seen.id}: cancelled`));
        await expect(row.locator(".task-waiting")).toHaveCount(0);
        await expectNothingRunning(tasksPage);
        const { chat, card } = await stepCard(run, 1);
        await expect(card, "the step's card says who stopped it").toContainText("the person stopped it from the task list");
        await expect(await rawOut(chat), "and, as the model got it, the line that names the task").toContainText(`collected task ${seen.id}: cancelled`);
        await expect(chat.locator(".task-line"), "no result line of its own in the transcript").toHaveCount(0);
        await nothingParked(run);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
