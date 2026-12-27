// code-block-find.spec.mjs — Ctrl/Cmd+F inside a rendered CODE BLOCK (an exec's code), in a real browser. jsdom has
// no layout, so the parts that matter here only exist in this file: the match is SCROLLED INTO VIEW by whatever holds
// the block (a code block does not scroll on its own), the bar STICKS in view while the block is taller than the
// panel, and the match is actually PAINTED through the highlight registry. And where the block's TOOLBAR is (explain,
// bench, copy): no button over a drawn character, and nothing moving under the pointer, on each surface that draws one.
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar, approveGates } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Far taller than the panel, so the line searched for starts well below the fold.
const LINES = 160;
const EXEC_JS = [...Array(LINES)].map((_, i) => `const needle_${i + 1} = ${i + 1};`).join("\n") + `\nreturn needle_${LINES};`;

// --- the find bar ---

test("code block find: the match scrolls into view, the bar stays on screen, the match paints", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, {
            chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay",
        });
        fake.setScript([{ tool: "exec", args: { js: EXEC_JS } }, { content: "done" }]);
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.goto(site.url + "/");
        await waitForMl(page);
        await page.evaluate(() => { window.ml.agent("define many constants", { approvalRouting: "both" }); });
        // Approve whatever asks (the dialect may also run it unasked), until the run has used its whole script.
        for (let i = 0; i < 150 && fake.calls().length < 2; i++) {
            await ext.sw.evaluate(() => {
                for (const d of globalThis.__mlApprovals?.list?.() || []) globalThis.__mlApprovals.resolve(d.key, true);
            });
            await sleep(100);
        }
        expect(fake.calls().length, "the run used its whole script").toBeGreaterThanOrEqual(2);

        const frame = await openRunInSidebar(page, { width: 700 });
        await expect.poll(() => frame.locator(".astep.tool.pending").count(), { timeout: 15000 }).toBe(0);
        await frame.locator(".astep.tool .astep-head").first().click();
        const block = frame.locator(".code-block").first();
        await expect(block).toBeVisible({ timeout: 10000 });
        // Precondition: the searched line starts OUT of view, or "it scrolled into view" proves nothing.
        const band = () => block.evaluate((el) => {
            let s = el.parentElement;
            for (; s; s = s.parentElement) {
                const ov = getComputedStyle(s).overflowY;
                if (s.scrollHeight > s.clientHeight + 1 && (ov === "auto" || ov === "scroll")) break;
            }
            if (!s) return { top: 0, bottom: window.innerHeight };
            const r = s.getBoundingClientRect();
            return { top: r.top, bottom: r.top + s.clientHeight };
        });
        // Measured on the TEXT, since the highlighter splits a line into spans and the gutter may be off.
        const lineRect = () => block.evaluate((el, n) => {
            const w = document.createTreeWalker(el.querySelector("pre.code"), NodeFilter.SHOW_TEXT);
            for (let t = w.nextNode(); t; t = w.nextNode()) {
                const at = t.data.indexOf(`needle_${n} `);
                if (at < 0) continue;
                const range = document.createRange();
                range.setStart(t, at); range.setEnd(t, at + `needle_${n}`.length);
                const r = range.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom };
            }
            return null;
        }, LINES - 10);
        const before = await lineRect(), b0 = await band();
        expect(before && before.top > b0.bottom, "the target line starts below the fold").toBe(true);

        await block.click({ position: { x: 60, y: 30 } });
        await page.keyboard.press("Control+f");
        await expect(block.locator(".r-find")).toBeVisible();
        const tools = frame.locator(".astep.tool .io-bar > .code-tools").first();
        await expect(tools, "the toolbar is on the switch's row, out of the bar's way").toBeVisible();
        // The query box takes focus on a timer after the bar mounts: typing before that lands in the block, not the box.
        await expect(block.locator(".r-find-q")).toBeFocused();
        await page.keyboard.type(`needle_${LINES - 10} `);
        await expect(block.locator(".r-find-n")).toHaveText("1 of 1");
        await sleep(300);

        const hit = await lineRect(), b1 = await band();
        expect(hit.top >= b1.top - 2 && hit.bottom <= b1.bottom + 2, `the match is on screen (${JSON.stringify({ hit, b1 })})`).toBe(true);
        const bar = await block.locator(".r-find").evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
        expect(bar.top >= b1.top - 2 && bar.bottom <= b1.bottom + 2, `the bar stuck in view (${JSON.stringify({ bar, b1 })})`).toBe(true);
        expect(await frame.evaluate(() => CSS.highlights?.get("ml-find")?.size ?? -1), "the match is painted").toBe(1);

        await page.keyboard.press("Escape");
        await expect(block.locator(".r-find")).toHaveCount(0);
        expect(await frame.evaluate(() => CSS.highlights?.get("ml-find")?.size ?? 0), "closing drops the paint").toBe(0);
    } finally {
        await ext.close();
        fake.stop?.();
        site.stop?.();
    }
});

// --- the toolbar never lies over code ---

// A first line with no space in it fills its whole row at any width, so a button over the block's corner covers it.
const LONG = "x".repeat(300);
const TITLE = "Totalling the units of every order so the busiest city can be named in the reply below";
const PY = `#${LONG}\ntotal = 1\ntotal`;
const JS = `//${LONG}\nreturn document.title;`;
const JS2 = `//${LONG}\nreturn document.title.length;`;

/** Every button of a code toolbar against every drawn character of every code block: the characters covered. */
const covered = (at) => at.evaluate(() => {
    const boxes = [...document.querySelectorAll(".code-tools button")].map((b) => b.getBoundingClientRect()).filter((r) => r.width);
    let hit = 0;
    for (const pre of document.querySelectorAll("pre.code")) {
        const clip = pre.getBoundingClientRect();
        const w = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
        for (let t; (t = w.nextNode());) {
            if (t.parentElement.closest(".tt-pop, .lno")) continue;
            for (let i = 0; i < t.length; i++) {
                const r = document.createRange();
                r.setStart(t, i); r.setEnd(t, i + 1);
                const c = r.getBoundingClientRect();
                const left = Math.max(c.left, clip.left), right = Math.min(c.right, clip.right);
                if (right <= left) continue;
                if (boxes.some((b) => left < b.right - 0.5 && right > b.left + 0.5 && c.top < b.bottom - 0.5 && c.bottom > b.top + 0.5)) hit++;
            }
        }
    }
    return hit;
});

/** Each block stays where it is when the pointer arrives. */
async function stillUnderPointer(page, at, label) {
    const blocks = at.locator(".code-block");
    for (let i = 0; i < await blocks.count(); i++) {
        const block = blocks.nth(i);
        await block.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page.mouse.move(0, 0);
        await sleep(250);
        const rest = await block.boundingBox();
        await block.hover({ position: { x: 20, y: rest.height - 8 } });
        await sleep(250);
        const over = await block.boundingBox();
        expect(Math.abs(over.y - rest.y), `${label}: block ${i} did not move under the pointer`).toBeLessThan(0.5);
    }
}

/** A finished run of a Python cell, an exec, its revision, and an answer that embeds the Python cell's code. With `name`,
 *  a step of the page's own tool of that name follows, then one of a tool named `sum` with a one-word title. */
async function toolbarRun({ touch = false, name = "" } = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    // Touch: a finger as the only input, so `(hover: none)` holds. CDP's touch emulation does not set it in an extension tab.
    const ext = await launchExtension(touch ? { args: ["--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"] } : {});
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
    fake.setScript([
        { tool: "python_exec", args: { code: PY, mode: "readonly", title: TITLE } },
        { tool: "exec", args: { js: JS, title: TITLE } },
        { tool: "exec", args: { js: JS2, revises: "@tool:exec", changed: "the length" } },
        ...(name ? [{ tool: name, args: { title: TITLE } }, { tool: "sum", args: { title: "Totals" } }] : []),
        { content: "The code:\n\n![the total](@tool:python_exec:in)" },
    ]);
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 1400, height: 1000 });
    await page.goto(site.url + "/");
    await waitForMl(page);
    approveGates(ext);
    approveGates(ext, "exec");
    await page.evaluate((name) => {
        window.__done = false;
        // Tools of the page's own, drawn with code as `exec` is.
        const own = (name ? [name, "sum"] : []).map((name) => ({ name, description: "Totals the orders.", summary: "Totals the orders.", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], run: () => "ok", render: () => ({ type: "code", lang: "javascript", text: "orders.total()" }) }));
        window.ml.agent("total it", { approvalRouting: "both", extraTools: [window.ml.pythonTool(), ...own], toolTokens: true }).finally(() => { window.__done = true; });
    }, name);
    await expect.poll(() => page.evaluate(() => window.__done), { timeout: 40_000 }).toBe(true);
    const close = async () => { await ext.close(); fake.stop?.(); site.stop?.(); };
    return { ext, page, close };
}

/** Open every folded group and step of a transcript. */
async function openSteps(at, n = 3) {
    await expect(at.locator(".astep.tool, .astreak-head").first()).toBeVisible();
    for (const head of await at.locator(".astreak:not(.expanded) > .astreak-head").all()) await head.click();
    await expect(at.locator(".astep.tool")).toHaveCount(n);
    for (let i = 0; i < n; i++) {
        const step = at.locator(".astep.tool").nth(i);
        if (!(await step.locator(".astep-body").count())) await step.locator(".astep-head").click();
    }
    await sleep(600);
}

test("the toolbar in the panel is on the switch's row, the diff header or above an embed, never over code", async () => {
    const run = await toolbarRun();
    try {
        const frame = await openRunInSidebar(run.page, { width: 700 });
        await openSteps(frame);
        await expect(frame.locator(".io-bar > .code-tools")).toHaveCount(2);
        await expect(frame.locator(".r-diff-tools > .code-tools")).toHaveCount(1);
        await expect(frame.locator(".tok-body .code-block > .code-tools")).toHaveCount(1);
        await run.page.mouse.move(0, 0);
        expect(await covered(frame), "no button over a character").toBe(0);
        await stillUnderPointer(run.page, frame, "panel");
        expect(await covered(frame), "nor with the pointer in the last block").toBe(0);

        // The buttons act on the drawn code, so a view that does not draw it has none of them.
        const bar = frame.locator(".io-bar").filter({ has: frame.locator(".code-tools") }).first();
        const io = await bar.elementHandle();
        const inBar = () => io.evaluate((el) => el.querySelectorAll(".code-tools").length);
        const pick = (text) => io.evaluate((el, t) => [...el.querySelectorAll(".rr-toggle button")].find((b) => b.textContent === t).click(), text);
        await pick("raw");
        await expect.poll(inBar, { message: "no code buttons over the raw text" }).toBe(0);
        await pick("rendered");
        await expect.poll(inBar, { message: "back with the rendered code" }).toBe(1);

        const revision = frame.locator(".r-diff").first(), view = (v) => revision.locator(".r-diff-segbtn").filter({ hasText: new RegExp(`^${v}$`) });
        await view("diff").click();
        await expect(revision).toHaveAttribute("data-view", "diff");
        await expect(revision.locator(".r-diff-tools .code-tools"), "none in a diff view").toHaveCount(0);
        await view("code").click();
        await expect(revision.locator(".r-diff-tools > .code-tools"), "back with the code").toHaveCount(1);
    } finally { await run.close(); }
});

for (const [name, width, touch] of [["at desktop width", 1280, false], ["on a phone with touch", 390, true]]) {
    test(`the toolbar in the reading view ${name} is on the step's own line, never over code`, async () => {
        const run = await toolbarRun({ touch });
        try {
            const chat = await run.ext.context.newPage();
            await chat.setViewportSize({ width, height: 900 });
            await chat.goto(`chrome-extension://${run.ext.extensionId}/chat.html`);
            await chat.locator(".chat-row").first().click();
            await openSteps(chat);
            expect(await chat.evaluate(() => matchMedia("(hover: none)").matches)).toBe(touch);
            await expect(chat.locator(".astep-tools > .code-tools")).toHaveCount(2);
            await expect(chat.locator(".io-bar > .code-tools")).toHaveCount(0);
            expect(await covered(chat), "no button over a character").toBe(0);
            // Wide: the buttons are on the head's line and take no row. Narrow: a row of their own, between head and code.
            const place = await chat.locator(".astep.tool.tooled").first().evaluate((step) => {
                const box = (sel) => step.querySelector(sel).getBoundingClientRect();
                const head = box(".astep-head"), code = box(".code-block"), tools = box(".astep-tools > .code-tools");
                return { onHeadLine: tools.top < head.bottom - 1, between: tools.top >= head.bottom - 0.5 && tools.bottom <= code.top, gap: code.top - head.bottom };
            });
            if (touch) expect(place.between, "a row between the head and the code").toBe(true);
            else {
                expect(place.onHeadLine, "on the head's line").toBe(true);
                expect(place.gap, "nothing but the step's own spacing above the block").toBeLessThan(16);
            }
            const tools = chat.locator(".astep-tools > .code-tools").first();
            const opacity = () => tools.evaluate((el) => Number(getComputedStyle(el).opacity));
            if (touch) {
                expect(await opacity(), "shown at full strength with no hover").toBe(1);
                await expect(chat.locator(".tok-body .code-tools button").first()).toBeVisible();
                expect(await chat.locator(".tok-body .code-tools").evaluate((el) => getComputedStyle(el).position)).toBe("static");
            } else {
                await chat.mouse.move(0, 0);
                await expect.poll(opacity, { message: "quiet at rest" }).toBe(0);
                await tools.locator("button").last().focus();
                await expect.poll(opacity, { message: "shown to the keyboard" }).toBe(1);
                await tools.locator("button").last().blur();
                await stillUnderPointer(chat, chat, "reading view");
                expect(await covered(chat), "nor with the pointer in the last block").toBe(0);
            }
        } finally { await run.close(); }
    });
}

/** Where each character of each step's title is, from its head's corner, and on how many lines; with what a button of a
 *  toolbar lies over. */
const titles = (at) => at.evaluate(() => {
    const boxes = [...document.querySelectorAll(".astep .code-tools")].filter((t) => getComputedStyle(t).visibility !== "hidden")
        .flatMap((t) => [...t.querySelectorAll("button")].map((b) => b.getBoundingClientRect()));
    let under = 0;
    const laid = [...document.querySelectorAll(".astep.tool .astep-said")].map((said) => {
        const head = said.closest(".astep-head").getBoundingClientRect();
        const shown = said.getBoundingClientRect();
        const r = document.createRange();
        r.selectNodeContents(said);
        const rects = [...r.getClientRects()];
        under += boxes.filter((b) => shown.left < b.right - 0.5 && shown.right > b.left + 0.5 && shown.top < b.bottom - 0.5 && shown.bottom > b.top + 0.5).length;
        return {
            lines: new Set(rects.map((c) => Math.round(c.top - head.top))).size,
            rects: rects.map((c) => [c.left - head.left, c.top - head.top, c.width, c.height].map(Math.round)),
            width: Math.round(shown.width),
        };
    });
    return { laid, under };
});

for (const [name, width, touch] of [["at desktop width", 1280, false], ["on a phone with touch", 390, true]]) {
    test(`a long title beside the tool name is laid out the same closed and open, ${name}`, async () => {
        const run = await toolbarRun({ touch });
        try {
            const chat = await run.ext.context.newPage();
            await chat.setViewportSize({ width, height: 900 });
            await chat.goto(`chrome-extension://${run.ext.extensionId}/chat.html`);
            await chat.locator(".chat-row").first().click();
            await expect(chat.locator(".astep.tool, .astreak-head").first()).toBeVisible();
            for (const head of await chat.locator(".astreak:not(.expanded) > .astreak-head").all()) await head.click();
            await expect(chat.locator(".astep.tool .astep-said")).toHaveCount(2);
            await sleep(600);
            const closed = await titles(chat);
            await openSteps(chat);
            const open = await titles(chat);
            expect(open.laid.map((t) => t.lines)).toEqual([1, 1]);
            expect(open.laid, "the title does not move or lose width when the step opens").toEqual(closed.laid);
            expect(open.under, "no button over a title").toBe(0);
            expect(await covered(chat), "nor over a character of code").toBe(0);
        } finally { await run.close(); }
    });
}

// A site's tool may have any name, and a step that left a task running draws its dot as a button beside the head
// (agent-detail.tsx). Both are put into a finished run's DOM here: only the layout is in question.
for (const [name, width, touch] of [["in a narrow window", 340, false], ["on a phone with touch", 390, true]]) {
    test(`a very long tool name does not scroll sideways and the Tasks dot keeps its slot, ${name}`, async () => {
        const run = await toolbarRun({ touch });
        try {
            const chat = await run.ext.context.newPage();
            await chat.setViewportSize({ width, height: 900 });
            await chat.goto(`chrome-extension://${run.ext.extensionId}/chat.html`);
            await chat.locator(".chat-row").first().click();
            await openSteps(chat);
            const off = await chat.evaluate(() => {
                for (const step of document.querySelectorAll(".astep.tool")) {
                    step.querySelector(".tool-name").textContent = "x".repeat(80);
                    const head = step.querySelector(".astep-head");
                    const space = Object.assign(document.createElement("span"), { className: "dot-space" });
                    const btn = Object.assign(document.createElement("button"), { type: "button", className: "tt dot-btn" });
                    btn.innerHTML = '<span class="dot pending"></span>';
                    head.querySelector(".dot").closest(".tt").replaceWith(space);
                    head.after(btn);
                }
                return [...document.querySelectorAll(".astep.tool")].map((step) => {
                    const mid = (sel) => { const r = step.querySelector(sel).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
                    const [a, b] = [mid(".dot-btn .dot"), mid(".dot-space")];
                    const nameEnd = step.querySelector(".tool-name").getBoundingClientRect().right;
                    return { dx: Math.round(Math.abs(a[0] - b[0])), dy: Math.round(Math.abs(a[1] - b[1])), past: nameEnd > step.getBoundingClientRect().right + 0.5 };
                });
            });
            expect(off).toEqual(Array(3).fill({ dx: 0, dy: 0, past: false }));
        } finally { await run.close(); }
    });
}

// Whether each head toolbar is on a row of its own, and how strongly it is drawn with no pointer near it.
const toolbars = (at) => at.evaluate(() => [...document.querySelectorAll(".astep.tool.tooled")].map((step) => {
    const head = step.querySelector(".astep-head").getBoundingClientRect(), tools = step.querySelector(".astep-tools > .code-tools");
    return { own: tools.getBoundingClientRect().top >= head.bottom - 1, opacity: Number(getComputedStyle(tools).opacity), step: step.clientWidth };
}));

// A name the page's tools may have: longer than any builtin, with nothing to break at.
const NAME = "fetch_the_orders_and_total_units_by_city_then_name_the_busiest_one_for_the_reply";

test("buttons that wrapped to a row of their own are shown, buttons on the head's line wait for the pointer, and a long name is read in its tip", async () => {
    const run = await toolbarRun({ name: NAME });
    try {
        const chat = await run.ext.context.newPage();
        const at = async (width) => {
            await chat.setViewportSize({ width, height: 900 });
            await chat.goto(`chrome-extension://${run.ext.extensionId}/chat.html`);
            await chat.reload();
            if (!(await chat.locator(".astep.tool, .astreak-head").count())) await chat.locator(".chat-row").first().click();
            await openSteps(chat, 5);
            await chat.mouse.move(0, 0);
            await sleep(400);
            return toolbars(chat);
        };
        // A step about 620px wide: the long titles do not leave the buttons room on their line.
        const mid = await at(668);
        expect(mid[0].step, "a step about 620px wide").toBeGreaterThan(600);
        expect(mid[0].step).toBeLessThan(650);
        expect([mid[0].own, mid[0].opacity], "an ordinary title's wrapped row is drawn").toEqual([true, 1]);
        expect(mid.map((t) => t.opacity), "drawn exactly where it wrapped").toEqual(mid.map((t) => t.own ? 1 : 0));

        // Under 37em the buttons are drawn wherever they are: a title of one word leaves them on the head's line.
        const slim = await at(520);
        expect([slim[3].own, slim[3].opacity], "a short title in a narrow step: on the head's line, drawn with no pointer near").toEqual([false, 1]);
        expect(slim.map((t) => t.opacity), "every step's buttons are drawn").toEqual([1, 1, 1, 1]);

        const desk = await at(1280);
        expect([desk[3].own, desk[3].opacity], "the same title in a wide step waits for the pointer").toEqual([false, 0]);
        expect(desk.slice(0, 2).map((t) => [t.own, t.opacity]), "an ordinary title: on the head's line, hidden until hover").toEqual([[false, 0], [false, 0]]);
        expect([desk[2].own, desk[2].opacity], "a very long name: a row of its own, drawn").toEqual([true, 1]);
        await chat.locator(".astep.tool").nth(2).evaluate((el) => el.scrollIntoView({ block: "center" }));
        await sleep(300);

        await chat.locator(".astep.tool .tool-name").filter({ hasText: NAME }).hover({ position: { x: 10, y: 5 } });
        await expect(chat.locator(".cursor-tip"), "the whole name is read in the tip on it").toContainText(NAME);
    } finally { await run.close(); }
});
