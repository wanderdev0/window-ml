// python-left.spec.mjs — what an approved Python cell leaves running, end to end (docs/dev/async-calls.md, "What an approved
// Python cell leaves running"): the step answers with a task, the run's next cell runs beside it on the same variables,
// and the task is awaited or cancelled. Real Chromium with the built extension, the real sandbox and the fake model.
import { test, expect } from "./fake-log-fixture.mjs";
import { HAS_PYODIDE, NO_PYODIDE, expectNothingRunning, tabRun } from "./background-helpers.mjs";

/** The newest tool answer in the model's request `i`. */
const toolAnswer = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");
const STILL = /\n\nStill running: work this cell started is task (t[0-9a-f]{6})\. It runs on after your answer\. `task` can await or cancel it\./;
const cell = (...lines) => ({ tool: "python_exec", args: { code: lines.join("\n") } });

/** A run of a first cell that leaves work running, then `turns(id)`: each a function of the left task's id. */
async function leftRun(first, turns) {
    let id = "";
    const run = await tabRun([first, ...turns.map((t) => (body) => {
        id ||= STILL.exec(String(body.messages.filter((m) => m.role === "tool").at(-1)?.content ?? ""))?.[1] ?? "";
        return t(id);
    }), { content: "Done." }, { content: "Noted." }]);
    const calls = (n, message) => expect.poll(() => run.fake.calls().length, { timeout: 60_000, message }).toBeGreaterThanOrEqual(n);
    return { ...run, calls, left: () => id, row: () => run.tasksPage.locator(`.task-row[data-task="${id}"]`) };
}

// --- the next cell beside it, an await, a cancel ---

test("a cell's asyncio task runs on: the next cell sees it work and lets it finish, and an await reads its end and what it printed", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const run = await leftRun(cell("import asyncio", "ticks, go = 0, False", "async def poll():", "    global ticks", "    while not go:", "        ticks += 1",
        "        await asyncio.sleep(0.02)", '    print("LEFT-" + str(6 * 7))', "job = asyncio.create_task(poll())", '"CELL-" + str(6 * 7)'), [
        () => cell("import asyncio", "before = ticks", "await asyncio.sleep(0.5)", "go = True", "f'GREW-{ticks > before}'"),
        (id) => ({ tool: "task", args: { op: "await", id, timeout_ms: 60_000 } }),
    ]);
    const { fake, errors, calls, row } = run;
    try {
        await calls(4, "both cells and the await answered");
        const first = toolAnswer(fake, 1);
        expect(first).toContain("CELL-42");
        expect(first).toMatch(STILL);
        expect(first, "nothing it prints later").not.toContain("LEFT-42");
        expect(toolAnswer(fake, 2)).toContain("GREW-True");
        const end = toolAnswer(fake, 3);
        expect(end).toMatch(new RegExp(`^task ${run.left()} done`));
        expect(end).toContain("Nothing this cell left is running any more.\n\nstdout:\nLEFT-42");
        await expect(row()).toHaveClass(/st-done/);
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a cancel ends a task that catches every cancel, and the run keeps its variables", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const run = await leftRun(cell("import asyncio", "kept, ticks = 42, 0", "async def stubborn():", "    global ticks", "    while True:", "        try:", "            ticks += 1",
        "            await asyncio.sleep(0.02)", "        except BaseException:", "            pass", "job = asyncio.create_task(stubborn())", '"started"'), [
        (id) => ({ tool: "task", args: { op: "cancel", id } }),
        () => cell("import asyncio", "at = ticks", "await asyncio.sleep(0.5)", "f'KEPT-{kept} STILL-{ticks == at}'"),
    ]);
    const { fake, errors, calls, row } = run;
    try {
        await calls(4, "the cancel and the cell after it answered");
        expect(toolAnswer(fake, 1)).toMatch(STILL);
        expect(toolAnswer(fake, 2)).toContain(`task ${run.left()}: the cell and its unfinished asyncio tasks have stopped. Calls it had already made are not undone.`);
        expect(toolAnswer(fake, 3)).toContain("KEPT-42 STILL-True");
        await expect(row()).toHaveClass(/st-cancelled/);
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a cancel of work that never gives the thread back and catches the interrupt restarts the run's Python, and says so", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    const run = await leftRun(cell("import asyncio", "kept = 42", "async def busy():", "    try: await asyncio.sleep(0.05)", "    except BaseException: pass   # a cancel may come this early", "    while True:", "        try:", "            while True: pass",
        "        except BaseException:", "            pass", "job = asyncio.create_task(busy())", '"started"'), [
        (id) => ({ tool: "task", args: { op: "cancel", id } }),
        () => cell("'KEPT' if 'kept' in globals() else 'GONE'"),
    ]);
    const { fake, errors, calls, row } = run;
    try {
        await calls(4, "the cancel and the cell after it answered");
        expect(toolAnswer(fake, 1)).toMatch(STILL);
        expect(toolAnswer(fake, 2)).toContain("stopped by restarting this run's Python: its variables are gone, and so is anything else it had running.");
        expect(toolAnswer(fake, 3)).toContain("GONE");
        await expect(row()).toHaveClass(/st-cancelled/);
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});

test("a cell sent while that work never gives the thread back becomes a task that says what holds Python, and cancelling it is answered at once", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(150_000);
    let held = "";
    const run = await leftRun(cell("import asyncio", "kept = 42", "async def busy():", "    await asyncio.sleep(0.05)", "    while True: pass", "job = asyncio.create_task(busy())", '"started"'), [
        () => ({ tool: "python_exec", args: { code: "kept = 0", expect_ms: 1500 } }),
        () => { held = /as task (t[0-9a-f]{6})/.exec(toolAnswer(run.fake, 2))?.[1] ?? ""; return { tool: "task", args: { op: "cancel", id: held } }; },
        (id) => ({ tool: "task", args: { op: "cancel", id } }),
        () => cell("f'KEPT-{kept}'"),
    ]);
    const { fake, errors, calls } = run;
    try {
        await calls(6, "both cancels and the cell after them answered");
        expect(toolAnswer(fake, 2)).toContain(`It has not started: the work of task ${run.left()} holds Python.`);
        expect(toolAnswer(fake, 3)).toContain(`task ${held}: it had not started; nothing of it ran.`);
        expect(toolAnswer(fake, 4)).toContain(`task ${run.left()}: the cell and its unfinished asyncio tasks have stopped.`);
        expect(toolAnswer(fake, 5), "the cancelled cell never ran, and the variables are kept").toContain("KEPT-42");
        await expectNothingRunning(run.tasksPage);
        expect(errors).toEqual([]);
    } finally { await run.end(); }
});
