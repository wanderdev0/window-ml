// PageAskFactsTree.mjs — the gallery flow behind PageAskFacts's `@gallery-flow` (src/sidebar/transcript/page-ask-card.tsx). The page tool's
// ask card shows its arguments as the exact text; the person's click on the view toggle opens them as an inert tree, and a second click
// goes back. The tree carries nothing a page wrote as a link, a hover card or a button, and a collapsed node says what it hides.
export default async ({ page, tile, shot }) => {
    const fail = (m) => { throw new Error(m); };
    await shot("text");
    // Both views draw in one frame: the same border, background and padding, and the same type on a value.
    const frame = () => tile.locator(".page-ask-args .page-ask-json .code").first().evaluate((el) => {
        const o = getComputedStyle(el), i = getComputedStyle(el.querySelector(".hljs")), t = getComputedStyle(el.querySelector(".hljs-string"));
        return JSON.stringify([o.border, o.borderRadius, o.backgroundColor, i.backgroundColor, i.padding, t.fontFamily, t.fontSize, t.lineHeight, el.getBoundingClientRect().left, el.getBoundingClientRect().width]);
    });
    const textFrame = await frame();
    const toggle = tile.locator(".page-ask-view");
    if (await toggle.getAttribute("aria-label") !== "Show as tree") fail("the toggle did not offer the tree");
    await toggle.click();
    await tile.locator(".page-ask-args .jt-node").first().waitFor();
    const treeFrame = await frame();
    if (treeFrame !== textFrame) fail(`the tree's frame differs from the text's: ${treeFrame} against ${textFrame}`);
    if (await tile.locator(".page-ask-args pre.code").count()) fail("the text stayed beside the tree");
    if (await toggle.getAttribute("aria-label") !== "Show as text") fail("the toggle did not offer the text");
    if (await tile.locator(".page-ask-args a, .page-ask-args .hc").count()) fail("the tree drew a link or a hover card");
    if (!(await tile.locator(".page-ask-args .jt-hidden").count())) fail("a collapsed node did not say what it hides");
    await shot("tree");
};
