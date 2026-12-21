// PageAskFactsTree.mjs — the gallery flow behind PageAskFacts's `@gallery-flow` (src/sidebar/transcript/page-ask-card.tsx). The page tool's
// ask card shows its arguments as the exact text; the person's click on the view toggle opens them as an inert tree, and a second click
// goes back. The tree carries nothing a page wrote as a link, a hover card or a button, and a collapsed node says what it hides.
export default async ({ page, tile, shot }) => {
    const fail = (m) => { throw new Error(m); };
    await shot("text");
    const toggle = tile.locator(".page-ask-view");
    if (await toggle.getAttribute("aria-label") !== "Show as tree") fail("the toggle did not offer the tree");
    await toggle.click();
    await tile.locator(".page-ask-args .jt-node").first().waitFor();
    if (await tile.locator(".page-ask-args pre.code").count()) fail("the text stayed beside the tree");
    if (await toggle.getAttribute("aria-label") !== "Show as text") fail("the toggle did not offer the text");
    if (await tile.locator(".page-ask-args a, .page-ask-args .hc").count()) fail("the tree drew a link or a hover card");
    if (!(await tile.locator(".page-ask-args .jt-hidden").count())) fail("a collapsed node did not say what it hides");
    await shot("tree");
};
