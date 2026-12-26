// MessageTurn.mjs — the gallery flow behind MessageTurn's `@gallery-flow` (src/sidebar/transcript/reply.tsx). It guards
// the calm view's user stamp: at rest neither the time nor the copy and edit buttons are drawn, and hovering the bubble
// brings both in without moving the time. The detailed view, which `gallery check` renders, keeps the time drawn at rest.
// Run both: node scripts/gallery.mjs flow MessageTurn --view calm (and --view dev)

export default async ({ page, tile, shot }) => {
    const row = tile.locator(".msg.user .mrow");
    const stamp = row.locator(".time");
    const acts = row.locator(".umsg-acts");
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    const op = (l) => l.evaluate((el) => Number(getComputedStyle(el).opacity));
    // The stamp is hidden through its wrapper, so its own opacity says nothing.
    const stampWrap = row.locator(".tt:has(> .time)");
    const restTime = await op(stampWrap), restActs = await op(acts);
    const before = await stamp.boundingBox();
    await shot("rest");
    await tile.locator(".msg.user .utext").hover();
    await page.waitForTimeout(400);
    const hoverActs = await op(acts), hoverTime = await op(stampWrap);
    const after = await stamp.boundingBox();
    await shot("hover");
    const calm = await row.evaluate((el) => !!el.closest(".chat.calm"));
    if (calm && restTime !== 0) throw new Error(`the time shows at rest (opacity ${restTime})`);
    if (!calm && !(restTime > 0.4)) throw new Error(`the time is hidden at rest in the detailed view (opacity ${restTime})`);
    if (!(hoverTime > 0.4)) throw new Error(`the time stays hidden on hover (opacity ${hoverTime})`);
    if (restActs !== 0) throw new Error(`the buttons show at rest (opacity ${restActs})`);
    if (!(hoverActs > 0.4)) throw new Error(`the buttons stay hidden on hover (opacity ${hoverActs})`);
    if (Math.abs(before.x - after.x) > 0.5) throw new Error("the time moved when the buttons appeared");
};
