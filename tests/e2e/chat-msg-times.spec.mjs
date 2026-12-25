// chat-msg-times.spec.mjs — Calm view's message rows (chat.css): a message's time is drawn only under the pointer or
// the keyboard's focus, its row keeps its space, both kinds of time end on one edge, and the gap from a bubble to its
// reply is the gap from a reply to the next bubble. Measured in a real layout. `MSG_PICS=<dir>` writes pictures and
// prints the measured gaps, which also runs over an older build (`E2E_DIST_WEB`) to compare.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const PICS = process.env.MSG_PICS;
const DESKTOP = { width: 1100, height: 1000 }, PHONE = { width: 390, height: 844 };
const KEY = "laptop:bbbb1111";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** A run with pictures under a bubble, calls between a bubble and its reply, a resume line and a capped end. */
async function open({ viewport = DESKTOP, touch = false, capped = true } = {}) {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.evaluate((capped) => {
        const canvas = document.createElement("canvas");
        canvas.width = 120; canvas.height = 80;
        const g = canvas.getContext("2d"); g.fillStyle = "#7a9"; g.fillRect(0, 0, 120, 80);
        const img = canvas.toDataURL("image/png");
        const hash = "bbbb1111", t0 = Date.now() - 3_600_000;
        let n = 0;
        const ev = (e) => ({ id: hash, ts: t0 + ++n * 1000, save: false, session: { hash, turn: e.step || 0 }, ...e });
        const call = (step, code) => ev({ kind: "agent-step", step, seq: step, tool: "exec", approval: "readonly", toolMs: 12, arguments: { js: code }, result: "3" });
        const reply = (summary, steps, extra = {}) => ev({ kind: "agent-result", summary, steps, ...extra });
        const say = (text) => ev({ kind: "agent-say", text });
        const events = [
            ev({ kind: "agent", task: "Which of these fares is the cheapest?", images: [img, img], model: "qwen3:32b", maxSteps: 10 }),
            reply("The basic fare, at 96 euros.", 0),
            say("Read the cards and check again."),
            call(1, "document.querySelectorAll('.fare').length"), call(2, "document.title"),
            reply("Checked: it is still the basic fare.", 2),
            say("Ok?"),
            ev({ kind: "agent-step", step: 3, thought: "Looking once more." }),
            call(3, "1"),
            reply("Yes.", 3),
        ];
        events.push({ ...ev({ kind: "session-resumed" }), url: "https://fares.example/list", afterMs: 5_400_000, dropped: ["the page's state object"] });
        events.push(say("Carry on."), capped ? reply("Stopped at the 3-step cap without finishing.", 3, { hitCap: true }) : reply("Done.", 3));
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", createdTs: t0, lastTs: t0 + 60_000, pendingApprovals: 0, saved: false, task: "Which of these fares is the cheapest?" }, events);
    }, capped);
    await page.locator(`.chat-row[data-session="${KEY}"]`).last().click();
    await expect(page.locator(".chat-transcript .msg.user")).toHaveCount(4);
    await expect(page.locator(".sent-tiles img").first()).toBeVisible();
    await page.mouse.move(0, 0);
    return { page, errors, close: () => context.close() };
}

/** How strongly `locator` is drawn: its opacity times every ancestor's. */
const drawn = (locator) => locator.evaluate((el) => {
    let v = 1;
    for (let n = el; n && n !== document.body; n = n.parentElement) v *= parseFloat(getComputedStyle(n).opacity);
    return v;
});

/** What is seen between messages, in px: each bubble to what follows it, and each reply to the next bubble. */
const gaps = (page) => page.evaluate(() => {
    const box = (e) => e.getBoundingClientRect();
    const msgs = [...document.querySelectorAll(".chat-transcript .msg")];
    const seen = [...document.querySelectorAll(".chat-transcript :is(.msg.user, .sent-tiles img, .msg.asst .asst-body > .md, .msg.asst.capped > .mrow, .msg.asst.capped > .continue-wrap, .aturn-prose > .md, .astreak-head, .astep.tool, .resume-divider)")]
        .filter((e) => box(e).height > 0);
    const out = [];
    for (let i = 1; i < seen.length; i++) {
        const name = (e) => e.matches(".msg.user") ? "bubble" : e.matches("img") ? "image" : e.matches(".resume-divider") ? "resume" : e.matches(".astreak-head, .astep") ? "tools" : e.closest(".capped") ? "capped" : "reply";
        const a = name(seen[i - 1]), b = name(seen[i]);
        const gap = box(seen[i]).top - box(seen[i - 1]).bottom;
        if (gap >= 0 && !(a === "image" && b === "image")) out.push([`${a} to ${b}`, Math.round(gap * 10) / 10]);
    }
    return { out, msgs: msgs.length };
});

/** Each row's box, and the right edge its time ends on against the message column's. */
const rows = (page) => page.evaluate(() => [...document.querySelectorAll(".chat-transcript :is(.msg > .mrow, .prose-meta)")].map((r) => {
    const t = r.querySelector(".time"), owner = r.parentElement;
    const b = r.getBoundingClientRect();
    return { kind: owner.matches(".user") ? "bubble" : owner.matches(".aturn-prose") ? "remark" : owner.matches(".capped") ? "capped" : "reply", top: b.top, height: b.height, width: b.width, timeRight: t ? t.getBoundingClientRect().right : null, ownerRight: owner.getBoundingClientRect().right };
}));

const themes = async (page, name) => {
    for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        await page.screenshot({ path: path.join(PICS, `${name}-${theme}.png`) });
    }
};

test("pictures and measured gaps", async () => {
    test.skip(!PICS, "set MSG_PICS to a directory");
    const tag = process.env.MSG_TAG || "after";
    const d = await open();
    console.log(`GAPS ${tag} 1100`, JSON.stringify((await gaps(d.page)).out));
    console.log(`EDGES ${tag} 1100`, JSON.stringify((await rows(d.page)).map((r) => [r.kind, r.timeRight && Math.round((r.ownerRight - r.timeRight) * 10) / 10])));
    await themes(d.page, `${tag}-1100-rest`);
    await d.page.locator(".msg.user").nth(1).locator(".utext").hover();
    await themes(d.page, `${tag}-1100-on-bubble`);
    await d.page.locator(".msg.asst .asst-body").nth(1).hover();
    await themes(d.page, `${tag}-1100-on-reply`);
    await d.close();
    const p = await open({ viewport: PHONE, touch: true });
    console.log(`GAPS ${tag} 390`, JSON.stringify((await gaps(p.page)).out));
    await p.page.locator(".msg.user").first().scrollIntoViewIfNeeded();
    await themes(p.page, `${tag}-390-touch`);
    await p.close();
});

test("with a mouse a message's time is drawn only under the pointer, nothing moves for it, and it is reached from the words", async () => {
    const { page, errors, close } = await open();
    const user = page.locator(".msg.user").nth(1), asst = page.locator(".msg.asst").nth(1), remark = page.locator(".aturn-prose").first();
    const times = [user.locator(".mrow .time"), asst.locator(".mrow .time"), remark.locator(".prose-meta .time")];
    const copies = [user.locator('button[aria-label="Copy this message"]'), asst.locator(".mrow .icon-btn").first(), remark.locator(".prose-meta .icon-btn").first()];
    for (const t of times) expect(await drawn(t)).toBe(0);
    for (const c of copies) {
        expect(await drawn(c)).toBe(0);
        // No click for what is not drawn: what a press there would land on is not the button.
        await c.scrollIntoViewIfNeeded();
        expect(await c.evaluate((el) => { const b = el.getBoundingClientRect(); return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("button") === el; })).toBe(false);
    }
    const before = { rows: await rows(page), gaps: await gaps(page) };
    for (const [i, [msg, words]] of [[user, user.locator(".utext")], [asst, asst.locator(".asst-body")], [remark, remark.locator(".md")]].entries()) {
        await words.scrollIntoViewIfNeeded();
        await words.hover({ position: { x: 4, y: 4 } });
        await expect.poll(() => drawn(times[i])).toBeGreaterThan(0.4);
        // In a straight line from the words to the copy button, never losing it on the way.
        const from = await words.boundingBox(), to = await copies[i].boundingBox();
        const a = { x: from.x + 4, y: from.y + 4 }, b = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
        for (let s = 1; s <= 40; s++) {
            await page.mouse.move(a.x + (b.x - a.x) * s / 40, a.y + (b.y - a.y) * s / 40);
            expect(await msg.evaluate((el) => el.matches(":hover")), `step ${s} of 40, message ${i}`).toBe(true);
        }
        expect(await drawn(copies[i])).toBeGreaterThan(0.4);
        await copies[i].click({ trial: true });
        const after = await rows(page);
        expect(after.map((r) => [r.top, r.height, r.width, r.timeRight]), "nothing moved").toEqual((await rows(page)).map((r) => [r.top, r.height, r.width, r.timeRight]));
        await page.mouse.move(0, 0);
        await expect.poll(() => drawn(times[i])).toBe(0);
    }
    await page.locator(".msg.user").first().scrollIntoViewIfNeeded();
    const rest = { rows: await rows(page), gaps: await gaps(page) };
    await page.locator(".msg.user").first().hover();
    expect(await gaps(page), "hovering moves no message").toEqual(rest.gaps);
    expect((await rows(page)).map((r) => [r.top, r.height, r.width])).toEqual(rest.rows.map((r) => [r.top, r.height, r.width]));
    expect(before.gaps.out.length).toBe(rest.gaps.out.length);
    expect(errors).toEqual([]);
    await close();
});

test("the keyboard's focus draws a message's time, a click's does not keep it", async () => {
    const { page, close } = await open();
    const user = page.locator(".msg.user").nth(1), copy = user.locator('button[aria-label="Copy this message"]');
    await user.hover();
    await copy.click();
    await page.mouse.move(0, 0);
    await expect.poll(() => drawn(user.locator(".mrow .time"))).toBe(0);
    await copy.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    expect(await copy.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    await expect.poll(() => drawn(copy)).toBeGreaterThan(0.4);
    await expect.poll(() => drawn(user.locator(".mrow .time"))).toBeGreaterThan(0.4);
    await close();
});

test("a stopped run keeps its words and Continue at rest; only its time waits for the pointer", async () => {
    const { page, close } = await open();
    const capped = page.locator(".msg.asst.capped");
    await capped.scrollIntoViewIfNeeded();
    expect(await drawn(capped.locator(".mrow .who"))).toBe(1);
    expect(await drawn(capped.locator(".mrow .dot"))).toBeGreaterThan(0.9);
    expect(await drawn(capped.locator(".mrow .time"))).toBe(0);
    await capped.locator(".mrow .who").hover();
    await expect.poll(() => drawn(capped.locator(".mrow .time"))).toBe(1);
    await close();
});

test("both kinds of time end on the bubble's right edge, and the two gaps around a reply agree", async () => {
    const { page, close } = await open();
    for (const r of await rows(page)) if (r.timeRight != null && r.kind !== "capped") expect(Math.abs(r.ownerRight - r.timeRight), `${r.kind}`).toBeLessThanOrEqual(1);
    const g = (await gaps(page)).out;
    const of = (name) => g.filter(([n]) => n === name).map(([, v]) => v);
    for (const v of [...of("bubble to reply"), ...of("reply to bubble"), ...of("bubble to tools"), ...of("image to reply")]) expect(Math.abs(v - 40), JSON.stringify(g)).toBeLessThanOrEqual(3);
    await close();
});

test("without hover the rows stay drawn, and nothing is drawn over anything", async () => {
    const { page, errors, close } = await open({ viewport: PHONE, touch: true });
    expect(await drawn(page.locator(".msg.user .mrow .time").first())).toBeGreaterThan(0.4);
    expect(await drawn(page.locator(".msg.asst .mrow .time").first())).toBeGreaterThan(0.4);
    // A remark is left out: at this width its collapse chevron takes the end of the line beneath it.
    for (const r of await rows(page)) if (r.timeRight != null && (r.kind === "bubble" || r.kind === "reply")) expect(Math.abs(r.ownerRight - r.timeRight), r.kind).toBeLessThanOrEqual(1);
    const overlaps = await page.evaluate(() => [...document.querySelectorAll(".chat-transcript .msg.user > .mrow")].flatMap((r) => {
        const next = r.parentElement.nextElementSibling ?? r.parentElement.parentElement.nextElementSibling;
        return next && next.getBoundingClientRect().top < r.getBoundingClientRect().bottom - 0.5 ? [next.className] : [];
    }));
    expect(overlaps).toEqual([]);
    expect(errors).toEqual([]);
    await close();
});
