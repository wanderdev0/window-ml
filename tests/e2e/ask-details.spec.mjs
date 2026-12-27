// ask-details.spec.mjs — the "Details" of a fetch's approval card, on the web chat page: opening it moves no answer,
// starts no hold and answers nothing. Only a real browser lays the card out; what goes into it is tests/fact-fold.test.mjs.

import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";
import { PLAIN_ORIGIN_MAX } from "../../src/sidebar/transcript/fact-fold.ts";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const CARD = ".astep-approve.ask:not(.leaving)";
const FACTS = { kind: "fetch", url: "https://example.com/a?b=c", host: "example.com", method: "GET", credentials: false, rendered: false, interactive: false, effects: [{ op: "read", res: { kind: "net", host: "example.com" } }] };

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** A session whose run waits on one fetch: asked for by a running step, or by a cell that runs on behind the turn. */
async function waiting(viewport, detached, facts = FACTS) {
    const page = await browser.newPage({ viewport });
    await page.addInitScript(() => localStorage.setItem("wml-chat:view.groupAll", "false"));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.evaluate(() => {
        const hash = "f01d0001", now = Date.now(), fake = globalThis.__chatFake;
        const said = Array.from({ length: 30 }, (_, n) => `above ${n}\n\n`).join("");
        const ev = (id, turn, more) => ({ id: `${hash}-${id}`, ts: now - 9000, save: true, session: { hash, turn }, ...more });
        fake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "running", createdTs: now - 20_000, lastTs: now, pendingApprovals: 0, saved: true, task: "Read a page" }, [
            { id: hash, ts: now - 10_000, save: true, session: { hash, turn: 0 }, kind: "agent", task: "Read a page", model: "fake", maxSteps: 10 },
            ev("s1", 0, { kind: "agent-step", step: 1, seq: 1, tool: "exec", approval: "readonly", toolMs: 4, arguments: { js: "1" }, result: "1" }),
            ev("s2", 0, { kind: "agent-result", summary: said, steps: 1, hitCap: false }),
        ]);
    });
    await page.goto(`${server.url}#/s/${encodeURIComponent("laptop:f01d0001")}`);
    await page.locator(".chat-transcript").waitFor();
    await page.evaluate(([detached, facts]) => {
        const hash = "f01d0001", now = Date.now(), key = `laptop:${hash}`;
        const ev = (id, turn, more) => ({ id: `${hash}-${id}`, ts: now, save: true, session: { hash, turn }, ...more });
        const ask = { id: "a000000000000000000000001", kind: "fetch", facts, state: "pending", raisedAt: now };
        const js = 'const r = await ml.fetch("https://example.com/a?b=c")';
        globalThis.__chatFake.emit(key, detached
            ? ev("d1", 1, { kind: "agent-task-ask", ask: { ...ask, task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: now - 60_000 }, expiresAt: now + 300_000 } })
            : ev("p2", 1, { kind: "agent-step", step: 2, seq: 2, tool: "exec", arguments: { js }, approval: "user", pending: true, asks: [ask], renderIn: { type: "code", text: js, lang: "javascript", format: true } }));
    }, [detached, facts]);
    const card = page.locator(CARD);
    await card.waitFor();
    await expect(card.locator(".appr-btn.hold")).toHaveCount(0);
    return { page, card };
}

/** The furthest any answer stands from its first place after any drawn frame for `ms`, in px (the view follows what grew
 *  within the frame), and whether one was ever drawn held. */
const watch = (card, ms) => card.evaluate(async (el, ms) => {
    const at = () => [...el.querySelectorAll(".appr-btn")].flatMap((n) => { const r = n.getBoundingClientRect(); return [r.x, r.y]; });
    const first = at(), end = performance.now() + ms;
    let far = 0, held = false;
    while (performance.now() < end) {
        await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        far = Math.max(far, ...at().map((v, i) => Math.abs(v - first[i])));
        held ||= !!el.querySelector(".appr-btn.held");
    }
    return { answers: first.length / 2, far, held };
}, ms);

for (const [where, detached] of [["a running step's card", false], ["the card of a cell that runs on", true]]) for (const [size, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
    test(`opening Details moves no answer, holds none and answers nothing: ${where}, ${size}`, async () => {
        const { page, card } = await waiting(viewport, detached);
        try {
            const head = card.locator(".ask-details .disc-head");
            await expect(head).toHaveAttribute("aria-expanded", "false");
            expect(await card.locator(".ask-facts").first().innerText()).toMatch(/GET\s+https:\/\/example\.com\/a\?b=c/);
            if (process.env.DETAILS_SHOTS) await card.screenshot({ path: `${process.env.DETAILS_SHOTS}/${detached ? "cell" : "step"}-${size}-closed.png` });
            for (const open of ["true", "false"]) {
                const after = watch(card, 900);
                await head.click();
                await expect(head).toHaveAttribute("aria-expanded", open);
                const { answers, far, held } = await after;
                expect(answers).toBeGreaterThan(1);
                expect(held, "an answer was held").toBe(false);
                expect(far, "an answer moved").toBeLessThanOrEqual(1);   // the hold's own tolerance
                if (open === "true" && process.env.DETAILS_SHOTS) await card.screenshot({ path: `${process.env.DETAILS_SHOTS}/${detached ? "cell" : "step"}-${size}-open.png` });
            }
            expect(await page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "approval.answer").length)).toBe(0);
        } finally { await page.close(); }
    });
}

test("at 280 px the longest origin that folds its host stands on one line, and one character more keeps the host's row", async () => {
    for (const [detached, more] of [[false, 0], [false, 1], [true, 0]]) {
        const host = `${"a".repeat(PLAIN_ORIGIN_MAX + more - "https://.com".length)}.com`, url = `https://${host}/a?b=c`;
        const { page, card } = await waiting({ width: 280, height: 700 }, detached, { ...FACTS, url, host, effects: [{ op: "read", res: { kind: "net", host } }] });
        try {
            const facts = card.locator(".ask-facts").first();
            await expect(facts.locator("dt")).toHaveText(more ? ["GET", "host"] : ["GET"]);
            const lines = await facts.locator("dd").first().evaluate((dd, n) => {
                const w = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT), tops = new Set();
                for (let left = n, t; left > 0 && (t = w.nextNode()); left -= t.length) {
                    const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, Math.min(left, t.length));
                    for (const b of r.getClientRects()) tops.add(Math.round(b.top));
                }
                return tops.size;
            }, `https://${host}`.length);
            if (process.env.DETAILS_SHOTS) { console.log("origin", detached, more, lines); await card.screenshot({ path: `${process.env.DETAILS_SHOTS}/w280-${detached}-${more}.png` }); }
            if (!more) expect(lines, "the origin's lines").toBe(1);
        } finally { await page.close(); }
    }
});

test("in a transcript scrolled up, opening Details moves the answers: they are held, then the person scrolls to them and one press answers", async () => {
    const { page, card } = await waiting({ width: 1280, height: 800 }, false);
    try {
        // Up by a little: the card stays in sight, and the view no longer keeps to its end.
        await page.mouse.move(640, 200);
        await page.mouse.wheel(0, -60);
        await page.waitForFunction(() => { const s = document.querySelector(".chat-transcript"); return s.scrollHeight - s.scrollTop - s.clientHeight > 40; });
        await page.waitForTimeout(600);   // past the time a scroll is still taken for the person's
        const after = watch(card, 500);
        const top = await page.locator(".chat-transcript").evaluate((e) => e.scrollTop);
        await card.locator(".ask-details .disc-head").click();
        const { far, held } = await after;
        expect(await page.locator(".chat-transcript").evaluate((e) => e.scrollTop), "nothing scrolled").toBe(top);
        if (process.env.DETAILS_SHOTS) console.log("moved", far);
        expect(far, "the answers moved").toBeGreaterThan(1);
        expect(held, "the answers were held").toBe(true);
        await expect(card.locator(".appr-btn.held")).toHaveCount(0);
        await page.mouse.move(640, 200);
        await page.mouse.wheel(0, 400);
        const yes = card.locator(".appr-btn.yes:not(.remember)");
        await expect(yes).toBeInViewport({ ratio: 1 });
        await expect(card.locator(".appr-btn.held")).toHaveCount(0);
        await yes.click();
        await expect.poll(() => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "approval.answer").map((c) => c.decision))).toHaveLength(1);
    } finally { await page.close(); }
});
