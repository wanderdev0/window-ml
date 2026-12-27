// focus-restore.spec.mjs — the corner card borrows PAGE focus while an approval prompt is up (so Enter/Esc
// drive it) and must HAND IT BACK when the approval resolves. Without that, a HUD-driven run's next
// `type("@focus")` (and its precheck) reads the card (#ml-sb-card) instead of the field/canvas the run was
// working on — the "isn't a text field or canvas" wasted-retries bug. Only a real browser has cross-iframe
// focus + the real content-script shell, so this is an e2e; the agent is the deterministic fake-LLM.
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

let ext, fake, site;

// One browser is shared by every test below (beforeAll), so they run in order in ONE worker even though the
// suite is fullyParallel.
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    site = await startPageServer({});
    ext = await launchExtension();
    await configureExtension(ext.sw, {
        chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model",
        modelFilter: "", debugMode: "off",       // off-mode → the corner CARD hosts the approval (the focus-borrower)
        autoApproveReadonly: false,               // force the exec gate open so the card actually shows an approval
    });
});

test.afterAll(async () => {
    await ext?.close();
    await fake?.stop();
    await site?.stop();
});

const activeId = (page) => page.evaluate(() => document.activeElement && document.activeElement.id);

test("the card returns focus to the page element after an approval resolves", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);

    // A focusable page element the "run" is notionally working on — focus it, like a field/canvas mid-run.
    await page.evaluate(() => {
        const i = document.createElement("input");
        i.id = "field";
        document.body.appendChild(i);
        i.focus();
    });
    expect(await activeId(page)).toBe("field");

    // One gated action (a mutating exec — requiresApproval, never auto-approved here). It doesn't touch #field's
    // focus, so the ONLY thing that moves focus is the card borrowing it. The run is one the PERSON started (as the
    // Commander does): only such a run's gate borrows focus, a site's never does (SITE_ACCESS_SLICE3.md, Q15).
    // approvalRouting "both" keeps the UI (so the card shows + grabs focus) while also listing the gate on the SW
    // channel (so we can read hash/seq).
    fake.setScript([
        { tool: "exec", args: { js: "document.title = 'RAN'; 'ok'" } },
        { content: "Done." },
    ]);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    await ext.sw.evaluate(({ tabId }) => globalThis.__mlStartUserRunForTest(tabId, { task: "set the title with exec", surface: "hud" }, { approvalRouting: "both" }), { tabId });

    // The card mounts + borrows focus when the approval appears → focus leaves #field for the card host.
    await expect.poll(() => activeId(page), { timeout: 15000 }).not.toBe("field");
    expect(await activeId(page)).toBe("ml-sb-card");   // the corner card host now holds focus

    // Resolve through the UI PATH (the card sends its decision to the shell) — NOT the SW channel, because the
    // focus-restore lives in the shell's approval handler. Click the card's own Approve, as a person does: the card
    // reaches the shell only over its private port, so nothing posted from a test (or a page) stands in for it.
    const [gate] = await ext.sw.evaluate(() => globalThis.__mlApprovals.list());
    expect(gate.tool).toBe("exec");
    const cardFrame = page.frames().find(f => f.url().includes("sidebar.html"));
    expect(cardFrame, "the card iframe is present").toBeTruthy();
    await cardFrame.locator(".appr-btn.yes:not(.remember)").click();

    // THE ASSERTION: focus is handed back to #field, so the run's next @focus/type would target the page.
    await expect.poll(() => activeId(page), { timeout: 15000 }).toBe("field");
    await expect.poll(() => fake.calls().length, { timeout: 15000 }).toBe(2);   // the second step answers "Done."
});

/** A page with `ids` as fields, the first focused, and its tab's id. */
async function pageWith(ids) {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    await page.evaluate((ids) => { for (const id of ids) document.body.appendChild(Object.assign(document.createElement("input"), { id })); document.getElementById(ids[0]).focus(); }, ids);
    expect(await activeId(page)).toBe(ids[0]);
    return { page, tabId: await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).at(-1)?.id, page.url()) };
}

const startRun = (tabId) => ext.sw.evaluate((t) => { void globalThis.__mlStartUserRunForTest(t, { task: "set the title with exec", surface: "hud" }, { approvalRouting: "both" }); }, tabId);

test("an approval answered elsewhere gives the focus back, and the next key goes to the page's field", async () => {
    const { page, tabId } = await pageWith(["field"]);
    const before = fake.calls().length;
    fake.setScript([{ tool: "exec", args: { js: "document.title = 'RAN'; 'ok'" } }, { content: "Done." }]);
    await startRun(tabId);
    await expect.poll(() => activeId(page), { timeout: 15000 }).toBe("ml-sb-card");
    const [gate] = await ext.sw.evaluate(() => globalThis.__mlApprovals.list());
    await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), gate.key);
    await expect.poll(() => activeId(page), { timeout: 15000 }).toBe("field");
    await expect.poll(() => fake.calls().length - before, { timeout: 15000 }).toBe(2);
    await page.keyboard.type("x");
    expect(await page.evaluate(() => document.getElementById("field").value)).toBe("x");
    await page.close();
});

test("an answer on the card moves no focus the page's other field has taken since", async () => {
    const { page, tabId } = await pageWith(["field", "other"]);
    const before = fake.calls().length;
    fake.setScript([{ tool: "exec", args: { js: "document.title = 'RAN'; 'ok'" } }, { content: "Done." }]);
    await startRun(tabId);
    await expect.poll(() => activeId(page), { timeout: 15000 }).toBe("ml-sb-card");
    await page.locator("#other").click();
    expect(await activeId(page)).toBe("other");
    // The answer comes from the card with the focus left where it is, as when its press and another run's click meet.
    const card = page.frames().find((f) => f.url().includes("sidebar.html"));
    await expect(card.locator(".appr-btn.hold")).toHaveCount(0);
    await card.evaluate(() => { document.querySelector(".appr-btn.yes:not(.remember)").click(); });
    await expect.poll(() => fake.calls().length - before, { timeout: 15000 }).toBe(2);
    expect(await activeId(page)).toBe("other");
    await page.close();
});

for (const by of ["Enter", "a click"])
    test(`fetch_url approved on the card by ${by}: the focus goes back at once, and Chrome's permission is asked for with the person's press still counted`, async () => {
        const { page, tabId } = await pageWith(["field"]);
        const before = fake.calls().length;
        fake.setScript([{ tool: "fetch_url", args: { url: `${site.url.replace("127.0.0.1", "localhost")}/?${by.length}` } }, { content: "Done." }]);
        await startRun(tabId);
        await expect.poll(() => activeId(page), { timeout: 15000 }).toBe("ml-sb-card");
        const card = page.frames().find((f) => f.url().includes("sidebar.html"));
        const yes = card.locator(".card-foot .appr-btn.yes:not(.remember)");
        await expect(yes).toBeVisible();
        // Chrome's own prompt cannot be pressed from here, so the call is held open and read: what it needs is the press.
        await card.evaluate(() => { chrome.permissions.request = () => { window.__asked = { active: navigator.userActivation.isActive }; return new Promise((r) => { window.__let = () => r(true); }); }; });
        await expect(card.locator(".appr-btn.hold")).toHaveCount(0);
        if (by === "Enter") { await card.locator(".card-head").first().click(); await page.keyboard.press("Enter"); } else await yes.click();
        await expect.poll(() => card.evaluate(() => window.__asked ?? null), { timeout: 5000 }).toEqual({ active: true });
        await expect.poll(() => activeId(page), { timeout: 5000 }).toBe("field");
        expect(fake.calls().length - before, "the answer went out before the prompt was over").toBe(1);
        await card.evaluate(() => window.__let());
        await expect.poll(() => fake.calls().length - before, { timeout: 15000 }).toBe(2);
        await page.close();
    });

test("a gate of a run a SITE started takes no focus: Enter in the page's own field approves nothing (Q15)", async () => {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    await page.evaluate(() => { const i = Object.assign(document.createElement("input"), { id: "field" }); document.body.appendChild(i); i.focus(); });
    const before = fake.calls().length;
    fake.setScript([{ tool: "exec", args: { js: "document.title = 'RAN'; 'ok'" } }, { content: "Done." }]);
    const runDone = page.evaluate(() => window.ml.agent("set the title with exec", { env: false, approvalRouting: "both" }).catch(() => {}));
    await expect.poll(async () => (await ext.sw.evaluate(() => globalThis.__mlApprovals.list())).length, { timeout: 15000 }).toBe(1);
    await page.waitForTimeout(600);
    expect(await activeId(page), "the site's gate took focus").toBe("field");
    for (let i = 0; i < 5; i++) { await page.keyboard.press("Enter"); await page.waitForTimeout(80); }
    expect(fake.calls().length - before, "Enter in the page approved the site's gate").toBe(1);
    const [gate] = await ext.sw.evaluate(() => globalThis.__mlApprovals.list());
    expect(gate?.tool, "the gate is still open").toBe("exec");
    await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, false), gate.key);
    await runDone;   // the denied gate lets the run answer and END before the test does
});
