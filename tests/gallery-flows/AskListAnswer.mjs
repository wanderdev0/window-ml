// AskListAnswer.mjs — the gallery flow behind AskList's `@gallery-flow` (src/sidebar/transcript/ask-card.tsx). A command's ask in
// the calm chat, answered: the card eases away from the height it had. Sampled on every animation frame, because the faults
// were frame-sized: a frame with no card at all, a card 40px shorter than the one it replaced (the exit copy dropped its note
// and buttons), and an exit that sat still and then collapsed in its last third (a `max-height` ceiling far above the card).
// Each sample carries its frame's time, and a drop is judged by the time it had: a slow machine draws few frames, far apart.

// The card is looked up in the SELECTED tile: the Stage mounts a tile per variant, so an unscoped query met another
// example's card once AskList had a second one, and read it as this card coming back.
export default async ({ page, shot }) => {
    const fail = (m, r) => { throw new Error(`${m}: ${JSON.stringify(r)}`); };
    await page.evaluate(() => { const [path, q = ""] = location.hash.split("?"); const p = new URLSearchParams(q); p.set("view", "calm"); location.hash = `${path}?${p}`; });
    await page.waitForSelector(".gl-frame.calm");
    // Past the card's own entrance (it opens from nothing over --calm-reflow-ms): its height is the one it rests at.
    await page.waitForTimeout(700);
    // Taken before the wait below: a shot scrolls the card into view, and a card that moved holds its answers again.
    await shot("waiting");
    // And once its answers are open: a card takes a press only after it has stood still for a moment (answer-hold.ts).
    await page.waitForFunction(() => {
        const b = [...document.querySelectorAll(".gl-tile.sel .gl-frame .astep-approve.ask button")].find((x) => /approve/i.test(x.textContent));
        return !!b && !b.classList.contains("held");
    });
    const r = await page.evaluate(() => new Promise((resolve) => {
        const q = () => document.querySelector(".gl-tile.sel .gl-frame .astep-approve.ask");
        const h0 = q().getBoundingClientRect().height;
        const t0 = performance.now(), hs = [], ts = [];
        [...document.querySelectorAll(".gl-tile.sel .gl-frame .astep-approve.ask button")].find((b) => /approve/i.test(b.textContent)).click();
        const tick = (now) => { const e = q(); ts.push(Math.round(now - t0)); hs.push(e ? Math.round(e.getBoundingClientRect().height) : 0); if (performance.now() - t0 < 560) requestAnimationFrame(tick); else resolve({ h0: Math.round(h0), hs, ts }); };
        requestAnimationFrame(tick);
    }));
    const { h0, hs, ts } = r;
    if (!(h0 > 100)) fail("the card was not drawn at a real height", r);
    if (Math.abs(hs[0] - h0) > 3) fail(`the exit began at ${hs[0]}px, not the card's ${h0}px (a frame with no card, or a shorter copy of it)`, r);
    for (let i = 1; i < hs.length; i++) {
        if (hs[i] > hs[i - 1] + 1) fail("the card grew while leaving", r);
        // 22% of the card in a frame of 60 a second, and 8% for each such frame more: the exit's fastest is about 9% a frame.
        const frames = Math.max(1, (ts[i] - ts[i - 1]) / (1000 / 60));
        if (hs[i - 1] - hs[i] > h0 * (0.22 + 0.08 * (frames - 1))) fail(`the card dropped ${hs[i - 1] - hs[i]}px of ${h0} in ${ts[i] - ts[i - 1]} ms: it snapped`, r);
    }
    const first = hs.findIndex((h) => h <= h0 * 0.9);
    const done = hs.findIndex((h) => h === 0);
    if (first < 0 || done < 0) fail("the card never left", r);
    // It moves from the start: a card still at 90% of its height a third of the way through has only the last of the beat to go in.
    if (ts[first - 1] > ts[done] / 3) fail("the exit sat still, then collapsed", r);
    await shot("gone");
};
