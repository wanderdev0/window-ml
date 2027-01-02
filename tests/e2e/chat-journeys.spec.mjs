// chat-journeys.spec.mjs — a person's whole path through a feature of the chat page in the BUILT extension (the real worker,
// its stores and a scripted fake model): files, the session list, drafts, approvals and settings. Each test drives the page
// by clicks and keys only, and reads both what the person sees and what the store or the model's request holds. The web
// spec (chat-web.spec.mjs) covers the same controls against a fake host; these rows are the wiring between them.
import fs from "node:fs";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { pressOpen } from "./open-answer.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const NO_PYODIDE = !fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url));
const NEEDS = "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)";

/** Start the extension on a fake model, with one chat page open; page errors are collected for the caller to assert. */
async function setUp(config = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", ...config });
    const chat = await ext.context.newPage();
    await chat.setViewportSize({ width: 1280, height: 860 });
    const errors = [];
    chat.on("pageerror", (e) => errors.push(e.message));
    const url = `chrome-extension://${ext.extensionId}/chat.html`;
    await chat.goto(url);
    await chat.locator(".chat").waitFor();
    const close = async () => { await ext.context.close(); await fake.stop(); };
    return { fake, ext, chat, errors, url, close };
}

/** Fill the start box as a chat and send it; resolves to the new session's key once the reply `answer` is drawn. */
async function startChat(chat, text, answer) {
    await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Chat" }).click();
    await chat.locator(".chat-start-box textarea").fill(text);
    await chat.locator(".chat-start-box textarea").press("Enter");
    await expect(chat.locator(".chat-main")).toContainText(answer, { timeout: 20000 });
    return decodeURIComponent(chat.url().split("#/s/")[1]);
}

/** Leave the open session for the start box, by the list's `+` beside this browser. */
async function newSession(chat) {
    await chat.getByRole("button", { name: "Start a session on This browser" }).first().click();
    await expect(chat.locator(".chat-start-box textarea")).toBeVisible();
}

const rowOf = (chat, key) => chat.locator(`.chat-row[data-session="${key}"]`);
const composer = (chat) => chat.locator(".composer .cinput");

/** The content of the last tool result a recorded request carries. */
const lastTool = (call) => String(call.messages.filter((m) => m.role === "tool").at(-1)?.content);

/** Press the chat page's Approve buttons as they come up, until the model has been asked `n` times. */
async function approveOnPage(chat, fake, n) {
    const approve = chat.locator(".chat-transcript").getByRole("button", { name: "Approve", exact: true });
    await expect.poll(async () => {
        if (await approve.first().isVisible()) await pressOpen(approve.first(), { timeout: 3000 }).catch(() => {});
        return fake.calls().length;
    }, { timeout: 60000 }).toBe(n);
}

// --- files: attached, written by a run, then looked at, renamed, moved and deleted by the person ---

test("files: two attachments reach the model; the run's files are viewed, renamed, moved and deleted, and a reload and the next turn see the same", async () => {
    test.skip(NO_PYODIDE, NEEDS);
    test.setTimeout(150000);
    const { fake, chat, errors, close } = await setUp();
    try {
        const write = [
            "import os",
            "os.makedirs('/files/agent/archive', exist_ok=True)",
            "for n in ('draft', 'extra', 'report'):",
            "    with open(f'/files/agent/{n}.txt', 'w') as f:",
            "        f.write(n + ' body\\n')",
        ].join("\n");
        const list = "import os\nfor p in sorted(os.path.relpath(os.path.join(d, f), '/files') for d, _, fs in os.walk('/files') for f in fs):\n    print(p)";
        fake.setScript([
            { tool: "python_exec", args: { code: write } },
            { content: "filed them" },
            { tool: "python_exec", args: { code: list } },
            { content: "listed them" },
        ]);
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Agent" }).click();
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await chat.locator('.chat-start-box input[type="file"]').setInputFiles([
            { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("buy oat milk\n") },
            { name: "todo.txt", mimeType: "text/plain", buffer: Buffer.from("call the plumber\n") },
        ]);
        await expect(chat.locator(".chat-start-box .cfiles .file-pill")).toHaveCount(2);
        await chat.locator(".chat-start-box textarea").fill("file these for me");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await approveOnPage(chat, fake, 2);
        await expect(chat.locator(".chat-main")).toContainText("filed them", { timeout: 20000 });

        const sent = JSON.stringify(fake.calls()[0].messages.filter((m) => m.role === "user"));
        for (const piece of ["notes.txt", "todo.txt", "buy oat milk", "call the plumber"]) expect(sent).toContain(piece);
        await expect(chat.locator(".chat-main .file-pill")).toContainText(["notes.txt", "todo.txt"]);

        // The Files panel, from the session's menu: open one from the tree and step to the next.
        const openPanel = async () => {
            if (await chat.locator(".fp").count()) return;
            await chat.getByRole("button", { name: "Session options" }).click();
            await chat.getByRole("menuitem", { name: /^Files/ }).click();
        };
        const entry = (p) => chat.locator(`.fp-body [data-sel="${p}"]`);
        const openDir = async (p) => {
            if (await entry(p).getAttribute("aria-expanded") !== "true") await entry(p).locator(".tri").click();
            await expect(entry(p)).toHaveAttribute("aria-expanded", "true");
        };
        await openPanel();
        await openDir("agent");
        await entry("agent/draft.txt").dblclick();
        const box = chat.locator(".chat-lightbox");
        await expect(box.locator(".chat-preview-lines .lcode")).toHaveText(["draft body"]);
        await box.getByRole("button", { name: "Next file" }).click();
        await expect(box.locator(".chat-preview-lines .lcode")).toHaveText(["extra body"]);
        await chat.keyboard.press("Escape");
        await expect(box).toHaveCount(0);

        // Rename one, move it into the folder, then select two and delete them.
        await entry("agent/draft.txt").click();
        await chat.keyboard.press("F2");
        await chat.getByRole("textbox", { name: "Rename" }).fill("final.txt");
        await chat.keyboard.press("Enter");
        await expect(entry("agent/final.txt")).toBeVisible();
        await expect(entry("agent/draft.txt")).toHaveCount(0);

        await entry("agent/final.txt").click({ button: "right" });
        await chat.getByRole("menuitem", { name: "Move to…" }).click();
        const move = chat.getByRole("dialog", { name: "Move final.txt" });
        await move.getByRole("combobox").fill("agent/archive");
        await move.getByRole("button", { name: "Move", exact: true }).click();
        await expect(move).toHaveCount(0);
        await expect(entry("agent/final.txt")).toHaveCount(0);
        await openDir("agent/archive");
        await expect(entry("agent/archive/final.txt")).toBeVisible();

        await entry("agent/extra.txt").click();
        await entry("agent/report.txt").click({ modifiers: ["ControlOrMeta"] });
        await expect(chat.locator(".fp-selcount")).toHaveText("2 selected");
        await chat.locator(".fp-seldelete").click();
        await chat.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
        await expect(entry("agent/extra.txt")).toHaveCount(0);
        await expect(entry("agent/report.txt")).toHaveCount(0);

        // A reload reads the same state back from the store.
        await chat.reload();
        await chat.locator(".chat").waitFor();
        await expect(chat.locator(".chat-main")).toContainText("filed them", { timeout: 20000 });
        // The panel was open, so it comes back by itself once the file count is read; the menu's Files item would close it.
        await expect(chat.locator(".fp")).toBeVisible();
        await openDir("agent");
        await openDir("agent/archive");
        await expect(entry("agent/archive/final.txt")).toBeVisible();
        for (const gone of ["agent/draft.txt", "agent/final.txt", "agent/extra.txt", "agent/report.txt"]) await expect(entry(gone)).toHaveCount(0);

        await composer(chat).fill("what is there now?");
        await composer(chat).press("Enter");
        await approveOnPage(chat, fake, 4);
        await expect(chat.locator(".chat-main")).toContainText("listed them", { timeout: 20000 });
        const listed = lastTool(fake.calls()[3]);
        expect(listed).toContain("agent/archive/final.txt");
        expect(listed).toMatch(/attached\/[^\n]+\/notes\.txt/);
        expect(listed).toMatch(/attached\/[^\n]+\/todo\.txt/);
        for (const gone of ["agent/draft.txt", "agent/extra.txt", "agent/report.txt"]) expect(listed).not.toContain(gone);
        expect(errors).toEqual([]);
    } finally { await close(); }
});

// --- the session list: rename, pin, group, fold, delete, across reloads ---

/** The worker's saved session rows, read from its IndexedDB by an extension page. */
const storedRows = (page) => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("ml-saved-sessions");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const all = open.result.transaction("sessions").objectStore("sessions").getAll();
        all.onerror = () => reject(all.error);
        all.onsuccess = () => { open.result.close(); resolve(all.result.map((r) => ({ hash: r.hash, title: r.summary.title, pinned: !!r.summary.pinned }))); };
    };
}));
const hashOf = (key) => key.slice(key.indexOf(":") + 1);

test("session list: a renamed and pinned chat and a folded group hold across a reload, and a deleted chat stays gone", async () => {
    test.setTimeout(90000);
    const { fake, chat, errors, close } = await setUp();
    try {
        fake.setScript([{ content: "answer one" }, { content: "answer two" }, { content: "answer three" }]);
        const one = await startChat(chat, "first question", "answer one");
        await newSession(chat);
        const two = await startChat(chat, "second question", "answer two");
        await newSession(chat);
        const three = await startChat(chat, "third question", "answer three");
        const menu = async (key) => {
            await rowOf(chat, key).hover();
            await chat.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`).click();
        };
        const item = (name) => chat.getByRole("menuitem", { name, exact: true });

        await menu(one);
        await item("Rename…").click();
        await chat.getByRole("textbox", { name: "Session name" }).fill("Fare prices");
        await chat.keyboard.press("Enter");
        await expect(rowOf(chat, one).locator(".row-title")).toHaveText("Fare prices");
        await menu(one);
        await item("Pin to the top").click();
        const pinnedRows = chat.locator(".chat-pinned .chat-row");
        await expect(pinnedRows).toHaveCount(1);

        await menu(two);
        await chat.getByRole("menuitem", { name: "Add to group…" }).click();
        await item("New group…").click();
        await chat.getByRole("textbox", { name: "Group name" }).fill("Reading");
        await chat.getByRole("button", { name: "Create" }).click();
        await menu(three);
        await chat.getByRole("menuitem", { name: "Add to group…" }).click();
        await chat.getByRole("menuitemcheckbox", { name: /Reading/ }).click();

        const head = chat.locator(".tp-group", { hasText: "Reading" });
        const members = chat.locator(".tp-grp[data-group] .chat-row");
        await expect(members).toHaveCount(2);
        const keys = (loc) => loc.evaluateAll((els) => els.map((e) => e.dataset.session));
        const order = await keys(members);
        expect([...order].sort()).toEqual([two, three].sort());
        await head.click();
        await expect(head).toHaveAttribute("aria-expanded", "false");

        await expect.poll(async () => (await storedRows(chat)).find((r) => r.hash === hashOf(one))).toEqual({ hash: hashOf(one), title: "Fare prices", pinned: true });
        await chat.reload();
        await chat.locator(".chat").waitFor();
        await expect(rowOf(chat, one).locator(".row-title")).toHaveText("Fare prices");
        await expect.poll(() => keys(pinnedRows)).toEqual([one]);
        await expect(head).toHaveAttribute("aria-expanded", "false");
        await expect.poll(() => keys(members)).toEqual(order);
        await head.click();
        await expect(head).toHaveAttribute("aria-expanded", "true");
        // While the group unfolds its rows box scrolls back to 0, and any scroll closes an open row menu.
        const group = chat.locator(".tp-grp[data-group]");
        await expect.poll(() => group.evaluate((g) => g.getAnimations({ subtree: true }).filter((a) => a.playState !== "finished" && a.effect.getComputedTiming().endTime !== Infinity).length)).toBe(0);

        // Delete asks first; only the confirm removes it, from the list and from the store.
        await menu(two);
        await item("Delete…").click();
        const dialog = chat.getByRole("alertdialog");
        await expect(dialog).toContainText("second question");
        expect((await storedRows(chat)).map((r) => r.hash)).toContain(hashOf(two));
        await dialog.getByRole("button", { name: "Delete", exact: true }).click();
        await expect(rowOf(chat, two)).toHaveCount(0);
        await expect.poll(async () => (await storedRows(chat)).map((r) => r.hash).sort()).toEqual([hashOf(one), hashOf(three)].sort());
        await chat.reload();
        await chat.locator(".chat").waitFor();
        await expect(rowOf(chat, three)).toBeVisible();
        await expect(rowOf(chat, two)).toHaveCount(0);
        await expect.poll(() => keys(members)).toEqual([three]);
        expect(errors).toEqual([]);
    } finally { await close(); }
});

// --- drafts: unsent text stays with its chat ---

test("drafts: unsent text stays with its chat across a switch and a reload, is marked in the list, and sending clears it", async () => {
    test.setTimeout(90000);
    const { fake, chat, errors, close } = await setUp();
    try {
        fake.setScript([{ content: "answer one" }, { content: "answer two" }, { content: "got the draft" }]);
        const one = await startChat(chat, "first question", "answer one");
        await newSession(chat);
        const two = await startChat(chat, "second question", "answer two");
        const mark = (key) => rowOf(chat, key).getByRole("img", { name: "Unsent draft" });

        await rowOf(chat, one).click();
        await expect(chat.locator(".chat-main")).toContainText("answer one");
        await composer(chat).click();
        await chat.keyboard.type("half a thought");
        await expect(mark(one)).toBeVisible();

        await rowOf(chat, two).click();
        await expect(chat.locator(".chat-main")).toContainText("answer two");
        await expect(composer(chat)).toHaveValue("");
        await expect(mark(two)).toHaveCount(0);
        await rowOf(chat, one).click();
        await expect(composer(chat)).toHaveValue("half a thought");
        const stored = () => chat.evaluate((key) => localStorage.getItem(`wml-draft:${key}`), one);
        await expect.poll(stored).toBe(JSON.stringify("half a thought"));
        await expect.poll(() => decodeURIComponent(chat.url())).toContain(`#/s/${one}`);

        await chat.reload();
        await chat.locator(".chat").waitFor();
        expect(await stored(), "the stored draft after the reload").toBe(JSON.stringify("half a thought"));
        expect(decodeURIComponent(chat.url()), "the address after the reload").toContain(`#/s/${one}`);
        await expect(composer(chat)).toHaveValue("half a thought", { timeout: 20000 });
        await expect(mark(one)).toBeVisible();
        expect(fake.calls().length, "nothing of the draft was sent").toBe(2);

        await composer(chat).press("Enter");
        await expect(chat.locator(".chat-main")).toContainText("got the draft", { timeout: 20000 });
        expect(fake.calls()[2].messages.at(-1)).toMatchObject({ role: "user", content: "half a thought" });
        await expect(composer(chat)).toHaveValue("");
        await expect(mark(one)).toHaveCount(0);
        expect(await stored()).toBeNull();
        await chat.reload();
        await chat.locator(".chat").waitFor();
        await expect(chat.locator(".chat-main")).toContainText("got the draft", { timeout: 20000 });
        await expect(composer(chat)).toHaveValue("");
        await expect(mark(one)).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally { await close(); }
});

// --- approvals answered from the chat page: one approved, one declined ---

test("approval: a gated call approved and one declined on the chat page; the page, the model and the steps each say which", async () => {
    test.setTimeout(90000);
    const site = await startPageServer({});
    const { fake, ext, chat, errors, close } = await setUp();
    try {
        const tab = await ext.context.newPage();
        await tab.goto(site.url + "/");
        const title = await tab.title();
        fake.setScript([
            { tool: "exec", args: { js: "document.body.dataset.first = 'ran'; return ['first', 'ran'].join(' ');" } },
            { tool: "exec", args: { js: "document.body.dataset.second = 'ran'; return ['second', 'ran'].join(' ');" } },
            { content: "both answered" },
        ]);
        await chat.bringToFront();
        await chat.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name: "Agent" }).click();
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        await chat.getByRole("option", { name: title }).click();
        await chat.locator(".chat-start-box textarea").fill("mark the page twice");
        await chat.locator(".chat-start-box textarea").press("Enter");
        const transcript = chat.locator(".chat-transcript");
        const approve = transcript.getByRole("button", { name: "Approve", exact: true });
        const data = () => tab.evaluate(() => ({ ...document.body.dataset }));

        await expect(approve).toHaveCount(1, { timeout: 30000 });
        await expect(transcript).toContainText("dataset.first");
        expect(await data(), "nothing runs while the card is up").not.toHaveProperty("first");
        await pressOpen(approve);
        await expect.poll(() => fake.calls().length, { timeout: 30000 }).toBe(2);
        expect(lastTool(fake.calls()[1])).toContain("first ran");

        await expect(transcript).toContainText("dataset.second");
        const deny = transcript.getByRole("button", { name: "Deny", exact: true });
        await expect(deny).toHaveCount(1, { timeout: 30000 });
        await pressOpen(deny);
        await expect.poll(() => fake.calls().length, { timeout: 30000 }).toBe(3);
        const told = lastTool(fake.calls()[2]);
        expect(told).toMatch(/denied|declined/i);
        expect(told).not.toContain("second ran");
        await expect(chat.locator(".chat-main")).toContainText("both answered", { timeout: 30000 });
        expect(await data()).toMatchObject({ first: "ran" });
        expect(await data()).not.toHaveProperty("second");
        await expect(approve).toHaveCount(0);

        // The finished turn's steps are folded into one row, opened as a person opens it.
        await chat.locator(".astreak-head").click();
        const steps = chat.locator(".astep.tool");
        await expect(steps).toHaveCount(2);
        await expect(steps.nth(0).locator(".appr")).toHaveText("approved");
        await expect(steps.nth(1).locator(".appr")).toHaveText("denied");
        // Calm view draws no badge on the folded-out row, so the person reads each answer by opening the step.
        for (const [i, said] of [[0, /first ran/], [1, /denied|declined/i]]) {
            await steps.nth(i).locator("button.astep-head").click();
            await expect(steps.nth(i).locator(".astep-body")).toBeVisible();
            await expect(steps.nth(i).locator(".astep-body")).toContainText(said);
        }
        await expect(steps.nth(1).locator(".astep-body")).not.toContainText("second ran");
        expect(errors).toEqual([]);
    } finally { await close(); await site.stop(); }
});

// --- the chat page's own settings ---

test("settings: the theme and the thinking switch hold across a reload, and the chat is drawn by them", async () => {
    test.setTimeout(60000);
    const { fake, chat, errors, close } = await setUp({ theme: "light" });
    try {
        await chat.emulateMedia({ colorScheme: "light" });
        fake.setScript([{ reasoning: "weighing the fare", content: "the fare is nine" }]);
        const key = await startChat(chat, "what is the fare?", "the fare is nine");
        const thinking = chat.locator(".chat-main details.thinking");
        const theme = () => chat.evaluate(() => document.documentElement.getAttribute("data-theme"));
        await expect(thinking).toHaveCount(0);
        expect(await theme()).toBe("light");
        const drawn = (prop) => chat.locator(".chat").evaluate((el, p) => getComputedStyle(el)[p], prop);
        const light = { ink: await drawn("color"), paper: await drawn("backgroundColor") };

        const openSettings = async () => {
            await chat.locator(".chat-gear-btn").first().click();
            await chat.getByRole("menuitem", { name: "Settings" }).click();
        };
        const dark = chat.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" });
        const show = chat.getByRole("switch", { name: "Show thinking in finished replies" });
        await openSettings();
        await expect(show).not.toBeChecked();
        await dark.click();
        await show.check();
        await expect.poll(theme).toBe("dark");

        await chat.reload();
        await chat.locator(".chat").waitFor();
        await expect.poll(theme).toBe("dark");
        await openSettings();
        await expect(dark).toHaveAttribute("aria-checked", "true");
        await expect(show).toBeChecked();
        await chat.getByRole("button", { name: "Close settings" }).click();
        await rowOf(chat, key).click();
        await expect(thinking).toHaveCount(1);
        await expect(thinking).toContainText("weighing the fare");
        await expect.poll(() => drawn("backgroundColor")).not.toBe(light.paper);
        await expect.poll(() => drawn("color")).not.toBe(light.ink);
        expect(errors).toEqual([]);
    } finally { await close(); }
});
