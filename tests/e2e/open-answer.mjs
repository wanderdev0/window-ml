// open-answer.mjs — press an approval card's answer the way a person does: once the card stands still and its answers are open.

/**
 * Click an answer button after its card has stood still with its answers open (src/sidebar/transcript/answer-hold.ts).
 * @param {import("@playwright/test").Locator} button the answer button
 * @param {{ timeout?: number }} [opts]
 */
export async function pressOpen(button, { timeout = 10_000 } = {}) {
    await button.scrollIntoViewIfNeeded();
    const until = Date.now() + timeout;
    let last = "", still = 0;
    while (still < 3) {
        if (Date.now() > until) throw new Error(`the answers never opened: last seen ${last}`);
        const now = await button.evaluate((b) => { const r = b.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y)}${b.classList.contains("held") ? " held" : ""}`; });
        still = now === last && !now.endsWith("held") ? still + 1 : 0;
        last = now;
        await button.page().waitForTimeout(50);
    }
    await button.click();
}
