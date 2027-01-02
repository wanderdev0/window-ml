// card-keys.spec.mjs — in a real browser, Enter and Space on the corner card press the button that has the focus.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { launchExtension, configureExtension, approveOrigin, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

let fake, server, ext, base;
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    server = http.createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end("<body><p>A page</p>"); });
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
    fake = await startFakeLlm({ model: "fake-model" });
    ext = await launchExtension();
    await approveOrigin(ext.sw, base);
});
test.afterAll(async () => { await ext?.context.close(); await fake?.stop(); await new Promise((r) => (server ? server.close(r) : r())); });

/** A run waiting on its exec card, its answers open and the person having pressed in it: the page, and the frame the card is in. */
async function waitingCard() {
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", autoApproveReadonly: false });
    const page = await ext.context.newPage();
    await page.goto(`${base}/`);
    await waitForMl(page);
    fake.setScript([{ tool: "exec", args: { js: "document.body.dataset.ran = 'yes'; return 1" } }, { content: "done" }]);
    const from = fake.calls().length;
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).at(-1)?.id, page.url());
    await ext.sw.evaluate((t) => { void globalThis.__mlStartUserRunForTest(t, { task: "go", surface: "hud" }, { approvalRouting: "both" }); }, tabId);
    let foot;
    await expect.poll(async () => { for (const f of page.frames().filter((f) => f.url().includes("sidebar.html"))) { const b = f.locator(".card-foot .appr-btn.yes").first(); if (await b.count()) { foot = f.locator(".card-foot"); return true; } } return false; }, { timeout: 20000 }).toBe(true);
    await expect(foot.locator(".appr-btn.hold")).toHaveCount(0);
    await foot.page().frames().find((f) => f.url().includes("sidebar.html")).locator(".card-head").first().click();
    return { page, foot, asked: () => fake.calls().length - from, ran: () => page.evaluate(() => document.body.dataset.ran ?? "") };
}

// --- a key on a focused button ---

for (const [button, key, ran] of [["Deny", "Enter", ""], ["Deny", "Space", ""], ["Approve", "Enter", "yes"], ["Approve", "Space", "yes"]]) {
    test(`${key} with ${button} focused presses ${button}`, async () => {
        const c = await waitingCard();
        await c.foot.locator(button === "Deny" ? ".appr-btn.no:not(.appr-deny-more)" : ".appr-btn.yes").first().press(key);
        // The model's second call comes once the card is answered.
        await expect.poll(c.asked, { timeout: 20000 }).toBe(2);
        expect(await c.ran()).toBe(ran);
        await c.page.close();
    });
}

test("Enter with the chevron beside Deny focused opens the note and answers nothing", async () => {
    const c = await waitingCard();
    await c.foot.locator(".appr-deny-more").press("Enter");
    await expect(c.foot.locator(".card-deny-note textarea")).toBeVisible();
    expect(c.asked()).toBe(1);
    expect(await c.ran()).toBe("");
    // The note moved the answers, and moved answers ignore a press for a moment: press until one is taken.
    await expect(async () => {
        if (c.asked() < 2) await c.foot.getByRole("button", { name: /deny with this/i }).click({ timeout: 1000 });
        expect(c.asked()).toBe(2);
    }).toPass({ timeout: 20000 });
    expect(await c.ran()).toBe("");
    await c.page.close();
});
