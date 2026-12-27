// SecretsSectionBody.mjs — the gallery flow behind SecretsSectionBody's `@gallery-flow` (src/sidebar/settings/secrets-section.tsx):
// opens the "Add secret" dialog, which draws outside the tile, and types a name and a value. The variant named "adding"
// presses Add, which the gallery's worker never answers, so the dialog stays waiting. The variant named "refused" presses
// Add on a name the form's check refuses. Both check that the value stays, hidden. Run: node scripts/gallery.mjs check --only SecretsSectionBody

export default async ({ page, tile, shot }) => {
    const variant = new URL(page.url()).href;
    await shot("page");
    const opener = tile.getByRole("button", { name: "Add secret" });
    const dialog = page.locator(".chat-dialog");
    // The gallery draws every variant on one page, and the variant run before this one leaves its dialog open over all of them.
    if (await dialog.count()) {
        await page.mouse.click(5, 5);
        await dialog.waitFor({ state: "detached", timeout: 5_000 });
    }
    await opener.click();
    await dialog.waitFor({ timeout: 5_000 });
    await page.mouse.click(5, 5);   // a press on the backdrop closes it and gives the focus back
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
    await page.waitForTimeout(50);
    if (!(await opener.evaluate((el) => el === el.ownerDocument.activeElement))) throw new Error("the focus did not return to Add secret");
    await opener.click();
    await dialog.waitFor({ timeout: 5_000 });
    const value = dialog.locator(".secrets-value");
    await dialog.locator(".secrets-name").fill(variant.includes("refused") ? "lower-case" : "NEW_TOKEN");
    await value.fill("example-value-1234");
    if (!/adding|refused/.test(variant)) { await page.waitForTimeout(300); return; }   // the card fades in
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await dialog.locator(variant.includes("refused") ? ".secrets-err" : ".cspin").waitFor({ timeout: 5_000 });
    if ((await value.getAttribute("type")) !== "password") throw new Error("the value is shown");
    if ((await value.inputValue()) !== "example-value-1234") throw new Error("the value did not stay");
    await page.waitForTimeout(300);   // the card fades in
};
