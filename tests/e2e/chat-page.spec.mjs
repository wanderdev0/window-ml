// THE CHAT PAGE AS AN EXTENSION TAB, over the REAL local runtime: `chat.html` talking to the background's session
// index through the `ml-sessions` port (docs/spec/CHAT_PAGE.md slice 3). The web spec beside this one drives the same
// app against a fake host; this one proves the wiring that only a real browser has — the port, the worker's index,
// and a command that reaches another tab's page.
import { test, expect } from "./fake-log-fixture.mjs";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launchExtension, configureExtension, waitForMl, pageSessionKeyOf, watchSessionEvents, fillCodeMirror, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

/** The chat page, open in its own tab, with page errors failing the test. */
async function openChatPage(ext) {
    const page = await ext.context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${ext.extensionId}/chat.html`);
    await page.locator(".chat").waitFor();
    return { page, errors };
}

test("a page's own chat appears in the extension's chat page, and can be answered from it", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        fake.setScript([{ content: "the first answer" }, { content: "the second answer" }]);

        const { page: chat, errors } = await openChatPage(ext);
        // This browser is a runtime like any other, named and reported by the worker rather than assumed by the page.
        await expect(chat.locator(".chat-rt", { hasText: "This browser" })).toBeVisible();

        // A chat started on an ordinary page, the way a person would from the console.
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const hash = await site1.evaluate(async () => {
            const c = window.ml.createChat({});
            await c.chat("what is a service worker?");
            return c.hash;
        });

        const row = chat.locator(`.chat-row[data-session="local:${pageSessionKeyOf(new URL(site.url).origin, hash)}"]`);
        await expect(row).toBeVisible();
        await row.click();
        // This waits for the worker's first delivery of the session to the page, the same wait the window-ml: link row
        // below bounds with FIRST_DELIVERY_MS (loaded runners have taken over 5 s for it); on a timeout it says how far
        // the session got.
        try { await expect(chat.locator(".chat-main")).toContainText("the first answer", { timeout: FIRST_DELIVERY_MS }); }
        catch (e) { throw new Error(`${e.message}\n${await sessionArrival(ext, chat, pageSessionKeyOf(new URL(site.url).origin, hash))}`); }

        // Answering from the chat page: the command crosses the worker to the page that holds the session, and the
        // transcript changes because the runtime reported the turn, not because the composer assumed it.
        await chat.locator(".composer .cinput").fill("and a shared worker?");
        await chat.locator(".composer .cinput").press("Enter");
        await expect(chat.locator(".chat-main")).toContainText("the second answer");
        await expect.poll(() => fake.calls().length).toBe(2);
        expect(fake.calls()[1].messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);

        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

// --- opening the chat page from another surface: the popup's buttons, a link on the HUD card (OPEN_CHAT_PAGE) ---

test("the popup opens the chat page, and opening it again focuses the one that is already there, a chat open in it or not", async () => {
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: "http://127.0.0.1:1/", apiKey: "", apiFormat: "openai", model: "m" });
        const url = `chrome-extension://${ext.extensionId}/chat.html`;
        const popup = await ext.context.newPage();
        await popup.goto(`chrome-extension://${ext.extensionId}/popup.html`);

        await popup.locator("#openChat").click();
        await expect.poll(() => ext.context.pages().filter((p) => p.url() === url).length).toBe(1);

        // A second click focuses the open one: two chat pages would each hold their own port and scroll position.
        // The popup closes itself on success, so the wait is on the context rather than on that page.
        const popup2 = await ext.context.newPage();
        await popup2.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        await popup2.locator("#openChat").click();
        await expect.poll(() => ext.context.pages().filter((p) => p.url().endsWith("popup.html")).length).toBe(0);
        expect(ext.context.pages().filter((p) => p.url() === url).length).toBe(1);

        // With a chat OPEN its route is in the hash (`chat.html#/…`), and an exact-URL lookup missed the page and
        // opened a second one. Still one page.
        const chat = ext.context.pages().find((p) => p.url() === url);
        await chat.evaluate(() => { location.hash = "#/session/local/abc"; });
        const popup3 = await ext.context.newPage();
        await popup3.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        await popup3.locator("#openChat").click();
        await expect.poll(() => ext.context.pages().filter((p) => p.url().endsWith("popup.html")).length).toBe(0);
        expect(ext.context.pages().filter((p) => p.url().startsWith(url)).length, "the open chat page is reused").toBe(1);
    } finally { await ext.context.close(); }
});

test("a Cmd or Ctrl-click on a changed file in the sidebar opens the chat page with its files panel at that file; again, in the page already open", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        fake.setScript([
            { tool: "python_exec", args: { code: "for n in ('one', 'two'):\n    with open(f'/files/agent/{n}.txt', 'w') as f:\n        f.write(n + ' here\\n')" } },
            { content: "done" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "write two files", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 60000 }).toBe(2);

        const frame = await openRunInSidebar(page, { task: "write two files" });
        // The final answer settling is the transcript at rest, so nothing moves while Playwright aims (a click while it
        // streams has its own row below). The worker's delivery to a newly opened chat page has taken over 5 s on loaded
        // runners (FIRST_DELIVERY_MS).
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("done", { timeout: FIRST_DELIVERY_MS });
        const row = frame.locator(".stedits");
        if (!await row.count()) await frame.locator(".astep.tool").first().click();
        await row.getByText(/2 files/).click();
        const base = `chrome-extension://${ext.extensionId}/chat.html`;
        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(base));
        await frame.locator(".stedits-path", { hasText: "agent/one.txt" }).click({ modifiers: ["ControlOrMeta"] });
        try { await expect.poll(() => chats().length, { timeout: FIRST_DELIVERY_MS }).toBe(1); }
        catch (e) { throw new Error(`${e.message}\ncontext pages: ${JSON.stringify(ext.context.pages().map((p) => p.url()))}`); }
        const chat = chats()[0];
        await expect(chat.locator(".fp-target .fp-name")).toHaveText("one.txt", { timeout: 20000 });
        const at = chat.url();
        expect(decodeURIComponent(at), "the session and nothing of the path").toMatch(/chat\.html#\/s\/local:[\w-]+$/);

        // The page is open now: the second click reaches it down the port it already holds, at the same address.
        await chat.keyboard.press("Escape");
        await page.bringToFront();
        await frame.locator(".stedits-path", { hasText: "agent/two.txt" }).click({ modifiers: ["ControlOrMeta"] });
        await expect(chat.locator(".fp-target .fp-name")).toHaveText("two.txt", { timeout: 20000 });
        expect(chats().length, "the open chat page is reused").toBe(1);
        expect(decodeURIComponent(chat.url()), "the same session").toBe(decodeURIComponent(at));   // the page writes the key encoded, the worker does not
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

/**
 * A run whose python step changed two files and whose final answer is streaming: 12 lines are out, and `more(beat…)`
 * lets the rest go when the test says. The sidebar is open on it with the edits row opened, at rest and following.
 */
async function openStreamingEdits(rest) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    let more;
    const held = new Promise((r) => { more = r; });
    const close = async () => { more(); await ext.context.close(); await fake.stop(); await site.stop(); };
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        fake.setScript([
            { tool: "python_exec", args: { code: "for n in ('one', 'two'):\n    with open(f'/files/agent/{n}.txt', 'w') as f:\n        f.write(n + ' here\\n')" } },
            // Enough lines to overflow the panel, so the transcript is following the bottom when the rest lands.
            { emit: [...streamedLines(0, 12), { kind: "pause", until: held }, ...rest, { kind: "pause", ms: 60000 }] },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "write two files", hud: "quiet", surface: "overlay", stream: true }, { approvalRouting: "both" }), tabId);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 60000 }).toBe(2);

        const frame = await openRunInSidebar(page, { task: "write two files" });
        const answer = frame.locator(".msg.asst.streaming");
        await expect(answer).toContainText("line 11", { timeout: FIRST_DELIVERY_MS });
        const row = frame.locator(".stedits");
        if (!await row.count()) await frame.locator(".astep.tool").first().click();
        await row.getByText(/2 files/).click();
        const name = frame.locator(".stedits-path", { hasText: "agent/one.txt" });
        /** Resolves once the name has not moved for half a second: the follow's smooth scroll is over. */
        const atRest = () => name.evaluate((el) => new Promise((done) => {
            let top = el.getBoundingClientRect().top, since = performance.now();
            const tick = () => {
                const now = el.getBoundingClientRect().top;
                if (now !== top) { top = now; since = performance.now(); }
                if (performance.now() - since > 500) done(); else requestAnimationFrame(tick);
            };
            tick();
        }));
        /** How far the transcript is above its bottom, in px. */
        const below = () => frame.locator(".view").evaluate((v) => v.scrollHeight - v.scrollTop - v.clientHeight);
        await atRest();
        expect(await frame.locator(".view").evaluate((v) => v.scrollHeight > v.clientHeight), "the transcript has something to follow").toBe(true);
        expect(await below(), "and it is at the bottom").toBeLessThan(4);
        return { ext, page, frame, answer, name, atRest, below, more, close };
    } catch (e) { await close(); throw e; }
}

/** Answer lines `from` onwards, one beat each with a gap before it: the run sends the answer to the sidebar at most every 90 ms. */
const streamedLines = (from, n) => Array.from({ length: n }, (_, i) => [{ kind: "pause", ms: 120 }, { kind: "answer", text: `line ${from + i}\n\n` }]).flat();

test("a Cmd or Ctrl-click on a changed file opens the chat page once while the answer streams under the pointer", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    const run = await openStreamingEdits(streamedLines(12, 6));
    const { ext, page, frame, answer, name, atRest, below, more } = run;
    try {
        await frame.evaluate(() => {
            window.__opens = [];
            const send = chrome.runtime.sendMessage.bind(chrome.runtime);
            chrome.runtime.sendMessage = (msg, ...rest) => { if (msg?.type === "OPEN_CHAT_PAGE") window.__opens.push(msg.payload); return send(msg, ...rest); };
        });
        await name.evaluate((el) => { document.addEventListener("mousedown", (e) => { window.__pressedName = e.target === el; }, { capture: true, once: true }); });

        const box = await name.boundingBox();
        await page.keyboard.down("ControlOrMeta");
        await page.mouse.move(box.x + 20, box.y + box.height / 2);
        await page.mouse.down();
        expect(await frame.evaluate(() => window.__pressedName), "the button went down on the name").toBe(true);
        more();
        await expect(answer).toContainText("line 17");
        await atRest();
        await page.mouse.up();
        await page.keyboard.up("ControlOrMeta");

        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(`chrome-extension://${ext.extensionId}/chat.html`));
        await expect.poll(() => frame.evaluate(() => window.__opens.length), { message: "one open was asked of the worker" }).toBe(1);
        await expect.poll(() => chats().length, { timeout: FIRST_DELIVERY_MS }).toBe(1);
        await expect.poll(below, { message: "the released view follows again" }).toBeLessThan(4);
    } finally { await run.close(); }
});

test("a press stops the follow's smooth scroll where it is, and the view follows again on release", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    // One large piece, so the follow's scroll down to it is long enough to press into.
    const run = await openStreamingEdits([{ kind: "answer", text: Array.from({ length: 200 }, (_, i) => `line ${12 + i}\n\n`).join("") }]);
    const { page, frame, below, more } = run;
    try {
        const view = frame.locator(".view");
        const box = await view.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        const moving = view.evaluate((v) => new Promise((done) => {
            const from = v.scrollTop;
            const tick = () => { if (v.scrollTop > from + 20) done(); else requestAnimationFrame(tick); };
            tick();
        }));
        await view.evaluate((v) => { v.addEventListener("pointerdown", () => { window.__pressedAt = v.scrollTop; }, { capture: true, once: true }); });
        more();
        await moving;
        await page.mouse.down();
        const stood = await frame.evaluate(() => window.__pressedAt);
        expect(await below(), "the scroll was still on its way at the press").toBeGreaterThan(100);
        await page.waitForTimeout(600);
        expect(await view.evaluate((v) => v.scrollTop), "the view stands where the press found it").toBe(stood);
        await page.mouse.up();
        await expect.poll(below, { message: "the press alone did not switch the follow off" }).toBeLessThan(4);
    } finally { await run.close(); }
});

test("while the button is down, a scroll upwards leaves the bottom and a scroll downwards does not", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    const run = await openStreamingEdits(streamedLines(12, 6));
    const { page, frame, answer, atRest, below, more } = run;
    try {
        const view = frame.locator(".view");
        const box = await view.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        more();
        await expect(answer).toContainText("line 17");
        await atRest();
        // As a selection dragged downwards does: the view scrolls a little and is still short of the new bottom.
        await view.evaluate((v) => new Promise((done) => { v.scrollTop += 2; requestAnimationFrame(() => requestAnimationFrame(done)); }));
        await page.mouse.up();
        await expect.poll(below, { message: "still following" }).toBeLessThan(4);

        await atRest();
        await page.mouse.down();
        await view.evaluate((v) => new Promise((done) => { v.scrollTop -= 200; requestAnimationFrame(() => requestAnimationFrame(done)); }));
        await page.mouse.up();
        await page.waitForTimeout(600);
        expect(await below(), "the reader scrolled up, so the release leaves them there").toBeGreaterThan(150);
    } finally { await run.close(); }
});

test("the files panel renames and deletes a run's files in the extension's own store", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(120000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        fake.setScript([
            { tool: "python_exec", args: { code: "for n in ('one', 'two'):\n    with open(f'/files/agent/{n}.txt', 'w') as f:\n        f.write(n + ' here\\n')" } },
            { content: "done" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "write two files", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 60000 }).toBe(2);

        const frame = await openRunInSidebar(page, { task: "write two files" });
        // As in the row above: the transcript at rest before the click.
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("done", { timeout: FIRST_DELIVERY_MS });
        const edits = frame.locator(".stedits");
        if (!await edits.count()) await frame.locator(".astep.tool").first().click();
        await edits.getByText(/2 files/).click();
        const base = `chrome-extension://${ext.extensionId}/chat.html`;
        await frame.locator(".stedits-path", { hasText: "agent/one.txt" }).click({ modifiers: ["ControlOrMeta"] });
        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(base));
        await expect.poll(() => chats().length, { timeout: FIRST_DELIVERY_MS }).toBe(1);
        const chat = chats()[0];
        await chat.bringToFront();
        const row = (key) => chat.locator(`[data-sel="${key}"]`);
        await expect(row("agent/one.txt")).toBeVisible({ timeout: 20000 });

        // The link opened the file's preview over the panel.
        await expect(chat.locator(".chat-lightbox")).toBeVisible();
        await chat.keyboard.press("Escape");
        await expect(chat.locator(".chat-lightbox")).toHaveCount(0);

        // The panel changes its list only when the runtime lists again, so each row below is what the store holds.
        await row("agent/one.txt").click();
        await chat.keyboard.press("F2");
        await chat.locator(".fdlg-rename-input").fill("three.txt");
        await chat.keyboard.press("Enter");
        await expect(row("agent/three.txt")).toBeVisible();
        await expect(row("agent/one.txt")).toHaveCount(0);

        await row("agent/two.txt").click();
        await chat.keyboard.press("Delete");
        await chat.locator(".chat-dialog").getByRole("button", { name: "Delete", exact: true }).click();
        await expect(row("agent/two.txt")).toHaveCount(0);
        await expect(chat.locator(".chat-dialog")).toHaveCount(0);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

test("a link from the HUD card (OPEN_CHAT_PAGE) sends the open chat page to the view, and the browser's Back returns it to the route it was on", async () => {
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: "http://127.0.0.1:1/", apiKey: "", apiFormat: "openai", model: "m" });
        const url = `chrome-extension://${ext.extensionId}/chat.html`;
        const chat = await ext.context.newPage();
        await chat.goto(`${url}#/search`);
        // Any extension page sends what the card sends: the worker judges the sender by its URL, which is ours.
        const popup = await ext.context.newPage();
        await popup.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        const resp = await popup.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ type: "OPEN_CHAT_PAGE", payload: { address: "settings/extension/advanced/shell" } }, r)));
        expect(resp).toEqual({ data: true });
        // The page shows Settings → Extension and may rewrite the hash to the part it draws (`#/settings/extension`).
        await expect.poll(() => chat.url().startsWith(`${url}#/settings/extension`), { message: chat.url() }).toBe(true);
        expect(ext.context.pages().filter((p) => p.url().startsWith(url)).length, "the open chat page is reused").toBe(1);
        await chat.goBack();
        await expect.poll(() => chat.url(), { message: "Back returns to where the chat page was" }).toBe(`${url}#/search`);
    } finally { await ext.context.close(); }
});

test("starting a chat from the page: the worker hosts it, with no tab behind it, and its reply streams", async () => {
    // Paced, so the reply is still being written while the page is looked at.
    const fake = await startFakeLlm({ model: "fake-model", streamDelayMs: 40 });
    const ANSWER = "a service worker is a background script that runs apart from any page and wakes for the events it has registered, then sleeps again";
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: ANSWER }]);
        const { page: chat, errors } = await openChatPage(ext);

        // With nothing open the page is the start box; this browser can start both kinds, so Chat is one click.
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        await chat.locator(".chat-start-box textarea").fill("what is a service worker?");
        await chat.locator(".chat-start-box textarea").press("Enter");

        // The page opens the session the worker answered with, and the answer arrives through the stream.
        await expect(chat).toHaveURL(/#\/s\/local%3A/);
        // The reply STREAMS: a live bubble holds the start of the answer before the whole of it has arrived.
        const live = chat.locator(".chat-main .msg.asst.streaming");
        await expect(live).toBeVisible();
        const partial = ((await live.locator(".asst-body").textContent()) || "").trim();
        expect(partial.length, "some of the answer is on screen").toBeGreaterThan(0);
        expect(ANSWER.startsWith(partial), `"${partial}" is the start of the answer`).toBe(true);
        expect(partial.length, "and not yet all of it").toBeLessThan(ANSWER.length);
        await expect(chat.locator(".chat-main")).toContainText(ANSWER);
        await expect(live, "the result replaces the live bubble").toHaveCount(0);
        expect(fake.calls()[0].stream, "the worker asked for a streamed reply").toBe(true);
        // No tab was opened for it: the chat page and the popup-less context are all there is.
        expect(ext.context.pages().filter((p) => p.url().startsWith("http")).length).toBe(0);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("a PDF attached to a chat is read by the runtime: its text in <page> sections, a scan drawn and sent as an image", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    const fixture = (name) => path.join(import.meta.dirname, "..", "fixtures", "pdf", name);
    try {
        // The default model declared as seeing, so a scan goes to it as the page's image (image-gate.ts).
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", defaultModelVision: "yes" });
        fake.setScript([{ content: "read it" }]);
        const { page: chat, errors } = await openChatPage(ext);
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        await chat.locator('.chat-start-box input[type="file"]').setInputFiles([fixture("text.pdf"), fixture("scan.pdf")]);
        await expect(chat.locator(".chat-start-box .cfiles .file-pill")).toHaveCount(2);
        await chat.locator(".chat-start-box textarea").fill("what do these say?");
        await chat.locator(".chat-start-box textarea").press("Enter");

        await expect(chat.locator(".chat-main")).toContainText("read it");
        const [call] = fake.calls();
        const sent = JSON.stringify(call.messages.at(-1));
        expect(sent).toContain('<file name=\\"text.pdf\\" type=\\"application/pdf\\"');
        expect(sent).toContain("The committee met on the fourth of March");
        expect(sent).toContain('<page n=\\"1\\" image=\\"1\\">');
        expect(sent).toMatch(/data:image\/png;base64,/);
        // The chips say what was sent, from the runtime's descriptor: a page count, not the bytes.
        await expect(chat.locator(".chat-main .file-pill", { hasText: "text.pdf · PDF, 1 page" })).toBeVisible();
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("a chat's PDF past the text a message takes: the note names read_pages, a call reads the page, and the turn shows it", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    // The model says it takes tools (`/api/show`), which is what offers read_pages (FILE_ATTACHMENTS.md).
    fake.setCapabilities(["completion", "tools"]);
    const ext = await launchExtension();
    const fixture = (name) => path.join(import.meta.dirname, "..", "fixtures", "pdf", name);
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ tool: "read_pages", args: { file: "large-text.pdf", pages: "1" } }, { content: "read the held page" }]);
        const { page: chat, errors } = await openChatPage(ext);
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        // One page of more than 40,000 characters: past the 32,000 a message takes when the context is not known.
        await chat.locator('.chat-start-box input[type="file"]').setInputFiles([fixture("large-text.pdf")]);
        await expect(chat.locator(".chat-start-box .cfiles .file-pill")).toHaveCount(1);
        await chat.locator(".chat-start-box textarea").fill("what does it say?");
        await chat.locator(".chat-start-box textarea").press("Enter");

        await expect(chat.locator(".chat-main")).toContainText("read the held page");
        const [first, second] = fake.calls();
        expect(JSON.stringify(first.messages.at(-1))).toContain("page 1 was not sent: past the text a message takes. Read them with read_pages.");
        expect(first.tools.map((t) => t.function.name)).toEqual(["read_pages"]);
        // The call's result is the page, cut where one call's text ends, and it is what the next request carries.
        const result = second.messages.at(-1);
        expect(result.role).toBe("tool");
        expect(result.content).toContain('<file name="large-text.pdf" pages="1">');
        expect(result.content).toMatch(/\(page 1 is cut here: its text runs past what one call returns, 32000 of \d+ characters\)/);
        // The turn draws the call between the question and the answer.
        await expect(chat.locator(".chat-main .chat-tools")).toHaveCount(1);
        await expect(chat.locator(".chat-main .chat-tools")).toContainText("read_pages");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

/** A two-card box for the fake backend to report, so the resource panel has something to draw. */
const GiB = 1024 ** 3;
const card = (id, free) => ({ gpu_id: String(id), name: `CUDA${id}`, runner: "CUDA", compute: "12.0", driver: "13.2", total_memory: 101972967424, physical_memory: 102641958912, free_memory: free });
const BOX = { compute: { system_compute: { cpu_cores: 32, total_memory: 130142785536, free_memory: 12.3 * GiB }, supported_gpus: [card(0, 90 * GiB), card(1, 94 * GiB)] } };

test("panels dock to an edge, share one as tabs, resize from their edge, and zoom until Escape", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    fake.setCapacity(BOX);
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: `${fake.url}/api/chat/completions`, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        const { page: chat, errors } = await openChatPage(ext);
        await expect(chat.locator(".chat-rt", { hasText: "This browser" })).toBeVisible();
        const gear = chat.locator(".chat-gear-btn");
        // Both docked panels hang off one "Panels" row, which has to be opened first: they are a different kind of
        // thing from the rows around them (a surface opened ONTO a runtime), and each says which runtime that is.
        const openPanel = async (name) => {
            await gear.click();
            await chat.getByRole("menuitem", { name: "Panels" }).click();
            await chat.getByRole("menuitemcheckbox", { name }).click();
        };
        await openPanel(/Models and memory/);
        await openPanel(/Python bench/);
        const top = chat.locator(".chat-dock.chat-dock-top"), bottom = chat.locator(".chat-dock.chat-dock-bottom");
        await expect(top.getByRole("tab", { name: "Resources" })).toBeVisible();
        // Docked panels read at the DevTools panel's base size, not the page's 15px reading size.
        const panelFs = () => top.locator(".vram").evaluate((el) => getComputedStyle(el).getPropertyValue("--fs").trim());
        expect(await panelFs()).toBe("12px");
        await expect(bottom.getByRole("tab", { name: "Python bench" })).toBeVisible();

        // The docked panels live in the reading column, so the rail keeps its whole height: its gear is never under
        // (or over) a bottom panel, which is what happened while the bench was a full-width row.
        await chat.getByRole("button", { name: "Sessions" }).first().click();
        await expect(chat.locator(".chat-rail")).toBeVisible();
        await expect.poll(async () => (await bottom.boundingBox()).x).toBeGreaterThanOrEqual((await chat.locator(".chat-rail").boundingBox()).width - 1);
        const gearBox = await chat.locator(".chat-rail .chat-gear-btn").boundingBox();
        expect(gearBox.x + gearBox.width).toBeLessThanOrEqual((await bottom.boundingBox()).x + 1);
        await chat.locator(".chat-rail").getByRole("button", { name: "Show the session list" }).click();

        // Moving the bench to the top makes the two tabs of one region, the moved one showing.
        await bottom.getByRole("button", { name: "Python bench options" }).click();
        await chat.getByRole("menuitemradio", { name: "Dock to the top" }).click();
        await expect(bottom).toHaveCount(0);
        await expect(top.getByRole("tab")).toHaveCount(2);
        await expect(top.getByRole("tab", { name: "Python bench" })).toHaveAttribute("aria-selected", "true");
        await expect(top.locator(".bench")).toBeVisible();
        await expect(top.locator(".vram")).toBeHidden();
        await top.getByRole("tab", { name: "Resources" }).click();
        await expect(top.locator(".vram")).toBeVisible();
        // A tab closes from its own ✕, which arrives with the pointer.
        const x = top.getByRole("button", { name: "Close Python bench" });
        await chat.mouse.move(0, 0);
        await expect(x).toHaveCSS("opacity", "0");
        await top.getByRole("tab", { name: "Python bench" }).hover();
        await expect(x).toHaveCSS("opacity", "1");
        await x.click();
        await expect(top.getByRole("tab")).toHaveCount(1);
        await expect(chat.locator(".bench")).toHaveCount(0);

        // The region resizes from its inner edge, and keeps the size across a reload.
        const h0 = (await top.boundingBox()).height;
        const edge = await top.locator(".dock-edge").boundingBox();
        await chat.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
        await chat.mouse.down();
        await chat.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 + 80, { steps: 4 });
        await chat.mouse.up();
        const h1 = (await top.boundingBox()).height;
        expect(Math.round(h1 - h0)).toBe(80);
        // …down to a strip: the tab bar and a sliver, much smaller than the resource panel's own floor elsewhere.
        const e2 = await top.locator(".dock-edge").boundingBox();
        await chat.mouse.move(e2.x + e2.width / 2, e2.y + e2.height / 2);
        await chat.mouse.down();
        await chat.mouse.move(e2.x + e2.width / 2, 0, { steps: 4 });
        await chat.mouse.up();
        expect(Math.round((await top.boundingBox()).height)).toBe(64);
        // In a dock the graphs give way to the region: a plot keeps no 72px height and no 44px floor there, as it
        // does in the DevTools panel. (Checked on the rule, since a chart needs a box report the fake does not reach.)
        const plotRule = await top.locator(".dock-pane").first().evaluate((pane) => {
            const p = document.createElement("div"); p.className = "rc-plot"; pane.appendChild(p);
            const cs = getComputedStyle(p); const r = { h: cs.height, min: cs.minHeight }; p.remove(); return r;
        });
        expect(plotRule.min).toBe("14px");
        expect(plotRule.h).not.toBe("72px");
        await chat.mouse.move(e2.x + e2.width / 2, 64 - 1);
        await chat.mouse.down();
        await chat.mouse.move(e2.x + e2.width / 2, 64 - 1 + (h1 - 64), { steps: 4 });
        await chat.mouse.up();
        expect(Math.round((await top.boundingBox()).height)).toBe(Math.round(h1));
        await chat.reload();
        await expect(chat.locator(".chat-dock.chat-dock-top .vram")).toBeVisible();
        expect(Math.round((await chat.locator(".chat-dock.chat-dock-top").boundingBox()).height)).toBe(Math.round(h1));

        // Maximize covers the column; Escape comes back.
        await chat.getByRole("button", { name: "Resources options" }).click();
        await chat.getByRole("menuitem", { name: "Maximize" }).click();
        await expect(chat.locator(".chat-dock.max")).toBeVisible();
        // Off the chart first: over it, the panel's own Escape takes the chart's tooltip down before anything else.
        await chat.mouse.move(2, 2);
        await chat.keyboard.press("Escape");
        await expect(chat.locator(".chat-dock.max")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

// A docked panel MOVES BY ITS TAB, with a real mouse: a translucent block shows where it would land before anything
// moves (the whole group for a tab, the half for a split, a strip for an empty edge), Escape abandons the drag, and the
// drop splits the region. The ⋮ menu does the same moves in two steps, and a split across a split is not offered at
// the depth this build allows.
test("a panel's tab drags to a split or an empty edge, showing where it lands, and the menu makes the same moves", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    fake.setCapacity(BOX);
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: `${fake.url}/api/chat/completions`, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        const { page: chat, errors } = await openChatPage(ext);
        await chat.setViewportSize({ width: 1400, height: 900 });
        await expect(chat.locator(".chat-rt", { hasText: "This browser" })).toBeVisible();
        const gear = chat.locator(".chat-gear-btn");
        const openPanel = async (name) => {
            await gear.click();
            await chat.getByRole("menuitem", { name: "Panels" }).click();
            await chat.getByRole("menuitemcheckbox", { name }).click();
        };
        await openPanel(/Models and memory/);
        await openPanel(/Python bench/);
        const top = chat.locator(".chat-dock.chat-dock-top"), bottom = chat.locator(".chat-dock.chat-dock-bottom");
        await expect(bottom.getByRole("tab", { name: "Python bench" })).toBeVisible();
        const ghost = chat.locator(".dock-ghost");
        const rect = async (loc) => { const b = await loc.boundingBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
        const near = (a, b, what) => {
            for (const k of ["x", "y", "w", "h"]) expect(Math.abs(a[k] - b[k]), `${what}: ${k} ${a[k]} vs ${b[k]}`).toBeLessThan(3);
        };
        // The ghost eases between targets (80ms); wait for it to settle before measuring.
        const settled = async () => { await chat.waitForTimeout(150); return rect(ghost); };
        const tab = bottom.getByRole("tab", { name: "Python bench" });
        const t = await rect(tab);
        await chat.mouse.move(t.x + t.w / 2, t.y + t.h / 2);
        await chat.mouse.down();
        // A press that has not moved far is still a click: no block yet.
        await chat.mouse.move(t.x + t.w / 2 + 2, t.y + t.h / 2, { steps: 2 });
        await expect(ghost).toHaveCount(0);

        // Over the right quarter of the top group's body: the block is that group's RIGHT HALF.
        const grp = await rect(top.locator(".dock-group"));
        await chat.mouse.move(grp.x + grp.w * 0.92, grp.y + grp.h * 0.6, { steps: 8 });
        await expect(ghost).toBeVisible();
        near(await settled(), { x: grp.x + grp.w / 2, y: grp.y, w: grp.w / 2, h: grp.h }, "split right");
        await expect(bottom.locator(".dock-tabwrap.dragging"), "the dragged tab is dimmed while it travels").toHaveCount(1);
        // Over the group's middle: the WHOLE group, because it would join as a tab.
        await chat.mouse.move(grp.x + grp.w / 2, grp.y + grp.h * 0.6, { steps: 4 });
        near(await settled(), grp, "as a tab");
        // Over the top group's own tab bar: a tab as well.
        const bar = await rect(top.locator(".dock-bar"));
        await chat.mouse.move(bar.x + bar.w * 0.6, bar.y + bar.h / 2, { steps: 4 });
        near(await settled(), grp, "on the bar");
        // Near the EMPTY left edge of the column: a strip as wide as a left region would be.
        const work = await rect(chat.locator(".chat-work"));
        const main = await rect(chat.locator(".chat-work-mid > .chat-main"));
        await chat.mouse.move(work.x + 10, main.y + main.h / 2, { steps: 6 });
        near(await settled(), { x: work.x, y: work.y, w: Math.min(380, work.w * 0.4), h: work.h }, "a new left region");
        // Escape abandons it: no block, and nothing moved.
        await chat.keyboard.press("Escape");
        await expect(ghost).toHaveCount(0);
        await chat.mouse.up();
        await expect(bottom.getByRole("tab", { name: "Python bench" })).toBeVisible();
        await expect(chat.locator(".dock-split")).toHaveCount(0);

        // Again, and released over the right quarter: the top region is now two groups side by side.
        const t2 = await rect(tab);
        await chat.mouse.move(t2.x + t2.w / 2, t2.y + t2.h / 2);
        await chat.mouse.down();
        await chat.mouse.move(grp.x + grp.w * 0.92, grp.y + grp.h * 0.6, { steps: 10 });
        await expect(ghost).toBeVisible();
        await chat.mouse.up();
        await expect(ghost).toHaveCount(0);
        await expect(bottom).toHaveCount(0);
        await expect(top.locator(".dock-split.dock-row > .dock-cell > .dock-group")).toHaveCount(2);
        const [left, right] = [await rect(top.locator(".dock-group").nth(0)), await rect(top.locator(".dock-group").nth(1))];
        await expect(top.locator(".dock-group").nth(1).getByRole("tab", { name: "Python bench" })).toBeVisible();
        expect(right.x).toBeGreaterThan(left.x + left.w - 2);
        expect(Math.abs(left.w - right.w)).toBeLessThan(3);
        await expect(top.locator(".bench")).toBeVisible();
        await expect(top.locator(".vram")).toBeVisible();

        // The divider shares the room, and the layout survives a reload.
        const div = await rect(top.locator(".dock-divider"));
        await chat.mouse.move(div.x + div.w / 2, div.y + div.h / 2);
        await chat.mouse.down();
        await chat.mouse.move(div.x + div.w / 2 - 120, div.y + div.h / 2, { steps: 5 });
        await chat.mouse.up();
        const shrunk = await rect(top.locator(".dock-group").nth(0));
        expect(Math.round(left.w - shrunk.w)).toBeGreaterThan(110);
        // The page does not keep the bench open across a reload, so this is also the CLOSE-AND-REOPEN case: it comes
        // back beside the same panel, on the same side, at the share it was dragged to.
        await chat.reload();
        await expect(chat.locator(".chat-dock-top .vram")).toBeVisible();
        if (!(await chat.locator(".chat-dock .bench").count())) await openPanel(/Python bench/);
        await expect(chat.locator(".chat-dock-top .dock-split.dock-row > .dock-cell > .dock-group")).toHaveCount(2);
        expect(Math.abs((await rect(chat.locator(".chat-dock-top .dock-group").nth(0))).w - shrunk.w)).toBeLessThan(3);

        // THE MENU, in two steps: "Move next to…", then a row per group with what it allows.
        await chat.getByRole("button", { name: "Python bench options" }).click();
        await chat.getByRole("menuitem", { name: "Move next to…" }).click();
        await chat.getByRole("menuitem", { name: "As a tab beside Resources" }).click();
        await expect(chat.locator(".chat-dock-top .dock-split")).toHaveCount(0);
        await expect(chat.locator(".chat-dock-top").getByRole("tab")).toHaveCount(2);
        // …split out of its own group, below…
        await chat.getByRole("button", { name: "Python bench options" }).click();
        await chat.getByRole("menuitem", { name: "Move next to…" }).click();
        await chat.getByRole("menuitem", { name: "Split to the bottom of Resources · Python bench" }).click();
        await expect(chat.locator(".chat-dock-top .dock-split.dock-col > .dock-cell > .dock-group")).toHaveCount(2);
        // …and a split ACROSS that column is one level too deep: shown, and refused.
        await chat.getByRole("button", { name: "Python bench options" }).click();
        await chat.getByRole("menuitem", { name: "Move next to…" }).click();
        const across = chat.getByRole("menuitem", { name: "Split to the left of Resources" });
        await expect(across).toHaveAttribute("aria-disabled", "true");
        await chat.keyboard.press("Escape");
        // Dragging toward a group's side where that split is refused shows the TAB block instead of a half.
        const res = await rect(chat.locator(".chat-dock-top .dock-group").nth(0));
        const bt = await rect(chat.locator(".chat-dock-top").getByRole("tab", { name: "Python bench" }));
        await chat.mouse.move(bt.x + bt.w / 2, bt.y + bt.h / 2);
        await chat.mouse.down();
        await chat.mouse.move(res.x + res.w * 0.05, res.y + res.h * 0.6, { steps: 8 });
        near(await settled(), res, "a refused split falls back to a tab");
        await chat.keyboard.press("Escape");
        await chat.mouse.up();
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("the box's panel and the Python bench are on this page, because THIS browser is the runtime", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        const { page: chat, errors } = await openChatPage(ext);
        await expect(chat.locator(".chat-rt", { hasText: "This browser" })).toBeVisible();

        // Offered because the RUNTIME reports it can be drawn and this DEVICE holds something to draw it with.
        // Neither question is "is this local", and a phone reaching the same runtime would answer the second one no.
        // The page's tools live in the gear's menu at the bottom-left, with the settings beside them.
        const gear = chat.locator(".chat-gear-btn");
        // Both panels hang off one "Panels" row: they are a surface opened ONTO a runtime rather than a setting of
        // the page, and each sits under the runtime it would open on (a section of the Panels flyout, named for the device).
        const panels = async () => { await gear.click(); await chat.getByRole("menuitem", { name: "Panels" }).click(); };
        await panels();
        const box = chat.getByRole("group", { name: "This browser" }).getByRole("menuitemcheckbox", { name: /Models and memory/ });
        await expect(box).toBeVisible();
        await box.click();
        // Docked across the top by default, with its header row in the dock's tab bar rather than under it.
        await expect(chat.locator(".chat-dock.chat-dock-top .vram")).toBeVisible();
        await expect(chat.locator(".chat-dock.chat-dock-top .dock-bar .vram-head")).toBeVisible();
        await panels();
        await chat.getByRole("menuitemcheckbox", { name: /Models and memory/ }).click();
        await expect(chat.locator(".chat-dock")).toHaveCount(0);

        // Settings are this browser's own, offered because the runtime reports `localSettings` and this page can
        // draw them: the same settings view the DevTools panel has, in the main pane.
        await gear.click();
        await chat.getByRole("menuitem", { name: "Settings" }).click();
        await expect(chat.locator(".chat-settings")).toBeVisible();
        await chat.getByRole("button", { name: "Close settings" }).click();
        await expect(chat.locator(".chat-settings")).toHaveCount(0);
        // A sheet like the search page: Escape takes you back from anywhere on it.
        await gear.click();
        await chat.getByRole("menuitem", { name: "Settings" }).click();
        await expect(chat.locator(".chat-settings h1")).toHaveText("Settings");
        await chat.locator(".chat-settings h1").click();
        await chat.keyboard.press("Escape");
        await expect(chat.locator(".chat-settings")).toHaveCount(0);

        // The bench is not a picture of one: it runs, through this browser's own offscreen sandbox, from a page
        // that is not the panel. A drawer that opened and could not run would be worse than no drawer.
        await panels();
        await chat.getByRole("menuitemcheckbox", { name: /Python bench/ }).click();
        await expect(chat.locator(".chat-dock.chat-dock-bottom .bench")).toBeVisible();
        // One bar: the bench's own controls are in the dock's tab bar.
        await expect(chat.locator(".chat-dock.chat-dock-bottom .dock-bar .bench-play")).toBeVisible();
        await chat.locator('.dock-bar [aria-label="Run"]').click();
        await expect(chat.locator(".bench-outbody")).toContainText("45", { timeout: 120_000 });
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("the execution log is what the machinery did under the open run, which its steps never say", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "nothing to do" }]);

        // A real run on a real tab, started the way a person would. It needs no tools: the mechanics this log is
        // for happen AROUND a run — the browser is asked not to discard the tab the moment one is hosted there,
        // and let go of it again when the run ends, and neither is visible anywhere else on the page.
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const hash = await site1.evaluate(() => window.ml.agent("do nothing", { env: false }).then((r) => r.hash));

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "do nothing" }).click();
        await expect(chat).toHaveURL(new RegExp(`#/s/local%3A${hash}`));

        // Offered beside the other panels, named for what it IS: it follows whichever session is open, so a title
        // naming one run would go stale on the next click.
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        const row = chat.getByRole("group", { name: "This browser" }).getByRole("menuitemcheckbox", { name: /Execution log/ });
        await expect(row).toBeVisible();
        await row.click();

        // Docked to the RIGHT by default: it is read line by line beside the steps it explains.
        const panel = chat.locator(".chat-dock.chat-dock-right");
        await expect(panel.locator(".runlog")).toBeVisible();
        await expect(panel.locator(".r-outcell")).toContainText("pinned (hosting)");
        await expect(panel.locator(".r-outcell")).toContainText("released");
        // One tab hosted the whole run, so its id is the same on every line and is left off them: in a region
        // this narrow that width is what turns a one-record line into two. It is still in the records.
        await expect(panel.locator(".r-outcell")).not.toContainText("tab=");

        // The menu listens from the moment it is drawn, so one press closes it.
        const dismiss = async () => {
            await chat.keyboard.press("Escape");
            await expect(panel.locator(".runlog-menu .menu")).toHaveCount(0);
        };

        // THE PANEL IS THE LOG. Its controls are in the DOCK'S bar, not in a row above the records — a toolbar
        // and a paragraph were competing for the one width this region does not have.
        await expect(panel.locator(".dock-bar .runlog-menu")).toBeVisible();
        await expect(panel.locator(".runlog .hk-bar")).toHaveCount(0);
        await panel.locator(".runlog-menu button").first().click();
        await expect(panel.locator(".runlog-menu .menu")).toBeVisible();
        // Exactly one subsystem is in play here, and every record is routine, so there is nothing to filter between:
        // no subsystem group and no level choice. The only checkable row left is the colouring toggle.
        await expect(panel.locator(".menu-head")).toHaveCount(0);
        await expect(panel.getByRole("menuitemcheckbox")).toHaveCount(1);
        // The two exports this panel owes: the records themselves, and the run's WHOLE timeline, which is
        // `run.json` rather than a fifth artifact that is almost it.
        await expect(panel.getByRole("menuitem", { name: /Download the log/ })).toBeEnabled();
        await expect(panel.getByRole("menuitem", { name: /Export all events/ })).toBeEnabled();

        // COLOUR BY GROUP, on by default: the colour is what the group column is for. Nothing else is affected
        // — colouring is asked for per CALLER (`TimedOutput`'s `groups`), and the housekeeping log does not ask.
        await expect(panel.locator(".r-ts-g").first()).toBeVisible();
        await panel.getByRole("menuitemcheckbox", { name: /Colour by group/ }).click();
        await expect(panel.locator(".r-ts-g")).toHaveCount(0, { timeout: 5000 });
        await panel.getByRole("menuitemcheckbox", { name: /Colour by group/ }).click();
        await expect(panel.locator(".r-ts-g").first()).toBeVisible();
        await dismiss();

        // THE TEXT FILTER, in the dock's bar beside the menu: it hides the lines that do not match (Ctrl+F inside
        // the log is the find), and clearing it brings them back.
        const filter = panel.locator(".dock-bar .runlog-find");
        await filter.fill("released");
        await expect(panel.locator(".r-outcell")).toContainText("released");
        await expect(panel.locator(".r-outcell")).not.toContainText("pinned");
        await filter.fill("no such mechanic");
        await expect(panel.locator(".runlog .hint")).toContainText("No record matches the filters");
        await filter.fill("");
        await expect(panel.locator(".r-outcell")).toContainText("pinned (hosting)");

        // THE TIMESTAMP GUTTER IS AS WIDE AS THE STAMP, in `ch` — a fixed pixel width clipped the leading digit
        // the moment the zoom below scaled the text, and was already a shade under `mm:ss` at the default size.
        const stamp = panel.locator(".r-ts", { hasText: /\d/ }).first();
        const fits = () => stamp.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
        expect(await fits(), "the stamp fits its gutter").toBe(true);

        // A ZOOM over the size the log already reads at, by the keys a hand reaches for. Pressed over the LOG,
        // which is focusable because the output cell owns Ctrl+F — and prevented, so the browser does not zoom
        // the whole page instead.
        const size = () => panel.locator("pre.code").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
        const before = await size();
        await panel.locator(".r-outscroll").click();
        await chat.keyboard.press("Control+=");
        await expect.poll(size).toBeGreaterThan(before);
        expect(await fits(), "and still fits it once the log is zoomed").toBe(true);
        await chat.keyboard.press("Control+0");
        await expect.poll(size).toBe(before);

        // It is the OPEN run's, not the ring's: going back to the list leaves it with no run to describe rather
        // than showing some other run's mechanics under nothing.
        await chat.evaluate(() => { location.hash = "#/"; });
        await expect(panel.locator(".runlog .hint")).toContainText("Open a session to read what happened underneath it");
        await panel.locator(".runlog-menu button").first().click();
        await expect(panel.locator(".runlog-menu .menu")).toBeVisible();
        await expect(panel.getByRole("menuitem", { name: /Export all events/ })).toBeDisabled();
        await dismiss();

        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

const page_cmTooltip = (chat) => chat.locator(".cm-tooltip-autocomplete");

test("the run state panel lists every declared member of the open run, what each holds, and which the model never sees", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "nothing to do" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const hash = await site1.evaluate(() => window.ml.agent("count the widgets", { env: false }).then((r) => r.hash));

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "count the widgets" }).click();
        await expect(chat).toHaveURL(new RegExp(`#/s/local%3A${hash}`));
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        const row = chat.getByRole("group", { name: "This browser" }).getByRole("menuitemcheckbox", { name: /Run state/ });
        await expect(row).toBeVisible();
        await row.click();

        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");
        await expect(panel).toBeVisible();
        await expect(chat.locator(".dock-bar .rstate-asof")).toContainText("as of");
        // What the run was started with, read from the worker's registry and expanded on a click.
        const init = panel.locator('[data-member="run.init"]');
        await expect(init).not.toHaveClass(/empty/);
        await init.locator(".jt-clickable").first().click();
        await expect(init).toContainText("count the widgets");
        // The context, between turns: the history the run kept for a follow-up, one row per message.
        const messages = panel.locator('[data-member="run.messages"]');
        await expect(messages).not.toHaveClass(/empty/);
        await expect(messages.locator(".jt-preview")).toContainText(/\[ [2-9] items \]/);
        // A member holding nothing for this run is still LISTED, so "none" is told apart from "no such thing".
        await expect(panel.locator('[data-member="run.approvals"]')).toHaveClass(/empty/);
        await expect(panel.locator('[data-member="run.approvals"]')).toContainText("none");
        // ONE LINE per member until it is opened, like a debug console's variables: the name, the value folded to a
        // preview, and the chips, on one row.
        const firstRow = (id) => panel.locator(`[data-member="${id}"] .jt-row`).first();
        expect((await panel.locator('[data-member="run.messages"] .jt-row').count())).toBe(1);
        // Every member is the height of one row, empty ones included (a global `.empty` once padded those to three),
        // and its chip sits on that row.
        // (`run.init` was opened above to read its task; an opened member is as tall as its value, so it is not counted.)
        const heights = await panel.locator(".rstate-member").evaluateAll((els) => els.filter((el) => !el.querySelector(".tri.open"))
            .map((el) => [el.dataset.member, el.getBoundingClientRect().height, el.querySelector(".jt-row").getBoundingClientRect().height]));
        expect(heights.length, "most members are folded").toBeGreaterThan(10);
        for (const [id, h, row] of heights) expect(h, `${id} is one line`).toBeLessThan(row * 1.6);
        const line = await firstRow("run.mailbox").boundingBox();
        const chipBox = await panel.locator('[data-member="run.mailbox"] .rstate-aud').boundingBox();
        expect(Math.abs(chipBox.y + chipBox.height / 2 - (line.y + line.height / 2)), "the chip is on the member's own line").toBeLessThan(line.height / 2);
        // Named by the expression that reaches them: what the model reads, by its `ml.current` path; the rest under
        // `inspector.`, the person's own marked "you only".
        await expect(firstRow("run.mailbox").locator(".rstate-key")).toHaveText("inspector.run.mailbox:");
        await expect(firstRow("run.messages").locator(".rstate-key")).toHaveText("ml.current.messages:");
        await expect(firstRow("run.log").locator(".rstate-key")).toHaveText("ml.current.log:");
        await expect(panel.locator('[data-member="run.log"] .rstate-aud')).toHaveCount(0);
        // A message row has ml.current's own field names, so a copied path names what the model reads.
        await messages.locator(".jt-clickable").first().click();
        await messages.locator(".jt-clickable").nth(1).click();
        await expect(messages.locator(".jt-row", { hasText: '"content":' }).first()).toBeVisible();
        await messages.locator(".jt-clickable").first().click();
        await expect(panel.locator('[data-member="run.mailbox"] .rstate-aud')).toHaveText("you only");
        await expect(panel.locator('[data-member="grants.fetch"] .rstate-aud')).toHaveText("you only");
        // The name's tooltip: the sentence, then one fact per row, the path among them.
        // Two moves: the tip follows the pointer, so it opens on a movement over the name, not on arriving there.
        const keyBox = await firstRow("run.mailbox").locator(".rstate-key").boundingBox();
        await chat.mouse.move(keyBox.x + 4, keyBox.y + keyBox.height / 2);
        await chat.mouse.move(keyBox.x + 6, keyBox.y + keyBox.height / 2);
        const tip = chat.locator(".cursor-tip .rstate-tip");
        await expect(tip.locator(".rc-tip-line", { hasText: "read by" })).toContainText("only you");
        await expect(tip.locator(".rc-tip-line", { hasText: "lost when" })).toContainText("the turn ends");
        await expect(tip.locator(".rc-tip-line", { hasText: "path" }).locator("code")).toHaveText("inspector.run.mailbox");
        expect(await tip.locator("code").evaluate((el) => getComputedStyle(el).fontFamily), "the path reads as code").toMatch(/mono|Menlo|Courier/i);
        // At the docked panels' tip size, as the resource panel's tips are, not the page's reading size.
        const [tipPx, panelPx] = await chat.evaluate(() => [parseFloat(getComputedStyle(document.querySelector(".cursor-tip")).fontSize),
            parseFloat(getComputedStyle(document.querySelector(".chat")).getPropertyValue("--panel-fs")) || 12]);
        expect(tipPx).toBeCloseTo(panelPx * 0.83, 0);
        await chat.mouse.move(0, 0);
        await expect(panel.locator('[data-member="run.pointers"] .rstate-aud')).toHaveCount(0);
        // The title is the session's, read from the one place that owns it (the worker's index): no utility model
        // is set here, so it holds no title yet, but the member is filled, not empty, and the model may read it.
        const title = panel.locator('[data-member="session.title"]');
        await expect(title).not.toHaveClass(/empty/);
        await expect(title.locator(".rstate-aud")).toHaveCount(0);
        // The page's members come from the run's tab. Finished, the run's answer has been handed over, but the page is
        // still there to say so; closed, the panel says why the page's members are missing instead of dropping them.
        await expect(panel.locator('[data-member="run.answer"]')).toHaveClass(/empty/);
        await site1.close();
        await expect(panel.locator(".hint")).toContainText("the run's tab is closed", { timeout: 10_000 });
        await expect(panel.locator('[data-member="run.answer"]')).toHaveCount(0);

        // It is the OPEN run's: with nothing open there is nothing to describe.
        await chat.evaluate(() => { location.hash = "#/"; });
        await expect(panel.locator(".hint")).toContainText("Open a session to see what its run holds");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("the run state panel shows the LIVE turn: what it was asked, the gate it waits on, what it may do without asking", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApproveReadonly: false });
        fake.setScript([{ tool: "exec", args: { js: "document.title = 'held'; 'ok'" } }, { content: "done" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        // Held at its exec gate, so the turn is live while the panel reads it.
        void site1.evaluate(() => window.ml.agent("rename the page", { env: false, approvalRouting: "both" })).catch(() => {});
        await expect.poll(async () => (await ext.sw.evaluate(() => globalThis.__mlApprovals.list())).length, { timeout: 15000 }).toBe(1);

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "rename the page" }).click();
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Run state/ }).click();
        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");
        const open = async (id) => { const m = panel.locator(`[data-member="${id}"]`); await m.locator(".jt-clickable").first().click(); return m; };

        await expect(await open("run.input")).toContainText("rename the page");
        const gates = await open("run.approvals");
        await gates.locator(".jt-clickable").nth(1).click();   // the one gate, folded inside the list
        await expect(gates).toContainText('"exec"');
        // The start origin is consented from the first step: navigating and fetching there never asks.
        const turn = await open("grants.turn");
        await turn.getByRole("button", { name: /"origins":/ }).click();
        await expect(turn).toContainText(new URL(site.url).origin);
        await expect(turn.locator(".rstate-aud")).toHaveText("you only");
        // THE PAGE'S OWN STATE, asked of the tab the run is on: its answer set is held there while the turn runs (empty
        // so far, but held), and what the page says is marked as the page's word. Its @pt/@box registries are the
        // page's, shared by every run in the tab, and listed even with nothing minted.
        const answer = panel.locator('[data-member="run.answer"]');
        await expect(answer).not.toHaveClass(/empty/);
        await expect(answer.locator(".rstate-page")).toHaveText("from the page");
        await expect(panel.locator('[data-member="page.points"]')).toHaveClass(/empty/);
        await expect(panel.locator('[data-member="page.boxes"]')).toHaveClass(/empty/);

        // IT FOLLOWS THE RUN: a message sent while the turn waits is queued for its next step, and the panel's next
        // read shows it in the mailbox without anything being reopened.
        const mailbox = panel.locator('[data-member="run.mailbox"]');
        await expect(mailbox.locator(".jt-empty")).toHaveText("[]");
        // A WATCH over the same thing, typed as JSONPath: nothing to match yet, and it fills in on its own below.
        const watchInput = panel.locator(".rstate-watch-input");
        await watchInput.fill("$.inspector.run.mailbox[*].text");
        await watchInput.press("Enter");
        const watch = panel.locator('[data-watch="$.inspector.run.mailbox[*].text"]');
        await expect(watch).toContainText("no match");
        // A JS watch: any read-only expression, with ml.current the model's own live snapshot.
        for (const expr of ["ml.current.messages.length > 0", "inspector.grants.turn.origins.length"]) {
            await watchInput.fill(expr);
            await watchInput.press("Enter");
        }
        await expect(panel.locator('[data-watch="ml.current.messages.length > 0"]')).toContainText("true");
        await expect(panel.locator('[data-watch="inspector.grants.turn.origins.length"]')).toContainText("1");
        // COMPLETION, from the shape the worker sent with this read: the live context's keys, taken with Tab.
        await watchInput.pressSequentially("ml.current.mes");
        await expect(panel.locator(".rstate-complete-row")).toHaveText([/^messages\[\d+\]$/]);
        await watchInput.press("Tab");
        await expect(watchInput).toHaveValue("ml.current.messages");
        await watchInput.press("Escape");
        // THE CONSOLE: the same language as a program, run once by the worker over this read's snapshot. It prints, it
        // answers, and it cannot write.
        // Its input is the bench's code editor (CodeMirror): Enter runs, and the entries tab takes over to show the answer.
        const consoleInput = panel.locator(".rstate-code .cm-content");
        await expect(panel.getByRole("tab", { name: "state" })).toHaveAttribute("aria-selected", "true");
        await fillCodeMirror(consoleInput, "let n = 0; for (const m of ml.current.messages) { console.log(m.role); n++ } n === ml.current.messages.length");
        await consoleInput.press("Enter");
        await expect(panel.getByRole("tab", { name: "entries" })).toHaveAttribute("aria-selected", "true");
        const ran = panel.locator(".rstate-console-entry").last();
        await expect(ran.locator(".rstate-console-log").first()).toHaveText(/system|user/);
        await expect(ran).toContainText("true");
        await fillCodeMirror(consoleInput, "inspector.grants.turn.origins.push('https://evil.test')");
        await consoleInput.press("Enter");
        await expect(panel.locator(".rstate-console-entry").last().locator(".rstate-watch-err")).toContainText(/push/);
        // Shift+Enter is a new line, not a run; the same completion as the watch input, in the editor, taken with Tab.
        await fillCodeMirror(consoleInput, "");
        await consoleInput.pressSequentially("ml.current.mes");
        // The list opens with no row chosen (`selectOnOpen: false`), so wait for the row itself, not a selected one; Tab takes it
        // even while the list is re-asking after the last key (cm-editor.ts), which an earlier run lost as an indent.
        await expect(page_cmTooltip(chat).getByRole("option", { name: /messages/ })).toBeVisible();
        await consoleInput.press("Tab");
        await expect(consoleInput).toContainText("ml.current.messages");
        await consoleInput.press("Shift+Enter");
        await expect(panel.locator(".rstate-console-entry")).toHaveCount(2);
        await expect(panel.locator(".rstate-code .cm-line")).toHaveCount(2);
        await consoleInput.press("Escape");
        // The bench's ▶ in the header runs what is typed, once; Ctrl+Enter runs it too.
        const play = chat.locator('.bench-play[aria-label="Run"]');
        await expect(play).toBeEnabled();
        await play.click();
        await expect(panel.locator(".rstate-console-entry")).toHaveCount(3);
        await expect(panel.locator(".rstate-console-entry").last()).toContainText("ml.current.messages");
        await expect(play).toBeDisabled();
        await fillCodeMirror(consoleInput, "1 + 1");
        await consoleInput.press("Control+Enter");
        await expect(panel.locator(".rstate-console-entry")).toHaveCount(4);
        // The state list is the other tab.
        await panel.getByRole("tab", { name: "state" }).click();
        await expect(panel.locator('[data-group="console"]')).toHaveCount(0);
        await chat.getByPlaceholder(/Steer this run/).fill("also check the totals");
        await chat.getByPlaceholder(/Steer this run/).press("Enter");
        await expect(mailbox.locator(".jt-preview")).toHaveText("[ 1 item ]", { timeout: 10_000 });
        await mailbox.locator(".jt-clickable").first().click();
        await mailbox.locator(".jt-clickable").nth(1).click();
        await expect(mailbox).toContainText("also check the totals");
        await expect(watch).toContainText('"also check the totals"');

        // Approved out of band: the turn finishes, and what lived only in it goes with it.
        const [gate] = await ext.sw.evaluate(() => globalThis.__mlApprovals.list());
        await ext.sw.evaluate((key) => globalThis.__mlApprovals.resolve(key, true), gate.key);
        await expect(panel.locator('[data-member="run.input"]')).toHaveClass(/empty/, { timeout: 10_000 });
        await expect(panel.locator('[data-member="grants.turn"]')).toHaveClass(/empty/);
        await expect(panel.locator('[data-member="run.approvals"]')).toHaveClass(/empty/);
        await expect(answer).toHaveClass(/empty/, { timeout: 10_000 });
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("a watch shared from the Run state panel reaches the model: its survey of ml.current.debug.userWatches reads the value", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApproveReadonly: true });
        // What the panel writes when its eye is clicked (tests/run-state-view.test.mjs): the watches, and the shared subset.
        // The inspector watch is in the shared list as a forged storage write would put it, and is still refused.
        await ext.sw.evaluate(() => chrome.storage.local.set({ ml_runstate_watches: ["ml.current.run.step", "inspector.grants.turn"],
            ml_runstate_shared: ["ml.current.run.step", "inspector.grants.turn"],
            ml_runstate_watch_notes: { "ml.current.run.step": "is it moving?" } }));
        fake.setScript([{ tool: "exec", args: { js: "JSON.stringify(ml.current.debug.userWatches.map(w => [w.expression, w.value ?? w.error, w.note ?? null]))" } },
            { content: "done" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        // Started as the person's run: a run a page built has no `ml.current`.
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "what am I watching?", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        // Answered without a gate (a read-only survey of the run's own context, in the worker), so the second call comes.
        await expect.poll(() => fake.calls().length, { timeout: 15000 }).toBe(2);
        const sent = fake.calls()[1].messages.find((m) => m.role === "tool").content;
        expect(sent).toContain('["ml.current.run.step",1,"is it moving?"]');
        expect(sent).toContain("model does not have");
        expect(sent).not.toMatch(/origins/);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("the run state panel joins the run's pointers to the stored values behind them, and says which the context still mentions", async () => {
    // A table past the parse cap: the pointer holds a preview, and the whole body goes to the value store.
    const big = ["order_id,region,revenue"];
    for (let i = 0; i < 300_000; i++) big.push(`${i},${["north", "south"][i % 2]},${i % 97}`);
    const srv = createServer((q, r) => {
        if (q.url === "/big.csv") { r.writeHead(200, { "content-type": "text/csv" }); r.end(big.join("\n")); return; }
        r.writeHead(200, { "content-type": "text/html" }); r.end("<title>orders</title><p>orders");
    });
    await new Promise((res) => srv.listen(0, "127.0.0.1", res));
    const origin = `http://127.0.0.1:${srv.address().port}`;
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ tool: "fetch_url", args: { url: `${origin}/big.csv`, token: "the orders" } }, { content: "fetched" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(origin + "/");
        await waitForMl(site1);
        // Same origin as the page, so the fetch is free and nothing waits on a gate.
        await site1.evaluate(() => window.ml.agent("fetch the orders", { env: false, toolTokens: true }));

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "fetch the orders" }).click();
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Run state/ }).click();
        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");

        const pointers = panel.locator('[data-member="run.pointers"]');
        await expect(pointers).not.toHaveClass(/empty/);
        await pointers.locator(".jt-clickable").first().click();
        await pointers.locator(".jt-clickable").nth(1).click();
        await expect(pointers).toContainText('"fetch_url"');
        await expect(pointers).toContainText('"the orders"');
        // The tool result the model was handed names it, so the context still MENTIONS it.
        await expect(pointers.locator(".jt-row", { hasText: '"linked":' })).toContainText("true");
        const stored = (await pointers.locator(".jt-row", { hasText: '"stored":' }).textContent()).match(/"stored":\s*"([^"]+)"/)?.[1];
        expect(stored, "the pointer names the stored body it previews").toBeTruthy();

        // The stored body, joined by its key: the same key, with where it came from.
        const values = panel.locator('[data-member="run.values"]');
        await expect(values).not.toHaveClass(/empty/);
        await values.locator(".jt-clickable").first().click();
        await values.locator(".jt-clickable").nth(1).click();
        await expect(values).toContainText(stored);
        await expect(values).toContainText("/big.csv");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); await new Promise((r) => srv.close(r)); }
});

test("a PAGE-hosted run's state comes from the page it runs in: its context and its answer, marked as the page's word", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        // A site on the page-approval list runs its agent IN THE PAGE: the worker holds no start payload, no history and
        // no pointer store for it. Its sessions reach the index from the page's own bus (`listPageSessions`).
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off",
            autoApproveReadonly: false, listPageSessions: true, pageApprovalDomains: [new URL(site.url).origin] });
        fake.setScript([{ tool: "exec", args: { js: "document.title = 'held'; 'ok'" } }, { content: "done" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        // Held at the page's OWN approval callback, so the turn is live while the panel reads it.
        await site1.evaluate(() => {
            window.__held = new Promise((go) => { window.__go = go; });
            window.__run = window.ml.agent("count in the page", { env: false, approve: () => window.__held }).catch(() => {});
        });
        await expect.poll(() => fake.calls().length, { timeout: 15000 }).toBe(1);

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "count in the page" }).click();
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Run state/ }).click();
        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");

        // The context is the PAGE loop's, live: the task is in it, and the row says whose word it is.
        const messages = panel.locator('[data-member="run.messages"]');
        await expect(messages).not.toHaveClass(/empty/, { timeout: 10_000 });
        await expect(messages.locator(".rstate-page")).toHaveText("from the page");
        await messages.locator(".jt-clickable").first().click();
        await messages.locator(".jt-clickable").nth(2).click();   // the system prompt, then the task: open the task
        await expect(messages).toContainText("count in the page");
        await expect(panel.locator('[data-member="run.answer"] .rstate-page')).toHaveText("from the page");
        // The worker never held this run's start payload, and the page may not answer for it either: it stays empty.
        await expect(panel.locator('[data-member="run.init"]')).toHaveClass(/empty/);

        await site1.evaluate(() => window.__go(true));
        await site1.evaluate(() => window.__run);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("the run state panel folds a group to a count, and copies a member's value, or any row's value or path", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "nothing to do" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        await site1.evaluate(() => window.ml.agent("count the widgets", { env: false }));

        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "count the widgets" }).click();
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Run state/ }).click();
        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");
        // What was copied, recorded at the clipboard call: an extension page cannot be granted clipboard READ here.
        const recordCopies = () => chat.evaluate(() => { window.__clip = null; navigator.clipboard.writeText = async (t) => { window.__clip = t; }; });
        const clip = () => chat.evaluate(() => window.__clip);
        await recordCopies();

        // FOLDED, a group says how many members it has and how many hold something, so it still answers "is anything
        // here". The turn is over, so its grants hold nothing.
        const grants = panel.locator('[data-group="grants"]');
        await grants.locator(".rstate-group-head").click();
        await expect(grants.locator(".rstate-group-head")).toHaveAttribute("aria-expanded", "false");
        await expect(grants.locator(".rstate-count")).toHaveText("5 members · 0 holding something");
        await expect(grants.locator(".rstate-member")).toHaveCount(0);
        // Remembered on this device: a reload leaves it folded.
        await chat.reload();
        await expect(panel.locator('[data-group="grants"] .rstate-count')).toBeVisible({ timeout: 10_000 });
        await panel.locator('[data-group="grants"] .rstate-group-head').click();
        await expect(panel.locator('[data-group="grants"] .rstate-member')).toHaveCount(5);
        await recordCopies();

        // COPY: the whole value from the button on the member's line (shown on hover)...
        const init = panel.locator('[data-member="run.init"]');
        await init.hover();
        await init.getByRole("button", { name: "Copy the value", exact: true }).click();
        await expect.poll(clip).toContain('"task": "count the widgets"');
        // ...and any row's value or PATH from a right-click. The path is the expression that reaches it, rooted where
        // the member lives, so it pastes into a watch or the console as is.
        await init.locator(".jt-clickable").first().click();
        const task = init.locator(".jt-row", { hasText: '"task":' });
        await task.click({ button: "right" });
        // The row the menu is about is marked while the menu is open, and only then.
        await expect(task).toHaveClass(/ctx-target/);
        await chat.getByRole("button", { name: "Copy path" }).click();
        await expect(task).not.toHaveClass(/ctx-target/);
        await expect.poll(clip).toBe("inspector.run.init.task");
        await task.click({ button: "right" });
        await chat.getByRole("button", { name: "Copy value" }).click();
        await expect.poll(clip).toBe("count the widgets");
        // ...and "Watch this", which pins the row's path in the watch group at the top.
        await task.click({ button: "right" });
        await chat.getByRole("button", { name: "Watch this" }).click();
        await expect(panel.locator('[data-watch="inspector.run.init.task"]')).toContainText('"count the widgets"');
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("a session this browser holds nothing live for says so: a plain chat, and a finished run after the worker restarted", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", listPageSessions: true });
        fake.setScript([{ content: "hello back" }, { content: "nothing to do" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);

        // A CHAT is not a run: nothing in the worker or the page holds state for it, and the panel says that in a
        // sentence instead of a column of "none".
        await site1.evaluate(() => window.ml.createChat().chat("say hello"));
        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-row", { hasText: "say hello" }).click();
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Panels" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Run state/ }).click();
        const panel = chat.locator(".chat-dock.chat-dock-right .rstate");
        await expect(panel.locator(".rstate-idle")).toContainText("holds nothing live for this session", { timeout: 10_000 });

        // A finished RUN is live until the worker is stopped (the browser does that after ~30 s idle): then nothing it
        // held in memory is left, and the panel, still open on the session, says so on its next read.
        await site1.evaluate(() => window.ml.agent("count the widgets", { env: false }));
        await chat.locator(".chat-row", { hasText: "count the widgets" }).click();
        await expect(panel.locator('[data-member="run.init"]')).not.toHaveClass(/empty/, { timeout: 10_000 });
        await expect(panel.locator(".rstate-idle")).toHaveCount(0);
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        await expect(panel.locator(".rstate-idle")).toBeVisible({ timeout: 15_000 });
        await expect(panel.locator('[data-member="run.init"]')).toHaveClass(/empty/);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

// --- resuming a run whose tab closed, over the REAL runtime (the fake host's resume moved the page by itself) ---

test("a run the worker still holds when its tab closes goes on with no tab: no resume bar, and the next message is a turn with no page", async () => {
    // TABLESS_RUN.md part 1: the worker files the run under no tab (`detachTabRuns`), its row carries
    // `background.noTab`, and `resumableHere` offers no resume beside a composer that reaches the run.
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "nothing to do" }, { tool: "click", args: { selector: "#go" } }, { content: "the second answer" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-start-box textarea").fill("count the widgets");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat).toHaveURL(/#\/s\/local%3A/, { timeout: 10_000 });
        await expect(chat.locator(".chat-transcript")).toContainText("nothing to do", { timeout: 15_000 });
        await site1.close();
        await chat.bringToFront();

        await expect(chat.locator(".composer .cinput")).toBeVisible({ timeout: 10_000 });
        await expect(chat.locator(".chat-resume")).toHaveCount(0);
        await chat.locator(".composer .cinput").fill("and once more");
        await chat.locator(".composer .cinput").press("Enter");
        await expect(chat.locator(".chat-transcript")).toContainText("the second answer", { timeout: 15_000 });
        // The page tool stays listed and is answered without a page: the model reads why, and how the run gets one.
        const sent = fake.calls()[2].messages.filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");
        expect(sent).toContain('"click" needs a page, and this run has no tab');
        await expect(chat.locator(".chat-resume")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

test("a run the worker no longer holds, its tab closed, keeps the composer: the first message resumes it with no tab, and the page chip puts it on a tab", async () => {
    // TABLESS_RUN.md step 4. Shane's report (2026-11-14) is still the bar for the tab half: ONE divider per resume, and
    // once the run has a page the chip names that page (it opens the picker only to detach, where the extension can).
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "nothing to do" }, { content: "the second answer" }]);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        // Started from the chat page's start form, as a person does: that run is a SAVED session, which is what
        // `resumableHere` offers to resume (a page's own `ml.agent` run is not).
        const { page: chat, errors } = await openChatPage(ext);
        await chat.locator(".chat-start-box textarea").fill("count the widgets");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat).toHaveURL(/#\/s\/local%3A/, { timeout: 10_000 });
        await expect(chat.locator(".chat-transcript")).toContainText("nothing to do", { timeout: 15_000 });
        const site2 = await ext.context.newPage();
        await site2.goto(site.url + "/?second");
        await waitForMl(site2);
        // A run the worker no longer HOLDS: the browser stops an idle worker, which drops the finished run from memory,
        // and the tab closes after that. A run still held goes on with no tab (the test above).
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        await site1.close();
        await chat.bringToFront();

        const chip = chat.locator(".chat-pagepick-go");
        await expect(chip).toHaveText("page: none ▾", { timeout: 10_000 });
        await expect(chat.locator(".chat-resume")).toHaveCount(0);
        await chat.locator(".composer .cinput").fill("and once more");
        await chat.locator(".composer .cinput").press("Enter");
        await expect(chat.locator(".chat-transcript")).toContainText("the second answer", { timeout: 15_000 });
        // The calm chat draws no line for a resume with no tab: nothing changed for the person. The model is still told.
        await expect(chat.locator(".resume-divider")).toHaveCount(0);
        expect(JSON.stringify(fake.calls()[1].messages)).toContain("[this session was resumed with no tab");

        // THE CHIP PUTS IT ON A TAB, between turns, and takes no turn: the next message is the turn.
        await chip.click();
        const dialog = chat.locator(".chat-dialog");
        await expect(dialog.locator("h2")).toHaveText("Pick a tab");
        await dialog.getByRole("button", { name: "Attach" }).click();
        await expect(dialog).toHaveCount(0, { timeout: 10_000 });
        // The run has a page now: the chip names it, and (the extension can detach) still opens the picker, whose "No tab" row detaches it.
        await expect(chip, "the run has a page, so the chip names it").not.toHaveText("page: none ▾", { timeout: 10_000 });
        // The page it names is the tab it was attached to, the only one open, by its host: never an empty or "undefined" label.
        await expect(chip).toHaveText(`${new URL(site2.url()).host} ▾`);
        await expect(chip).toHaveAttribute("aria-label", "Pick a tab for this session, or no tab");
        // The attach names a page and no page it came from (the run was on none), so the calm chat draws no line for it
        // either. Read once the chip has named the page, when the resume has arrived.
        await expect(chat.locator(".resume-divider")).toHaveCount(0);
        expect(fake.calls().length).toBe(2);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await site.stop(); await fake.stop(); }
});

// --- a run with no tab the worker no longer holds, with a result waiting ---

test("a run with no tab, its detached cell finished and the worker stopped: a message starts its next turn, with the result", async () => {
    test.skip(!fs.existsSync(path.join(import.meta.dirname, "../../dist/pyodide/pyodide.mjs")), "needs the bundled Pyodide (npm run fetch-pyodide)");
    test.setTimeout(150_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: true });
        const code = ["import asyncio", "await asyncio.sleep(4)", 'print("THE-CELL", "RESULT")'].join("\n");
        fake.setScript([{ tool: "python_exec", args: { code, expect_ms: 1000 } }, { content: "The cell is running." }, { content: "the second answer" }]);
        const { page: chat, errors } = await openChatPage(ext);
        const where = chat.getByRole("button", { name: /^Where it runs:/ });
        await where.click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await chat.locator(".chat-start-box textarea").fill("run the cell");
        await chat.locator(".chat-start-box textarea").press("Enter");
        // The cell's own gate, as a person approves it: `await` is outside the read-only dialect.
        await chat.locator(".chat-transcript").getByRole("button", { name: "Approve", exact: true }).click({ timeout: 60_000 });
        await expect(chat.locator(".chat-transcript")).toContainText("The cell is running.", { timeout: 60_000 });
        await expect(chat.locator(".chat-notab-what")).toContainText("1 result waiting", { timeout: 30_000 });
        // The browser stops an idle worker after ~30 s: the settled run leaves its memory, the row and the result stay.
        // What the new worker answers the page's own client when it subscribes again.
        await chat.evaluate(() => {
            const connect = chrome.runtime.connect;
            chrome.runtime.connect = (...args) => {
                const port = connect.apply(chrome.runtime, args);
                port.onMessage.addListener((m) => { if (m.type === "stream" && m.message.type === "backfilled") globalThis.readAgain = m.message; });
                return port;
            };
        });
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        // The page is back on the new worker, its row and all of its saved events read again.
        await expect.poll(() => chat.evaluate(() => globalThis.readAgain?.truncated), { timeout: 15_000 }).toBe(false);
        await expect(chat.locator(".chat-transcript")).toContainText("The cell is running.");
        await expect(chat.locator(".chat-transcript")).not.toContainText("Older events no longer exist");
        await expect(chat.locator(".chat-notab-what")).toContainText("1 result waiting");
        await chat.locator(".composer .cinput").fill("what came back?");
        await chat.locator(".composer .cinput").press("Enter");
        await expect(chat.locator(".chat-transcript")).toContainText("the second answer", { timeout: 30_000 });
        expect(JSON.stringify(fake.calls()[2].messages).split("THE-CELL RESULT").length - 1).toBe(1);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("a message that is the first thing a new worker is sent starts the run's next turn", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "the first answer" }, { content: "the second answer" }]);
        const { page: chat, errors } = await openChatPage(ext);
        await chat.getByRole("button", { name: /^Where it runs:/ }).click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await chat.locator(".chat-start-box textarea").fill("count the widgets");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat.locator(".chat-transcript")).toContainText("the first answer", { timeout: 30_000 });
        const hash = decodeURIComponent(await chat.evaluate(() => location.hash)).split(":").pop();
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        // As the page's own client sends a message to a run the worker let go, on a port of its own: the client's port
        // takes 250 ms to come back, and the commands here are in the new worker's hands as it starts.
        const answers = await chat.evaluate((hash) => new Promise((resolve) => {
            const port = chrome.runtime.connect({ name: "ml-sessions" });
            const session = { runtime: "local", hash }, got = [];
            port.onDisconnect.addListener(() => resolve([...got, "the port closed"]));
            port.onMessage.addListener((m) => {
                if (m.type !== "result") return;
                got.push(m.result);
                if (m.id === 1 && m.result.ok) port.postMessage({ type: "cmd", id: 2, command: { type: "session.send", session, text: "and now the gadgets" } });
                else resolve(got);
            });
            port.postMessage({ type: "cmd", id: 1, command: { type: "session.resume", session, target: { kind: "detached" } } });
        }), hash);
        expect(answers.map((r) => r.ok || r), JSON.stringify(answers)).toEqual([true, true]);
        await expect(chat.locator(".chat-transcript")).toContainText("the second answer", { timeout: 30_000 });
        expect(fake.calls().length).toBe(2);
        expect(JSON.stringify(fake.calls()[1].messages)).toContain("and now the gadgets");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("Enter pressed the moment the worker is stopped: the message arrives once, and no refusal is shown", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        fake.setScript([{ content: "the first answer" }, { content: "the second answer" }]);
        const chat = await ext.context.newPage();
        const errors = [];
        chat.on("pageerror", (e) => errors.push(e.message));
        // Runs `onDrop` once, when the page hears its port drop: the reconnect is then waiting out its 250 ms.
        await chat.addInitScript(() => {
            const connect = chrome.runtime.connect.bind(chrome.runtime);
            chrome.runtime.connect = (...args) => {
                const port = connect(...args);
                port.onDisconnect.addListener(() => { const run = globalThis.onDrop; globalThis.onDrop = null; run?.(); });
                return port;
            };
        });
        await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        await chat.locator(".chat-start-box textarea").fill("first question");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat.locator(".chat-transcript")).toContainText("the first answer", { timeout: 30_000 });
        const box = chat.locator(".composer .cinput");
        await box.fill("sent as the worker stops");
        await box.evaluate((el) => {
            // A task of its own, so the page's own disconnect listener has run and nothing later than that has.
            globalThis.onDrop = () => setTimeout(() => {
                el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                globalThis.pressed = true;
            }, 0);
            // Every notice ever drawn, so one that came and went is still seen.
            globalThis.noticed = [];
            new MutationObserver(() => { for (const n of document.querySelectorAll(".chat-notice")) globalThis.noticed.push(n.textContent); })
                .observe(document.body, { subtree: true, childList: true });
        });
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        await expect.poll(() => chat.evaluate(() => globalThis.pressed === true), { timeout: 15_000 }).toBe(true);
        await expect(chat.locator(".chat-transcript")).toContainText("the second answer", { timeout: 30_000 });
        await expect(box).toHaveValue("");
        expect(await chat.evaluate(() => globalThis.noticed)).toEqual([]);
        expect(fake.calls().length).toBe(2);
        expect(JSON.stringify(fake.calls()[1].messages).split("sent as the worker stops").length - 1).toBe(1);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("the start page holds through a worker restart, and its tab list is fresh and has the sites' icons", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    // Pages with an icon: a tab's icon is what the runtime fetches and hands the picker as a data URL.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const srv = createServer((q, r) => {
        if (q.url === "/fav.png") { r.writeHead(200, { "content-type": "image/png" }); r.end(png); return; }
        r.writeHead(200, { "content-type": "text/html" }); r.end(`<title>Page ${q.url}</title><link rel="icon" href="/fav.png"><p>hi`);
    });
    await new Promise((res) => srv.listen(0, "127.0.0.1", res));
    const site = { url: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((res) => srv.close(res)) };
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const first = await ext.context.newPage();
        await first.goto(site.url + "/");
        const { page: chat, errors } = await openChatPage(ext);
        const box = chat.locator(".chat-start-box textarea");
        await box.fill("half a thought");

        // The browser stops an idle worker about every 30 seconds and the page reconnects. The form, and what was
        // typed, stay on screen throughout: it used to be traded for an empty page and drawn again.
        await chat.evaluate(() => {
            window.__gone = 0;
            new MutationObserver(() => { if (!document.querySelector(".chat-start-box")) window.__gone++; }).observe(document.body, { subtree: true, childList: true });
        });
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        // `.chat-start-wait` is NOT a ready signal here: LocalHost holds `online` for OFFLINE_GRACE_MS (3 s) after
        // the port drops, so the wait badge is already gone while the worker is still down and a tabs.list would
        // fail. Probe the sessions port for the `runtime` announce SessionServer.attach posts on connect — the same
        // thing LocalHost itself waits for — so the next step starts against a worker that answers.
        await expect.poll(() => chat.evaluate(() => new Promise((resolve) => {
            let done = false;
            const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
            let port;
            try { port = chrome.runtime.connect({ name: "ml-sessions" }); } catch { finish(false); return; }
            const t = setTimeout(() => { try { port.disconnect(); } catch { /* already gone */ } finish(false); }, 1500);
            port.onMessage.addListener((msg) => {
                if (msg && msg.type === "runtime") {
                    clearTimeout(t);
                    try { port.disconnect(); } catch { /* already gone */ }
                    finish(true);
                }
            });
            port.onDisconnect.addListener(() => { clearTimeout(t); finish(false); });
        })), { timeout: 15_000 }).toBe(true);
        expect(await chat.evaluate(() => window.__gone)).toBe(0);
        await expect(box).toHaveValue("half a thought");

        // A tab opened after the page is in the list the next time it opens, with the icon the runtime fetched.
        const later = await ext.context.newPage();
        await later.goto(site.url + "/?later");
        await chat.bringToFront();
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        const list = chat.getByRole("listbox", { name: "Where it runs" });
        await expect(list.locator(".tp-row", { hasText: "127.0.0.1" })).toHaveCount(2);
        await expect(list.getByRole("searchbox", { name: "Filter tabs" })).toBeVisible();
        await chat.keyboard.press("Escape");
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        await expect.poll(() => list.locator("img.tp-fav").count(), { timeout: 10_000 }).toBeGreaterThan(0);
        await chat.keyboard.press("Escape");

        // Settings has the housekeeping log, the one the DevTools panel shows.
        await chat.locator(".chat-gear-btn").click();
        await chat.getByRole("menuitem", { name: "Settings" }).click();
        await chat.getByRole("tab", { name: "Housekeeping" }).click();
        await expect(chat.locator(".chat-set-hk .hk-view")).toBeVisible();
        // …with the Background work section above it: the worker's declared jobs, read through DUMP_JOBS.
        const bgw = chat.getByRole("region", { name: "Background work" });
        // Every declared job has a row; their order is the order the worker's modules loaded in, so it is not asserted.
        // Matched WHOLE: "Screenshot compaction" is also inside "Archive screenshot compaction".
        for (const title of ["Screenshot compaction", "Archive screenshot compaction", "Saved-session cleanup", "Stored-value sweep", "Archive folder sync", "Price snapshot refresh", "Python pre-warm"]) {
            await expect(bgw.locator(".disc-label").getByText(title, { exact: true })).toHaveCount(1);
        }
        await bgw.getByRole("button", { name: /^Screenshot compaction/ }).click();
        await expect(bgw).toContainText("Runs 15 s after saved sessions stop changing");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

test("a worker restart does not redraw Settings: Runtimes keeps its scroll and never says offline", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const { page: chat, errors } = await openChatPage(ext);
        await chat.setViewportSize({ width: 1200, height: 520 });
        await chat.locator(".chat-gear-btn").first().click();
        await chat.getByRole("menuitem", { name: "Settings" }).click();
        await chat.getByRole("tab", { name: "Runtimes" }).click();
        await expect(chat.locator("section[aria-label=Storage]")).toBeVisible();
        const scroller = chat.locator(".chat-settings .chat-sheet-scroll");
        await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        const at = await scroller.evaluate((el) => el.scrollTop);
        expect(at).toBeGreaterThan(0);
        await chat.evaluate(() => {
            window.__saidOffline = false;
            new MutationObserver(() => { if (/Offline/.test(document.querySelector(".rt-sheet")?.textContent ?? "")) window.__saidOffline = true; })
                .observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        const cdp = await ext.context.newCDPSession(chat);
        await cdp.send("ServiceWorker.enable");
        await cdp.send("ServiceWorker.stopAllWorkers");
        // Back well inside the grace; the page reconnected without showing anything.
        await chat.waitForTimeout(1500);
        expect(await chat.evaluate(() => window.__saidOffline)).toBe(false);
        expect(await scroller.evaluate((el) => el.scrollTop)).toBe(at);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});

test("the display preferences saved on the chat page are there after a reload, and the panel's font size never resizes the page", async () => {
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, {});
        const { page: chat, errors } = await openChatPage(ext);
        const url = `chrome-extension://${ext.extensionId}/chat.html#/settings/extension`;
        const lines = chat.getByRole("switch", { name: "Show line numbers" }), speed = chat.getByRole("switch", { name: /Show generation speed/ });
        const wrap = chat.locator('select:has(option[value="scroll"])'), font = chat.locator(".stepper .set-val").first();
        const open = async () => {
            await chat.goto(url);
            await chat.reload();
            await chat.getByRole("tab", { name: "Appearance", exact: true }).or(chat.getByRole("button", { name: "Appearance", exact: true })).first().click();
            await expect(lines).toBeVisible();
        };
        const root = () => chat.evaluate(() => { const r = document.documentElement; return [r.dataset.codewrap, r.dataset.codelines, getComputedStyle(r).getPropertyValue("--fs").trim()]; });
        await open();
        expect(await root()).toEqual(["on", "off", "14px"]);
        await lines.check();
        await speed.check();
        await wrap.selectOption("scroll");
        await chat.getByTitle("Larger").first().click();
        await expect(font).toHaveText("110%");
        expect.soft(await root()).toEqual(["off", "on", "14px"]);
        await open();   // the reload
        await expect.soft(lines).toBeChecked();
        await expect.soft(speed).toBeChecked();
        await expect.soft(wrap).toHaveValue("scroll");
        await expect.soft(font).toHaveText("110%");
        expect.soft(await root()).toEqual(["off", "on", "14px"]);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); }
});

test("the page follows the extension's Theme from the start, and offers to keep following it or choose its own", async () => {
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { theme: "dark" });
        const { page: chat, errors } = await openChatPage(ext);
        await chat.emulateMedia({ colorScheme: "light" });
        const theme = () => chat.evaluate(() => document.documentElement.getAttribute("data-theme"));
        // Without opening Settings: the extension's config is loaded at the page's start (it used to wait for Settings).
        await expect.poll(theme).toBe("dark");
        await chat.locator(".chat-gear-btn").first().click();
        // The choices open in a flyout beside the menu, which closes when one is picked: open it again each time.
        const menu = chat.getByRole("menu", { name: "Theme for this page" });
        const openTheme = () => chat.getByRole("menuitem", { name: /Theme for this page/ }).click();
        await openTheme();
        await expect(menu.getByRole("menuitemradio")).toHaveText(["Like the extension (Dark)", "System", "Light", "Dark"]);
        await menu.getByRole("menuitemradio", { name: "Light" }).click();
        expect(await theme()).toBe("light");
        // Its own choice holds when the extension's changes; following the extension tracks it.
        await configureExtension(ext.sw, { theme: "dark" });
        expect(await theme()).toBe("light");
        await openTheme();
        await menu.getByRole("menuitemradio", { name: /Like the extension/ }).click();
        expect(await theme()).toBe("dark");
        await ext.sw.evaluate(() => chrome.storage.sync.set({ theme: "light" }));
        await expect.poll(theme).toBe("light");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); }
});

test("the attention list proposes the archive: Keep them turns it on from the click, then offers a folder", async () => {
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { sessionArchive: false });
        const { page: chat, errors } = await openChatPage(ext);
        // Suggestions only: there may be no count, but the list is there to open.
        await chat.locator(".chat-list-foot .chat-att-btn").click();
        const sheet = chat.getByRole("main", { name: "Needs attention" });
        const off = sheet.locator(".chat-att-item", { hasText: "Old sessions are deleted, not kept" });
        await expect(off).toBeVisible();
        await off.getByRole("button", { name: "Keep them" }).click();
        // The setting is written, the worker follows it, and the runtime's codes move on to the next step.
        await expect.poll(() => ext.sw.evaluate(() => chrome.storage.sync.get("sessionArchive").then((c) => c.sessionArchive))).toBe(true);
        await expect(off).toHaveCount(0);
        const folder = sheet.locator(".chat-att-item", { hasText: "Keep a copy of the archive on disk" });
        await expect(folder).toBeVisible();
        await expect(folder.getByRole("button", { name: "Pick a folder" })).toBeVisible();

        // In Settings the folder sits under the switch it depends on, and only while that is on.
        await chat.locator(".chat-gear-btn").first().click();
        await chat.getByRole("menuitem", { name: "Settings" }).click();
        await chat.getByRole("tab", { name: "Extension" }).click();
        await chat.getByRole("tab", { name: "Appearance" }).click();
        const group = chat.getByRole("group", { name: "Archive folder" });
        await expect(group).toBeVisible();
        await chat.getByRole("switch", { name: "Archive sessions instead of deleting them" }).uncheck();
        await expect(group).toHaveCount(0);
        await expect(chat.getByText("(above)")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); }
});

// A CONTENT SCRIPT LIVES AS LONG AS THE EXTENSION THAT INJECTED IT. Reload or update the extension and every tab
// already open keeps its page and loses its listener, so the next message to it rejects with Chrome's "Could not
// establish connection. Receiving end does not exist." That rejection escaped `agent.start` and reached the person
// as Chrome's own string, which names no cause and no remedy — and it skipped the sentence written for exactly this
// in `session-commands.ts`, because a THROW never reaches the branch that reads the outcome.
//
// The condition is built here by loading a bundle whose content scripts match nothing, rather than by reloading the
// extension: `chrome.runtime.reload()` leaves a Playwright persistent context without a usable extension at all.
// What matters is reproduced exactly either way — a tab the extension MAY script, with no listener in it — and the
// test asserts both halves of that before driving anything, because a tab that could not be scripted would make
// this pass for the wrong reason.

/** A copy of `dist/` whose content scripts match nothing, so a tab gets none. */
function distWithoutContentScripts() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-nocs-"));
    // The same bundle the harness would have loaded, including an `E2E_DIST` someone built elsewhere on purpose.
    fs.cpSync(path.resolve(process.env.E2E_DIST || "dist"), dir, { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    for (const cs of m.content_scripts) cs.matches = ["https://nothing.invalid/*"];
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m, null, 2));
    return dir;
}

test("a run starts on a tab whose content script is gone, by putting it back", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const dist = distWithoutContentScripts();
    const ext = await launchExtension({ dist });
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        fake.setScript([{ content: "the page is a demo" }]);

        const target = await ext.context.newPage();
        await target.goto(site.url + "/");
        expect(await target.evaluate(() => !!window.ml), "no content script ran in the target tab").toBe(false);

        const { page: chat, errors } = await openChatPage(ext);
        // THE PRECONDITION, both halves. Scriptable and unanswering is the state an extension reload leaves behind;
        // either half alone would make the rest of this test prove something else.
        const before = await chat.evaluate(async () => {
            const t = (await chrome.tabs.query({})).find((x) => x.url?.startsWith("http"));
            const out = { id: t.id };
            const [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => 1 });
            out.scriptable = r.result === 1;
            try { await chrome.tabs.sendMessage(t.id, { type: "ML_PING" }); out.answered = true; }
            catch (e) { out.answered = false; out.why = String((e && e.message) || e); }
            return out;
        });
        expect(before.scriptable, "the extension may script the tab").toBe(true);
        expect(before.answered, "but nothing in it is listening").toBe(false);
        expect(before.why).toMatch(/Receiving end does not exist|Could not establish connection/);

        await chat.locator(".chat-start-box textarea").fill("what do you make of this page?");
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        await chat.getByRole("listbox", { name: "Where it runs" }).getByRole("option")
            .filter({ hasText: /127\.0\.0\.1|localhost/ }).first().click();
        await chat.getByRole("button", { name: "Start the run" }).click();

        // It runs. Before the fix this was Chrome's string in a red notice and no session at all.
        // It RUNS. Wait on the run reaching the model first: that is the thing this test is about, and it separates
        // "the start was refused" from "the transcript is still catching up", which on a loaded machine running
        // several browsers at once is a real difference of seconds.
        await expect.poll(() => fake.calls().length, { timeout: 30000 }).toBe(1);
        await expect(chat.locator(".chat-main")).toContainText("the page is a demo", { timeout: 30000 });
        await expect(chat.getByText(/Receiving end does not exist/)).toHaveCount(0);
        // And the tab really got its content script back, rather than the run going somewhere else: it answers now.
        const after = await chat.evaluate(async (id) => {
            try { await chrome.tabs.sendMessage(id, { type: "ML_PING" }); return true; } catch { return false; }
        }, before.id);
        expect(after, "the tab's content script is back and listening").toBe(true);
        // The site is in no list, so the run's tools went into the content scripts' world: the page has no window.ml
        // (SITE_PRESENCE.md step 3).
        expect(await target.evaluate(() => !!window.ml), "a hidden page with a run has no window.ml").toBe(false);
        expect(errors).toEqual([]);
    } finally {
        await ext.context.close();
        fake.close?.(); site.close?.();
        fs.rmSync(dist, { recursive: true, force: true });
    }
});

// THE EXTENSION'S SETTINGS ON THE CHAT PAGE. The page has its own pill tabs above the view, so the view's five groups
// take the page's style (settings.tsx `layout`): a secondary pill row on a wide screen, and on a phone no inner tabs at
// all, every group under its heading, which is the layout a search already uses. The search must still land on the
// section a match is in, which on a phone is the only way to reach a setting without scrolling for it.
test("the extension's settings on the chat page: pills on a wide screen, one page on a phone, and search finds a setting in either", async () => {
    const ext = await launchExtension();
    try {
        for (const [width, phone] of [[1300, false], [390, true]]) {
            const page = await ext.context.newPage();
            await page.setViewportSize({ width, height: 820 });
            await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/extension`);
            await page.locator(".settings .set-search").waitFor();
            expect(await page.locator(".settings .set-tabs").count(), "never the DevTools underline tabs on the chat page").toBe(0);
            if (phone) {
                expect(await page.locator(".set-pills").count(), "no inner tabs on a phone").toBe(0);
                expect(await page.locator(".set-search-tab").allTextContents()).toEqual(["Connection", "Models", "Appearance", "Advanced", "Permissions"]);
            } else {
                expect(await page.locator(".set-pills [role=tab]").allTextContents()).toEqual(["Connection", "Models", "Appearance", "Advanced", "Permissions"]);
                await page.locator(".set-pills [role=tab]", { hasText: "Permissions" }).click();
                await expect(page.getByText("Sites that approve their own actions", { exact: true })).toBeVisible();   // exact: the Site access note also names it
            }
            // "has done nothing" is in a help text on the Appearance group, not in any label.
            await page.locator(".settings .set-search").fill("has done nothing");
            const headings = page.locator(".set-search-tab:not(.set-miss)");
            await expect(headings).toHaveText(["Appearance"]);
            await expect(page.locator(".set-field:not(.set-miss)", { hasText: "Keep unpinned sessions for" })).toBeVisible();
            await page.close();
        }
    } finally { await ext.close(); }
});

// `#/settings/extension/backup` is the popup's "Backup and restore…" link: it lands on that block, with the Storage
// section open through the same persisted state a click on its heading uses, so it is still open on the next visit.
test("#/settings/extension/backup opens the Storage section and scrolls to Backup and restore, and the section stays open", async () => {
    const ext = await launchExtension();
    try {
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1300, height: 600 });
        const url = `chrome-extension://${ext.extensionId}/chat.html`;
        await page.goto(`${url}#/settings/extension`);
        await page.locator(".settings .set-search").waitFor();
        await page.evaluate(() => localStorage.setItem("ml_set_collapsed", JSON.stringify({ storage: true })));
        await page.goto(`${url}#/settings/extension/backup`);
        await page.reload();
        const block = page.locator("#set-backup");
        await expect(block).toBeVisible();
        await expect(block).toBeInViewport();
        expect(await page.evaluate(() => JSON.parse(localStorage.getItem("ml_set_collapsed") || "{}").storage), "persisted open").toBe(false);
        await page.goto(`${url}#/settings/extension`);
        await page.reload();
        await page.locator(".set-pills [role=tab]", { hasText: "Appearance" }).click();
        await expect(page.locator("#set-backup")).toBeVisible();
        await page.close();
    } finally { await ext.close(); }
});

// --- the extension's settings by address, from the hash and from a window-ml: link (LINKS.md) ---

// The rest of the extension's settings addresses (LINKS.md, "Addresses"): a panel tab and section open as the backup
// anchor does, and one setting's row is scrolled to and marked. The page reads its own hash for both.
test("#/settings/extension/<tab>/<section> opens that section, and #/setting/<key> scrolls to and marks the row", async () => {
    const ext = await launchExtension();
    try {
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1300, height: 600 });
        const url = `chrome-extension://${ext.extensionId}/chat.html`;
        await page.goto(`${url}#/settings/extension`);
        await page.locator(".settings .set-search").waitFor();
        await page.evaluate(() => localStorage.setItem("ml_set_collapsed", JSON.stringify({ shell: true })));
        await page.goto(`${url}#/settings/extension/advanced/shell`);
        await page.reload();
        const shell = page.locator('details.set-section[data-section="shell"]');
        await expect(shell).toHaveAttribute("open", "");
        await expect(page.locator(".set-pills [role=tab][aria-selected=true]")).toHaveText("Advanced");

        // A setting's address names no main view of its own: it opens Settings → Extension over the list.
        await page.goto(`${url}#/setting/autoApproveReadonly`);
        await page.reload();
        const row = page.locator('.set-marked[data-setting~="autoApproveReadonly"]');
        await expect(row).toBeVisible();
        await expect(row).toBeInViewport();
        await expect(page).toHaveURL(/#\/settings\/extension$/);

        // The address the worker opens for a HUD card's link (OPEN_CHAT_PAGE): its tab and section, row marked.
        await page.evaluate(() => localStorage.setItem("ml_set_collapsed", JSON.stringify({ shell: true })));
        await page.goto(`${url}#/setting/shellEnabled`);
        await page.reload();
        await expect(page.locator(".set-pills [role=tab][aria-selected=true]")).toHaveText("Advanced");
        await expect(shell).toHaveAttribute("open", "");
        await expect(page.locator('.set-marked[data-setting~="shellEnabled"]')).toBeInViewport();
        await page.close();
    } finally { await ext.close(); }
});

/** How long, in ms, a session just opened on the chat page may take to arrive from the worker on a loaded runner. */
const FIRST_DELIVERY_MS = 15_000;

/**
 * How far a session opened on the chat page got, for a timeout's message: what the page draws for it, how many messages, and
 * how many events a fresh subscription to the session channel receives for it in 3 s (does the worker deliver it at all).
 * @param {any} ext the launched extension
 * @param {any} chat the chat page
 * @param {string} hash the session's hash
 * @returns {Promise<string>}
 */
async function sessionArrival(ext, chat, hash) {
    const drawn = await chat.evaluate(() => ({ url: location.hash, empty: document.querySelector(".chat-main .chat-transcript .empty")?.textContent ?? null, msgs: document.querySelectorAll(".chat-main .msg").length })).catch((e) => ({ error: String(e) }));
    const events = [];
    const w = await watchSessionEvents(ext, (ev) => events.push(ev?.type ?? "?")).catch(() => null);
    if (w) { await w.follow(hash).catch(() => {}); await new Promise((r) => setTimeout(r, 3000)); await w.close(); }
    return `session ${hash}: the page drew ${JSON.stringify(drawn)}; a fresh subscription got ${w ? `${events.length} event(s) in 3 s (${[...new Set(events)].join(", ") || "none"})` : "no watcher"}`;
}

// A `window-ml:` link in a reply on the extension's chat page sets the page's hash in place (LINKS.md, "What a click
// does"), so it opens the same view the address would.
test("a window-ml: link in a reply on the chat page opens that settings section", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        fake.setScript([{ content: "Set it up under [Programs](window-ml:settings/extension/advanced/shell)." }]);
        const { page: chat, errors } = await openChatPage(ext);
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const hash = await site1.evaluate(async () => {
            const c = window.ml.createChat({});
            await c.chat("where do programs go?");
            return c.hash;
        });
        await chat.locator(`.chat-row[data-session="local:${pageSessionKeyOf(new URL(site.url).origin, hash)}"]`).click();
        const link = chat.locator(".chat-main span.md-addr", { hasText: "Programs" });
        // The link is in the REPLY, so this waits on the worker's first delivery of the session to the page, not on the link: a
        // loaded runner has taken over 5 s for it (main, 12-05 to 12-09, passed on retry each time). On a timeout it says how far
        // the session got.
        try { await expect(link).toBeVisible({ timeout: FIRST_DELIVERY_MS }); }
        catch (e) { throw new Error(`${e.message}\n${await sessionArrival(ext, chat, pageSessionKeyOf(new URL(site.url).origin, hash))}`); }
        await link.click();
        await expect(chat.locator('details.set-section[data-section="shell"]')).toHaveAttribute("open", "");
        await expect(chat.locator(".set-pills [role=tab][aria-selected=true]")).toHaveText("Advanced");

        // The way back from the link is to the session it was clicked in, by the browser's Back and by Settings' own
        // back arrow, never to the list.
        const inSession = new RegExp(`#/s/local%3A${encodeURIComponent(pageSessionKeyOf(new URL(site.url).origin, hash))}$`);
        await chat.goBack();
        await expect(chat.locator(".settings")).toHaveCount(0);
        await expect(link).toBeVisible();
        await expect(chat).toHaveURL(inSession);
        await link.click();
        await expect(chat.locator('details.set-section[data-section="shell"]')).toHaveAttribute("open", "");
        await chat.getByRole("button", { name: "Close settings" }).click();
        await expect(chat.locator(".settings")).toHaveCount(0);
        await expect(link).toBeVisible();
        await expect(chat).toHaveURL(inSession);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

// --- `ml` in the chat page's own console (chat-console.ts) ---

// The chat page is an extension page, so no injected.js puts window.ml there; chat-console.ts builds the chat and model
// members from the same modules and relays them itself. Each member must be window.ml's own (a typo'd or renamed one
// would be a different API in one console), a one-shot chat, a streamed chat and the model list must reach the worker,
// and nothing that starts a run or reads a page is there.
test("the chat page's console has ml with window.ml's chat and model members, and no agent", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model" });
        fake.setScript([{ content: "one-shot answer" }, { content: "streamed answer" }]);
        const { page, errors } = await openChatPage(ext);

        const members = await page.evaluate(() => Object.keys(window.ml).filter((k) => k !== "ready").sort());
        const site1 = await ext.context.newPage();
        await site1.goto(site.url + "/");
        await waitForMl(site1);
        const kinds = await site1.evaluate((names) => names.map((n) => typeof window.ml[n]), members);
        expect(kinds.every((k) => k === "function"), `every console member is a window.ml function: ${members}`).toBe(true);
        for (const absent of ["agent", "createAgent", "step", "look", "fetch", "read", "pythonExec"]) {
            expect(members, `${absent} needs a site's page`).not.toContain(absent);
        }

        expect(await page.evaluate(async () => (await window.ml.ready) === window.ml)).toBe(true);
        expect(await page.evaluate(() => window.ml.chat("hello"))).toBe("one-shot answer");
        const streamed = await page.evaluate(async () => {
            const deltas = [];
            const c = window.ml.createChat({});
            const reply = await c.chat("again", { onToken: (d) => deltas.push(d) });
            return { reply, deltas: deltas.join(""), turns: c.messages.length };
        });
        expect(streamed).toEqual({ reply: "streamed answer", deltas: "streamed answer", turns: 2 });
        expect(await page.evaluate(async () => (await window.ml.models()).map((m) => m.id ?? m.name ?? m))).toContain("fake-model");
        expect(fake.calls().length).toBe(2);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

// --- the extension's settings on the chat page, measured: the model fields and the switch rows ---

// The model fields (`.model-pick`): the caret button lies inside the text box, and the box fills its wrapper.
test("the extension's settings on the chat page: every model field's caret lies inside the field, at its right edge", async () => {
    const ext = await launchExtension();
    try {
        for (const width of [390, 1280]) {
            const page = await ext.context.newPage();
            await page.setViewportSize({ width, height: 844 });
            await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/extension`);
            await page.locator(".settings .set-search").waitFor();
            if (width > 390) await page.locator(".set-pills [role=tab]", { hasText: "Models" }).click();
            await page.locator(".model-pick").first().waitFor();
            await page.evaluate(() => document.querySelectorAll("details.set-section").forEach((d) => { d.open = true; }));
            await expect(page.locator(".model-pick:visible")).toHaveCount(5);
            const fields = await page.locator(".model-pick").evaluateAll((wraps) => wraps.map((w) => {
                const box = (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
                return { key: w.closest("[data-setting]")?.getAttribute("data-setting"), wrap: box(w), input: box(w.querySelector("input")), caret: box(w.querySelector(".model-pick-caret")) };
            }));
            for (const { key, wrap, input, caret } of fields) {
                const at = `${key} at ${width}: ${JSON.stringify({ wrap, input, caret })}`;
                expect(Math.abs(input.right - wrap.right), at).toBeLessThanOrEqual(1);
                expect(caret.left, at).toBeGreaterThanOrEqual(input.left);
                expect(caret.right, at).toBeLessThanOrEqual(input.right);
                expect(caret.top, at).toBeGreaterThanOrEqual(input.top);
                expect(caret.bottom, at).toBeLessThanOrEqual(input.bottom);
            }
            await page.close();
        }
    } finally { await ext.close(); }
});

// The switch rows on a touch screen: each row's box is a 44px tap target that no other control's box reaches into, its words stay where a mouse has them, and a mouse keeps the rows as they were.
test("the extension's settings on the chat page: a switch row is a 44px tap target on touch, and unchanged with a mouse", async () => {
    // Chrome moves a tap towards the nearest control within its guess of a finger's size, which near the line where two
    // rows meet picks either. Off here, so a tap lands where it is sent and the rows' own boxes are what is measured.
    const ext = await launchExtension({ args: ["--blink-settings=touchAdjustmentEnabled=false"] });
    try {
        // A utility model, so the two rows gated on one are enabled and can be tapped.
        await configureExtension(ext.sw, { utilityModel: "fake-model" });
        // How much a minimum height adds to what the control's own words take. Measured with a mouse, where nothing may:
        // the words wrap by the machine's fonts, so a fixed ceiling on the height says nothing.
        const stretched = (loc) => loc.evaluate((e) => {
            const h = e.getBoundingClientRect().height;
            e.style.minHeight = "0";
            const own = e.getBoundingClientRect().height;
            e.style.minHeight = "";
            return h - own;
        });
        const open = async (touch) => {
            const page = await ext.context.newPage();
            await page.setViewportSize({ width: 390, height: 844 });
            const cdp = await ext.context.newCDPSession(page);
            await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/extension`);
            await page.locator(".settings .set-search").waitFor();
            // Touch is turned on AFTER the navigation: an extension page starts in a fresh renderer, which drops it.
            if (touch) {
                await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
                await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            }
            expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(touch);
            await page.evaluate(() => document.querySelectorAll("details.set-section").forEach((d) => { d.open = true; }));
            await expect(page.locator('[data-setting="utilityForceCpu"] input.switch')).toBeEnabled();
            // A VS Code code theme draws the one switch row that is not a section's own child, right under a button.
            await page.locator('select:has(option[value="vscode"])').selectOption("vscode");
            await expect(page.locator(".set-codetheme-vscode input.switch")).toBeVisible();
            return { page, cdp };
        };
        const rows = (page) => page.locator(".set-check:has(> input.switch):visible");

        const mouse = await open(false);
        const fine = await rows(mouse.page).evaluateAll((els) => els.map((e) => ({
            height: e.getBoundingClientRect().height, line: parseFloat(getComputedStyle(e).lineHeight),
            padding: getComputedStyle(e).padding,
        })));
        expect(fine.length).toBeGreaterThan(5);
        for (const r of fine) {
            expect(Math.abs(r.height - Math.round(r.height / r.line) * r.line), `a mouse's row is its lines of text: ${JSON.stringify(r)}`).toBeLessThan(0.5);
            expect(r.padding, "no added padding with a mouse").toBe("0px");
        }
        // The space between the WORDS of neighbouring elements, which the added padding must not change.
        const spacing = () => {
            const words = (key) => document.querySelector(`[data-setting="${key}"] > span`).getBoundingClientRect();
            const row = document.querySelector('[data-setting="listPageSessions"]');
            return {
                rowToRow: words("autoTitles").top - words("utilityForceCpu").bottom,
                fieldToRow: words("utilityForceCpu").top - document.querySelector('[data-setting="utilityNumCtx"]').getBoundingClientRect().bottom,
                rowToHint: row.nextElementSibling.getBoundingClientRect().top - words("listPageSessions").bottom,
            };
        };
        const spaced = await mouse.page.evaluate(spacing);
        expect(spaced.rowToRow).toBeCloseTo(10, 0);
        await mouse.page.close();

        const { page, cdp } = await open(true);
        const tap = async (x, y) => {
            await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        };
        const touched = await page.evaluate(spacing);
        expect(touched.fieldToRow).toBeCloseTo(spaced.fieldToRow, 0);
        expect(touched.rowToHint).toBeCloseTo(spaced.rowToHint, 0);
        // Two switch rows in a row: 44px from one first line to the next, so the two boxes meet and do not overlap.
        expect(touched.rowToRow).toBeGreaterThan(spaced.rowToRow);
        const count = await rows(page).count();
        expect(count).toBe(fine.length);
        for (let i = 0; i < count; i++) {
            const row = rows(page).nth(i);
            await row.evaluate((e) => e.scrollIntoView({ block: "center" }));
            const name = await row.getAttribute("data-setting") ?? await row.innerText();
            const probe = await row.evaluate((e) => {
                const r = e.getBoundingClientRect();
                // Any other control whose box the row's box covers would have its taps taken.
                const covered = [...document.querySelectorAll(".chat-settings-body :is(input, button, select, textarea, a, summary, label)")]
                    .filter((o) => o !== e && !e.contains(o) && !o.contains(e))
                    .filter((o) => { const b = o.getBoundingClientRect(); return b.height && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 0.5 && Math.min(b.right, r.right) - Math.max(b.left, r.left) > 0.5; })
                    .map((o) => o.outerHTML.slice(0, 80));
                return { height: r.height, x: r.left + r.width / 2, sx: r.right - 8, top: r.top + 2, bottom: r.bottom - 2, covered };
            });
            expect(probe.height, `${name}: the row's height on touch`).toBeGreaterThanOrEqual(44);
            expect(probe.covered, `${name}: other controls under its box`).toEqual([]);
            const sw = row.locator("input.switch");
            let was = await sw.isChecked();
            for (const [x, y] of [[probe.x, probe.top], [probe.sx, probe.bottom]]) {
                await tap(x, y);
                await expect(sw, `${name}: a tap at ${x},${y} flips it`).toBeChecked({ checked: !was });
                was = !was;
            }
        }
        // The "This page" sheet's own switch row, which its two lines of text already make tall enough.
        await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/page`);
        const group = page.locator("label.chat-set-row", { hasText: "Group all tool calls" });
        await group.evaluate((e) => e.scrollIntoView({ block: "center" }));
        const box = await group.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        const sw = group.locator("input.switch");
        let was = await sw.isChecked();
        for (const y of [box.y + 2, box.y + box.height - 2]) {
            await tap(box.x + box.width / 2, y);
            await expect(sw).toBeChecked({ checked: !was });
            was = !was;
        }
    } finally { await ext.close(); }
});

// --- the extension's settings on a phone: nothing sideways, 44px targets, the switch rows of the server tools ---

test("the extension's settings at a phone's width: nothing scrolls sideways, the named targets are 44px on touch, and a mouse keeps them", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        const root = "/Users/someone/projects/a-rather-long-workspace-folder-name/with-a-nested/repository-checkout";
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", utilityModel: "fake-model", shellRoots: [root] });
        fake.setServerTools([{ id: "web_research", name: "Web research", specs: [{ name: "search_the_web", description: "Search the web for a query and return the top results with their titles and links.", parameters: { type: "object", properties: {} } }] }]);
        await ext.sw.evaluate((at) => chrome.storage.local.set({ ml_site_requests: { v: 1, entries: [
            { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: true, at, state: "pending", asks: 1 }] } }), Date.now() - 60000);
        // A saved session, so Storage lists a largest one: a chat started from the chat page is kept.
        const { page: chatting } = await openChatPage(ext);
        fake.setScript([{ content: "one ".repeat(200) }, { content: "a title" }]);
        await chatting.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        await chatting.locator(".chat-start-box textarea").fill("A rather long question about the quarterly figures, to give the session a long title");
        await chatting.locator(".chat-start-box textarea").press("Enter");
        await expect(chatting.locator(".chat-main")).toContainText("one one");
        await chatting.close();
        const height = (loc) => loc.evaluate((e) => e.getBoundingClientRect().height);
        // How much a minimum height adds to what the control's own words take. Measured with a mouse, where nothing may:
        // the words wrap by the machine's fonts, so a fixed ceiling on the height says nothing.
        const stretched = (loc) => loc.evaluate((e) => {
            const h = e.getBoundingClientRect().height;
            e.style.minHeight = "0";
            const own = e.getBoundingClientRect().height;
            e.style.minHeight = "";
            return h - own;
        });
        const open = async (touch) => {
            const page = await ext.context.newPage();
            await page.setViewportSize({ width: 390, height: 844 });
            const cdp = await ext.context.newCDPSession(page);
            await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/extension`);
            await page.locator(".settings .set-search").waitFor();
            if (touch) {
                await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
                await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            }
            expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(touch);
            await page.evaluate(() => document.querySelectorAll("details.set-section").forEach((d) => { d.open = true; }));
            // A click from the page: with touch emulated, a mouse's click is never answered.
            await page.locator('.set-section[data-section="servertools"] .disc-head').first().evaluate((e) => e.click());
            await page.locator(".srv-fn").first().waitFor();
            await page.locator(".man-add select").waitFor();
            await page.locator(".req-row").waitFor();
            return page;
        };
        const targets = (page) => ({
            "server tools refresh": page.locator('.set-section[data-section="servertools"] .raw-btn'),
            "font size smaller": page.locator(".stepper button").first(),
            "backup form radio row": page.locator("#set-backup .bk-choices > .set-check").first(),
            "Let it start agents too": page.locator(".req-check"),
            "a test button": page.locator(".man-add .test-btn"),
            "Always allow": page.locator(".req-row .test-btn", { hasText: "Always allow" }),
        });
        for (const touch of [false, true]) {
            const page = await open(touch);
            for (const [name, loc] of Object.entries(targets(page))) {
                await loc.waitFor();
                if (touch) expect.soft(await height(loc), `${name} on touch`).toBeGreaterThanOrEqual(44);
                else expect.soft(await stretched(loc), `${name} with a mouse`).toBeLessThan(0.5);
            }

            // Nothing sideways in the manifests section: the dropdown ends inside its form, and no box is wider than shown.
            const man = await page.locator(".man-add").evaluate((form) => {
                const view = form.closest(".view");
                return { select: form.querySelector("select").getBoundingClientRect().right, form: form.getBoundingClientRect().right, over: view.scrollWidth - view.clientWidth };
            });
            expect.soft(man.select, JSON.stringify(man)).toBeLessThanOrEqual(man.form + 0.5);
            expect.soft(man.over, JSON.stringify(man)).toBeLessThanOrEqual(0);

            // A server tool's function is a switch row, its description under its name.
            const fn = await page.locator(".srv-fn").first().evaluate((row) => {
                const r = (s) => row.querySelector(s).getBoundingClientRect();
                return { role: row.querySelector("input").className, name: r("code").bottom, desc: r(".hint").top, descLeft: r(".hint").left, nameLeft: r("code").left, sw: r("input").left, text: r(".hint").right };
            });
            expect.soft(fn.role).toContain("switch");
            expect.soft(fn.desc, JSON.stringify(fn)).toBeGreaterThanOrEqual(fn.name - 0.5);
            expect.soft(fn.descLeft).toBeCloseTo(fn.nameLeft, 0);
            expect.soft(fn.sw, "the switch is beside the words").toBeGreaterThanOrEqual(fn.text);

            // Every answer to a waiting request is on one line.
            const answers = await page.locator(".req-row .test-btn").evaluateAll((els) => els.map((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects().length; }));
            expect.soft(answers, "lines of each answer").toEqual(answers.map(() => 1));

            // Allow and Deny are drawn as buttons: a border, as a secrets row's have.
            const borders = await page.locator(".req-row .test-btn").evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).borderTopWidth)));
            expect.soft(borders.length).toBeGreaterThan(1);
            for (const b of borders) expect.soft(b).toBeGreaterThan(0);

            // The model status card is one column.
            const lefts = await page.locator(".set-test .test-grid > .test-row").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
            expect.soft(lefts.length).toBeGreaterThan(1);
            expect.soft(new Set(lefts).size, `one column: ${lefts}`).toBe(1);
            // Its models start at one x, past the longest role name.
            const models = await page.locator(".set-test .test-row .name").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
            expect.soft(new Set(models).size, `the models line up: ${models}`).toBe(1);

            // A largest session's title reaches past the middle of its list, into the column a bar would have had.
            const largest = await page.locator(".stor-largest").evaluate((g) => ({ grid: g.getBoundingClientRect().width, title: g.querySelector(".stor-toolrow > span").getBoundingClientRect().width }));
            expect.soft(largest.title, JSON.stringify(largest)).toBeGreaterThan(largest.grid * 0.6);
            await page.close();
        }
    } finally { await ext.close(); await fake.stop(); }
});

test("the Settings tab row shows that there are more tabs, at the edge they are past", async () => {
    const ext = await launchExtension();
    try {
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/page`);
        const tabs = page.locator(".chat-set-tabs");
        await tabs.waitFor();
        const mask = () => tabs.evaluate((e) => getComputedStyle(e).maskImage);
        const past = () => tabs.evaluate((e) => ({ over: e.scrollWidth - e.clientWidth, last: e.lastElementChild.getBoundingClientRect().right - e.getBoundingClientRect().right }));
        // The extension's tabs join the row once the runtime has described itself.
        await expect.poll(async () => (await past()).over, { message: "the last tab is past the edge" }).toBeGreaterThan(0);
        await expect(tabs).toHaveClass(/\bmore-right\b/);
        await expect(tabs).not.toHaveClass(/\bmore-left\b/);
        expect(await mask()).toContain("gradient");
        await tabs.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
        await expect(tabs).toHaveClass(/\bmore-left\b/);
        await expect(tabs).not.toHaveClass(/\bmore-right\b/);
        await page.setViewportSize({ width: 1280, height: 844 });
        await expect(tabs).not.toHaveClass(/\bmore-(left|right)\b/);
        await expect.poll(mask).toBe("none");
    } finally { await ext.close(); }
});

/** A 24-bit BMP of one colour, `w` by `h`. */
function bmp(w, h) {
    const row = Math.ceil((w * 3) / 4) * 4, out = Buffer.alloc(54 + row * h, 0);
    out.write("BM", 0);
    out.writeUInt32LE(out.length, 2);
    out.writeUInt32LE(54, 10);
    out.writeUInt32LE(40, 14);
    out.writeInt32LE(w, 18);
    out.writeInt32LE(h, 22);
    out.writeUInt16LE(1, 26);
    out.writeUInt16LE(24, 28);
    out.writeUInt32LE(row * h, 34);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[54 + y * row + x * 3] = 200;
    return out;
}

test("an attached SVG and BMP are sent as PNG at their natural size, and a broken SVG is left out with its sentence", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="red"/></svg>';
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", defaultModelVision: "yes" });
        fake.setScript([{ content: "seen" }]);
        const { page: chat, errors } = await openChatPage(ext);
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
        await chat.locator('.chat-start-box input[type="file"]').setInputFiles([
            { name: "box.svg", mimeType: "image/svg+xml", buffer: Buffer.from(SVG) },
            { name: "dot.bmp", mimeType: "image/bmp", buffer: bmp(5, 3) },
            { name: "broken.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg") },
        ]);
        const thumbs = chat.locator(".chat-start-box .cthumb img");
        await expect(thumbs).toHaveCount(2);
        await expect(chat.locator(".chat-start-box .file-pill.refused")).toContainText("broken.svg was left out: this browser cannot draw it.");
        await expect(chat.locator(".chat-start-box .cthumb-load")).toHaveCount(0);
        const drawn = await thumbs.evaluateAll((imgs) => Promise.all(imgs.map(async (i) => { await i.decode(); return { head: i.src.slice(0, 33), width: i.naturalWidth, height: i.naturalHeight }; })));
        const head = "data:image/png;base64,iVBORw0KGgo";
        expect(drawn).toEqual([{ head, width: 40, height: 30 }, { head, width: 5, height: 3 }]);

        await chat.locator(".chat-start-box textarea").fill("what are these?");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat.locator(".chat-main")).toContainText("seen");
        const sent = JSON.stringify(fake.calls()[0].messages.at(-1));
        expect(sent.match(/data:image\/[a-z+]+;base64,/g)).toEqual(["data:image/png;base64,", "data:image/png;base64,"]);
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});
