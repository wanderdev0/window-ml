// files-disk-run.spec.mjs — a run over a folder on disk through a REAL process host (`wmlhost`): a scripted fake model
// reads a file there with ml.sh and writes a new one, the write asks the person, and the person answers on the sidebar's
// own buttons. Each test reads what the model was sent, what the person was shown and what is on disk. Skips without a
// built `wmlhost`.
//
// The workspace is a temp folder, the only shell root, with the host's OS sandbox on. Under it a write over an existing
// file runs without asking (docs/dev/shell.md, "Traps"); creating a new top-level name asks, which is the write here.
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";

test.describe.configure({ mode: "default" });

const BIN = wmlhostBinary();
const NOTES = "total: 3 boxes\nstatus: counted\n";

/** The content of the last tool result a recorded request carries. */
const lastTool = (call) => String(call.messages.filter((m) => m.role === "tool").at(-1)?.content);

/**
 * A run on a fresh profile with `wmlhost` over a temp workspace holding `notes.txt`: the model reads it, then copies it to
 * `summary.txt`. `body` gets the sidebar once the write's ask is up, to answer it.
 * @param {(ctx: { frame: import("@playwright/test").Frame, fake: any, ws: string }) => Promise<void>} body
 */
async function onSharedFolder(body) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const profile = tempProfile(), ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "notes.txt"), NOTES);
    const ext = await launchExtension({ userDataDir: profile });
    try {
        registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model",
            debugMode: "overlay", shellEnabled: true, shellRoots: [ws], shellSandbox: true });
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        fake.setScript([
            { tool: "exec", args: { js: `const r = await ml.sh.run(["cat", "notes.txt"]); return r.stdout.text;` } },
            { tool: "exec", args: { js: `const r = await ml.sh.run(["cp", "notes.txt", "summary.txt"]); return JSON.stringify({ code: r.code, ran: r.ran });` } },
            { content: "finished with the folder" },
        ]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "copy the notes", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        const frame = await openRunInSidebar(page, { task: "copy the notes" });
        // The read ran without asking, and its text reached the model; the write is waiting.
        await expect.poll(() => fake.calls().length, { timeout: 60000 }).toBe(2);
        expect(lastTool(fake.calls()[1])).toContain(NOTES);
        await expect(frame.getByRole("button", { name: "Approve", exact: true })).toBeVisible({ timeout: 30000 });
        await expect(frame.locator(".astep.tool").nth(1)).toContainText("cp notes.txt summary.txt");
        expect(fs.existsSync(path.join(ws, "summary.txt")), "nothing is written while the ask is up").toBe(false);
        await body({ frame, fake, ws });
        expect(fs.readFileSync(path.join(ws, "notes.txt"), "utf8"), "the file that was read").toBe(NOTES);
    } finally {
        await ext.close();
        await fake.stop?.();
        await site.stop?.();
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    }
}

// --- a read and a write in a folder on disk, the write asked of the person ---

test.describe("a run over a folder on disk", () => {
    test.skip(!BIN, "no built wmlhost: `cargo build --release` in a window-ml-host checkout beside this one, or set E2E_WMLHOST");

    test("the person approves the write: the new file is on disk with its content, and the model is told it ran", async () => {
        test.setTimeout(150000);
        await onSharedFolder(async ({ frame, fake, ws }) => {
            await frame.getByRole("button", { name: "Approve", exact: true }).press("Enter");
            await expect.poll(() => fake.calls().length, { timeout: 60000 }).toBe(3);
            const told = lastTool(fake.calls()[2]);
            expect(told).toContain('{"code":0,"ran":"host-sandbox"}');
            expect(fs.readFileSync(path.join(ws, "summary.txt"), "utf8")).toBe(NOTES);
            await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("finished with the folder", { timeout: 30000 });
        });
    });

    test("the person declines the write: no file is made, and the model is told it was declined", async () => {
        test.setTimeout(150000);
        await onSharedFolder(async ({ frame, fake, ws }) => {
            await frame.getByRole("button", { name: "Deny", exact: true }).press("Enter");
            await expect.poll(() => fake.calls().length, { timeout: 60000 }).toBe(3);
            const told = lastTool(fake.calls()[2]);
            expect(told).toBe("Error: ml.sh: the person declined; the program did not run (line 1)");
            expect(fs.existsSync(path.join(ws, "summary.txt"))).toBe(false);
            await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("finished with the folder", { timeout: 30000 });
        });
    });
});
