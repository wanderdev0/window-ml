// TaskResultLineRefused.mjs — the gallery flow behind TaskResultLine's `@gallery-flow refused` (src/sidebar/transcript/task-line.tsx).
// The line is shut until it is clicked, so this opens it and checks the note about the refused picture is under the model's
// text, with no picture. It ends open, for the final shot. Run: node scripts/gallery.mjs shot TaskResultLine

export default async ({ page, tile }) => {
    await tile.locator(".disc-head").click();
    const note = tile.locator(".task-line .dim");
    await note.waitFor({ timeout: 5_000 });
    await page.waitForTimeout(400);
    if (await tile.locator(".task-line img").count()) throw new Error("a picture is drawn");
    const [said, raw] = await Promise.all([note.boundingBox(), tile.locator(".task-line-raw").boundingBox()]);
    if (said.y < raw.y + raw.height - 1) throw new Error("the note is not under the text");
};
