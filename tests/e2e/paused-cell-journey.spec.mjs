// paused-cell-journey.spec.mjs — whole journeys of a python_exec cell that waits for approval, in the BUILT extension with
// real Pyodide, the real service worker and a real `ml.sh` host: the marks in the cell's code (box, arrow, numbers, the
// variables' values), answering from the chat page, the deck and the sidebar, and what the model receives afterwards.
//
// The asking call is `ml.sh.run`: it is awaitable, so two can wait at once under `asyncio.gather`, which the synchronous
// `ml.fetch` cannot. Every row needs a built `wmlhost` and the bundled Pyodide, and skips without one.
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";
import { pressOpen } from "./open-answer.mjs";

const HAS_PYODIDE = fs.existsSync(path.join(import.meta.dirname, "../../dist/pyodide/pyodide.mjs"));
const BIN = wmlhostBinary();
const TASK = "look up both addresses";
/** The two addresses the cell BUILDS: neither is written whole in its code, so finding one in a model request means drawn text or a result leaked into it. */
const NORTH = "https://north.example/fares", SOUTH = "https://south.example/fares";

const SETUP = [
    "import asyncio",
    'north, south = "north", "south"',
    'first = "https://" + north + ".example/fares"',
    'second = "https://" + south + ".example/fares"',
];
/** Two calls waiting at once; a refused one comes back as its exception, so the cell goes on. It prints types only. */
const TWO_CALLS = [...SETUP,
    'a = ml.sh.run(["echo", first])',
    'b = ml.sh.run(["echo", second])',
    "r = await asyncio.gather(a, b, return_exceptions=True)",
    'print("CELL-ENDED", ["refused" if isinstance(x, BaseException) else "ran" for x in r])',
].join("\n");
const ONE_CALL = [...SETUP,
    'r = await ml.sh.run(["echo", first])',
    'print("CELL-ENDED", "fares" in str(r))',
].join("\n");

test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide)");
test.skip(!BIN, "needs wmlhost: `npm run fetch-host`, a window-ml-host checkout beside this one, or E2E_WMLHOST");

/**
 * A fresh extension with the shell on, a page to run on, and the chat page open. `stop` closes everything.
 * @param {any[]} script the fake model's replies
 */
async function setUp(script) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const profile = tempProfile(), ws = tempWorkspace();
    const ext = await launchExtension({ userDataDir: profile });
    const stop = async () => {
        await ext.close();
        await fake.stop();
        await site.stop();
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    };
    try {
        registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay",
            shellEnabled: true, shellRoots: [ws], shellSandbox: true });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        const chat = await ext.context.newPage();
        const errors = [];
        chat.on("pageerror", (e) => errors.push(e.message));
        await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
        await chat.locator(".chat").waitFor();
        return { fake, page, chat, errors, stop };
    } catch (e) { await stop(); throw e; }
}

/** The person types the task in the start box and sends it. */
async function send(/** @type {any} */ chat) {
    await chat.locator(".chat-start-box textarea").fill(TASK);
    await chat.locator(".chat-start-box textarea").press("Enter");
}

/** The person allows the cell itself: its top-level `await` is outside the read-only dialect, so it asks before it runs. */
async function approveCell(/** @type {any} */ view) {
    const yes = view.locator(".astep-approve:not(.ask) .appr-btn.yes");
    await expect(yes).toBeVisible({ timeout: 60_000 });
    await pressOpen(yes);
}

/** Everything in the last request the model got, as one string. */
const lastRequest = (/** @type {any} */ fake) => JSON.stringify(fake.calls().at(-1)?.messages ?? []);
/** What the tools answered the model in that request: not the cell's own code, which the assistant turn carries. */
const toolResults = (/** @type {any} */ fake) => (fake.calls().at(-1)?.messages ?? []).filter((/** @type {any} */ m) => m.role === "tool").map((/** @type {any} */ m) => String(m.content)).join("\n");

/** The python_exec step's code block. */
const cellCode = (/** @type {any} */ view) => view.locator(".astep.tool .r-py-in");
/** The cards still waiting for an answer under the step. */
const waitingCards = (/** @type {any} */ view) => view.locator(".astep-approve.ask:has(.appr-btn.yes)");

/** Open the run's fold and the python step, as a person does, when they are shut. */
async function showStep(/** @type {any} */ view) {
    const step = view.locator(".astep.tool").first();
    const fold = view.locator(".astreak-head").first();
    await expect(step.or(fold).first()).toBeVisible({ timeout: 60_000 });
    if (!await step.isVisible()) await fold.click();
    if (!await step.evaluate((/** @type {HTMLElement} */ el) => el.classList.contains("open"))) await step.locator(".astep-head").first().click();
}

/** The cell's lines that make the two calls and the one that awaits them, after {@link SETUP}'s four. */
const LINE = { north: SETUP.length + 1, south: SETUP.length + 2, await: SETUP.length + 3 };
const cellLine = (/** @type {any} */ view, /** @type {number} */ n) => cellCode(view).locator(`.cline[data-line="${n}"]`);
/** The waiting card of the call that names this address. */
const cardFor = (/** @type {any} */ view, /** @type {string} */ address) => waitingCards(view).filter({ hasText: address });

/** The one arrow, on the line the cell is stopped on: the `gather` both calls wait under, not the line of either call. */
async function expectArrowAtAwait(/** @type {any} */ view) {
    const code = cellCode(view);
    await expect(code.locator(".cline-pause-arrow")).toHaveCount(1);
    await expect(cellLine(view, LINE.await).locator(".cline-pause-arrow")).toHaveCount(1);
    await expect(code.locator(".cline-paused")).toHaveCount(1);
}

/** Two boxes, each numbered as the card of ITS call is, and beside each the value its call was made with.
 *  The numbers follow the cards' order (the order the asks arrived), which `gather` does not fix to the lines' order. */
async function expectTwoMarks(/** @type {any} */ view) {
    await expect(waitingCards(view)).toHaveCount(2, { timeout: 90_000 });
    await showStep(view);
    const code = cellCode(view);
    await expect(code.locator(".site-box-first")).toHaveCount(2);
    await expectArrowAtAwait(view);
    await expect(code.locator(".pause-badge")).toHaveCount(2);
    await expect(waitingCards(view).locator(".pause-badge")).toHaveText(["1", "2"]);
    for (const [line, address] of /** @type {[number, string][]} */ ([[LINE.north, NORTH], [LINE.south, SOUTH]])) {
        await expect(cellLine(view, line).locator(".pause-values")).toContainText(address);
        await expect(cardFor(view, address)).toHaveCount(1);
        await expect(cellLine(view, line).locator(".pause-badge")).toHaveText(await cardFor(view, address).locator(".pause-badge").innerText());
    }
}

/** No box, arrow, number or value is left in the code. */
async function expectNoMarks(/** @type {any} */ view) {
    for (const sel of [".cline-paused", ".cline-pause-arrow", ".site-box", ".pause-badge", ".pause-values"])
        await expect(cellCode(view).locator(sel), sel).toHaveCount(0);
}

/** After the first of two answers: one box, the second's, with no number on it or on its card. */
async function expectSecondOnly(/** @type {any} */ view) {
    await expect(waitingCards(view)).toHaveCount(1, { timeout: 30_000 });
    const code = cellCode(view);
    await expect(code.locator(".site-box-first")).toHaveCount(1);
    await expectArrowAtAwait(view);
    await expect(code.locator(".pause-values")).toContainText(SOUTH);
    await expect(code.locator(".pause-values")).not.toContainText(NORTH);
    await expect(code.locator(".pause-badge")).toHaveCount(0);
    await expect(waitingCards(view).locator(".pause-badge")).toHaveCount(0);
}

// --- the chat page: two calls of one cell waiting at once ---

test("chat page: two waiting calls of one cell are marked and numbered, and approving each clears its own", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const run = await setUp([{ tool: "python_exec", args: { code: TWO_CALLS } }, { content: "Both fares are in." }]);
    try {
        await send(run.chat);
        await approveCell(run.chat);
        await expectTwoMarks(run.chat);
        await run.chat.screenshot({ path: testInfo.outputPath("chat-two-calls-waiting.png"), fullPage: true });
        await pressOpen(cardFor(run.chat, NORTH).locator(".appr-btn.yes"));
        await expectSecondOnly(run.chat);
        await pressOpen(waitingCards(run.chat).locator(".appr-btn.yes"));
        await expect.poll(() => run.fake.calls().length, { timeout: 60_000, message: "the run went back to the model" }).toBe(2);
        await expect(run.chat.locator(".chat-transcript")).toContainText("Both fares are in.");
        await showStep(run.chat);
        await expect(run.chat.locator(".astep.tool .r-py-out")).toContainText("CELL-ENDED ['ran', 'ran']");
        await expectNoMarks(run.chat);
        expect(toolResults(run.fake)).toContain("CELL-ENDED ['ran', 'ran']");
        expect(lastRequest(run.fake), "nothing drawn beside the code went to the model").not.toContain(NORTH);
        expect(lastRequest(run.fake)).not.toContain(SOUTH);
        expect(run.errors).toEqual([]);
    } finally { await run.stop(); }
});

test("chat page: a denied call that the cell catches lets the cell go on to the final answer", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const run = await setUp([{ tool: "python_exec", args: { code: TWO_CALLS } }, { content: "One fare is in; the other was refused." }]);
    try {
        await send(run.chat);
        await approveCell(run.chat);
        await expectTwoMarks(run.chat);
        await pressOpen(cardFor(run.chat, NORTH).locator(".appr-btn.no:not(.appr-deny-more)"));
        await expectSecondOnly(run.chat);
        await pressOpen(waitingCards(run.chat).locator(".appr-btn.yes"));
        await expect.poll(() => run.fake.calls().length, { timeout: 60_000, message: "the run went back to the model" }).toBe(2);
        await expect(run.chat.locator(".chat-transcript")).toContainText("One fare is in; the other was refused.");
        await showStep(run.chat);
        await expect(run.chat.locator(".astep.tool .r-py-out")).toContainText("CELL-ENDED ['refused', 'ran']");
        await expectNoMarks(run.chat);
        expect(toolResults(run.fake)).toContain("CELL-ENDED ['refused', 'ran']");
        await run.chat.screenshot({ path: testInfo.outputPath("chat-one-denied-cell-went-on.png"), fullPage: true });
        expect(run.errors).toEqual([]);
    } finally { await run.stop(); }
});

// --- a detached cell's question, after its turn ended ---

test("a detached cell's question is answered from the sidebar, and its result reaches the model", async ({}, testInfo) => {
    test.setTimeout(240_000);
    // The lease outlasts Pyodide's start, so the call is raised first and moves to the task's asks at the detach: raised
    // after the turn, `ml.sh` is absent. The extra replies cover the turn the finished task may start itself.
    const run = await setUp([{ tool: "python_exec", args: { code: ONE_CALL, expect_ms: 15_000 } }, { content: "The cell is running." }, { content: "Noted." }, { content: "Noted again." }]);
    try {
        await send(run.chat);
        await approveCell(run.chat);
        await expect(run.chat.locator(".chat-transcript")).toContainText("The cell is running.", { timeout: 90_000 });
        await showStep(run.chat);
        const line = run.chat.locator(".astep.tool .task-ask-line");
        await expect(line).toHaveText("Still waiting for approval. Answer it in the browser that runs this session.");
        await run.chat.screenshot({ path: testInfo.outputPath("chat-detached-waiting.png"), fullPage: true });
        await run.page.bringToFront();
        const sidebar = await openRunInSidebar(run.page, { task: TASK });
        const card = sidebar.locator(".task-ask-deck .task-ask-card[data-ask-id]");
        await expect(card).toHaveCount(1);
        await expect(card).toContainText("Detached from step 1");
        await showStep(sidebar);
        const code = cellCode(sidebar);
        await expect(code.locator(".site-box-first")).toHaveCount(1);
        await expect(code.locator(".cline-pause-arrow")).toHaveCount(1);
        await expect(code.locator(".pause-values")).toContainText(NORTH);
        await run.page.screenshot({ path: testInfo.outputPath("sidebar-detached-waiting.png") });
        await pressOpen(card.locator(".appr-btn.yes"));
        await expect(sidebar.locator(".task-ask-card .appr-btn")).toHaveCount(0, { timeout: 30_000 });
        await expectNoMarks(sidebar);
        await run.chat.bringToFront();
        await expect(line).not.toContainText("Still waiting");
        await run.chat.locator(".composer .cinput").fill("what came back?");
        await run.chat.locator(".composer .cinput").press("Enter");
        await expect.poll(() => lastRequest(run.fake), { timeout: 90_000, message: "the task's result reached the model" }).toContain("CELL-ENDED True");
        expect(lastRequest(run.fake), "nothing drawn beside the code went to the model").not.toContain(NORTH);
        expect(lastRequest(run.fake)).not.toContain(SOUTH);
        expect(run.errors).toEqual([]);
    } finally { await run.stop(); }
});

// --- the sidebar ---

test("sidebar: a waiting cell shows the same marks, and answering there ends the wait", async ({}, testInfo) => {
    test.setTimeout(240_000);
    const run = await setUp([{ tool: "python_exec", args: { code: TWO_CALLS } }, { content: "Both fares are in." }]);
    try {
        await send(run.chat);
        await run.page.bringToFront();
        const sidebar = await openRunInSidebar(run.page, { task: TASK });
        await approveCell(sidebar);
        await expectTwoMarks(sidebar);
        await run.page.screenshot({ path: testInfo.outputPath("sidebar-two-calls-waiting.png") });
        await pressOpen(cardFor(sidebar, NORTH).locator(".appr-btn.yes"));
        await expectSecondOnly(sidebar);
        await pressOpen(waitingCards(sidebar).locator(".appr-btn.yes"));
        await expect.poll(() => run.fake.calls().length, { timeout: 60_000, message: "the run went back to the model" }).toBe(2);
        await expect(sidebar.locator(".msg.asst:not(.streaming)").last()).toContainText("Both fares are in.");
        await showStep(sidebar);
        await expectNoMarks(sidebar);
        expect(toolResults(run.fake)).toContain("CELL-ENDED ['ran', 'ran']");
    } finally { await run.stop(); }
});
