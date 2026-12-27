// session-summary.spec.mjs — the sidebar detail header's per-session ⋮ in the real extension (docs/spec/SESSION_SUMMARY.md).
//
// The page and its lines are unit-tested (tests/session-summary.test.mjs) and the chat page's entries are in
// chat-web.spec.mjs. What only a real extension has is the sidebar's own route to them: a sessions port opened through
// services().connectSessions from the sidebar frame, an index row for the run the view shows, and the chat page's
// SessionActions drawn in a frame that loads only sidebar.css.
import { test, expect } from "./fake-log-fixture.mjs";
import { createServer } from "node:http";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar, inShell } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the sidebar's detail header offers the session's actions, and Summary opens its page", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        fake.setScript([{ content: "done" }]);
        const page = await ext.context.newPage();
        await page.goto(`${fake.url}/api/version`);
        await waitForMl(page);
        await page.evaluate(() => { window.ml.agent("say hello"); });
        const frame = await openRunInSidebar(page, { task: "say hello" });
        // Wait for the RUN, not for something on screen: the one scripted turn answered.
        for (let i = 0; i < 100 && fake.calls().length < 1; i++) await sleep(100);

        const more = frame.getByRole("button", { name: "Session options" });
        await expect(more).toBeVisible({ timeout: 15000 });
        // From the narrowest the panel can be dragged to, the header's ⋮ keeps the header's own 12px to the edge, with a
        // short model name and a long one, and the Export menu opens inside the panel. The ⋮ is measured before any click,
        // which would scroll an off-edge button into view and hide the fault. The frame is the panel less its 34px tab.
        const width = (px) => inShell(page, (roots, w) => { roots.sidebar.getElementById("ml-sb-host").style.width = w; }, px);
        const wide = await inShell(page, (roots) => roots.sidebar.getElementById("ml-sb-host").style.width);
        const named = (text) => frame.locator(".head-model").evaluate((n, t) => { n.firstChild.data = t; }, text);
        const exporter = frame.locator(".head").getByRole("button", { name: /^Export/ });
        for (const name of ["qwen3.5-coder-next:80b-a3b-instruct-q4_K_M", "fake-model"]) {
            await named(name);
            for (const px of [280, 320, 360, 426, 460, 480, 640]) {
                await width(`${px}px`);
                await expect.poll(() => more.evaluate((b) => {
                    const edge = b.ownerDocument.documentElement.clientWidth;
                    return [edge, Math.round(edge - b.getBoundingClientRect().right)];
                }), `the ⋮ in a ${px}px panel, ${name}`).toEqual([px - 34, 12]);
                if (px > 320) continue;
                await exporter.click();
                const left = () => frame.locator('.head [role="menu"]').evaluate((m) => Math.round(m.getBoundingClientRect().left));
                expect(await left(), `the Export menu in a ${px}px panel, ${name}`).toBeGreaterThanOrEqual(0);
                await frame.locator("body").press("Escape");
                await expect(frame.locator('.head [role="menu"]')).toHaveCount(0);
            }
        }
        await width(wide);

        await more.click();
        const menu = frame.getByRole("menu", { name: "Session options" });
        await expect(menu.getByRole("menuitem", { name: "Summary" })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: "Pin to the top" })).toBeVisible();
        // The chat page's menu look, drawn from sidebar.css: a real sheet, not unstyled buttons.
        expect(await menu.evaluate((m) => getComputedStyle(m).borderRadius)).toBe("14px");
        await menu.getByRole("menuitem", { name: "Summary" }).click();

        const dialog = frame.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('.sum-line[data-field="kind"] dd')).toHaveText("Agent run");
        await expect(dialog.locator('.sum-line[data-field="model"] dd')).toHaveText("fake-model");
        await expect(dialog.locator('.sum-line[data-field="state"] dd')).toHaveText(/finished|running/);
        await frame.locator("body").press("Escape");
        await expect(dialog).toHaveCount(0);
    } finally { await ext.context.close(); await fake.stop(); }
});

// --- the ⋮ menu's rows that reach outside the panel: the run's tab and the clipboard ---

test("the sidebar's ⋮: Open current tab brings the run's tab forward, and Copy session id copies the whole hash", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    // The clipboard is read from a page of ANOTHER origin, so no permission grant touches the page under test.
    const other = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>reader</title>"); });
    await new Promise((r) => other.listen(0, "127.0.0.1", () => r(null)));
    const readerOrigin = `http://127.0.0.1:${/** @type {any} */ (other.address()).port}`;
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        fake.setScript([{ content: "done" }]);
        const reader = await ext.context.newPage();
        await reader.goto(readerOrigin);
        await ext.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: readerOrigin });
        await reader.evaluate(() => navigator.clipboard.writeText("not yet copied"));
        const page = await ext.context.newPage();
        await page.goto(`${fake.url}/api/version`);
        await waitForMl(page);
        await page.evaluate(() => { window.ml.agent("say hello"); });
        const frame = await openRunInSidebar(page, { task: "say hello" });
        for (let i = 0; i < 100 && fake.calls().length < 1; i++) await sleep(100);
        // The tooltip of the header's short hash carries the whole one.
        const tip = await frame.locator(".head .hash + .tt-pop").textContent();
        const full = String(tip).replace("click to copy ", "");
        expect(full).toMatch(/^[0-9a-f]{32}$/);

        const row = async (name) => {
            await frame.getByRole("button", { name: "Session options" }).click();
            await frame.getByRole("menu", { name: "Session options" }).getByRole("menuitem", { name }).click();
        };
        // This browser owns the run, so the row goes to its tab and takes no picture. The reader tab is put in front first.
        const activeUrl = () => ext.sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.url ?? "");
        await reader.bringToFront();
        await expect.poll(activeUrl, "another tab is in front").toContain(readerOrigin);
        await row("Open current tab");
        await expect.poll(activeUrl, "the run's tab came forward").toContain("/api/version");

        await row("Copy session id");
        await reader.bringToFront();
        await expect.poll(() => reader.evaluate(() => navigator.clipboard.readText()), "the whole hash, not the shown eight").toBe(full);
    } finally { await ext.context.close(); await fake.stop(); other.closeAllConnections(); other.close(); }
});
