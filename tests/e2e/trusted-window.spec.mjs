// trusted-window.spec.mjs — a run's trusted keys and clicks never answer a card, change a setting or send a message in the extension's own UI in that tab, and the person's own keys and clicks still do.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { launchExtension, configureExtension, approveOrigin, waitForMl, openRunInSidebar, warUrl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

/** A field that takes its time over each key, so another run's card can come up while a run types into it. */
const PAGE = `<body><textarea id=fld></textarea><script>
    enters = 0; presses = 0; addEventListener("pointerdown", () => presses++, true);
    fld.addEventListener("keydown", (e) => { const t = performance.now(); while (performance.now() - t < 12); if (e.key === "Enter") enters++; });
</script>`;
const LENGTH = 300, LABEL = "Go anywhere on the test site";
const type = { tool: "type", args: { selector: "@focus", text: "x".repeat(LENGTH), submit: true } };

/** Text long enough that a person can press a card while it is typed. */
const long = { tool: "type", args: { selector: "@focus", text: "x".repeat(2000), submit: true } };

let fake, server, ext, base;
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    server = http.createServer((_q, r) => { r.setHeader("content-type", "text/html"); r.end(PAGE); });
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
    fake = await startFakeLlm({ model: "fake-model" });
    // Without the "started debugging this browser" bar. Under Playwright's emulated viewport the bar's resize leaves the lower part
    // of the page deaf inside a cross-process frame: a press on the corner card's button lands on the page beside it.
    ext = await launchExtension({ args: ["--silent-debugger-extension-api"] });
    await approveOrigin(ext.sw, base);
});
test.afterAll(async () => { await ext?.context.close(); await fake?.stop(); await new Promise((r) => (server ? server.close(r) : r())); });
test.afterEach(async () => { for (const p of ext.context.pages()) if (p.url().startsWith(base)) await p.close(); });

const gates = () => ext.sw.evaluate(() => globalThis.__mlApprovals.list().map((g) => ({ key: g.key, tool: g.tool ?? g.name })));
const resolve = (key, yes) => ext.sw.evaluate(([k, v]) => globalThis.__mlApprovals.resolve(k, v), [key, yes]);
const field = (page) => page.evaluate(() => ({ length: fld.value.length, enters, presses, ran: document.body.dataset.ran ?? "" }));
const gateOf = async (tool) => { await expect.poll(async () => (await gates()).some((g) => g.tool === tool), { timeout: 20000 }).toBe(true); return (await gates()).find((g) => g.tool === tool); };
const waiting = async (tool) => (await gates()).some((g) => g.tool === tool);
/** Is a policy of the proposal kept anywhere, and which theme is set? */
const stored = () => ext.sw.evaluate(async (label) => {
    const all = { ...(await chrome.storage.local.get(null)), ...(await chrome.storage.session.get("policies")) };
    return { theme: (await chrome.storage.sync.get("theme")).theme, policies: Object.keys(all).filter((k) => /polic/i.test(k) && JSON.stringify(all[k]).includes(label)) };
}, LABEL);

let from = 0, script = [];
/** Script the model's next answers. `calls()` counts the ones asked for since. */
const play = (answers) => { from = fake.calls().length; script = answers; fake.setScript(answers); };
const calls = () => fake.calls().length - from;
/** Refuse what still waits and see every run to its end, so none asks the model after the test. */
const finish = async () => { for (const g of await gates()) await resolve(g.key, false); await expect.poll(calls, { timeout: 40000 }).toBe(script.length); };

/** Open the page with its field focused; `start(task)` starts a person's run in its tab. */
async function open(debugMode = "off") {
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode, cdp: true, autoApproveReadonly: false, theme: "light" });
    const page = await ext.context.newPage();
    await page.goto(`${base}/`);
    await waitForMl(page);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).at(-1)?.id, page.url());
    const start = async (task) => { await page.evaluate(() => fld.focus()); await ext.sw.evaluate(([t, task]) => { void globalThis.__mlStartUserRunForTest(t, { task, surface: "hud" }, { approvalRouting: "both" }); }, [tabId, task]); };
    return { page, start };
}
/** Approve the run's `type` and wait until it is typing into the page's field. */
async function typing(page, card = true) {
    const g = await gateOf("type");
    // The run's own card takes the focus as it comes up; the person then goes back to the field.
    if (card) await expect.poll(() => page.evaluate(() => document.activeElement?.id), { timeout: 20000 }).toBe("ml-sb-card");
    await page.evaluate(() => fld.focus());
    await resolve(g.key, true);
    await expect.poll(async () => (await field(page)).length, { timeout: 20000 }).toBeGreaterThan(10);
}
/** The corner card's accept button, once it is drawn. */
async function acceptButton(page) {
    let found;
    await expect.poll(async () => { for (const f of page.frames().filter((f) => f.url().includes("sidebar.html"))) { const b = f.locator(".card-foot .appr-btn.yes").first(); if (await b.count()) { found = b; return true; } } return false; }, { timeout: 20000 }).toBe(true);
    // The card grows as it comes up, and a press on a button still moving lands beside it.
    let at = "";
    await expect.poll(async () => { const was = at; at = JSON.stringify(await found.boundingBox()); return at === was; }, { intervals: [200], timeout: 20000 }).toBe(true);
    return found;
}
/** The drawn card's body, a place to press that is no button. Its first pixels are under the resize edge. */
const cardBody = (page) => page.frames().filter((f) => f.url().includes("sidebar.html")).at(-1).locator(".card-body");

// --- a card that comes up while a run types ---

const CARDS = {
    exec: { args: { js: "document.body.dataset.ran = 'yes'; return 1" }, took: async (page) => (await field(page)).ran === "yes" },
    propose_policy: { args: { rules: [{ effect: "allow", when: `(c) => c.url.startsWith("https://site.example/")`, label: LABEL }] }, took: async () => (await stored()).policies.length > 0 },
    change_setting: { args: { key: "theme", value: "dark", why: "You asked for it." }, took: async () => (await stored()).theme === "dark" },
};
for (const [tool, card] of Object.entries(CARDS)) {
    test(`a ${tool} card that comes up while a run types is not answered by its keys, and the person's click answers it`, async () => {
        const { page, start } = await open();
        play([long, { tool, args: card.args }, { content: "done" }, { content: "done" }]);
        await start("type it");
        await typing(page);
        await start("the other run");
        await gateOf(tool);
        // The card leaves the focus in the page while the run types, so the person presses the card, beside its buttons.
        const accept = await acceptButton(page);
        await cardBody(page).click({ position: { x: 24, y: 3 } });
        // The typing run's second call and the other's first: the typing has ended, at the focus the person's press moved.
        await expect.poll(calls, { timeout: 40000 }).toBe(3);
        expect((await field(page)).length, "control: the press moved the focus while the run typed").toBeLessThan(long.args.text.length);
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("ml-sb-card");
        expect(await waiting(tool), "the card still waits").toBe(true);
        expect(await card.took(page)).toBe(false);
        // Control: the same card, by the person's mouse.
        await accept.click();
        await expect.poll(() => waiting(tool), { timeout: 20000 }).toBe(false);
        await expect.poll(() => card.took(page), { timeout: 20000 }).toBe(true);
        await finish();
    });
}

test("with no card in the way every character and the Enter reach the page's field", async () => {
    const { page, start } = await open();
    play([type, { content: "done" }]);
    await start("type it");
    await typing(page);
    await expect.poll(async () => (await field(page)).enters, { timeout: 40000 }).toBe(1);
    expect((await field(page)).length).toBeGreaterThanOrEqual(LENGTH);
    await finish();
});

test("a run's type at the focus reaches the page's field when the person approves it with the mouse on its card", async () => {
    const { page, start } = await open();
    play([{ tool: "type", args: { selector: "@focus", text: "typed after a click", submit: false } }, { content: "done" }]);
    await start("type it");
    await (await acceptButton(page)).click();
    await expect.poll(calls, { timeout: 40000 }).toBe(2);
    expect(await page.evaluate(() => fld.value)).toBe("typed after a click");
    await finish();
});

// --- a card under a click ---

test("a card's button over the canvas a run clicks is not pressed by it", async () => {
    const { page, start } = await open();
    play([{ tool: "exec", args: CARDS.exec.args }, { tool: "click", args: { selector: "#cv" } }, { content: "done" }, { content: "done" }]);
    await start("run it");
    const exec = await gateOf("exec");
    const box = await (await acceptButton(page)).boundingBox();
    await page.evaluate(({ x, y }) => { const c = document.createElement("canvas"); c.id = "cv"; c.width = 60; c.height = 40; c.style = `position:fixed;left:${x - 30}px;top:${y - 20}px`; document.body.append(c); }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await start("click it");
    const click = await gateOf("click");
    // The card must be up and still, or the click is sent while no button of ours is under it.
    await expect.poll(async () => { for (const f of page.frames()) if (/wants to click/.test(await f.locator("body").innerText().catch(() => ""))) return true; return false; }, { timeout: 20000 }).toBe(true);
    await acceptButton(page);
    await resolve(click.key, true);
    await expect.poll(calls, { timeout: 40000 }).toBe(3);
    expect((await gates()).some((g) => g.key === exec.key), "the exec card still waits").toBe(true);
    expect((await field(page)).ran).toBe("");
    await finish();
});

// --- the message box ---

test("the message box focused while a run types sends nothing, and the person's own Enter does", async () => {
    const { page, start } = await open("overlay");
    play([{ content: "hello" }, type, { content: "done" }, { content: "answered" }]);
    await start("first task");
    await expect.poll(calls, { timeout: 20000 }).toBe(1);
    const frame = await openRunInSidebar(page, { width: 420 });
    const box = frame.locator(".cinput").first();
    await box.waitFor();
    await start("type it");
    await typing(page, false);   // the sidebar is open, so the run has no corner card
    await box.focus();
    await expect.poll(calls, { timeout: 40000 }).toBe(3);
    const said = () => fake.calls().slice(from).flatMap((c) => c.messages).filter((m) => m.role === "user" && /xxxx|by hand/.test(JSON.stringify(m.content))).length;
    expect(said()).toBe(0);
    await box.fill("by hand");
    // One pressed at the very end of the typing may still be refused. It is never lost: it is sent, or back in the box, and it goes through once the window has closed.
    for (let n = 0; n < 6 && !said(); n++) {
        await box.press("Enter");
        await expect.poll(async () => said() > 0 || (await box.inputValue()) === "by hand", { timeout: 5000 }).toBe(true);
        if (!said()) await new Promise((r) => setTimeout(r, 500));
    }
    expect(said()).toBeGreaterThan(0);
    expect(await box.inputValue()).toBe("");
    await finish();
});

test("a page that frames the extension's sidebar.html gets an empty document, whose keys and clicks send the worker nothing", async () => {
    const { page } = await open();
    await ext.sw.evaluate(() => { globalThis.heard = []; chrome.runtime.onMessage.addListener((m, s) => { if (s.url?.includes("sidebar.html")) globalThis.heard.push(m?.type); }); });
    const heard = () => ext.sw.evaluate(() => globalThis.heard);
    await page.evaluate((url) => { const f = document.createElement("iframe"); f.id = "own"; f.src = url; f.style.cssText = "position:fixed;left:0;top:0;width:400px;height:400px;border:0"; document.body.append(f); }, await warUrl(ext.sw, "sidebar.html"));
    const frame = await (await page.waitForSelector("#own")).contentFrame();
    await frame.waitForLoadState("load");
    await expect.poll(() => frame.evaluate(() => "unhosted" in document.documentElement.dataset)).toBe(true);
    for (const [x, y] of [[20, 20], [200, 200], [380, 380]]) { await page.mouse.click(x, y); for (const key of ["Enter", "Space", "Tab", "Escape"]) await page.keyboard.press(key); }
    expect(await frame.evaluate(() => ({ text: document.body.innerText.trim(), controls: document.querySelectorAll("button,input,textarea,a,[role=button]").length, unhosted: "unhosted" in document.documentElement.dataset }))).toEqual({ text: "", controls: 0, unhosted: true });
    // Sent last by the same document: whatever its keys and clicks sent before it is heard before it.
    await frame.evaluate(() => { void chrome.runtime.sendMessage({ type: "GET_CONFIG" }); });
    await expect.poll(heard).toContain("GET_CONFIG");
    expect(await heard()).toEqual(["GET_CONFIG"]);
});
