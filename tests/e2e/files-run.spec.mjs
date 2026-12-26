// files-run.spec.mjs — whole runs over a session's `/files/` in the built extension: a scripted fake model calls the real
// python_exec and exec, and each test reads both what the model was sent (the fake server's recorded requests) and what
// the person sees (the sidebar's step diffs, the chat page's chips, links, files panel and file overlay).
import fs from "node:fs";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const NO_PYODIDE = !fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url));
const NEEDS = "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)";

/** The content of the last tool result a recorded request carries. */
const lastTool = (call) => String(call.messages.filter((m) => m.role === "tool").at(-1)?.content);

/** Approve every gate as it comes up until the model has been asked `n` times. */
async function approveUntil(ext, fake, n) {
    await expect.poll(async () => {
        for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
        return fake.calls().length;
    }, { timeout: 90000 }).toBe(n);
}

/** Answer Approve on the chat page's own buttons, as the person does, until the model has been asked `n` times. */
async function approveOnPage(chat, fake, n) {
    const approve = chat.locator(".chat-transcript").getByRole("button", { name: "Approve", exact: true });
    await expect.poll(async () => {
        if (await approve.first().isVisible()) await approve.first().press("Enter", { timeout: 2000 }).catch(() => {});
        return fake.calls().length;
    }, { timeout: 90000 }).toBe(n);
}

/**
 * The edits row of the `n`th tool step, opened as a person opens it: the step, then the row. By keyboard, since a step is
 * still sliding open when the next control is reached and a pointer click can land where the control was.
 */
async function openEdits(frame, n) {
    const step = frame.locator(".astep.tool").nth(n);
    if (!/(^| )open( |$)/.test(await step.getAttribute("class") ?? "")) await step.locator("button.astep-head").press("Enter");
    const head = step.locator(".stedits button.disc-head");
    await expect(head).toContainText("1 file");
    await head.press("Enter");
    await expect(head).toHaveAttribute("aria-expanded", "true");
    return step.locator(".stedits");
}

// --- one CSV under /files/agent, written by Python, changed by exec's ml.fs, read and changed again by Python ---

test("a CSV crosses Python and ml.fs: each result the model gets, the diffs on the Python steps, and the table the file opens as", async () => {
    test.skip(NO_PYODIDE, NEEDS);
    test.setTimeout(180000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const read = "print(open('/files/agent/sales.csv').read(), end='')";
        fake.setScript([
            { tool: "python_exec", args: { code: "with open('/files/agent/sales.csv', 'w') as f:\n    f.write('region,units\\nnorth,10\\nsouth,20\\neast,30\\n')" } },
            { tool: "exec", args: { js: "const before = await ml.fs.readFile('/files/agent/sales.csv', 'utf8');\nawait ml.fs.writeFile('/files/agent/sales.csv', before.replace('south,20', 'south,25') + 'west,40\\n');\nreturn JSON.stringify({ before, after: await ml.fs.readFile('sales.csv', 'utf8') });" } },
            { tool: "python_exec", args: { code: read } },
            { tool: "python_exec", args: { code: "p = '/files/agent/sales.csv'\nt = open(p).read().replace('north,10', 'north,11').replace('east,30\\n', '')\nwith open(p, 'w') as f:\n    f.write(t)" } },
            { content: "the sales file is done" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "keep the sales file", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await approveUntil(ext, fake, 5);

        // What the model was sent.
        const [, wrote, js, python, edited] = fake.calls().map((c, i) => (i ? lastTool(c) : ""));
        expect(wrote).toContain("[files: wrote '/files/agent/sales.csv' (new)]");
        expect(js).toContain(JSON.stringify({ before: "region,units\nnorth,10\nsouth,20\neast,30\n", after: "region,units\nnorth,10\nsouth,25\neast,30\nwest,40\n" }));
        expect(python).toContain("region,units\nnorth,10\nsouth,25\neast,30\nwest,40\n");
        expect(python).not.toContain("[files:");
        expect(edited).toContain("[files: edited '/files/agent/sales.csv' (+1 -2)]");

        // What the person sees: the diff under each Python step that changed the file (exec's ml.fs writes have no edits row).
        const frame = await openRunInSidebar(page, { task: "keep the sales file" });
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("the sales file is done", { timeout: 30000 });
        await expect(frame.locator(".astep.tool")).toHaveCount(4);
        const created = await openEdits(frame, 0);
        await expect(created.locator("tr.csvr-add td")).toHaveText(["+2", "north", "10", "+3", "south", "20", "+4", "east", "30"]);
        await expect(created.locator("tr.csvr-del")).toHaveCount(0);
        const changed = await openEdits(frame, 3);
        await expect(changed.locator("tr.csvr-del td")).toHaveText(["−2", "north", "10", "−4", "east", "30"]);
        await expect(changed.locator("tr.csvr-add td")).toHaveText(["+2", "north", "11"]);

        // The file opens from the Files panel as a table of its final records.
        const base = `chrome-extension://${ext.extensionId}/chat.html`;
        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(base));
        await changed.locator(".stedits-path", { hasText: "agent/sales.csv" }).press("Enter");
        await expect.poll(() => chats().length, { timeout: 30000 }).toBe(1);
        const chat = chats()[0];
        await chat.bringToFront();
        const box = chat.locator(".chat-lightbox");
        await expect(box).toBeVisible({ timeout: 30000 });
        await chat.keyboard.press("Escape");
        await expect(box).toHaveCount(0);
        await chat.locator('.fp-body [data-sel="agent/sales.csv"]').dblclick();
        const table = box.locator(".chat-preview-rendered table");
        await expect(table.locator("thead th")).toHaveText(["", "region", "units"]);
        await expect(table.locator("tbody td")).toHaveText(["2", "north", "11", "3", "south", "25", "4", "west", "40"]);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});

// --- the person's own file: attached, read, linked, deleted, read again ---

test("an attached file is read, linked and opened, then deleted by the person, and the model's next read is told so", async () => {
    test.skip(NO_PYODIDE, NEEDS);
    test.setTimeout(180000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off" });
        let path = "";
        const readIt = () => ({ tool: "python_exec", args: { code: `print(open('${path}').read(), end='')` } });
        fake.setScript([
            (body) => {
                path = JSON.stringify(body.messages.filter((m) => m.role === "user")).match(/path=\\"(\/files\/attached\/[^"\\]+)\\"/)?.[1] ?? "no-path";
                return readIt();
            },
            () => ({ content: `Read it: [the notes](${path})` }),
            () => readIt(),
            { content: "The file is gone." },
        ]);
        const chat = await ext.context.newPage();
        const errors = [];
        chat.on("pageerror", (e) => errors.push(e.message));
        await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
        await chat.getByRole("button", { name: /^Kind:/ }).click();
        await chat.getByRole("listbox", { name: "Kind" }).getByRole("option", { name: /^Agent/ }).click();
        await chat.getByRole("button", { name: /^Where it runs/ }).click();
        await chat.getByRole("option", { name: /^No tab/ }).click();
        await chat.locator('.chat-start-box input[type="file"]').setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("buy oat milk\ncall the plumber\n") }]);
        await expect(chat.locator(".chat-start-box .cfiles .file-pill")).toHaveCount(1);
        await chat.locator(".chat-start-box textarea").fill("what is in my notes?");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await approveOnPage(chat, fake, 2);

        expect(path).toMatch(/^\/files\/attached\/[^/]+\/notes\.txt$/);
        const first = lastTool(fake.calls()[1]);
        expect(first).toContain("buy oat milk\ncall the plumber\n");

        // The reply's link opens the file, with its text.
        const link = chat.locator(".chat-main span.md-file", { hasText: "the notes" });
        await link.click();
        const box = chat.locator(".chat-lightbox");
        await expect(box.locator(".chat-preview-lines .lcode")).toHaveText(["buy oat milk", "call the plumber"]);
        await chat.keyboard.press("Escape");
        await expect(box).toHaveCount(0);

        // The person deletes it in the files panel.
        const row = chat.locator('.fp-body [data-sel^="attached/"]', { hasText: "notes.txt" });
        const before = new Date().toISOString().slice(0, 16).replace("T", " ");
        await row.click();
        await chat.keyboard.press("Delete");
        await chat.getByRole("alertdialog", { name: "Delete notes.txt?" }).getByRole("button", { name: "Delete", exact: true }).click();
        await expect(row).toHaveCount(0);
        const after = new Date().toISOString().slice(0, 16).replace("T", " ");
        await expect(chat.locator(".chat-main .file-pill.deleted .file-pill-gone")).toHaveText(/^Deleted .+ by you\.$/);

        await chat.locator(".composer .cinput").fill("read it again");
        await chat.locator(".composer .cinput").press("Enter");
        await approveOnPage(chat, fake, 4);
        const again = lastTool(fake.calls()[3]);
        const sentence = (at) => `FileNotFoundError: [Errno 44] '${path}' was deleted at ${at} UTC by the person; its contents are gone.: '${path}'`;
        expect([sentence(before), sentence(after)].some((s) => again.includes(s)), again).toBe(true);
        expect(again).not.toContain("oat milk");
        await expect(chat.locator(".chat-main")).toContainText("The file is gone.");
        expect(errors).toEqual([]);
    } finally { await ext.context.close(); await fake.stop(); }
});
