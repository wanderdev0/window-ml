// TaskResultLine.mjs — the gallery flow behind TaskResultLine's `@gallery-flow picture` (src/sidebar/transcript/task-line.tsx).
// The line is shut until it is clicked, so this opens it and checks what a person would: the model's text, then the picture
// under it, drawn inside the line's own width. It ends open, for the final shot. Run: node scripts/gallery.mjs shot TaskResultLine

export default async ({ page, tile, shot }) => {
    await shot("shut");
    if (await tile.locator(".disc.open").count()) throw new Error("the line starts open");
    await tile.locator(".disc-head").click();
    const img = tile.locator(".task-line .r-image img");
    await img.waitFor({ timeout: 5_000 });
    await page.waitForTimeout(400);
    if (!(await img.evaluate((e) => e.complete && e.naturalWidth > 0))) throw new Error("the picture did not load");
    const [pic, line, raw] = await Promise.all([img.boundingBox(), tile.locator(".task-line").boundingBox(), tile.locator(".task-line-raw").boundingBox()]);
    if (!pic.width || pic.x + pic.width > line.x + line.width + 1) throw new Error("the picture is empty or wider than its line");
    if (pic.y < raw.y + raw.height - 1) throw new Error("the picture is not under the text");
};
