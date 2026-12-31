// ui-async.spec.mjs — async features driven from the top of the UI, as a person drives them: a message typed into the chat
// page's start box or composer, the real Approve button on the card, the session's own Tasks tab and its Stop. Each row
// asserts first on what the person sees, then on what the fake model was sent. The worker-level rows of the same features
// are js-names.spec.mjs, tasks-wait.spec.mjs and background-*.spec.mjs. Real Chromium with the built extension against the
// fake model; Python rows self-skip without the bundled Pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { HAS_PYODIDE, NO_PYODIDE, chatPage, sent, taskId, toolText } from "./background-helpers.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

/**
 * A browser with the extension, a local site open in one tab and the chat page in front. Nothing is approved for the person.
 * @param {any[]} script the fake model's turns
 * @param {object} [config] extension settings over the ones every row uses
 */
async function setup(script, config = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    const errors = [];
    const end = async () => { await ext.close(); await fake.stop(); await site.stop(); };
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: false, cdp: true, ...config });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        const chat = await chatPage(ext, errors);
        return { fake, ext, errors, page, chat, end };
    } catch (e) {
        await end();
        throw e;
    }
}

/** Type a task into the start box, send it on the site's tab or on none, and wait for the session's view. */
async function start(chat, text, where = "tab") {
    await chat.locator(".chat-start-box textarea").fill(text);
    await chat.getByRole("button", { name: /^Where it runs/ }).click();
    const options = chat.getByRole("listbox", { name: "Where it runs" }).getByRole("option");
    await (where === "tab" ? options.filter({ hasText: /127\.0\.0\.1|localhost/ }).first() : options.filter({ hasText: /^No tab/ })).click();
    await chat.locator(".chat-start-box textarea").press("Enter");
    await expect(chat).toHaveURL(/#\/s\/local%3A/, { timeout: 15_000 });
}

/** The person's next message, from the session's composer. */
async function say(chat, text) {
    await chat.locator(".composer .cinput").fill(text);
    await chat.locator(".composer .cinput").press("Enter");
}

/** Press Approve on the card that is asking. */
async function approve(chat) {
    const yes = chat.locator(".appr-btn.yes:not(.held)").first();
    await expect(yes, "a card is asking").toBeVisible({ timeout: 30_000 });
    await yes.click();
    await expect(chat.locator(".appr-btn.yes:not(.held)"), "the card is answered").toHaveCount(0, { timeout: 30_000 });
}

/** The fake model was asked `n` times and no step is still drawn as running. */
async function turnDone(run, n, timeout = 60_000) {
    await expect.poll(() => run.fake.calls().length, { timeout, message: `the model was asked ${n} times` }).toBe(n);
    await expect(run.chat.locator(".astep.tool.pending")).toHaveCount(0, { timeout: 30_000 });
}

/** Open every folded group of steps, then every step, and answer the steps' locator. */
async function openSteps(chat) {
    const steps = chat.locator(".astep.tool");
    await expect(async () => {
        for (const head of await chat.locator(".astreak-head[aria-expanded='false']").all()) await head.click({ timeout: 2000 });
        for (const step of await steps.all()) if (!await step.locator(".astep-body").count()) await step.locator(".astep-head").first().click({ timeout: 2000 });
        for (const step of await steps.all()) await expect(step.locator(".astep-body")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    return steps;
}

/** The open session's information dialog, on its Tasks tab, opened from the session's row. */
async function tasksTab(chat) {
    const session = decodeURIComponent(new URL(chat.url()).hash.slice("#/s/".length));
    const dialog = chat.getByRole("dialog");
    // The list re-renders as the run moves, which can take an open menu with it, so the clicks are retried as one.
    await expect(async () => {
        await chat.keyboard.press("Escape");
        await chat.locator(`.chat-row[data-session="${session}"]`).hover();
        await chat.getByRole("button", { name: /^Options for/ }).click({ timeout: 2000 });
        await chat.getByRole("menuitem", { name: "Summary" }).click({ timeout: 2000 });
        await expect(dialog).toBeVisible({ timeout: 2000 });
    }, "the session's information dialog opens").toPass({ timeout: 15_000 });
    await dialog.getByRole("tab", { name: "Tasks" }).click();
    return dialog;
}

/** The newest tool answer in the model's request `i`. */
const toolAnswer = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");

// --- JavaScript names an exec keeps for the next turn ---

/** A script that writes to the document, so a person is asked, and runs in a world where its names live. */
const writes = (js) => ({ tool: "exec", args: { js: `document.body.dataset.ran = "1"; ${js}`, world: "isolated" } });

test("a name an approved exec declares is read by the next message's exec, and the step shows the value", async () => {
    test.setTimeout(120_000);
    const run = await setup([
        writes("const ledger = [1234, 567]; ledger.length"),
        { content: "Declared." },
        writes("ledger[0] * 1000 + ledger[1]"),
        { content: "Summed." },
    ]);
    const { fake, chat, errors } = run;
    try {
        await start(chat, "keep the ledger");
        await approve(chat);
        await turnDone(run, 2);
        await expect(chat.locator(".chat-transcript")).toContainText("Declared.");
        await say(chat, "now add it up");
        await approve(chat);
        await turnDone(run, 4);
        await expect(chat.locator(".chat-transcript")).toContainText("Summed.");
        const steps = await openSteps(chat);
        await expect(steps).toHaveCount(2);
        await expect(steps.nth(1), "the second step shows what the kept name added up to").toContainText("1234567");
        expect(toolAnswer(fake, 3), "and the model was sent the same").toContain("1234567");
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("after the person reloads the page, an exec that uses a kept name shows that it is gone, and asks for nothing", async () => {
    test.setTimeout(120_000);
    const run = await setup([
        writes("const ledger = [1234, 567]; ledger.length"),
        { content: "Declared." },
        writes("ledger[0] * 1000 + ledger[1]"),
        { content: "It is gone." },
    ]);
    const { fake, chat, page, errors } = run;
    try {
        await start(chat, "keep the ledger");
        await approve(chat);
        await turnDone(run, 2);
        await page.reload();
        await waitForMl(page);
        await chat.bringToFront();
        await say(chat, "now add it up");
        await turnDone(run, 4);
        await expect(chat.locator(".chat-transcript")).toContainText("It is gone.");
        const steps = await openSteps(chat);
        await expect(steps).toHaveCount(2);
        await expect(steps.nth(1), "the step tells the person why").toContainText("`ledger` from an earlier exec is gone: the page changed");
        await expect(steps.nth(1), "and shows no value").not.toContainText("1234567");
        await expect(chat.locator(".appr-btn.yes"), "a refused script asks for nothing").toHaveCount(0);
        expect(toolAnswer(fake, 3)).toMatch(/`ledger` from an earlier exec is gone: the page changed\. Nothing ran\./);
        expect(await page.evaluate(() => document.body.dataset.ran ?? null), "the refused script did not run").toBeNull();
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- a background task's image ---

/** A 300x300 picture of noise: its PNG's data URL is far past the 65,536 characters a task's row holds. */
const NOISE = ["import time", "import numpy as np", "from PIL import Image", "time.sleep(4)",
    'print("DREW-IT")', "Image.fromarray(np.random.RandomState(0).randint(0, 255, (300, 300, 3), dtype=np.uint8))"].join("\n");

/** How many drawn pictures on the page are the cell's: 300 pixels wide and loaded. */
const drawn = (chat) => chat.evaluate(() => [...document.querySelectorAll("img")].filter((i) => i.naturalWidth === 300 && i.offsetParent !== null).length);

test("control: the same cell kept attached shows its picture in the step", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(180_000);
    const run = await setup([
        { tool: "python_exec", args: { code: NOISE, expect_ms: 150_000 } },
        { content: "It drew it." },
    ]);
    const { chat, errors } = run;
    try {
        await start(chat, "draw some noise");
        await approve(chat);
        await turnDone(run, 2, 90_000);
        await openSteps(chat);
        await expect.poll(() => drawn(chat), { message: "the step draws the picture" }).toBeGreaterThan(0);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a background Python cell's large image can be seen by the person once the task has finished", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(180_000);
    const run = await setup([
        { tool: "python_exec", args: { code: NOISE, expect_ms: 300 } },
        { content: "The cell is running." },
        { content: "It drew it." },
    ]);
    const { fake, chat, errors } = run;
    try {
        await start(chat, "draw some noise");
        await approve(chat);
        // The finish starts a turn by itself on a run with a tab.
        await turnDone(run, 3, 90_000);
        await expect(chat.locator(".chat-transcript")).toContainText("It drew it.");
        const given = /data:image\/png;base64,[A-Za-z0-9+/=]+/.exec(sent(fake, 2))?.[0] ?? "";
        expect(given.length, "control: the model was given the image, larger than a row holds").toBeGreaterThan(65_536);

        // Every place the product shows the task's result: the step, the result's own line, and the Tasks tab's detail.
        await openSteps(chat);
        const line = chat.locator(".task-line");
        await expect(line, "the result has its line").toContainText("finished");
        await line.getByRole("button").first().click();
        await expect(line.locator(".task-line-raw")).toContainText("DREW-IT");
        const inTranscript = await drawn(chat);
        const dialog = await tasksTab(chat);
        const row = dialog.locator(".task-row");
        await expect(row).toHaveClass(/st-done/);
        await row.getByRole("button", { name: "Show this task's output" }).click();
        await expect(row.locator(".task-out")).toContainText("DREW-IT");
        const inTasksTab = await drawn(chat);
        expect(errors).toEqual([]);
        console.log(`[image] drawn pictures: transcript ${inTranscript}, Tasks tab ${inTasksTab}`);
        // Marked only here, so a failure of anything above still fails the row.
        test.fail(true, "FINDING: a finished background cell's image is drawn nowhere for the person");
        expect(inTranscript + inTasksTab, "the person sees the picture somewhere").toBeGreaterThan(0);
    } finally { await run.end(); }
});

// --- a task's live output and Stop, on the session's Tasks tab ---

/** The number of the last line the open task detail shows, -1 with none. */
async function lastTick(row) {
    const text = await row.locator(".task-out").textContent();
    return Number([...(text ?? "").matchAll(/tick (\d+)/g)].at(-1)?.[1] ?? -1);
}

test("the session's Tasks tab shows a running cell's new lines, its Stop ends it, and the next message says who stopped it", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const code = ["import time", "for i in range(600):", '    print("tick", i, flush=True)', "    time.sleep(0.5)"].join("\n");
    const run = await setup([
        { tool: "python_exec", args: { code, expect_ms: 300 } },
        { content: "The cell is running." },
        { content: "You stopped it." },
    ]);
    const { fake, chat, errors } = run;
    try {
        await start(chat, "count slowly");   // on a tab: a run with no tab gets no turn from a finished task, whatever a Stop does
        await approve(chat);
        await turnDone(run, 2, 90_000);
        const dialog = await tasksTab(chat);
        const row = dialog.locator(".task-row");
        await expect(row).toHaveClass(/st-running/);
        await row.getByRole("button", { name: "Show this task's output" }).click();
        await expect.poll(() => lastTick(row), { timeout: 15_000, message: "the output is drawn" }).toBeGreaterThanOrEqual(0);
        const at = await lastTick(row);
        await expect.poll(() => lastTick(row), { timeout: 15_000, message: "a new line appears while it runs" }).toBeGreaterThan(at);
        await row.getByRole("button", { name: "Stop python_exec" }).click();
        await chat.getByRole("alertdialog").getByRole("button", { name: "Stop", exact: true }).click();
        await expect(row, "the row ends as stopped").toHaveClass(/st-cancelled/, { timeout: 30_000 });
        await expect(row.locator(".task-status")).toContainText(/stopped|cancelled/);
        expect(fake.calls().length, "the Stop asked the model nothing").toBe(2);
        await dialog.getByRole("button", { name: "Close" }).click();
        await say(chat, "what happened?");
        await turnDone(run, 3);
        await expect(chat.locator(".chat-transcript")).toContainText("You stopped it.");
        expect(sent(fake, 2), "the third request is the person's message, not a turn the Stop started").toContain("what happened?");
        expect(sent(fake, 2)).toMatch(/\[task t[0-9a-f]+ cancelled after [^\]]*: the person stopped it from the task list/);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- ml.tasks.wait, as the person sees it ---

test("an exec that waits for a background cell shows the person the waited value, beside one finished task", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const code = ["import time", "time.sleep(8)", 'print("CELL-END", 6 * 7)'].join("\n");
    let id = "";
    const run = await setup([
        { tool: "python_exec", args: { code, expect_ms: 300 } },
        (body) => {
            id = taskId(body) ?? "";
            return { tool: "exec", args: { js: `const r = await ml.tasks.wait(${JSON.stringify(id)}); return "WAITED " + r.status + " " + r.text;`, expect_ms: 120_000 } };
        },
        { content: "Read it." },
    ]);
    const { fake, chat, errors } = run;
    try {
        await start(chat, "run the cell and wait for it");
        await approve(chat);
        // The second card: the script that waits.
        await expect.poll(() => fake.calls().length, { timeout: 90_000, message: "the cell detached and the model made its next call" }).toBe(2);
        await approve(chat);
        await turnDone(run, 3);
        await expect(chat.locator(".chat-transcript")).toContainText("Read it.");
        const steps = await openSteps(chat);
        await expect(steps).toHaveCount(2);
        await expect(steps.nth(1), "the step that waited shows what it read").toContainText("CELL-END 42");
        await expect(chat.locator(".task-line"), "a collected result has no line of its own").toHaveCount(0);
        const dialog = await tasksTab(chat);
        await expect(dialog.locator(".task-row")).toHaveCount(1);
        await expect(dialog.locator(".task-row")).toHaveClass(/st-done/);
        await expect(dialog.locator(".task-row .task-waiting"), "its result is not shown as unread").toHaveCount(0);
        const answer = toolAnswer(fake, 2);
        expect(answer, "the script read an ended task").toContain("WAITED done");
        expect(answer, "and what the cell printed").toContain("CELL-END 42");
        expect(toolText(fake.calls()[2])).toContain(`collected task ${id}: done`);
        expect(fake.calls().length, "the finished task started no turn").toBe(3);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
