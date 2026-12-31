// chat-access-tab.spec.mjs — the session summary's Access tab on the extension's own chat page (docs/spec/SESSION_SUMMARY.md, "Access tab").
//
// The drawing is in the gallery and the read is unit-tested (tests/access-tab-read.test.mjs). Only the built extension
// has real policies: the worker's store, its change signal and the page's address. One session's own policy is stored the
// way a person stores one (a scripted `propose_policy` run whose card is approved), the global ones the way the policy
// page does (`POLICIES` from an extension page).
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const OWN = "Read the Python documentation";
const OWN_SOURCE = 'c.url.startsWith("https://docs.python.org/3/library/")';
const DENY = "Never reach tracker.example or its subdomains";
const SH = "git status in the project";
/** Set it to a folder to photograph the states (`ACCESS_SHOTS=<dir>`). */
const SHOTS = process.env.ACCESS_SHOTS;

let ext, fake, site, admin, own, bare, ids;

test.describe.configure({ mode: "default" });

/** `POLICIES` from an extension page, as the policy page sends it. */
async function policies(payload) {
    const r = await admin.evaluate((p) => chrome.runtime.sendMessage({ type: "POLICIES", payload: p }), payload);
    expect(r?.error).toBeUndefined();
    return r.data;
}
/** Add a global policy and give back its id (the answer is the whole policy view). */
async function addGlobal(p) {
    const seek = (v) => (v && typeof v === "object" ? (v.label === p.label && v.id ? v.id : Object.values(v).map(seek).find(Boolean)) : undefined);
    const id = seek(await policies({ op: "add", ...p }));
    expect(id).toBeTruthy();
    return id;
}

const chatUrl = (route = "") => `chrome-extension://${ext.extensionId}/chat.html${route}`;
const access = (key, id) => `#/s/${encodeURIComponent(key)}/summary/access${id ? `/${id}` : ""}`;

/** The chat page in a tab of its own, with page errors collected. */
async function openChat(route = "") {
    const page = await ext.context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(chatUrl(route));
    await page.locator(".chat").waitFor();
    return { page, errors };
}

/** The chat page taken to a session's address once its session list has arrived. */
async function openAt(key, route) {
    const chat = await openChat();
    await chat.page.locator(`.chat-row[data-session="${key}"]`).waitFor();
    await chat.page.evaluate((h) => { location.hash = h; }, route);
    return chat;
}

/** The rows drawn outside the built-in fold, by name. */
const listed = (page) => page.locator(".sum-access > .pol-row .row-name");

/** Run one scripted agent turn list on a fresh tab as the person does, approving its cards, and give back the session's key. */
async function seed(script, seen) {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    const base = fake.calls().length;
    fake.setScript(script);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    await ext.sw.evaluate((id) => { void globalThis.__mlStartUserRunForTest(id, { task: "do the task", surface: "hud" }, { approvalRouting: "both" }); }, tabId);
    await expect.poll(async () => {
        for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
        return fake.calls().length - base;
    }, { timeout: 40000 }).toBe(script.length);
    const chat = await openChat();
    const keys = () => chat.page.locator(".chat-row[data-session]").evaluateAll((els) => els.map((e) => e.dataset.session));
    await expect.poll(async () => (await keys()).filter((k) => !seen.includes(k)).length).toBe(1);
    const key = (await keys()).find((k) => !seen.includes(k));
    await chat.page.close();
    await page.close();
    return key;
}

test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    site = await startPageServer({});
    ext = await launchExtension();
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off" });
    admin = await ext.context.newPage();
    await admin.goto(`chrome-extension://${ext.extensionId}/popup.html`);
    bare = await seed([{ content: "done" }], []);
    own = await seed([{ tool: "propose_policy", args: { rules: [{ effect: "allow", when: `(c) => ${OWN_SOURCE}`, label: OWN }] } }, { content: "done" }], [bare]);
    ids = {
        deny: await addGlobal({ effect: "deny", label: DENY, source: '(c) => c.host === "tracker.example" || c.host.endsWith(".tracker.example") || c.host === "metrics.tracker-cdn.example"' }),
        sh: await addGlobal({ consumer: "sh", effect: "allow", label: SH, source: '(c) => c.argv.join(" ") === "git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders status --porcelain=v2"' }),
    };
});
test.afterAll(async () => {
    await ext?.close();
    await fake?.stop();
    await site?.stop();
});

// An address opened in a new tab names its session before the session list has come. Which comes first is a race, so several
// loads are tried.
test("an address opened cold, in a new tab, opens the summary page on Access", async () => {
    for (let i = 0; i < 6; i++) {
        const { page } = await openChat(access(own));
        await page.locator(`.chat-row[data-session="${own}"]`).waitFor({ state: "attached" });
        await expect(page.getByRole("dialog"), `load ${i + 1}`).toHaveCount(1, { timeout: 2000 });
        await page.close();
    }
});

test("on a phone the open tab's name is clear of the strip's fade", async () => {
    const { page } = await openAt(own, access(own));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("tab", { name: "Summary" }).click();
    await page.getByRole("tab", { name: "Access" }).click();
    await expect.poll(() => page.evaluate(() => {
        const strip = document.querySelector(".sum-tabs").getBoundingClientRect(), tab = document.querySelector("#sum-tab-access").getBoundingClientRect();
        return Math.round(strip.right - tab.right);
    })).toBeGreaterThanOrEqual(39);
    await page.close();
});

test("the address lists the session's own policy and the global ones, with the built-in ones folded away", async () => {
    const { page, errors } = await openAt(own, access(own));
    await expect(page.getByRole("tab", { name: "Access" })).toHaveAttribute("aria-selected", "true");
    await expect(listed(page)).toHaveText([OWN, DENY, SH]);
    const first = page.locator(".sum-access > .pol-row").first();
    await expect(first.locator(".row-chips")).toContainText("This session");
    await expect(first.getByRole("button", { name: "Code" })).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: "Built-in policies" })).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(".sum-empty")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("an address with a policy id shows that one with its code open, and Show all policies takes the id out of the address", async () => {
    const { page, errors } = await openAt(own, access(own, ids.deny));
    await expect(listed(page)).toHaveText([DENY]);
    const row = page.locator(".sum-access > .pol-row");
    await expect(row.getByRole("button", { name: "Code" })).toHaveAttribute("aria-expanded", "true");
    await expect(row.locator("pre.code")).toContainText("metrics.tracker-cdn.example");
    await page.getByRole("button", { name: "Show all policies" }).click();
    await expect(listed(page)).toHaveText([OWN, DENY, SH]);
    await expect.poll(() => page.url()).toBe(chatUrl(access(own)));
    expect(errors).toEqual([]);
    await page.close();
});

test("an unknown id says the policy no longer exists", async () => {
    const { page, errors } = await openAt(own, access(own, "pol-nothing"));
    await expect(page.locator(".sum-access .sum-empty")).toHaveText("This policy no longer exists.");
    await expect(page.locator(".sum-access .pol-row")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Show all policies" })).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("a policy added or removed while the tab is open is drawn without a reload", async () => {
    const { page, errors } = await openAt(own, access(own));
    await expect(listed(page)).toHaveText([OWN, DENY, SH]);
    await page.evaluate(() => { window.__sameDocument = true; });
    const label = "Ask before reading example.net";
    const id = await addGlobal({ effect: "ask", label, source: '(c) => c.host === "example.net"' });
    await expect(listed(page)).toHaveText([OWN, DENY, SH, label]);
    await policies({ op: "remove", id });
    await expect(listed(page)).toHaveText([OWN, DENY, SH]);
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

test("another tab and back to Access shows the whole list", async () => {
    const { page, errors } = await openAt(own, access(own, ids.sh));
    await expect(listed(page)).toHaveText([SH]);
    await page.getByRole("tab", { name: "Summary" }).click();
    await expect.poll(() => page.url()).toBe(chatUrl(`#/s/${encodeURIComponent(own)}/summary`));
    await page.getByRole("tab", { name: "Access" }).click();
    await expect(listed(page)).toHaveText([OWN, DENY, SH]);
    await expect(page.getByRole("button", { name: "Show all policies" })).toHaveCount(0);
    await expect.poll(() => page.url()).toBe(chatUrl(access(own)));
    expect(errors).toEqual([]);
    await page.close();
});

test("Back after closing the page does not open it again", async () => {
    const { page, errors } = await openChat();
    await page.locator(`.chat-row[data-session="${own}"]`).click();
    await expect.poll(() => page.url()).toBe(chatUrl(`#/s/${encodeURIComponent(own)}`));
    await page.evaluate((h) => { location.hash = h; }, access(own, ids.deny));
    await expect(listed(page)).toHaveText([DENY]);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => page.url()).toBe(chatUrl(`#/s/${encodeURIComponent(own)}`));
    await page.goBack();
    await expect.poll(() => page.url()).toBe(chatUrl(`#/s/${encodeURIComponent(own)}`));
    // The address has been read once it and the view agree; a reopened page would be drawn by the next frame.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a session with no policies of its own says so and still lists the others", async () => {
    const { page, errors } = await openAt(bare, access(bare));
    await expect(page.locator(".sum-access > .sum-empty")).toHaveText("This session has no policies of its own.");
    await expect(listed(page)).toHaveText([DENY, SH]);
    expect(errors).toEqual([]);
    await page.close();
});

// Two policies share a label, and the card's line quotes it: only the id on the record says which one is meant.
test("a policy's name on a card opens that policy on the Access tab, by click and by keyboard", async () => {
    const label = "never reach data.example";
    const broken = '(c) => c.hostt === "data.example"';
    const add = async (source) => (await policies({ op: "add", effect: "deny", label, source })).global.find((p) => p.source === source).id;
    const added = [await add('(c) => c.host === "unrelated.example"'), await add(broken)];
    const asker = await ext.context.newPage();
    await asker.goto(site.url + "/");
    await waitForMl(asker);
    fake.setScript([{ tool: "fetch_url", args: { url: "https://data.example/fares.json" } }, { content: "done" }]);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, asker.url());
    await ext.sw.evaluate((id) => { void globalThis.__mlStartUserRunForTest(id, { task: "read the fares", surface: "hud" }, { approvalRouting: "both" }); }, tabId);
    const gates = () => ext.sw.evaluate(() => globalThis.__mlApprovals.list());
    await expect.poll(async () => (await gates()).length).toBe(1);

    const { page, errors } = await openChat();
    await page.locator(".chat-row[data-session]").filter({ hasText: "read the fares" }).click();
    const name = page.locator(".appr-askwhy").getByRole("button", { name: `Show policy ${label}` });
    const shown = page.locator(".sum-access > .pol-row");
    const shot = async (state) => {
        if (!SHOTS) return;
        for (const scheme of ["dark", "light"]) {
            await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
            await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a.effect.getTiming().iterations !== Infinity).length)).toBe(0);
            await page.waitForTimeout(600);
            await page.screenshot({ path: `${SHOTS}/chat-${state}-${scheme}.png` });
        }
    };
    await expect(name).toHaveText(label);
    await shot("link");
    await name.hover();
    await shot("link-hover");
    await name.click();
    await expect(page.getByRole("tab", { name: "Access" })).toHaveAttribute("aria-selected", "true");
    await expect(shown).toHaveCount(1);
    await expect(shown.locator("pre.code")).toContainText("c.hostt");
    await expect(page.getByRole("button", { name: "Show all policies" })).toBeVisible();
    await shot("one");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await name.focus();
    await page.keyboard.press("Enter");
    await expect(shown.locator("pre.code")).toContainText("c.hostt");
    // The key opened the policy and answered nothing: the card still waits.
    expect((await gates()).length).toBe(1);

    for (const g of await gates()) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, false), g.key);
    for (const id of added) await policies({ op: "remove", id });
    expect(errors).toEqual([]);
    await page.close();
    await asker.close();
});

test("photographs of the tab", async () => {
    test.skip(!SHOTS, "set ACCESS_SHOTS to a folder to photograph the tab");
    test.setTimeout(120000);
    const sizes = [{ name: "390-light", width: 390, height: 844, scheme: "light", touch: true }, { name: "1100-dark", width: 1100, height: 800, scheme: "dark", touch: false }];
    for (const s of sizes) {
        const gone = await addGlobal({ effect: "ask", label: "soon deleted", source: "(c) => false" });
        await policies({ op: "remove", id: gone });
        const states = [["list", own, access(own)], ["one", own, access(own, ids.deny)], ["deleted", own, access(own, gone)], ["none-own", bare, access(bare)], ["builtin", own, access(own)]];
        for (const [state, key, route] of states) {
            const { page } = await openChat();
            await page.setViewportSize({ width: s.width, height: s.height });
            await page.emulateMedia({ colorScheme: s.scheme, reducedMotion: "reduce" });
            const cdp = await ext.context.newCDPSession(page);
            await page.locator(`.chat-row[data-session="${key}"]`).waitFor({ state: "attached" });
            await page.evaluate((h) => { location.hash = h; }, route);
            await page.locator(".sum-access :is(.pol-row, .sum-empty)").first().waitFor();
            // Opened before touch is emulated: the emulation swallows a mouse click.
            if (state === "builtin") await page.getByRole("button", { name: "Built-in policies" }).click();
            // After the navigation: an extension page starts in a fresh renderer, which drops touch emulation.
            if (s.touch) {
                await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
                await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            }
            // The page inside the card scrolls: grow the window until all of it is on screen.
            const over = () => page.locator(".sum-page").evaluate((e) => e.scrollHeight - e.clientHeight);
            await expect.poll(async () => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length)).toBe(0);
            await page.screenshot({ path: `${SHOTS}/${s.name}-${state}.png` });
            const more = await over();
            if (more > 0) {
                await page.setViewportSize({ width: s.width, height: s.height + more + 40 });
                await page.screenshot({ path: `${SHOTS}/${s.name}-${state}-full.png` });
            }
            const small = await page.locator(".sum-page :is(button, summary, a):visible").evaluateAll((els) => els.map((e) => ({ name: e.getAttribute("aria-label") || e.textContent.trim().slice(0, 30), w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) })).filter((b) => b.h < 44 || b.w < 44));
            const wide = await page.locator(".sum-page").evaluate((e) => e.scrollWidth - e.clientWidth);
            console.log(s.name, state, "sideways", wide, s.touch ? `under44 ${JSON.stringify(small)}` : "");
            await page.close();
        }
    }
});
