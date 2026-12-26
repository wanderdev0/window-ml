// A STEP WHOSE CALL MOVED TO THE BACKGROUND, on the chat page's web build: its dot pulses while the task runs, opens the
// session's Tasks tab by click or key without folding the step, and settles when the task ends. Against the fixture
// feed (`window.__chatTasks`). docs/spec/CHAT_PAGE.md, "Background tasks".
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const SESSION = "laptop:5e6f7a80";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

test("a detached step's dot pulses, opens the Tasks tab without folding the step, and settles when the task ends", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Detailed view: calm folds a run's tool calls into one row. The preference as the page stores it.
    await page.addInitScript(() => localStorage.setItem("wml-chat:view.calm", "false"));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.locator(`.chat-row[data-session="${SESSION}"]`).click();
    await page.evaluate((session) => {
        const t = globalThis.__chatTasks;
        t.rows.push({ id: "t41", kind: "python", lifetime: "overran", summary: "model = train(fares)", status: "running", startedMs: Date.now() - 20_000, owner: { session, run: "5e6f7a80", step: 2, gone: false, title: null }, waiting: false, stopCost: "may-reset-python" });
        globalThis.__chatFake.updateSummary(session, { background: { running: 1, waiting: 0 } });
    }, SESSION);

    const dot = page.locator("button.dot-btn");
    await expect(dot).toHaveCount(1);
    await expect(dot).toHaveAttribute("aria-label", /Running in the background as task t41/);
    await expect(dot.locator(".dot.pending")).toHaveCount(1);
    const step = page.locator(".astep.tool", { has: page.locator("button.dot-btn") });
    const height = () => step.evaluate((el) => el.getBoundingClientRect().height);
    const folded = await height();

    for (const how of ["click", "Enter", "Space"]) {
        if (how === "click") await dot.click();
        else await dot.press(how);
        await expect(page.locator("#sum-tab-tasks")).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("Escape");
        await expect(page.locator("#sum-tab-tasks")).toHaveCount(0);
        expect(await height()).toBe(folded);
    }

    // The button is pulled back over the head's own line, at both widths: a narrow page pushes the head under the step counter.
    const offCentre = () => step.evaluate((el) => {
        const mid = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
        return Math.abs(mid(el.querySelector("button.dot-btn .dot")) - mid(el.querySelector(".tool-name")));
    });
    for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await expect.poll(offCentre, { message: `dot on the name's line at ${width}px` }).toBeLessThan(4);
    }

    await page.evaluate((session) => {
        const row = globalThis.__chatTasks.rows.find((r) => r.id === "t41");
        row.status = "failed";
        row.end = { ms: Date.now(), code: 1 };
        globalThis.__chatFake.updateSummary(session, { background: { running: 0, waiting: 1 } });
    }, SESSION);
    await expect(dot.locator(".dot.err")).toHaveCount(1);
    await expect(dot.locator(".dot.pending")).toHaveCount(0);
    await expect(dot).toHaveAttribute("aria-label", /Ran in the background and failed/);
    expect(errors).toEqual([]);
    await page.close();
});

test("a folded run shows that a call in it still runs, without moving the row", async () => {
    for (const viewport of [{ width: 390, height: 780 }, { width: 1280, height: 800 }]) {
        const page = await browser.newPage({ viewport });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(server.url);
        await page.locator(`.chat-row[data-session="${SESSION}"]`).click();
        const head = page.locator(".astreak-head");
        await expect(head).toHaveCount(1);
        await expect(page.locator(".astreak.refolding")).toHaveCount(0);
        const shape = () => head.evaluate((el) => {
            const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(" "); };
            return `${box(el)} | ${box(el.querySelector(".astreak-calls"))}`;
        });
        const before = await shape();
        const label = await head.getAttribute("aria-label");
        await page.evaluate((session) => {
            globalThis.__chatTasks.rows.push({ id: "t41", kind: "python", lifetime: "overran", summary: "train()", status: "running", startedMs: Date.now(), owner: { session, run: "5e6f7a80", step: 2, gone: false, title: null }, waiting: false, stopCost: "may-reset-python" });
            globalThis.__chatFake.updateSummary(session, { background: { running: 1, waiting: 0 } });
        }, SESSION);
        const dot = head.locator(".astreak-run .dot.pending");
        await expect(dot).toHaveCount(1);
        await expect(head).toHaveAttribute("aria-label", `${label}. Running in the background as task t41.`);
        expect(await shape()).toBe(before);
        expect(await dot.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
        // On screen, left of the count.
        const x = await dot.evaluate((el) => [el.getBoundingClientRect().left, el.getBoundingClientRect().right]);
        expect(x[0]).toBeGreaterThanOrEqual(0);
        expect(x[1]).toBeLessThanOrEqual((await head.locator(".astreak-calls").boundingBox()).x);
        await head.click();
        await expect(page.locator(".astreak-head .astreak-run")).toHaveCount(0);
        await expect(page.locator("button.dot-btn")).toHaveCount(1);
        await page.close();
    }
});

test("on a touch screen a tap on the step's arrow or name still opens it beside the Tasks dot", async () => {
    for (const calm of [false, true]) {
        const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });
        const page = await context.newPage();
        await page.addInitScript((c) => localStorage.setItem("wml-chat:view.calm", String(c)), calm);
        await page.goto(server.url);
        await page.locator(`.chat-row[data-session="${SESSION}"]`).tap();
        await page.evaluate((session) => {
            globalThis.__chatTasks.rows.push({ id: "t41", kind: "python", lifetime: "overran", summary: "train()", status: "running", startedMs: Date.now(), owner: { session, run: "5e6f7a80", step: 2, gone: false, title: null }, waiting: false, stopCost: "may-reset-python" });
            globalThis.__chatFake.updateSummary(session, { background: { running: 1, waiting: 0 } });
        }, SESSION);
        if (calm) await page.locator(".astreak-head").tap();
        const step = page.locator(".astep.tool", { has: page.locator("button.dot-btn") });
        await expect(step).toHaveCount(1);
        // Every point of the arrow's and the name's own edge nearest the dot belongs to the head, not the button.
        const owners = () => step.evaluate((el) => {
            el.scrollIntoView({ block: "center" });
            const at = (x, y) => document.elementFromPoint(x, y)?.closest("button")?.className ?? "none";
            return [".tri", ".tool-name"].map((sel) => {
                const e = el.querySelector(sel), r = e.getBoundingClientRect();
                if (!r.width) return "hidden";
                const y = r.top + r.height / 2;
                return [r.left + 1, r.left + r.width / 2, r.right - 1].map((x) => at(x, y)).join(",");
            });
        });
        await expect.poll(owners).toEqual(calm ? ["hidden", "astep-head,astep-head,astep-head"] : ["astep-head,astep-head,astep-head", "astep-head,astep-head,astep-head"]);
        for (const sel of calm ? [".tool-name"] : [".tri", ".tool-name"]) {
            await step.locator(sel).first().tap();
            await expect(step).toHaveClass(/\bopen\b/);
            await step.locator(sel).first().tap();
            await expect(step).not.toHaveClass(/\bopen\b/);
        }
        await expect(page.locator("#sum-tab-tasks")).toHaveCount(0);
        await context.close();
    }
});
