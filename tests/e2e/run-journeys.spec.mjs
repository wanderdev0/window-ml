// run-journeys.spec.mjs — a person's run from start to export through the UI alone: the task typed in the message box, every card answered with the mouse.
//
// Two origins (A: the page the run starts on; B: the demo site, fixtures/demo-site/server.mjs, whose server log says what
// HAPPENED). The model is scripted (fake-llm). The one thing no test can press is the browser's own shortcut that opens the
// message box, so the worker sends the tab the message that shortcut sends. Nothing starts a run or answers a card from the worker.
// With no debug surface on, a finished run is read back and exported on the extension's chat page.

import fs from "node:fs";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, approveOrigin, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { startDemoSite } from "./fixtures/demo-site/server.mjs";

let ext, fake, siteA, siteB;

test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    siteA = await startPageServer({});
    siteB = await startDemoSite();
    ext = await launchExtension();
    // No debug surface: the run's cards are the corner card on the page.
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", autoApproveReadonly: false });
    // The person has allowed the demo site, so a run that goes there keeps its card on the page.
    await approveOrigin(ext.sw, siteB.url);
});
test.afterAll(async () => {
    await ext?.close();
    await fake?.stop();
    await siteA?.stop();
    await siteB?.stop();
});

// --- what the person does ---

/** A fresh tab on `url`. */
async function openPage(url) {
    siteB.reset();
    const page = await ext.context.newPage();
    await page.goto(url);
    await waitForMl(page);
    return page;
}

/** The extension frame that shows `selector` now. The card is mounted again on each page the run reaches. */
async function frameWith(page, selector) {
    let found;
    await expect.poll(async () => {
        for (const f of page.frames().filter((f) => f.url().includes("sidebar.html"))) {
            if (await f.locator(selector).first().isVisible().catch(() => false)) { found = f; return true; }
        }
        return false;
    }, { timeout: 30000, message: `${selector} on screen` }).toBe(true);
    return found;
}

/** Open the message box, type the task in it and press Send. */
async function typeTask(page, task) {
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    await ext.sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: "ML_OPEN_COMPOSER" }), tabId);
    const card = await frameWith(page, ".card-cmp-input");
    // The card's frame slides into its place, and a press meant for the box lands on the page while it does.
    let was = "";
    await expect.poll(async () => {
        const box = JSON.stringify(await card.locator(".card-cmp-input").boundingBox()), same = box !== "null" && box === was;
        was = box;
        return same;
    }, { intervals: [100], message: "the card has stopped moving" }).toBe(true);
    await card.locator(".card-cmp-input").click();
    await page.keyboard.type(task);
    await expect(card.locator(".card-cmp-input"), "the task as typed is in the box").toHaveValue(task);
    await card.locator(".card-foot").getByRole("button", { name: "Send" }).click();
    // Its Send looks like a card's approve button to YES below, so the next card is looked for once the box is gone.
    await expect(card.locator(".card-cmp-input"), "the task was sent").toHaveCount(0);
}

/** Press a card's answer with the mouse, once nothing holds it. */
async function press(card, selector) {
    const button = card.locator(selector);
    await expect(button).not.toHaveAttribute("aria-disabled", "true");
    await button.click();
}
const YES = ".card-foot .appr-btn.yes";
const NO = ".card-foot .appr-btn.no:not(.appr-deny-more)";

/** What the model was last sent as tool results, oldest first. */
const toolResults = () => fake.calls().at(-1).messages.filter((m) => m.role === "tool").map((m) => String(m.content));

/** Open the extension's chat page and the finished run in it, with its folded tool calls unfolded. */
async function openInChat(task) {
    const chat = await ext.context.newPage();
    await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
    await chat.locator(".chat-row[data-session]", { hasText: task }).click();
    await chat.locator(".chat-transcript .astreak-head").click();
    return chat;
}

/** One tool step of the transcript, the `nth` call of `tool`, opened. */
async function openStep(chat, tool, nth = 0) {
    const step = chat.locator(".chat-transcript .astep.tool").filter({ has: chat.locator(".tool-name", { hasText: new RegExp(`^${tool}$`) }) }).nth(nth);
    if (!/\bopen\b/.test(await step.getAttribute("class"))) await step.locator(".astep-head").click();
    return step;
}

/** The Markdown export, taken from the header's menu as a person takes it. */
async function exportMarkdown(chat) {
    await chat.getByRole("button", { name: "Session options" }).click();
    await chat.getByRole("menuitem", { name: "Export chat…" }).click();
    const dialog = chat.getByRole("dialog");
    await dialog.getByRole("radio", { name: /^Markdown/ }).check();
    const [download] = await Promise.all([chat.waitForEvent("download"), dialog.getByRole("button", { name: "Export" }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.md$/);
    return fs.readFileSync(await download.path(), "utf8");
}

// --- a proposed rule, accepted once, then what it covers and what it refuses; and the export afterwards ---

test("a person types a task, accepts the proposed policies, and the covered calls run with no card while the denied one is refused; the export says the same", async () => {
    test.setTimeout(120_000);
    const B = siteB.url;
    const LABELS = ["Go anywhere on the demo site", "Click on /user/", "Only Approve This Draft on the approvals page"];
    const rules = [
        { effect: "allow", when: `(c) => c.url.startsWith("${B}/")`, label: LABELS[0] },
        { effect: "allow", consumer: "act", when: `(c) => c.action === "click" && c.url.startsWith("${B}/user/")`, label: LABELS[1] },
        { effect: "deny", consumer: "act", when: `(c) => c.action === "click" && c.url.startsWith("${B}/user/approvals") && c.element.name !== "Approve This Draft"`, label: LABELS[2] },
    ];
    // Unlike any earlier run's in this browser, so the chat page lists one row of this name.
    const TASK = `approve the draft on the demo site (run ${Date.now()})`;
    const page = await openPage(siteA.url + "/");
    const base = fake.calls().length;
    fake.setScript([
        { tool: "propose_policy", args: { rules } },
        { tool: "navigate", args: { url: B + "/user/approvals" } },
        { tool: "click", args: { selector: "#approve" } },
        { tool: "click", args: { selector: "#delete" } },
        { content: "The draft is approved." },
    ]);
    await typeTask(page, TASK);

    const card = await frameWith(page, YES);
    await expect(card.locator("body")).toContainText("Accept these 3 policies?");
    await expect(card.locator(".rule-section")).toHaveCount(3);
    for (const [i, effect] of ["allow", "allow", "deny"].entries()) {
        const rule = card.locator(".rule-section").nth(i);
        await expect(rule.locator(".rule-effect")).toHaveText(effect);
        await expect(rule).toContainText(`"${LABELS[i]}"`);
    }
    expect(siteB.requests(), "nothing has been asked of the demo site while the card waits").toEqual([]);
    await press(card, YES);

    // The run can only reach its last answer if no further card waited for a person: nobody answers one.
    await frameWith(page, "text=The draft is approved.");
    expect(fake.calls().length - base).toBe(5);
    expect(page.url()).toBe(B + "/user/approvals");
    expect(siteB.log(), "the server saw the approve and never a delete").toEqual(["approve"]);
    expect(toolResults().at(-1)).toContain(`Refused by the policy "${LABELS[2]}"`);

    // The sidebar was off for this run, so the person reads it back on the chat page.
    const chat = await openInChat(TASK);
    const calls = ["propose_policy", "navigate", "click", "click"];
    await expect(chat.locator(".chat-transcript .astep.tool .tool-name")).toHaveText(calls);
    // Each step says in words how it was let through or stopped. The grant line is what this view draws for a covered call.
    const GRANT = "Reused a grant you approved";
    await expect((await openStep(chat, "propose_policy")).locator("code", { hasText: /^Added for this session/ })).toBeVisible();
    for (const step of [await openStep(chat, "navigate"), await openStep(chat, "click", 0)]) await expect(step.getByText(GRANT)).toBeVisible();
    const refusedStep = await openStep(chat, "click", 1);
    await expect(refusedStep.locator("code", { hasText: `Refused by the policy "${LABELS[2]}"` })).toBeVisible();
    await expect(refusedStep.getByText(GRANT)).toHaveCount(0);

    const md = await exportMarkdown(chat);
    const steps = md.split(/^(?=## )/m).filter((s) => s.startsWith("## Step "));
    expect(steps.map((s) => s.split("\n")[0])).toEqual(calls.map((tool, i) => `## Step ${i + 1} · ${tool}`));
    const [proposal, navigate, approve, refused] = steps;
    for (const label of LABELS) expect(proposal).toContain(label);
    expect(proposal).toContain("approved by user");
    expect(navigate).toContain("auto-approved");
    expect(approve).toContain('"selector": "#approve"');
    expect(approve).toContain("auto-approved");
    expect(approve).not.toContain("Refused by");
    expect(refused).toContain('"selector": "#delete"');
    expect(refused).toContain(`Refused by the policy "${LABELS[2]}"`);
    expect(refused).not.toContain("auto-approved");
    await chat.close();
    await page.close();
});

// --- no rule: each click is a card, and the person's two answers ---

test("with no rule each click asks: Deny leaves the page alone and tells the model, Approve clicks exactly once", async () => {
    test.setTimeout(120_000);
    const page = await openPage(siteB.url + "/user/approvals");
    await page.evaluate(() => {
        const n = (window.__clicks = { approve: 0, delete: 0 });
        for (const id of Object.keys(n)) document.getElementById(id).addEventListener("click", () => n[id]++);
    });
    const clicks = () => page.evaluate(() => window.__clicks);
    const base = fake.calls().length;
    fake.setScript([
        { tool: "click", args: { selector: "#delete" } },
        { tool: "click", args: { selector: "#approve" } },
        { content: "I left the draft in place and approved it." },
    ]);
    await typeTask(page, "tidy the drafts");

    const first = await frameWith(page, YES);
    await expect(first.locator("body")).toContainText("Agent wants to click #delete.");
    await expect(first.locator("body")).toContainText("The page calls it: button “Delete”.");
    expect(await clicks()).toEqual({ approve: 0, delete: 0 });
    await press(first, NO);

    await expect.poll(() => fake.calls().length - base, { timeout: 30000, message: "the model is asked again after the refusal" }).toBe(2);
    expect(toolResults().at(-1)).toMatch(/denied/i);
    const second = await frameWith(page, YES);
    await expect(second.locator("body")).toContainText("Agent wants to click #approve.");
    await expect(second.locator("body")).toContainText("The page calls it: button “Approve This Draft”.");
    expect(await clicks(), "the refused click never reached the page").toEqual({ approve: 0, delete: 0 });
    await press(second, YES);

    await frameWith(page, "text=I left the draft in place and approved it.");
    expect(await clicks()).toEqual({ approve: 1, delete: 0 });
    await expect.poll(() => siteB.log()).toEqual(["approve"]);
    await page.close();
});
