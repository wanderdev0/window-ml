// js-left.spec.mjs — what a no-tab JavaScript cell leaves running, end to end (docs/spec/JS_SANDBOX.md, "What a cell
// leaves running"): a run started on the chat page with no tab, its approved `exec` in the QuickJS sandbox leaving an
// `ml.sh` call open, which the model awaits or cancels as a task, and whose own approval the person answers after the step
// has answered. Real Chromium with the built extension, the fake model and a real `wmlhost`; skips without one.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";
import { WMLHOST, NO_WMLHOST, chatPage, expectNothingRunning } from "./background-helpers.mjs";

/** The newest tool answer in the model's request `i`. */
const toolAnswer = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");
const STILL = /\n\nStill running: work this cell started is task (t[0-9a-f]{6})\. It runs on after your answer\. `task` can await or cancel it\.$/;

/** A script that starts `argv` with `ml.sh`, leaves it on a `.then` and returns a value. The loop's `var` puts it outside the
 *  read-only dialect, so it runs in the sandbox. */
const leaving = (argv) => ({ tool: "exec", args: { js: ["for (var i = 0; i < 1; i++) {}",
    `ml.sh.run(${JSON.stringify(argv)}).then((r) => console.log(r.stdout.text));`,
    'return "CELL-VALUE-" + (40 + 2);'].join("\n") } });

/** A read inside the workspace, which runs without asking and lasts until the named pipe `gate` is written. */
const GATED = leaving(["cat", "gate"]);

/**
 * The write end of the named pipe `file`. Opening it fails while no program is reading, so `reading` is true only once the
 * left call's program runs; the end is then held, and `release` writes the line that program prints and ends it.
 */
function gate(file) {
    execFileSync("mkfifo", [file]);
    let fd, closed = false;
    const reading = () => {
        if (closed) return false;
        if (fd === undefined) try { fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); } catch (e) { if (e.code !== "ENXIO") throw e; }
        return fd !== undefined;
    };
    const release = (text = "") => {
        if (!reading()) return;
        if (text) fs.writeSync(fd, text);
        fs.closeSync(fd);
        closed = true;
    };
    return { reading, release };
}

/**
 * A run with NO TAB, started from the chat page's start box, on a profile with `wmlhost` registered and a workspace that
 * holds `job.sh` and the named pipe `gate`, with the Tasks page open beside it. Every card is the person's: the row clicks it.
 * @param {any[]} script the fake model's turns
 */
async function noTabRun(script) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const profile = tempProfile(), ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "job.sh"), 'echo > started.txt\necho "LEFT-$((6*7))"\n');
    const pipe = gate(path.join(ws, "gate"));
    const errors = [];
    let ext;
    const has = (name) => fs.existsSync(path.join(ws, name));
    const end = async () => {
        // A read still waiting is let go: an open write end keeps its program alive.
        pipe.release();
        await ext?.close();
        await fake.stop();
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    };
    try {
        ext = await launchExtension({ userDataDir: profile });
        registerNativeHost(profile, ext.extensionId, /** @type {string} */ (WMLHOST));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off",
            autoApproveReadonly: false, shellEnabled: true, shellRoots: [ws], shellSandbox: true });
        fake.setScript(script);
        const chat = await chatPage(ext, errors);
        const where = chat.getByRole("button", { name: /^Where it runs:/ });
        await where.click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await expect(where).toHaveAccessibleName("Where it runs: no tab");
        await chat.locator(".chat-start-box textarea").fill("leave a job running");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat).toHaveURL(/#\/s\/local%3A/);
        const tasksPage = await chatPage(ext, errors, "#/tasks");
        await chat.bringToFront();
        const say = async (text) => {
            await chat.locator(".composer .cinput").fill(text);
            await chat.locator(".composer .cinput").press("Enter");
        };
        const calls = (n, message) => expect.poll(() => fake.calls().length, { timeout: 60_000, message }).toBeGreaterThanOrEqual(n);
        const row = (id) => tasksPage.locator(`.task-row[data-task="${id}"]`);
        /**
         * Say yes on `card` as the person, who presses again when it still stands there: a card takes no press for a moment
         * after it moved (answer-hold.ts). Each press that was not taken is printed with what stood at the button.
         */
        const approve = async (card) => {
            await expect(async () => {
                if (!(await card.count())) return;   // the press before was taken after all
                await card.locator(".appr-btn.yes:not(.held)").click({ timeout: 5_000 });
                try { await expect(card).toHaveCount(0, { timeout: 2_000 }); } catch (e) {
                    console.log("a press was not taken: " + await chat.evaluate(() => JSON.stringify([...document.querySelectorAll(".appr-btn.yes")].map((b) => {
                        const r = b.getBoundingClientRect(), at = document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                        return { step: b.closest("[data-astep-seq]")?.getAttribute("data-astep-seq"), button: b.className, card: b.closest(".astep-approve")?.className, y: r.y, at: at.slice(0, 4).map((x) => x.className) };
                    }))));
                    throw e;
                }
            }).toPass({ timeout: 30_000, intervals: [100] });
        };
        /** Say yes on the card of the cell that asks now. An answered card still draws its buttons while it folds away. */
        const approveCell = async () => {
            const waits = ".astep-approve:not(.task-ask-card):not(.closing)";
            const asking = chat.locator(waits);
            await expect(asking, "the cell asked for approval").toHaveCount(1, { timeout: 30_000 });
            const step = await asking.evaluate((c) => c.closest("[data-astep-seq]").getAttribute("data-astep-seq"));
            await approve(chat.locator(`[data-astep-seq="${step}"] ${waits}`));
        };
        return { fake, errors, chat, tasksPage, say, calls, row, has, pipe, approve, approveCell, end };
    } catch (e) {
        await end();
        throw e;
    }
}

// --- the model awaits or cancels what was left ---

test("a no-tab cell leaves a call open: the step answers with the value and the task, the next cell runs beside it, and an await reads the end and the console line", async () => {
    test.skip(!WMLHOST, NO_WMLHOST);
    test.setTimeout(150_000);
    let id = "";
    const run = await noTabRun([
        GATED,
        (body) => {
            id = STILL.exec(String(body.messages.filter((m) => m.role === "tool").at(-1)?.content ?? ""))?.[1] ?? "";
            return { tool: "exec", args: { js: 'for (var i = 0; i < 1; i++) {}\nreturn "SECOND-" + 7 * 3;' } };
        },
        () => ({ tool: "task", args: { op: "await", id, timeout_ms: 60_000 } }),
        { content: "Read it." },
    ]);
    const { fake, errors, row, calls, pipe, approveCell } = run;
    try {
        await approveCell();
        await calls(2, "the step answered with the left call open");
        await approveCell();
        await calls(3, "the leftover cell and the one after it both answered");
        const first = toolAnswer(fake, 1);
        expect(first, "the script's value").toContain("CELL-VALUE-42");
        expect(first, "then the task that holds the rest").toMatch(STILL);
        expect(first, "nothing of the open call is in it").not.toContain("LEFT-42");
        expect(toolAnswer(fake, 2), "the next cell ran").toContain("SECOND-21");
        await expect.poll(() => pipe.reading(), { timeout: 30_000, message: "the left call's program started" }).toBe(true);
        await expect(row(id), "and the task is still running after that cell").toHaveClass(/st-running/);
        expect(fake.calls().length, "control: the await has not answered while the job waits").toBe(3);

        pipe.release("LEFT-42\n");
        await calls(4, "the await answered");
        const end = toolAnswer(fake, 3);
        expect(end).toMatch(new RegExp(`^task ${id} done`));
        expect(end).toContain("Everything this cell left running has ended. Calls answered after it returned: 1.");
        expect(end, "with what the cell printed since it returned").toMatch(/console:\nLEFT-42/);
        await expect(row(id)).toHaveClass(/st-done/);
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a no-tab cell leaves a call open and the model cancels its task: the answer says what stopped, and the row is cancelled", async () => {
    test.skip(!WMLHOST, NO_WMLHOST);
    test.setTimeout(150_000);
    let id = "";
    const run = await noTabRun([
        GATED,
        { content: "It is running." },
        (body) => {
            id = /work this cell started is task (t[0-9a-f]{6})/.exec(JSON.stringify(body.messages))?.[1] ?? "";
            return { tool: "task", args: { op: "cancel", id } };
        },
        { content: "Cancelled it." },
        // The cancelled task's own result may be delivered at the next step boundary: one more step.
        { content: "Noted." },
    ]);
    const { fake, errors, row, calls, pipe, approveCell, say } = run;
    try {
        await approveCell();
        await calls(2, "the cell answered and the turn ended");
        expect(toolAnswer(fake, 1)).toMatch(STILL);
        const left = STILL.exec(toolAnswer(fake, 1))[1];
        // The cancel is sent only once the job is seen running, so it is not a cancel of nothing.
        await expect.poll(() => pipe.reading(), { timeout: 30_000, message: "the left call's program started" }).toBe(true);
        await expect(row(left)).toHaveClass(/st-running/);

        await say("cancel it");
        await calls(4, "the cancel answered");
        expect(id, "the model cancelled the task the cell named").toBe(left);
        expect(toolAnswer(fake, 3)).toContain(`task ${id}: the cell and everything it left running have stopped. Calls it had already made are not undone.`);
        await expect(row(id)).toHaveClass(/st-cancelled/);
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

// --- the person approves what was left, after the step has answered ---

test("a left ml.sh call that needs approval is asked on the chat page after the step answered, and Approve runs it and ends the await", async () => {
    test.skip(!WMLHOST, NO_WMLHOST);
    test.setTimeout(150_000);
    const run = await noTabRun([
        leaving(["bash", "job.sh"]),
        // The turn waits on the task while the person decides.
        (body) => ({ tool: "task", args: { op: "await", id: STILL.exec(String(body.messages.filter((m) => m.role === "tool").at(-1)?.content ?? ""))?.[1] ?? "", timeout_ms: 60_000 } }),
        { content: "Read it." },
    ]);
    const { fake, errors, chat, tasksPage, row, calls, has, approve, approveCell } = run;
    try {
        await approveCell();

        await calls(2, "the step answered with its ask still open");
        const first = toolAnswer(fake, 1);
        expect(first).toContain("CELL-VALUE-42");
        const id = STILL.exec(first)?.[1];
        expect(id, `the answer names the task: ${first}`).toBeTruthy();
        const card = chat.locator(".task-ask-deck .task-ask-card");
        await expect(card, "the left call's ask is on the chat page").toHaveCount(1, { timeout: 30_000 });
        await expect(card).toContainText("job.sh");
        await expect(row(id)).toHaveClass(/st-running/);
        expect(has("started.txt"), "nothing of it ran before the answer").toBe(false);

        await approve(card);
        await expect.poll(() => has("started.txt"), { timeout: 30_000, message: "the approved program ran" }).toBe(true);
        await expect(row(id), "and the task ends done").toHaveClass(/st-done/, { timeout: 30_000 });
        await expect(chat.locator(".task-ask-deck")).toHaveCount(0);
        await expectNothingRunning(tasksPage);

        await calls(3, "the await answered");
        const end = toolAnswer(fake, 2);
        expect(end, "the task's end reaches the model").toMatch(new RegExp(`^task ${id} done`));
        expect(end).toMatch(/console:\nLEFT-42/);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
