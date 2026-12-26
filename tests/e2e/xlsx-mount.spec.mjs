// xlsx-mount.spec.mjs — a workbook in a folder ON DISK opens as a table in the chat page's file overlay, through the
// built extension, a REAL process host (`wmlhost`) and the real Files panel: the host reads the file, the worker hands
// its bytes to the offscreen document by ticket, and the overlay draws the sheet. Skips without a built `wmlhost`.
//
// The workbook is built in memory (fixtures/xlsx-file.mjs) and written into a temp workspace that is the only shell
// root. The session is a plain chat with the fake model: it is only there to give the Files panel a session.
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";
import { bookXml, relsXml, sheetXml, xlsx } from "../fixtures/xlsx-file.mjs";

test.describe.configure({ mode: "default" });

const BIN = wmlhostBinary();
const text = (ref, t) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`;
const num = (ref, v) => `<c r="${ref}"><v>${v}</v></c>`;

/** A two-sheet workbook: `Sales` (the first) and `Notes`, with no cell value in common. */
function twoSheets() {
    return xlsx(`<row r="1">${text("A1", "region")}${text("B1", "units")}</row><row r="2">${text("A2", "north")}${num("B2", 1234)}</row>`, {
        "xl/workbook.xml": bookXml([["Sales", "rId1"], ["Notes", "rId4"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "sharedStrings", "sharedStrings.xml"],
            ["rId3", "styles", "styles.xml"], ["rId4", "worksheet", "worksheets/sheet2.xml"]),
        "xl/worksheets/sheet2.xml": sheetXml(`<row r="1">${text("A1", "remember the second sheet")}</row><row r="2">${num("A2", 5678)}</row>`),
    });
}

/**
 * The chat page with a session open, its Files panel on the workspace folder, over a fresh profile with `wmlhost`
 * registered and ml.sh on. `files` are written into the workspace first. Page errors fail the row.
 * @param {Record<string, string | Uint8Array>} files name to content
 * @param {(chat: import("@playwright/test").Page) => Promise<void>} body
 * @param {string} [root] a folder that exists already, opened in place of a fresh workspace and left where it is
 */
async function onWorkspace(files, body, root) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const profile = tempProfile(), ws = root ?? tempWorkspace();
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(ws, name), content);
    const ext = await launchExtension({ userDataDir: profile });
    try {
        registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model",
            debugMode: "off", shellEnabled: true, shellRoots: [ws], shellSandbox: true });
        fake.setScript([{ content: "hello" }]);
        const chat = await ext.context.newPage();
        const errors = [];
        chat.on("pageerror", (e) => errors.push(e.message));
        await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
        await chat.getByRole("button", { name: /^Kind:/ }).click();
        await chat.getByRole("listbox", { name: "Kind" }).getByRole("option", { name: /^Chat/ }).click();
        await chat.locator(".chat-start-box textarea").fill("hi");
        await chat.locator(".chat-start-box textarea").press("Enter");
        await expect(chat.locator(".chat-main .msg.asst:not(.streaming)")).toContainText("hello");
        await chat.getByRole("button", { name: "Session options" }).click();
        await chat.getByRole("menuitem", { name: /^Files/ }).click();
        await chat.locator(".fp-root").click();
        await chat.locator(".fp-root-menu [role=menuitemradio]").filter({ hasText: path.basename(ws) }).click();
        await body(chat);
        expect(errors).toEqual([]);
    } finally {
        await ext.close();
        await fake.stop?.();
        fs.rmSync(profile, { recursive: true, force: true });
        if (!root) fs.rmSync(ws, { recursive: true, force: true });
    }
}

/** Open a listed file's overlay as a person does, by a double click on its row. */
async function openFile(chat, name) {
    await chat.locator(".fp-body [data-sel]").filter({ hasText: name }).dblclick();
    const dialog = chat.locator(".chat-overlay-named");
    await expect(dialog.locator(".chat-overlay-name")).toHaveText(name);
    return dialog;
}

// --- a workbook, a text file and a false workbook in a folder on disk ---

test.describe("a workbook in a folder on disk", () => {
    test.skip(!BIN, "no built wmlhost: `npm run fetch-host`, `cargo build --release` in a window-ml-host checkout beside this one, or set E2E_WMLHOST");

    test("it opens as a table of the first sheet's values, and the second sheet's name shows that sheet's", async () => {
        await onWorkspace({ "book.xlsx": twoSheets() }, async (chat) => {
            const dialog = await openFile(chat, "book.xlsx");
            const cells = dialog.locator(".chat-sheet-table tbody td");
            const names = dialog.locator(".chat-sheet-names button");
            await expect(cells).toHaveText(["region", "units", "north", "1234"]);
            await expect(names).toHaveText(["Sales", "Notes"]);
            await expect(names.filter({ hasText: "Sales" })).toHaveAttribute("aria-current", "true");

            await names.filter({ hasText: "Notes" }).click();
            await expect(cells).toHaveText(["remember the second sheet", "5678"]);
            await expect(names.filter({ hasText: "Notes" })).toHaveAttribute("aria-current", "true");
        });
    });

    test("a text file beside it still previews as text", async () => {
        await onWorkspace({ "book.xlsx": twoSheets(), "notes.txt": "plain words on disk\nand a second line\n" }, async (chat) => {
            const dialog = await openFile(chat, "notes.txt");
            await expect(dialog.locator(".chat-preview-lines .lcode")).toHaveText(["plain words on disk", "and a second line"]);
            await expect(dialog.locator(".chat-sheet-table")).toHaveCount(0);
        });
    });

    test("a binary file named .xlsx that is not a zip says it is not a text file", async () => {
        await onWorkspace({ "fake.xlsx": Buffer.from([1, 2, 3, 4, 0, 0, 5, 6]) }, async (chat) => {
            const dialog = await openFile(chat, "fake.xlsx");
            await expect(dialog.locator(".chat-preview-note")).toHaveText("Not a text file, 8 B");
            await expect(dialog.locator(".chat-sheet-table")).toHaveCount(0);
        });
    });

    test("a folder the host reserves is refused, and the panel says it could not be read", async () => {
        // `/tmp` and `/dev` are both on the host's reserved list; macOS resolves its `/tmp` to a path that is not.
        const made = process.platform === "linux" ? fs.mkdtempSync(path.join("/tmp", "wml-reserved-")) : undefined;
        if (made) fs.writeFileSync(path.join(made, "notes.txt"), "plain words\n");
        try {
            await onWorkspace({}, async (chat) => {
                await expect(chat.locator(".fp-body .fp-error")).toHaveText("the folder could not be read");
                await expect(chat.locator(".fp-body [data-sel]")).toHaveCount(0);
            }, made ?? "/dev");
        } finally {
            if (made) fs.rmSync(made, { recursive: true, force: true });
        }
    });
});
