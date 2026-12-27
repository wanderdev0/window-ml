// THE FILES PANEL'S GRID TILES, measured in a real layout: a tile fills its cell, so what a hover colours is what a
// selection colours, whatever each tile holds (a lock line, a long name, the rename field). Against the web build's fake host.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const CHAT = "laptop:7b21d4e8";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** The demo chat session with its files panel open in grid view. */
async function grid() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}#/s/${encodeURIComponent(CHAT)}`);
    await page.locator(".chat").waitFor();
    await page.getByRole("button", { name: "Session options" }).click();
    await page.getByRole("menuitem", { name: /^Files/ }).click();
    await page.getByRole("radio", { name: "Grid view" }).click();
    await page.locator(".fp-tile").first().waitFor();
    return { page, errors };
}

/** Every tile and its cell, as top and height. */
const boxes = (page) => page.locator(".fp-tilewrap").evaluateAll((ws) => ws.map((w) => {
    const c = w.getBoundingClientRect(), tile = w.querySelector(".fp-tile"), t = tile.getBoundingClientRect();
    return { name: tile.querySelector(".fp-name")?.textContent ?? "(renaming)", cell: [c.top, c.height], tile: [t.top, t.height] };
}));
const expectFilled = (all) => {
    for (const b of all) for (const i of [0, 1]) expect(Math.abs(b.cell[i] - b.tile[i]), JSON.stringify(b)).toBeLessThanOrEqual(1);
};
/** The box an element paints its ground on, once it has one. */
async function ground(loc) {
    await expect.poll(() => loc.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
    const r = await loc.boundingBox();
    return [r.x, r.y, r.width, r.height];
}

// --- the tile fills its cell ---

test("grid: a tile with a lock and one without are both as tall as their row, and hover colours the box selection does", async () => {
    const { page, errors } = await grid();
    const tile = (name) => page.locator(".fp-tile", { has: page.locator(".fp-name", { hasText: new RegExp(`^${name}$`) }) });
    const before = await boxes(page);
    expect(before.map((b) => b.name)).toEqual(expect.arrayContaining(["agent", "attached"]));
    expectFilled(before);
    // `agent` has no lock line, so it is the one whose own content is shorter than the row.
    await tile("agent").hover();
    const hovered = await ground(tile("agent"));
    await tile("agent").click();
    const cell = page.locator(".fp-tilewrap", { has: tile("agent") });
    await expect(cell).toHaveAttribute("aria-selected", "true");
    const selected = await ground(cell);
    hovered.forEach((v, i) => expect(Math.abs(v - selected[i]), `hovered ${hovered} selected ${selected}`).toBeLessThanOrEqual(1));
    expectFilled(await boxes(page));
    expect(errors).toEqual([]);
    await page.close();
});

test("grid: beside a long name, and beside a tile being renamed, every tile still fills its cell", async () => {
    const { page, errors } = await grid();
    const children = ["a.txt", "a name long enough that it cannot sit on one line of a tile at all.txt", "b.txt"]
        .map((name, n) => ({ name, size: 1000 + n, mtimeMs: 1795100000000 + n }));
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children }]]);
    await page.locator(".fp-tile", { hasText: "agent" }).first().dblclick();
    await expect(page.locator(".fp-tilewrap")).toHaveCount(3);
    expectFilled(await boxes(page));
    await page.locator(".fp-tile", { hasText: "a.txt" }).first().click();
    await page.keyboard.press("F2");
    await expect(page.locator("div.fp-tile .fdlg-rename")).toBeVisible();
    expectFilled(await boxes(page));
    expect(errors).toEqual([]);
    await page.close();
});
