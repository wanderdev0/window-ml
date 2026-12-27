// An image file opened in the chat page's file viewer, in the real extension: a run's Python leaves a PNG in the session's
// folder, the offscreen document's worker draws it at the viewer's size, and the overlay shows the picture
// (docs/spec/REPLY_IMAGES.md, "In the file viewer"). The refusals and bounds are unit rows; this proves the drawing.
import { test, expect } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

/** Writes two PNGs with the standard library: a 3000 x 2000 gradient with a red left edge, and a 40 x 30 one. */
const WRITE = `import struct, zlib
def png(path, w, h):
    edge = w // 10
    row = b'\\x00' + b'\\xdc\\x28\\x28' * edge + b''.join(bytes((40, 90 + 150 * x // w, 200)) for x in range(w - edge))
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    with open(path, 'wb') as f:
        f.write(b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(row * h)) + chunk(b'IEND', b''))
png('/files/agent/large.png', 3000, 2000)
png('/files/agent/small.png', 40, 30)`;

test("a PNG a run wrote opens as a picture: a large one reduced and said so, a small one at its own size", async ({}, info) => {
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
        fake.setScript([{ tool: "python_exec", args: { code: WRITE } }, { content: "done" }]);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "write two images", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 60000 }).toBe(2);

        const frame = await openRunInSidebar(page, { task: "write two images" });
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("done", { timeout: 20000 });
        const edits = frame.locator(".stedits");
        if (!await edits.count()) await frame.locator(".astep.tool").first().click();
        const link = frame.locator(".stedits-path", { hasText: "agent/large.png" });
        if (!await link.isVisible()) await edits.getByText(/2 files/).click();
        await link.click({ modifiers: ["ControlOrMeta"] });
        const chats = () => ext.context.pages().filter((p) => p.url().startsWith(`chrome-extension://${ext.extensionId}/chat.html`));
        await expect.poll(() => chats().length, { timeout: 20000 }).toBe(1);
        const chat = chats()[0];
        const box = chat.locator(".chat-lightbox");
        const img = box.locator("img.chat-preview-image");

        await expect(img).toBeVisible({ timeout: 20000 });
        const seen = () => img.evaluate((el) => {
            const c = document.createElement("canvas");
            c.width = el.naturalWidth; c.height = el.naturalHeight;
            const g = c.getContext("2d");
            g.drawImage(el, 0, 0);
            const at = (x) => [...g.getImageData(Math.floor(c.width * x), c.height >> 1, 1, 1).data];
            const r = el.getBoundingClientRect();
            return { size: [c.width, c.height], left: at(0.05), right: at(0.95), drawn: [r.width, r.height], inside: r.bottom <= innerHeight && r.right <= innerWidth };
        });
        await expect.poll(async () => (await seen()).size).toEqual([2048, 1365]);
        const big = await seen();
        expect(big.left[0], "the file's red edge is at the left").toBeGreaterThan(180);
        expect(big.right[0], "and nowhere else").toBeLessThan(90);
        expect(big.inside, "the whole picture is on screen").toBe(true);
        await expect(box).toContainText("Reduced to 2048 × 1365 pixels. The file is 3000 × 2000.");
        await info.attach("large", { body: await chat.screenshot(), contentType: "image/png" });

        await chat.keyboard.press("ArrowRight");
        await expect(box.locator(".chat-overlay-name")).toContainText("small.png");
        await expect.poll(async () => (await img.count()) ? (await seen()).size : null).toEqual([40, 30]);
        expect((await seen()).drawn, "a small picture is not enlarged").toEqual([40, 30]);
        await expect(box).not.toContainText("Reduced to");
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});
