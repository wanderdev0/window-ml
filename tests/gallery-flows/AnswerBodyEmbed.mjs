// AnswerBodyEmbed.mjs — the gallery flow behind AnswerBody's embed `@gallery-flow` (src/sidebar/transcript/answer-render.tsx).
// An embedded block's fold only exists in the reading (calm) view, so the flow switches to it first. It checks the
// embed's own controls (copy, tree/text, quoted keys), folds it by its rail, and that the folded row's label and rail
// answer the pointer, then opens it again; with touch emulated, it folds from the caption's chevron (the rail takes no
// tap on a touch screen) and opens again. It ends folded, with the label hovered, for the final shot.

export default async ({ page, tile, shot }) => {
    await page.getByRole("button", { name: "calm", exact: true }).click();
    const embed = tile.locator(".tok-block").first();
    await embed.waitFor({ timeout: 5_000 });
    if (!(await embed.locator('button[aria-label="copy the value"]').count())) throw new Error("the embed has no copy button");
    // How the key "n" is drawn, read off the element that holds its glyphs: the same in the tree and in the text.
    const type = () => embed.locator(".r-outcell").evaluate((el) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walk.nextNode()) && !n.textContent.includes('"n"'));
        const s = getComputedStyle(n.parentElement);
        return JSON.stringify([s.fontFamily, s.fontSize, s.lineHeight]);
    });
    await embed.locator(".jt-key").first().waitFor({ timeout: 5_000 });
    const treeType = await type();
    const keys = await embed.locator(".jt-key").allTextContents();
    if (!keys.length || keys.some((k) => !k.startsWith('"'))) throw new Error(`tree keys are not all quoted: ${JSON.stringify(keys)}`);
    await shot("tree");
    await embed.locator("button.code-tool", { hasText: "text" }).click();
    await embed.locator("pre.code").waitFor({ timeout: 5_000 });
    const textType = await type();
    if (textType !== treeType) throw new Error(`text is drawn as ${textType}, the tree as ${treeType}`);

    await embed.locator(".fold-rail").first().click({ force: true });
    const folded = tile.locator(".tok-folded");
    await folded.waitFor({ timeout: 5_000 });
    const name = folded.locator(".tok-fold-name");
    await page.waitForTimeout(400);   // past the slide-in
    const colour = (loc) => loc.evaluate((el) => getComputedStyle(el).color);
    const before = await colour(name);
    await name.hover();
    await page.waitForTimeout(100);
    if ((await colour(name)) === before) throw new Error("the folded label did not change colour under the pointer");
    const railColour = (loc) => loc.evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
    const rail = folded.locator(".fold-rail");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    const railBefore = await railColour(rail);
    await rail.hover({ force: true });
    await page.waitForTimeout(250);
    if ((await railColour(rail)) === railBefore) throw new Error("the folded rail did not change colour under the pointer");

    await folded.click();
    await tile.locator(".tok-body").first().waitFor({ timeout: 5_000 });

    // A TOUCH SCREEN folds from the caption's chevron: the rail takes no tap there, and a mouse never sees the chevron.
    const chevron = embed.locator(".tok-fold-btn");
    if (await chevron.isVisible()) throw new Error("the touch fold chevron shows for a mouse");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    try {
        await chevron.waitFor({ state: "visible", timeout: 5_000 });
        await shot("touch");
        await chevron.evaluate((b) => b.click());
        await folded.waitFor({ timeout: 5_000 });
        await folded.evaluate((r) => r.click());
        await tile.locator(".tok-body").first().waitFor({ timeout: 5_000 });
    } finally { await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }); }

    await embed.locator(".fold-rail").first().click({ force: true });
    await folded.waitFor({ timeout: 5_000 });
    await name.hover();
    await page.waitForTimeout(400);
};
