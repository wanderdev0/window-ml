// THE BACKGROUND-TASK LIST ON THE CHAT PAGE: the `#/tasks` page and a session summary's tasks tab, against the web build's
// fixture feed (src/chat/task-fixture.ts, `window.__chatTasks`: its rows, its recorded Stops, the ids it will not confirm).
// docs/spec/CHAT_PAGE.md, "Background tasks"; docs/spec/SESSION_SUMMARY.md, "Tasks tab".
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const DESKTOP = { width: 1280, height: 800 };
const WAITING = "laptop:3f9a0c21", CHAT = "laptop:7b21d4e8", WATCHED = "lab-box:1d2e3f40";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

async function open(hash = "", viewport = DESKTOP) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url + hash);
    await page.locator(".chat").waitFor();
    return { page, errors };
}
const calls = (page) => page.evaluate(() => globalThis.__chatTasks.calls.map((c) => c.id));
const rowOf = (page, id) => page.locator(`.task-row[data-task="${id}"]`);

// --- the page: groups, filters, the address ---

test("tasks page: a header per session, linked while the session is listed, text when it is gone", async () => {
    const { page, errors } = await open("#/tasks");
    await expect(page.locator(".task-row")).toHaveCount(8);
    const heads = page.locator(".task-group-head");
    await expect(heads).toHaveCount(3);
    await expect(heads.nth(0).locator("button.chat-link")).toHaveCount(1);
    await expect(heads.nth(2).locator("button, a")).toHaveCount(0);
    await expect(heads.nth(2)).toHaveText("Local preview server");
    await expect(rowOf(page, "t4").locator(".task-status")).toHaveText("failed after 1m 1s, exit 2");
    await expect(rowOf(page, "t7").locator(".task-status")).toHaveText("not confirmed stopped");
    await expect(rowOf(page, "t5").locator(".task-survives")).toHaveCount(1);
    await expect(rowOf(page, "t3").locator(".task-waiting")).toHaveText("result not read yet");
    expect(errors).toEqual([]);
    await page.close();
});

test("tasks page: filters narrow the rows and never rewrite the address; #/tasks/<status> presets one", async () => {
    const { page, errors } = await open("#/tasks");
    await page.getByRole("button", { name: "Running 4", exact: true }).click();
    await expect(page.locator(".task-row")).toHaveCount(4);
    await page.locator(".task-find").fill("rsync");
    await expect(page.locator(".task-row")).toHaveCount(1);
    expect(new URL(page.url()).hash).toBe("#/tasks");
    await page.locator(".task-find").fill("nothing like it");
    await expect(page.locator(".chat-set-lede")).toHaveText("No tasks match.");
    await page.close();
    const p2 = await open("#/tasks/failed");
    await expect(p2.page.locator(".task-row")).toHaveCount(1);
    await expect(p2.page.getByRole("button", { name: "Failed 1", exact: true })).toHaveAttribute("aria-pressed", "true");
    await p2.page.getByRole("button", { name: "Done 1", exact: true }).click();
    await expect(p2.page.locator(".task-row")).toHaveCount(2);
    expect(new URL(p2.page.url()).hash).toBe("#/tasks/failed");
    expect([...errors, ...p2.errors]).toEqual([]);
    await p2.page.close();
});

test("tasks page: the search finds a session by its heading, and the stop button and its confirm count only those rows", async () => {
    const { page, errors } = await open("#/tasks");
    const heads = page.locator(".task-group-head");
    await page.locator(".task-find").fill("ams → lis");
    await expect(heads).toHaveCount(1);
    await expect(heads).toHaveText("Cheapest AMS → LIS fare");
    await expect(page.locator(".task-row")).toHaveCount(4);
    await page.getByRole("button", { name: "Stop 2 shown", exact: true }).click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Stop 2 running tasks?");
    await page.locator(".chat-dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    await page.locator(".task-find").fill("preview server");
    await expect(heads).toHaveText("Local preview server");
    await expect(page.locator(".task-row")).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the filter chips' dots, the search box's X, and the demo's output ---

test("tasks page: each filter chip draws its rows' dot, still and unnamed; All draws none", async () => {
    const { page, errors } = await open("#/tasks");
    // One queued row, so the Waiting chip is drawn too.
    await page.evaluate((w) => {
        const t = globalThis.__chatTasks, h = t.rows.find((r) => r.id === "t2");
        t.rows = [...t.rows, { ...h, id: "t9", queuedBehind: "t2", owner: { ...h.owner, session: w } }];
    }, WAITING);
    await expect(rowOf(page, "t9")).toHaveCount(1, { timeout: 6000 });
    const chips = [["Running 4", "t1"], ["Waiting 1", "t9"], ["Done 1", "t3"], ["Failed 1", "t4"], ["Cancelled 1", "t6"], ["Not confirmed stopped 1", "t7"]];
    for (const [name, id] of chips) {
        const dot = page.getByRole("button", { name, exact: true }).locator(".dot");
        await expect(dot).toHaveAttribute("class", await rowOf(page, id).locator(".tt > .dot").getAttribute("class"));
        await expect(dot).toHaveCSS("animation-name", "none");
        await expect(dot).toHaveAttribute("aria-hidden", "true");
    }
    await expect(page.locator(".task-filter .dot")).toHaveCount(chips.length);
    await expect(page.locator(".task-filter .tt, .task-filter [role=tooltip]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "All", exact: true }).locator(".dot")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("tasks page: the X at the end of the search box empties it, and every row is back", async () => {
    const { page, errors } = await open("#/tasks");
    const find = page.locator(".task-find");
    await find.fill("rsync");
    await expect(page.locator(".task-row")).toHaveCount(1);
    const box = await find.boundingBox();
    // The 14px X ends 10px short of the box's right edge: 12px of padding, less its -2px margin.
    await page.mouse.click(box.x + box.width - 17, box.y + box.height / 2);
    await expect(find).toHaveValue("");
    await expect(page.locator(".task-row")).toHaveCount(8);
    expect(errors).toEqual([]);
    await page.close();
});

test("task detail: the demo's running Python row shows its lines, not the shell's sentence", async () => {
    const { page, errors } = await open("#/tasks");
    await rowOf(page, "t2").locator(".task-disc").click();
    await expect(page.locator(".task-out")).toContainText("fold 2/5: rmse 40.9");
    await expect(page.locator(".task-out")).not.toContainText("This host reports");
    expect(errors).toEqual([]);
    await page.close();
});

test("stop: both confirms draw their Stop in red, and Cancel keeps the focus", async () => {
    const { page, errors } = await open("#/tasks");
    for (const ask of [rowOf(page, "t2").locator(".task-stop"), page.getByRole("button", { name: "Stop all", exact: true })]) {
        await ask.click();
        const dlg = page.locator(".chat-dialog");
        const red = await dlg.evaluate((d) => { const s = d.appendChild(document.createElement("span")); s.style.color = "var(--err)"; const c = getComputedStyle(s).color; s.remove(); return c; });
        await expect(dlg.getByRole("button", { name: "Stop", exact: true })).toHaveCSS("background-color", red);
        await expect(dlg.getByRole("button", { name: "Cancel" })).toBeFocused();
        await dlg.getByRole("button", { name: "Cancel" }).click();
    }
    expect(await calls(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- Stop ---

test("stop: asks only when it may reset Python, and the confirm names that cost; other stops go at once", async () => {
    const { page, errors } = await open("#/tasks");
    await rowOf(page, "t1").locator(".task-stop").click();
    await expect(page.locator(".chat-dialog")).toHaveCount(0);
    await expect.poll(() => calls(page)).toEqual(["t1"]);
    await expect(rowOf(page, "t1").locator(".task-status")).toHaveText(/^cancelled after 3m( \d+s)?$/);
    await rowOf(page, "t2").locator(".task-stop").click();
    await expect(page.locator(".chat-dialog")).toContainText("the run's Python names are lost");
    await expect(page.locator(".chat-dialog")).toHaveCount(1);
    await page.locator(".chat-dialog").getByRole("button", { name: "Cancel" }).click();
    expect(await calls(page)).toEqual(["t1"]);
    await rowOf(page, "t2").locator(".task-stop").click();
    await page.locator(".chat-dialog").getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(() => calls(page)).toEqual(["t1", "t2"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("stop: a stop the runtime does not confirm shows the row as not confirmed stopped", async () => {
    const { page, errors } = await open("#/tasks");
    await page.evaluate(() => globalThis.__chatTasks.unconfirmed.add("t5"));
    await rowOf(page, "t5").locator(".task-stop").click();
    await expect(rowOf(page, "t5").locator(".task-status")).toHaveText("not confirmed stopped");
    await expect(rowOf(page, "t5").locator(".task-stop")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("stop all: asks once with the count and the Python line, and stops exactly the running rows shown", async () => {
    const { page, errors } = await open("#/tasks");
    await page.getByRole("button", { name: "Stop all", exact: true }).click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Stop 4 running tasks?");
    await expect(page.locator(".chat-dialog")).toContainText("1 of them may reset Python");
    await expect(page.locator(".chat-dialog")).toHaveCount(1);
    await page.locator(".chat-dialog").getByRole("button", { name: "Cancel" }).click();
    await page.locator(".task-find").fill("rsync");
    await page.getByRole("button", { name: "Stop 1 shown", exact: true }).click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Stop 1 running task?");
    await expect(page.locator(".chat-dialog")).not.toContainText("Python");
    await page.locator(".chat-dialog").getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(() => calls(page)).toEqual(["t5"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("stop: hovering it shows its own tip, not the row's, on the page and on the tab", async () => {
    for (const hash of ["#/tasks", `#/s/${encodeURIComponent(WAITING)}/summary/tasks`]) {
        const { page, errors } = await open(hash);
        const tip = page.locator(".cursor-tip");
        await rowOf(page, "t1").locator(".task-sum").hover();
        await expect(tip.locator(".task-tip-sum")).toHaveCount(1);
        await rowOf(page, "t1").locator(".task-stop").hover();
        await expect(tip).toBeVisible();
        await expect(tip).toHaveText(/^Stop\. /);
        await expect(tip.locator(".task-tip-sum")).toHaveCount(0);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("stop all: a row that ended after the confirm opened is skipped, and not reported as unconfirmed", async () => {
    const { page, errors } = await open("#/tasks");
    await page.getByRole("button", { name: "Stop all", exact: true }).click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Stop 4 running tasks?");
    await page.evaluate(() => {
        const t = globalThis.__chatTasks;
        const r = t.rows.find((x) => x.id === "t8"); r.status = "done"; r.end = { ms: Date.now(), code: 0 };
        t.rows.unshift({ ...t.rows.find((x) => x.id === "t1"), id: "t-new", startedMs: Date.now() });   // started after the count was shown
    });
    await expect(rowOf(page, "t8").locator(".task-status")).toHaveText(/^done in 3h( \d+m)?$/, { timeout: 5000 });   // the next poll
    await expect(rowOf(page, "t-new")).toHaveCount(1);
    await page.locator(".chat-dialog").getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(() => calls(page)).toEqual(["t1", "t2", "t5"]);
    expect(await calls(page), "a task that started after the count was shown is not stopped").not.toContain("t-new");
    await expect(page.locator(".task-report")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- what a row draws as text, and what a link may do ---

test("red-team: a summary, a gone session's title, the filter's input and an exit code are drawn as text, never markup or a link", async () => {
    const { page, errors } = await open("#/tasks");
    await page.evaluate(() => {
        const t = globalThis.__chatTasks;
        const base = t.rows[0];
        t.rows = [
            { ...base, id: "h1", summary: "<img src=x onerror=\"window.__pwned=1\"><b>bold</b>" },
            { ...base, id: "h2", summary: "[open](window-ml:tasks) and window-ml:s/laptop:3f9a0c21/summary/tasks and https://evil.example" },
            { ...base, id: "h3", summary: "‮exe.txt bidi override" },
            { ...base, id: "h6", summary: "[open](https://evil.example) **b** $x$ `code`" },
            { ...base, id: "h4", status: "failed", end: { ms: Date.now(), code: "<i>2</i>" } },
            { ...base, id: "h5", owner: { session: "laptop:0ddba115", run: "r9", step: null, gone: true, title: "<a href=\"https://evil.example\">click</a>" } },
        ];
    });
    await expect(page.locator(".task-row")).toHaveCount(6);
    const list = page.locator(".chat-tasks");
    // THE TIPS, hovered: a summary's tip is the same text, never Markdown (a string tip would go through mdInline).
    for (const id of ["h1", "h2", "h3", "h6"]) {
        await rowOf(page, id).locator(".task-sum").hover();
        const tip = page.locator(".cursor-tip");
        await expect(tip).toBeVisible();
        await expect(tip.locator("a, strong, em, code, img, b, .katex, .md-addr")).toHaveCount(0);
        expect(await tip.locator(".task-tip-sum").textContent()).toBe(await rowOf(page, id).locator(".task-sum").textContent());
        await page.mouse.move(0, 0);
    }
    await expect(list.locator(".task-sum img, .task-sum b, .task-sum a, .task-sum .md-addr, .task-group-head a, .task-status i")).toHaveCount(0);
    await expect(rowOf(page, "h1").locator(".task-sum")).toHaveText("<img src=x onerror=\"window.__pwned=1\"><b>bold</b>");
    await expect(rowOf(page, "h4").locator(".task-status")).toHaveText(/^failed after \d+m( \d+s)?$/, { useInnerText: true });
    await expect(page.locator(".task-gone")).toHaveText("<a href=\"https://evil.example\">click</a>");
    await page.locator(".task-find").fill("<img src=y onerror=\"window.__pwned=2\">");
    await expect(page.locator(".chat-set-lede")).toHaveText("No tasks match.");
    expect(await page.evaluate(() => globalThis.__pwned)).toBeUndefined();
    expect(await calls(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

test("links never cancel: a session header opens the session, and nothing is stopped", async () => {
    const { page, errors } = await open("#/tasks");
    await page.locator(".task-group-head button").first().click();
    await expect(page.locator(".chat-transcript")).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${encodeURIComponent(WAITING)}`);
    expect(await calls(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the summary's tasks tab, by address ---

test("tasks tab: its address opens the session's summary on it; switching tabs and closing write the address back", async () => {
    const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`);
    const dlg = page.locator(".chat-dialog");
    await expect(dlg.getByRole("tab", { name: "Tasks" })).toHaveAttribute("aria-selected", "true");
    const depth = await page.evaluate(() => history.length);
    await expect(dlg.locator(".task-row")).toHaveCount(4);
    await expect(dlg.getByRole("button", { name: "Stop all", exact: true })).toHaveCount(0);
    await dlg.getByRole("tab", { name: "Summary" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${encodeURIComponent(WAITING)}/summary`);
    await dlg.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${encodeURIComponent(WAITING)}`);
    expect(await page.evaluate(() => history.length), "a tab switch and a close replace the entry; Back does not reopen it").toBe(depth);
    await page.close();
    const p2 = await open(`#/s/${encodeURIComponent(CHAT)}/summary/tasks`);
    await expect(p2.page.locator(".chat-dialog .task-row")).toHaveCount(3);
    expect([...errors, ...p2.errors]).toEqual([]);
    await p2.page.close();
});

// --- the nav's button and other runtimes ---

test("tasks button: drawn only while a session of the feed's runtime reports background work, counting only its running", async () => {
    const { page, errors } = await open("");
    await expect(page.locator(".chat-tasks-btn")).toHaveCount(0);
    await page.evaluate((x) => globalThis.__chatFake.updateSummary(x, { background: { running: 5, waiting: 0 } }), WATCHED);
    await page.waitForTimeout(300);
    await expect(page.locator(".chat-tasks-btn"), "another runtime's work draws no button").toHaveCount(0);
    await page.evaluate(([w, x]) => {
        globalThis.__chatFake.updateSummary(w, { background: { running: 2, waiting: 1 } });
        globalThis.__chatFake.updateSummary(x, { background: { running: 5, waiting: 0 } });
    }, [WAITING, WATCHED]);
    const btn = page.locator(".chat-tasks-btn").first();
    await expect(btn).toHaveAttribute("aria-label", "Background tasks, 2 running");
    await btn.click();
    await expect(page.locator(".chat-tasks")).toBeVisible();
    await expect(page.locator(".task-others")).toHaveText("Tasks on other runtimes are not listed here.");
    expect(new URL(page.url()).hash).toBe("#/tasks");
    expect(errors).toEqual([]);
    await page.close();
});

// --- the feed: asked only while the list is on screen, and on this client's clock ---

const listed = (page) => page.evaluate(() => globalThis.__chatTasks.listed);

test("feed: nothing is asked while the document is hidden, and asking resumes when it is shown", async () => {
    const { page, errors } = await open("#/tasks");
    await expect(page.locator(".task-row")).toHaveCount(8);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    const before = await listed(page);
    await page.waitForTimeout(2600);
    expect(await listed(page), "no poll while hidden").toBe(before);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    await expect.poll(() => listed(page)).toBeGreaterThan(before);
    expect(errors).toEqual([]);
    await page.close();
});

test("feed: a request in flight when the document hides schedules no next one when it answers", async () => {
    const { page, errors } = await open("#/tasks");
    await expect(page.locator(".task-row")).toHaveCount(8);
    const first = await listed(page);
    await page.evaluate(() => { const t = globalThis.__chatTasks; t.hold = new Promise((r) => { globalThis.__releaseList = r; }); });
    await expect.poll(() => listed(page), { timeout: 5000 }).toBeGreaterThan(first);
    await page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    await page.evaluate(() => { globalThis.__chatTasks.hold = null; globalThis.__releaseList(); });
    const held = await listed(page);
    await page.waitForTimeout(2600);
    expect(await listed(page), "the held request answered while hidden: no poll after it").toBe(held);
    expect(errors).toEqual([]);
    await page.close();
});

test("feed: nothing is asked once the list is gone: the summary closed, or the page left", async () => {
    const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`);
    await expect(page.locator(".chat-dialog .task-row")).toHaveCount(4);
    await page.locator(".chat-dialog").getByRole("button", { name: "Close" }).click();
    await expect(page.locator(".chat-dialog")).toHaveCount(0);
    let before = await listed(page);
    await page.waitForTimeout(2600);
    expect(await listed(page), "the tab unmounted: no poll").toBe(before);
    await page.evaluate(() => { location.hash = "#/tasks"; });
    await expect(page.locator(".task-row")).toHaveCount(8);
    await page.evaluate(() => { location.hash = ""; });
    await expect(page.locator(".chat-tasks")).toHaveCount(0);
    before = await listed(page);
    await page.waitForTimeout(2600);
    expect(await listed(page), "the page left: no poll").toBe(before);
    expect(errors).toEqual([]);
    await page.close();
});

test("feed: elapsed is drawn on this client's clock when the runtime's runs behind it", async () => {
    const { page, errors } = await open("#/tasks");
    await expect(page.locator(".task-row")).toHaveCount(8);
    await page.evaluate(() => {
        const t = globalThis.__chatTasks, skew = -5 * 60_000;   // the runtime's clock is five minutes behind this one
        t.skewMs = skew;
        t.rows = [{ ...t.rows[0], id: "sk", startedMs: Date.now() + skew - 60_000 }];   // started a minute ago, by the runtime's clock
    });
    await expect(page.locator(".task-row")).toHaveCount(1);
    await expect(rowOf(page, "sk").locator(".task-elapsed")).toHaveText(/^1m( \d+s)?$/);
    expect(errors).toEqual([]);
    await page.close();
});

// --- red team (e4): what a hostile page, link or model-written text must not get from this surface ---
//
// Three kinds of text here are not the person's: a task's summary and its session's title (written by the model or by
// the page the task ran on), a `kind` the protocol does not know (a runtime's), and prose (a model's reply, which may
// name an address). No one of them may become an element, a verb, or an answer the person did not give. A row that
// passes today is a pin on a property that holds; a row that fails is a defect, and the commit that adds it says so.
// docs/spec/LINKS.md, "threat 4/5"; docs/dev/chat-page.md.

const HOSTILE_MD = "[open](https://evil.example) **bold** $x^2$ `<b>`";
const HOSTILE_LINK = "see [tasks](window-ml:tasks) and [this session](window-ml:s/laptop:3f9a0c21/summary/tasks)";
const HOSTILE_TITLE = "<a href=\"https://evil.example\">click</a>";
const HOSTILE_KIND = "<img src=x onerror=\"window.__pwned=1\">";
const PROSE = "laptop:c0ffee01";

/** Every tip the page draws, summoned in turn, asserted to hold none of the row's words as anything but text. */
async function assertTipsAreText(page, tip) {
    for (const sel of [".task-survives", ".task-stop", ".task-disc"]) {
        const el = page.locator(sel).first();
        if (!(await el.count())) continue;
        await el.hover();
        await expect(tip).toHaveCount(1);
        await expect(tip.locator("a, img, .md-addr, .md-link")).toHaveCount(0);
        expect(await tip.textContent()).not.toContain("evil.example");
        await page.mouse.move(1, 1);
    }
}

test("red-team: a model-written summary is text in its tip too — no link, no markup, no typeset math — on the page and in the tab", async () => {
    const { page, errors } = await open("#/tasks");
    await page.evaluate(([a, b, c]) => {
        const t = globalThis.__chatTasks, base = t.rows[0];
        t.rows = [
            { ...base, id: "h1", summary: a },
            { ...base, id: "h2", summary: b },
            { ...base, id: "h3", lifetime: "survives", summary: c, owner: { session: "laptop:0ddba115", run: "r9", step: null, gone: true, title: c } },
        ];
    }, [HOSTILE_MD, HOSTILE_LINK, HOSTILE_TITLE]);
    await expect(page.locator(".task-row")).toHaveCount(3, { timeout: 5000 });
    const tip = page.locator(".cursor-tip");
    for (const [id, summary] of [["h1", HOSTILE_MD], ["h2", HOSTILE_LINK], ["h3", HOSTILE_TITLE]]) {
        await rowOf(page, id).locator(".task-sum").hover();
        await expect(tip).toHaveCount(1);
        await expect(tip.locator("a, strong, em, code, img, .md-addr, .katex")).toHaveCount(0);
        expect(await tip.locator(".task-tip-sum").textContent()).toBe(summary);
        await page.mouse.move(1, 1);
    }
    await assertTipsAreText(page, tip);
    // The gone session's title is the group's accessible name: the literal string, not an element.
    const gone = page.locator(".task-group").filter({ has: page.locator(".task-gone") });
    await expect(gone).toHaveAttribute("aria-label", HOSTILE_TITLE);
    await expect(gone.locator("a, img")).toHaveCount(0);
    // The project as a whole draws none of it: no anchor, no address button, no image.
    await expect(page.locator(".chat-tasks a, .chat-tasks .md-addr, .chat-tasks img")).toHaveCount(0);
    // The Stop-all confirm is built from counts, so none of the row text reaches it.
    await page.locator(".task-stop-all").click();
    const dlg = page.locator(".chat-dialog");
    await expect(dlg.locator("h2")).toHaveText("Stop 3 running tasks?");
    await expect(dlg.locator("a, img, strong, em, code, .md-addr")).toHaveCount(0);
    expect(await dlg.textContent()).not.toContain("evil.example");
    await dlg.getByRole("button", { name: "Cancel" }).click();
    expect(errors).toEqual([]);
    await page.close();

    // The same summary, in the summary page's tasks tab.
    const tab = await open(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`);
    await tab.page.evaluate((a) => {
        const t = globalThis.__chatTasks, base = t.rows[0];
        t.rows = [{ ...base, id: "h1", summary: a }];
    }, HOSTILE_MD);
    await expect(tab.page.locator('.chat-dialog .task-row[data-task="h1"]')).toHaveCount(1, { timeout: 5000 });   // the next poll
    const tabTip = tab.page.locator(".cursor-tip");
    await tab.page.locator(".chat-dialog .task-sum").hover();
    await expect(tabTip).toHaveCount(1);
    await expect(tabTip.locator("a, strong, em, code, img, .md-addr, .katex")).toHaveCount(0);
    expect(await tabTip.locator(".task-tip-sum").textContent()).toBe(HOSTILE_MD);
    await expect(tab.page.locator(".chat-dialog a, .chat-dialog .md-addr, .chat-dialog img")).toHaveCount(0);
    expect(tab.errors).toEqual([]);
    await tab.page.close();
});

test("red-team: a kind outside the four never becomes markup, and the filters still answer", async () => {
    const { page, errors } = await open("#/tasks");
    await page.evaluate((k) => {
        const t = globalThis.__chatTasks, base = t.rows[0];
        t.rows = [{ ...base, id: "k1", kind: k }];
    }, HOSTILE_KIND);
    await expect(page.locator(".task-row")).toHaveCount(1, { timeout: 5000 });
    await expect(page.locator(".task-row img, .task-row a, .task-row b, .task-row .md-addr")).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.__pwned)).toBeUndefined();
    // The row's text is filterable, so the filter must answer for every kind a runtime can send.
    await page.locator(".task-find").fill("zzz");
    await expect(page.locator(".task-row")).toHaveCount(0);
    await expect(page.locator(".chat-set-lede")).toHaveText("No tasks match.");
    expect(errors).toEqual([]);
    await page.close();
});

test("red-team: a window-ml: link in a model's prose opens nothing and cancels nothing, one for a session this surface does not list stays text, and a tool result draws literally", async () => {
    const { page, errors } = await open("");
    await page.evaluate(([key, text]) => {
        const [runtime, hash] = key.split(":"), now = Date.now();
        const base = { id: `${hash}-0`, ts: now - 1000, save: true, session: { hash, turn: 0 } };
        globalThis.__chatFake.addSession({ id: { runtime, hash }, kind: "chat", status: "done", createdTs: now - 5000, lastTs: now, pendingApprovals: 0, saved: true, title: "Links", model: "qwen3:32b" }, [
            { ...base, kind: "chat", streaming: false,
                request: { model: "qwen3:32b", extend: null, messages: [{ role: "user", content: "where are my tasks?" }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
                config: { system: null, model: "qwen3:32b", think: null, schema: false, toolIds: null, maxTokens: null, save: true } },
            { ...base, kind: "chat-result", model: "qwen3:32b", extend: null, reasoning: null, sources: null, structured: false, usage: null, content: text },
        ]);
        location.hash = `#/s/${encodeURIComponent(key)}`;
    }, [PROSE, `They are [on the tasks page](window-ml:tasks), in [running](window-ml:tasks/running), and [an unlisted session](window-ml:s/laptop:0ddba115/summary/tasks) has some too.`]);
    const md = page.locator(".chat-transcript .md").first();
    await expect(md).toContainText("on the tasks page");
    await expect(md).toContainText("window-ml:s/laptop:0ddba115/summary/tasks");   // not even a recognized link
    await expect(md.locator("a, .md-addr, button")).toHaveCount(0);
    await expect(page.locator(".chat-transcript .md-addr, .chat-transcript a[href*='window-ml']")).toHaveCount(0);
    const hash = new URL(page.url()).hash;
    await md.getByText("on the tasks page", { exact: false }).click();
    expect(new URL(page.url()).hash).toBe(hash);
    expect(await calls(page)).toEqual([]);
    await expect(page.locator("[role=alertdialog]")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();

    // A tool result is not the model's prose: it is drawn literally, address and markdown alike.
    const AGENT = "laptop:c0ffee02";
    const p2 = await open("");
    await p2.page.evaluate((key) => {
        const [runtime, hash] = key.split(":"), now = Date.now();
        const base = { id: `${hash}-0`, ts: now - 1000, save: true, session: { hash, turn: 0 } };
        globalThis.__chatFake.addSession({ id: { runtime, hash }, kind: "agent", status: "done", createdTs: now - 5000, lastTs: now, pendingApprovals: 0, saved: true, task: "red team", model: "qwen3:32b" }, [
            { ...base, kind: "agent", task: "red team", model: "qwen3:32b", maxSteps: 12 },
            { ...base, kind: "agent-step", step: 1, seq: 1, tool: "exec", approval: "readonly", arguments: { js: "1" },
                result: "[tasks](window-ml:tasks) and window-ml:s/laptop:0ddba115/summary/tasks",
                renderOut: { type: "exec-out", value: "[tasks](window-ml:tasks) and window-ml:s/laptop:0ddba115/summary/tasks" } },
        ]);
        location.hash = `#/s/${encodeURIComponent(key)}`;
    }, AGENT);
    const transcript = p2.page.locator(".chat-transcript");
    await transcript.waitFor();
    await transcript.locator(".astep").first().click();   // the step's output draws once it is open
    await expect(transcript).toContainText("[tasks](window-ml:tasks)");
    await expect(transcript.locator("a, .md-addr")).toHaveCount(0);
    expect(await calls(p2.page)).toEqual([]);
    expect([...errors, ...p2.errors]).toEqual([]);
    await p2.page.close();
});

test("red-team: the tasks hash, its status preset, back, forward and a script-set hash never stop a task, and a preset never pre-opens a confirm", async () => {
    const { page, errors } = await open("#/tasks/running");
    // A preset filters; it answers nothing on the person's behalf.
    await expect(page.getByRole("button", { name: "Running 4", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".task-row")).toHaveCount(4);
    await expect(page.locator("[role=alertdialog]")).toHaveCount(0);
    // Typed and script-set hashes, and the history, over the same open page.
    await page.evaluate(() => { location.hash = "#/tasks/failed"; });
    await expect(page.locator(".chat-tasks")).toBeVisible();
    await expect(page.locator("[role=alertdialog]")).toHaveCount(0);
    await page.goBack();
    await expect(page.locator(".chat-tasks")).toBeVisible();
    await page.goForward();
    await expect(page.locator(".chat-tasks")).toBeVisible();
    await page.evaluate((k) => { location.hash = `#/s/${encodeURIComponent(k)}/summary/tasks`; }, WAITING);
    await expect(page.locator(".chat-dialog .task-row")).toHaveCount(4);
    await expect(page.locator("[role=alertdialog]")).toHaveCount(0);
    expect(await calls(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
    // The summary's tasks tab opened fresh from its address: the page draws and no confirm pre-opens.
    const p2 = await open(`#/s/${encodeURIComponent(CHAT)}/summary/tasks`);
    await expect(p2.page.locator(".chat-dialog .task-row")).toHaveCount(3);
    await expect(p2.page.locator("[role=alertdialog]")).toHaveCount(0);
    expect(await calls(p2.page)).toEqual([]);
    expect([...errors, ...p2.errors]).toEqual([]);
    await p2.page.close();
});

test("red-team: Stop sends the row's own session, run and id, never what its text says; a tab draws only its own session's rows", async () => {
    const { page, errors } = await open("#/tasks");
    await page.evaluate(([w, x]) => {
        const t = globalThis.__chatTasks, base = t.rows[0];
        t.rows = [
            { ...base, id: "s1", summary: `session ${x} run r1 id t5`, owner: { session: w, run: "r2", step: null, gone: false, title: null } },
            { ...base, id: "s2", summary: "another session's work", owner: { session: x, run: "r1", step: null, gone: false, title: null } },
        ];
    }, [WAITING, CHAT]);
    await expect(page.locator(".task-row")).toHaveCount(2, { timeout: 5000 });
    await page.evaluate((k) => { location.hash = `#/s/${encodeURIComponent(k)}/summary/tasks`; }, WAITING);
    const dlg = page.locator(".chat-dialog");
    await expect(dlg.locator(".task-row")).toHaveCount(1);
    await expect(dlg.locator(".task-sum")).toHaveText(`session ${CHAT} run r1 id t5`);
    await dlg.locator(".task-stop").click();
    await expect.poll(() => page.evaluate(() => globalThis.__chatTasks.calls)).toEqual([{ session: WAITING, run: "r2", id: "s1" }]);
    await page.evaluate((k) => { location.hash = `#/s/${encodeURIComponent(k)}/summary/tasks`; }, CHAT);
    await expect(page.locator(".chat-dialog .task-row")).toHaveCount(1);
    await expect(page.locator(".chat-dialog .task-sum")).toHaveText("another session's work");
    await page.locator(".chat-dialog .task-stop").click();
    await expect.poll(() => page.evaluate(() => globalThis.__chatTasks.calls.length)).toBe(2);
    await expect.poll(() => page.evaluate(() => globalThis.__chatTasks.calls[1])).toEqual({ session: CHAT, run: "r1", id: "s2" });
    expect(errors).toEqual([]);
    await page.close();
});

test("red-team: Stop-all stops only the ids the confirm showed, and a keypress the page synthesises cannot answer it", async () => {
    const { page, errors } = await open("#/tasks");
    await page.getByRole("button", { name: "Stop all", exact: true }).click();
    const dlg = page.locator(".chat-dialog");
    await expect(dlg.locator("h2")).toHaveText("Stop 4 running tasks?");
    // A running task arrives while the confirm is open: it was not on screen when the confirm opened.
    await page.evaluate(() => {
        const t = globalThis.__chatTasks, base = t.rows[0];
        t.rows.push({ ...base, id: "t9", startedMs: Date.now(), owner: { ...base.owner, run: "r3" } });
    });
    await expect(rowOf(page, "t9")).toHaveCount(1, { timeout: 5000 });   // the next poll
    await expect(dlg.locator("h2")).toHaveText("Stop 4 running tasks?");
    // Enter, synthesised on the dialog and on its primary button, is not a person answering.
    await page.evaluate(() => {
        for (const el of [document.querySelector(".chat-dialog"), document.querySelector(".chat-dialog .btn.primary")])
            for (const type of ["keydown", "keypress", "keyup"])
                el.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(100);
    expect(await calls(page)).toEqual([]);
    await expect(dlg.locator("h2")).toHaveText("Stop 4 running tasks?");
    await dlg.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(() => calls(page)).toEqual(["t1", "t2", "t5", "t8"]);
    await expect(page.locator(".task-report")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the tasks pill in the composer, and a task's detail (docs/spec/CHAT_PAGE.md, "The tasks pill and a task's detail") ---
// The web build's host answers from the fixture feed, so a task's lines "arrive" by the test setting what `__chatTasks.outputs`
// answers for its id: the same service call (`taskTail`) the extension's page makes, with no ml.sh process behind it.

test("tasks pill: drawn in the composer only while the session reports background work, in this session's counts, and opens the overlay on Tasks", async () => {
    const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}`);
    const pill = page.locator(".composer-tools .tasks-pill");
    const words = pill.locator(".tp-pill-text");
    await expect(page.locator(".composer")).toBeVisible();
    await expect(pill).toHaveCount(0);
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { background: { running: 2, waiting: 1 } }), WAITING);
    await expect(words).toHaveText("2 tasks");
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { background: { running: 0, waiting: 2 } }), WAITING);
    await expect(words).toHaveText("2 results waiting");
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { background: { running: 1, waiting: 0 } }), WAITING);
    await expect(words).toHaveText("1 task");
    await pill.click();
    const dlg = page.locator(".chat-dialog");
    await expect(dlg.getByRole("tab", { name: "Tasks" })).toHaveAttribute("aria-selected", "true");
    await expect(dlg.locator(".task-row")).toHaveCount(4);
    await expect.poll(() => new URL(page.url()).hash).toBe(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`);
    expect(errors).toEqual([]);
    await page.close();
});

test("task detail: a click opens one row, its lines arrive while it runs, a second click or another row closes it, and an ended one shows its stored result once", async () => {
    const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`);
    const dlg = page.locator(".chat-dialog");
    const toggle = (id) => dlg.locator(`.task-row[data-task="${id}"] .task-disc`);
    const out = dlg.locator(".task-out");
    // The demo gives t1 sample lines; this test starts it with none.
    await page.evaluate(() => { delete globalThis.__chatTasks.outputs.t1; });
    await toggle("t1").hover();
    await expect(page.locator(".cursor-tip")).toHaveText("Show this task's output");
    await toggle("t1").click();
    await expect(page.locator(".cursor-tip"), "the click takes the tip down, so it does not cover the row it opened").toHaveCount(0);
    await expect(out, "a running task with no lines yet says the executor's own sentence").toHaveText("This host reports a call's output only when it ends.");
    await page.evaluate(() => { globalThis.__chatTasks.outputs.t1 = { text: "> vite build\nbuilding…" }; });
    await expect(out).toHaveText("> vite build\nbuilding…");
    await page.evaluate(() => { globalThis.__chatTasks.outputs.t1 = { text: "> vite build\nbuilding…\nbuilt in 4.9s" }; });
    await expect(out, "the next line arrives by itself, within a few seconds").toHaveText(/built in 4\.9s$/, { timeout: 5000 });
    await toggle("t1").click();
    await expect(dlg.locator(".task-detail")).toHaveCount(0);
    await toggle("t1").click();
    await toggle("t2").click();
    await expect(dlg.locator(".task-detail"), "opening another closes the first").toHaveCount(1);
    await page.evaluate(() => { globalThis.__chatTasks.outputs.t3 = { text: "HTTP 200: 14 fares" }; });
    await toggle("t3").click();
    await expect(out).toHaveText("HTTP 200: 14 fares");
    await expect(dlg.locator(".task-detail").getByText("Result not read yet")).toBeVisible();
    const asked = await page.evaluate(() => globalThis.__chatTasks.tailCalls.filter((c) => c.id === "t3").length);
    await page.waitForTimeout(2500);
    expect(await page.evaluate(() => globalThis.__chatTasks.tailCalls.filter((c) => c.id === "t3").length), "an ended task is read once, not polled").toBe(asked);
    expect(errors).toEqual([]);
    await page.close();
});

// --- layout, measured: the summary dialog's two margins, and the note that opens an approval card ---

/** Wait out the finite animations in `sel`'s subtree, so a box is measured where it rests. */
const settled = (page, sel) => page.locator(sel).first().evaluate((el) => Promise.all(el.getAnimations({ subtree: true })
    .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))));

/** The summary dialog's content, as distances from the dialog's left and right edges: the title and the panel's start, the tab strip's rule and the panel's end. */
const margins = (page) => page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const d = box(".chat-dialog"), scroller = document.querySelector(".sum-page");
    return {
        left: [box(".sum-title").left, box(".sum-tabs").left, box("#sum-panel").left].map((x) => x - d.left),
        right: [box(".sum-tabs").right, box("#sum-panel").right].map((x) => d.right - x),
        scrolls: scroller.scrollHeight > scroller.clientHeight,
    };
});

test("summary dialog: the content is as far from the right edge as from the left, on every tab, with and without a scrollbar", async () => {
    const scrolled = new Set();
    for (const viewport of [{ width: 390, height: 844 }, { width: 460, height: 900 }, DESKTOP, { width: 1280, height: 300 }]) {
        const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}/summary/tasks`, viewport);
        const dlg = page.locator(".chat-dialog");
        await dlg.locator("button.task-disc").first().click();
        for (const tab of ["Tasks", "Summary", "Usage", "Resources", "Files", "Access"]) {
            await dlg.getByRole("tab", { name: tab }).click();
            await settled(page, ".chat-dialog");
            const m = await margins(page);
            scrolled.add(m.scrolls);
            const all = [...m.left, ...m.right];
            expect(Math.max(...all) - Math.min(...all), `${tab} at ${viewport.width}x${viewport.height}: ${JSON.stringify(m)}`).toBeLessThanOrEqual(1);
            const strip = await page.locator(".sum-tabs").evaluate((el) => ({ shown: el.clientHeight, holds: el.scrollHeight }));
            expect(strip.holds, `the tab strip is not squashed: ${JSON.stringify(strip)}`).toBeLessThanOrEqual(strip.shown + 1);
            if (tab === "Tasks") {
                const over = await page.evaluate(() => {
                    const edge = document.querySelector("#sum-panel").getBoundingClientRect().right;
                    const d = document.querySelector(".chat-dialog").getBoundingClientRect().right;
                    const b = document.querySelector("button.task-disc");
                    return { glyph: b.querySelector("svg").getBoundingClientRect().right - edge, ground: b.getBoundingClientRect().right - d };
                });
                expect(over.glyph, `the chevron's glyph stays inside the content: ${JSON.stringify(over)}`).toBeLessThanOrEqual(1);
                expect(over.ground, "its hover ground stays inside the dialog").toBeLessThanOrEqual(0);
            }
        }
        expect(errors).toEqual([]);
        await page.close();
    }
    expect([...scrolled].sort(), "both a tab that scrolls and one that does not were measured").toEqual([false, true]);
});

test("summary dialog: the tab strip fades at each edge it can still scroll toward, and nowhere else", async () => {
    for (const viewport of [{ width: 390, height: 844 }, DESKTOP]) {
        const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}/summary`, viewport);
        const strip = page.locator(".chat-dialog .sum-tabs");
        await strip.waitFor();
        const read = () => strip.evaluate((el) => ({
            left: el.classList.contains("more-left"), right: el.classList.contains("more-right"),
            masked: getComputedStyle(el).maskImage !== "none", spare: el.scrollWidth - el.clientWidth, height: el.offsetHeight,
        }));
        const wide = viewport === DESKTOP;
        await expect.poll(read).toMatchObject({ left: false, right: !wide, masked: !wide });
        const start = await read();
        if (wide) expect(start.spare, "everything fits").toBeLessThanOrEqual(0);
        else {
            expect(start.spare, "there is something to scroll to, and a middle").toBeGreaterThan(20);
            for (const [at, want] of [[0.5, { left: true, right: true }], [1, { left: true, right: false }], [0, { left: false, right: true }]]) {
                await strip.evaluate((el, f) => { el.scrollLeft = (el.scrollWidth - el.clientWidth) * f; }, at);
                await expect.poll(read, `scrolled to ${at}`).toMatchObject({ ...want, masked: true, height: start.height });
            }
            // The fade takes no click: the tab under it opens.
            await page.getByRole("tab", { name: "Files" }).click();
            await expect(page.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
        }
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("approval card: a note that opens it has equal room above and below its text, its icon on the first line", async () => {
    const WHY = "Outside the read-only Python dialect: import 'time' (line 1)";
    const LONG = `${WHY}, and a second clause long enough that the sentence wraps onto another line at any width this page is drawn at, narrow or wide`;
    for (const width of [390, 1280]) for (const why of [WHY, LONG]) {
        const { page, errors } = await open(`#/s/${encodeURIComponent(WAITING)}`, { width, height: 900 });
        await page.locator(".astep-approve").first().waitFor();
        await page.evaluate(([key, line]) => globalThis.__chatFake.emit(key, {
            kind: "agent-step", id: `${key}-note`, ts: Date.now(), save: true, session: { hash: key.split(":")[1], turn: 0 },
            step: 3, seq: 90, tool: "python_exec", arguments: { code: "import time" }, pending: true, awaitingApproval: true,
            askWhy: { line, detail: line, cause: "outside-dialect" },
        }), [WAITING, why]);
        const card = ".astep-approve:has(> .appr-askwhy:first-child)";
        await page.locator(card).waitFor();
        // Both views, on the one card: the calm chat's, and the dev panel's rules (the same sheet, without `data-calm`).
        for (const calm of [true, false]) {
            await page.evaluate((on) => document.documentElement.toggleAttribute("data-calm", on), calm);
            await settled(page, card);
            const m = await page.locator(card).evaluate((el) => {
                const note = el.querySelector(".appr-note"), range = document.createRange();
                range.selectNodeContents(note.querySelector("span"));
                const lines = [...range.getClientRects()], icon = note.querySelector("svg").getBoundingClientRect();
                const n = note.getBoundingClientRect(), rule = parseFloat(getComputedStyle(note).borderBottomWidth);
                // The text's box is its lines' (the span), not the glyphs': the engine rounds where a glyph sits in a line by font.
                const text = note.querySelector("span").getBoundingClientRect();
                return {
                    above: text.top - el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).borderTopWidth),
                    below: n.bottom - rule - text.bottom,
                    icon: (icon.top + icon.height / 2) - (lines[0].top + lines[0].height / 2),
                    wrapped: lines.at(-1).top > lines[0].bottom - 1,
                };
            });
            const label = `${calm ? "calm" : "dev"} ${width}px ${why === WHY ? "short" : "long"}: ${JSON.stringify(m)}`;
            if (why === LONG) expect(m.wrapped, label).toBe(true);
            expect(Math.abs(m.above - m.below), label).toBeLessThanOrEqual(1);
            expect(Math.abs(m.icon), label).toBeLessThanOrEqual(1);
        }
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- selecting rows (docs/spec/CHAT_PAGE.md, "Selecting rows"): what only a real browser shows ---

const selectedRows = (page) => page.locator(".task-row.task-selected").evaluateAll((rs) => rs.map((r) => r.dataset.task));

test("selecting rows: a Ctrl or Cmd click and Ctrl or Cmd+Enter press no button, the tip says how, and a reload starts with none", async () => {
    const { page, errors } = await open("#/tasks");
    const stopAll = page.locator(".task-stop-all");
    await stopAll.hover();
    await expect(page.locator(".cursor-tip")).toContainText("click tasks to stop only those.");
    await rowOf(page, "t1").locator(".task-stop").click({ modifiers: ["ControlOrMeta"] });
    await expect(rowOf(page, "t1")).toHaveClass(/task-selected/);
    await rowOf(page, "t5").locator(".task-stop").focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(stopAll).toHaveText("Stop 2 selected");
    expect(await calls(page)).toEqual([]);
    await page.reload();
    await rowOf(page, "t1").waitFor();
    await expect(stopAll).toHaveText("Stop all");
    expect(await selectedRows(page)).toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

test("selecting rows: on a touch screen a long press selects, with no press of the button under the finger", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(server.url + "#/tasks");
    const stop = rowOf(page, "t1").locator(".task-stop");
    const box = await stop.boundingBox();
    const at = [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }];
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at });
    // Held until the press is taken: the row's class is what says so.
    await expect(rowOf(page, "t1")).toHaveClass(/task-selected/);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.locator(".task-stop-all")).toHaveText("Stop 1 selected");
    await expect(rowOf(page, "t1")).toHaveClass(/task-selected/);
    expect(await calls(page)).toEqual([]);
    // While one is selected a real tap selects, and a finger that drags the list selects nothing.
    await rowOf(page, "t2").locator(".task-sum").tap();
    await expect(page.locator(".task-stop-all")).toHaveText("Stop 2 selected");
    const other = await rowOf(page, "t5").locator(".task-sum").boundingBox();
    const from = { x: other.x + 20, y: other.y + other.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
    for (const dy of [30, 60, 90]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y - dy }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await rowOf(page, "t2").locator(".task-sum").tap();
    await expect(page.locator(".task-stop-all")).toHaveText("Stop 1 selected");
    await context.close();
});

// --- a row to the step that started its task: scrolling, Back, reload ---

test("step address: a row's summary scrolls to its step, Back returns to Tasks, a second click jumps again, a reload does not", async () => {
    // Short enough that the demo session's first step is off screen at the end of the transcript.
    const { page, errors } = await open("#/tasks", { width: 1280, height: 320 });
    const session = `#/s/${encodeURIComponent(WAITING)}`;
    const step = page.locator('[data-astep-seq="1"]');
    for (const _ of [1, 2]) {
        await rowOf(page, "t4").locator("button.task-go").click();
        await expect(step).toHaveClass(/astep-pulse/);
        await expect(step.locator(".astep-head")).toBeInViewport();
        await expect.poll(() => new URL(page.url()).hash).toBe(session);
        await expect(step).not.toHaveClass(/astep-pulse/);
        // Where the jump came to rest, not a moment on its way: the step is taller than this window, and its title is what must show.
        await expect.poll(() => step.locator(".astep-head").evaluate((el) => { const r = el.getBoundingClientRect(), box = el.closest(".chat-transcript").getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; })).toBe(true);
        await page.goBack();
        await expect(page.locator(".chat-tasks")).toBeVisible();
    }
    await page.goForward();
    await expect(page.locator(".chat-transcript")).toBeVisible();
    await page.reload();
    await expect(step).toBeAttached();
    // The transcript opens at its end, where a jump would have left it at the first step.
    await expect.poll(() => page.locator(".chat-transcript").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(40);
    await expect(step.locator(".astep-head")).not.toBeInViewport();
    await expect(step).not.toHaveClass(/astep-pulse/);
    expect(errors).toEqual([]);
    await page.close();
});
