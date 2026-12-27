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
    return { kind: owner.matches(".user") ? "bubble" : owner.matches(".aturn-prose") ? "remark" : owner.matches(".capped") ? "capped" : "reply", top: b.top, height: b.height, width: b.width, timeRight: t ? t.getBoundingClientRect().right : null, ownerRight: owner.getBoundingClientRect().right, timeLeft: t ? t.getBoundingClientRect().left : null, ownerLeft: owner.getBoundingClientRect().left };
}));

/** A bubble's time ends on its column's right edge; a reply's and a remark's starts under the words. */
const edges = async (page) => {
    for (const r of await rows(page)) {
        if (r.timeRight == null || r.kind === "capped") continue;
        const off = r.kind === "bubble" ? r.ownerRight - r.timeRight : r.timeLeft - r.ownerLeft;
        expect(Math.abs(off), r.kind).toBeLessThanOrEqual(1);
    }
};

const themes = async (page, name) => {
    for (const theme of ["light", "dark"]) {
        // Through the OS preference, which the page follows: `data-theme` alone leaves the code blocks' colours behind.
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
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

// Pictures of replies as long as a model's usually are, to judge the gap between messages by: one-line ones make any
// gap look wide. `MSG_GAP=<px>` tries another gap without a build.
const LONG = [
    "## What the three plans differ in\n\nThe **Basic** plan is the cheapest on paper, but it leaves out two things you are likely to want:\n\n- no export, so your notes stay in the app\n- history is kept for `30 days` only\n- one device at a time\n\nFor one person who never moves their notes elsewhere, it is enough.",
    "I read the two other pages. The **Plus** plan adds export and keeps a year of history; **Team** adds shared folders on top, which you said you do not need.\n\n| Plan | Per month | Export | History |\n|---|---|---|---|\n| Basic | 4 | no | 30 days |\n| Plus | 7 | yes | 1 year |\n| Team | 12 | yes | unlimited |\n\nSo **Plus** is the one I would pick: the three extra a month buys the export, and without it leaving later is hard.",
    "Yes. The export is a folder of plain Markdown files, one per note, with attachments beside them:\n\n```\nnotes/\n  garden-plan.md\n  garden-plan/photo-1.jpg\n```\n\nLinks between notes are kept as relative paths, so they still open in any editor. Tags become a line at the top of each file.",
];

async function openLong({ viewport = DESKTOP, touch = false } = {}) {
    const context = await browser.newContext({ viewport, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
    const page = await context.newPage();
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.evaluate((LONG) => {
        const hash = "cccc1111", t0 = Date.now() - 3_600_000;
        let n = 0;
        const ev = (e) => ({ id: hash, ts: t0 + ++n * 1000, save: false, session: { hash, turn: e.step || 0 }, ...e });
        const call = (step, code) => ev({ kind: "agent-step", step, seq: step, tool: "exec", approval: "readonly", toolMs: 12, arguments: { js: code }, result: "3" });
        const reply = (summary, steps) => ev({ kind: "agent-result", summary, steps });
        const task = "Which of these plans should I take?";
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", createdTs: t0, lastTs: t0 + 60_000, pendingApprovals: 0, saved: false, task }, [
            ev({ kind: "agent", task, model: "qwen3:32b", maxSteps: 10 }),
            reply(LONG[0], 0),
            ev({ kind: "agent-say", text: "I do move my notes around now and then, so export matters to me. Can you check what the other two plans give for it, and whether the price difference is worth it?", display: { typed: "I do move my notes around now and then, so export matters to me. Can you check what the other two plans give for it, and whether the price difference is worth it?", context: [{ kind: "file", file: { name: "plans.csv", type: "text/csv", bytes: 1840, lines: 4 } }, { kind: "file", file: { name: "my-notes-sizes.txt", type: "text/plain", bytes: 920, lines: 31 } }] } }),
            call(1, "document.querySelectorAll('.plan').length"), call(2, "[...document.querySelectorAll('.price')].map(p => p.textContent)"),
            ev({ kind: "agent-step", step: 3, reasoning: "Export and history are what differ; lay them side by side." }),
            reply(LONG[1], 2),
            ev({ kind: "agent-say", text: "And what does the export look like?" }),
            reply(LONG[2], 2),
        ]);
    }, LONG);
    await page.locator('.chat-row[data-session="laptop:cccc1111"]').last().click();
    await expect(page.locator(".chat-transcript .msg.user")).toHaveCount(3);
    await expect(page.locator(".chat-transcript .msg.asst")).toHaveCount(3);
    if (process.env.MSG_GAP) await page.addStyleTag({ content: `.chat.calm { --msg-gap: ${Number(process.env.MSG_GAP)}px !important; }` });
    await page.mouse.move(0, 0);
    return { page, close: () => context.close() };
}

/** Put the second bubble near the top, so a bubble, its reply and the next bubble are all on screen. */
const scrollToSecond = async (page, top) => {
    for (let i = 0; i < 3; i++) {
        await page.locator(".chat-transcript .msg.user").nth(1).evaluate((el, top) => {
            let s = el.parentElement;
            while (s && !(s.scrollHeight > s.clientHeight && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
            s.scrollTop += el.getBoundingClientRect().top - top;
        }, top);
        await page.waitForTimeout(200);
    }
};

test("pictures of a long conversation", async () => {
    test.skip(!PICS, "set MSG_PICS to a directory");
    const tag = process.env.MSG_TAG || "after";
    const d = await openLong();
    await scrollToSecond(d.page, 110);
    await themes(d.page, `long-${tag}-1100-rest`);
    await d.page.emulateMedia({ colorScheme: "light" });
    await d.page.locator(".msg.user").nth(1).locator(".utext").hover();
    await d.page.screenshot({ path: path.join(PICS, `long-${tag}-1100-on-bubble.png`) });
    await d.page.locator(".msg.asst").nth(1).locator(".md p").first().hover();
    await themes(d.page, `long-${tag}-1100-on-reply`);
    await d.close();
    const p = await openLong({ viewport: { width: PHONE.width, height: 1040 }, touch: true });   // tall enough for chips, a reply and its row
    await scrollToSecond(p.page, 70);
    await themes(p.page, `long-${tag}-390-touch`);
    await p.close();
    // The same two turns on a tall page, at rest, for a side-by-side of gaps; the gaps are read off the page.
    for (const [viewport, touch] of [[{ width: 1100, height: 1300 }, false], [{ width: 390, height: 1300 }, true]]) {
        const c = await openLong({ viewport, touch });
        await c.page.emulateMedia({ colorScheme: "light" });
        await scrollToSecond(c.page, 90);
        const g = await c.page.evaluate(() => {
            const all = (q) => [...document.querySelectorAll(`.chat-transcript ${q}`)];
            const box = (e) => e.getBoundingClientRect();
            const users = all(".msg.user"), replies = all(".msg.asst .asst-body > .md");
            const files = Math.max(...all(".sent-ctx .el-pill").map((e) => box(e).bottom));
            const round = (v) => Math.round(v);
            return { filesToNext: round(box(all(".astreak-head")[0]).top - files), toReply: round(box(replies[2]).top - box(users[2]).bottom), toNext: round(box(users[2]).top - box(replies[1]).bottom) };
        });
        console.log(`CMP ${tag} ${viewport.width} ${JSON.stringify(g)}`);
        await c.page.screenshot({ path: path.join(PICS, `cmp-${tag}-${viewport.width}.png`) });
        await c.close();
    }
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

test("a bubble's time ends on the right, a reply's starts under the words, and the two gaps around a reply agree", async () => {
    const { page, close } = await open();
    await edges(page);
    const g = (await gaps(page)).out;
    const of = (name) => g.filter(([n]) => n === name).map(([, v]) => v);
    for (const v of [...of("bubble to reply"), ...of("reply to bubble"), ...of("bubble to tools"), ...of("image to reply")]) expect(Math.abs(v - 40), JSON.stringify(g)).toBeLessThanOrEqual(3);
    await close();
});

test("files and pictures sit close under their message, and its time is under them", async () => {
    for (const [viewport, touch] of [[DESKTOP, false], [PHONE, true]]) {
        const context = await browser.newContext({ viewport, reducedMotion: "reduce", hasTouch: touch, isMobile: touch });
        const page = await context.newPage();
        await page.goto(server.url);
        await page.locator(".chat").waitFor();
        await page.evaluate(() => {
            const img = document.createElement("canvas").toDataURL("image/png");
            const hash = "dddd1111", t0 = Date.now() - 3_600_000;
            let n = 0;
            const ev = (e) => ({ id: hash, ts: t0 + ++n * 1000, save: false, session: { hash, turn: 0 }, ...e });
            const display = (typed) => ({ typed, context: [{ kind: "file", file: { name: "plans.csv", type: "text/csv", bytes: 1840, lines: 4 } }, { kind: "file", file: { name: "sizes.txt", type: "text/plain", bytes: 920, lines: 31 } }] });
            globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", createdTs: t0, lastTs: t0 + 60_000, pendingApprovals: 0, saved: false, task: "Chips" }, [
                ev({ kind: "agent", task: "Compare these.", display: display("Compare these."), model: "qwen3:32b", maxSteps: 10 }),
                ev({ kind: "agent-result", summary: "Compared.", steps: 0 }),
                ev({ kind: "agent-say", text: "And with pictures?", images: [img, img], display: display("And with pictures?") }),
                ev({ kind: "agent-result", summary: "Those too.", steps: 0 }),
            ]);
        });
        await page.locator('.chat-row[data-session="laptop:dddd1111"]').last().click();
        await expect(page.locator(".sent-ctx")).toHaveCount(2);
        await expect(page.locator(".sent-tiles img")).toHaveCount(2);
        const groups = page.locator(".chat-transcript .sent-group");
        await page.mouse.move(0, 0);
        for (const i of [0, 1]) {
            const group = groups.nth(i), time = group.locator(".mrow .time");
            await group.scrollIntoViewIfNeeded();
            const box = async (l) => l.evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; });
            if (!touch) {
                await expect.poll(() => drawn(time)).toBe(0);
                await group.locator(".utext").hover();
            }
            await expect.poll(() => drawn(time)).toBeGreaterThan(0.4);
            const bubble = await box(group.locator(".msg.user")), chips = await box(group.locator(".sent-ctx")), stamp = await box(time);
            const images = i ? await box(group.locator(".sent-tiles")) : null;
            const first = images ?? chips;
            console.log(`ATTACHED ${viewport.width} ${i ? "images+chips" : "chips"} bubble to first ${(first.top - bubble.bottom).toFixed(1)}${images ? ` images to chips ${(chips.top - images.bottom).toFixed(1)}` : ""} chips to time ${(stamp.top - chips.bottom).toFixed(1)}`);
            expect.soft(first.top - bubble.bottom, "what was sent with a message sits under it").toBeLessThanOrEqual(12);
            if (images) expect.soft(chips.top - images.bottom).toBeLessThanOrEqual(12);
            expect.soft(stamp.top, "the time is under the last of them").toBeGreaterThanOrEqual(chips.bottom - 0.5);
            expect.soft(Math.abs(chips.right - bubble.right)).toBeLessThanOrEqual(1);
            if (touch) continue;
            // Down from the bubble over the pictures and chips to the row, never losing it.
            const from = await box(group.locator(".utext")), copy = await box(group.locator('button[aria-label="Copy this message"]'));
            const a = { x: from.right - 4, y: from.top + 4 }, b = { x: (copy.left + copy.right) / 2, y: (copy.top + copy.bottom) / 2 };
            for (let s = 1; s <= 40; s++) {
                await page.mouse.move(a.x + (b.x - a.x) * s / 40, a.y + (b.y - a.y) * s / 40);
                expect(await group.evaluate((el) => el.matches(":hover")), `step ${s} of 40, message ${i}`).toBe(true);
            }
            await expect.poll(() => drawn(group.locator('button[aria-label="Copy this message"]'))).toBeGreaterThan(0.4);
            await group.locator(".sent-ctx .el-pill").first().hover();
            await expect.poll(() => drawn(time), "a chip shows the row too").toBeGreaterThan(0.4);
            await page.mouse.move(0, 0);
        }
        // What follows a message with attachments is as far from it as what follows a bare bubble.
        const gap = await page.evaluate(() => {
            const after = (el) => { const next = [...document.querySelectorAll(".chat-transcript .msg.asst")].find((m) => el.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING); return next.getBoundingClientRect().top - el.getBoundingClientRect().bottom; };
            return { attached: [...document.querySelectorAll(".chat-transcript .sent-group")].map(after), token: parseFloat(getComputedStyle(document.querySelector(".chat")).getPropertyValue("--msg-gap")) };
        });
        for (const g of gap.attached) expect.soft(Math.abs(g - gap.token), JSON.stringify(gap)).toBeLessThanOrEqual(3);
        await context.close();
    }
});

test("without hover the rows stay drawn, and nothing is drawn over anything", async () => {
    const { page, errors, close } = await open({ viewport: PHONE, touch: true });
    expect(await drawn(page.locator(".msg.user .mrow .time").first())).toBeGreaterThan(0.4);
    expect(await drawn(page.locator(".msg.asst .mrow .time").first())).toBeGreaterThan(0.4);
    await edges(page);
    const overlaps = await page.evaluate(() => {
        const drawn = [...document.querySelectorAll(".chat-transcript :is(.msg.user .utext, .sent-tiles img, .sent-ctx .el-pill, .asst-body > .md)")];
        return [...document.querySelectorAll(".chat-transcript .msg.user > .mrow")].flatMap((r) => {
            const a = r.querySelector(".time").getBoundingClientRect();
            return drawn.filter((e) => { const b = e.getBoundingClientRect(); return b.top < a.bottom - 0.5 && b.bottom > a.top + 0.5 && b.left < a.right && b.right > a.left; }).map((e) => e.className || e.tagName);
        });
    });
    expect(overlaps).toEqual([]);
    expect(errors).toEqual([]);
    await close();
});

/** How `locator` is painted: its glyph colour, how strongly it is drawn, and that pair's contrast on the page behind it. */
const painted = (locator) => locator.evaluate((el) => {
    const rgb = (c) => (c.match(/[\d.]+/g) || []).map(Number);
    let strength = 1, back = null;
    for (let n = el; n; n = n.parentElement) {
        const s = getComputedStyle(n), b = rgb(s.backgroundColor);
        strength *= parseFloat(s.opacity);
        // A bubble's row is its child and is drawn outside it, so the bubble's own fill is not what is behind the row.
        if (!back && !n.matches(".msg.user") && b.length && (b[3] ?? 1) === 1) back = b;
    }
    const color = getComputedStyle(el).color;
    const light = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
    const seen = rgb(color).slice(0, 3).map((v, i) => v * strength + back[i] * (1 - strength));
    const [hi, lo] = [light(seen), light(back)].sort((a, b) => b - a);
    return { color, strength: Math.round(strength * 100) / 100, contrast: Math.round((hi + 0.05) / (lo + 0.05) * 100) / 100 };
});

test("on touch, a row is drawn as a reply's time is under a pointer", async () => {
    const d = await open(), p = await open({ viewport: PHONE, touch: true });
    /** A row's parts on one page; a phone draws no copy button on your own bubble. */
    const partsOf = (page, touch) => {
        const reply = page.locator(".msg.asst").nth(1), row = reply.locator(".mrow"), user = page.locator(".msg.user").nth(1);
        const remark = page.locator(".aturn-prose").first();
        return [
            [reply.locator(".asst-body"), { "a reply's time": row.locator(".time"), "its copy icon": row.locator(".icon-btn svg").first(), "its arrow": row.locator(".who-toggle .tri") }],
            [user.locator(".utext"), { "a bubble's time": user.locator(".mrow .time"), ...(touch ? {} : { "its copy icon": user.locator('button[aria-label="Copy this message"] svg') }) }],
            [remark.locator(".md"), { "a remark's time": remark.locator(".prose-meta .time"), "a remark's copy icon": remark.locator(".prose-meta .icon-btn svg").first() }],
        ];
    };
    for (const theme of ["light", "dark"]) {
        for (const { page } of [d, p]) {
            await page.emulateMedia({ colorScheme: theme });
            await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        }
        // `--fg-dim` as this theme resolves it, in the form a computed colour takes.
        const dim = await d.page.evaluate(() => {
            const probe = document.querySelector(".chat").appendChild(document.createElement("span"));
            probe.style.color = "var(--fg-dim)";
            const c = getComputedStyle(probe).color;
            probe.remove();
            return c;
        });
        for (const [name, { page }, touch] of [["pointer", d, false], ["touch", p, true]]) {
            const got = {};
            for (const [words, parts] of partsOf(page, touch)) {
                await words.scrollIntoViewIfNeeded();
                if (!touch) await words.hover({ position: { x: 4, y: 4 } });
                for (const [part, locator] of Object.entries(parts)) {
                    await expect(locator, part).toBeVisible();
                    if (!touch) await expect.poll(() => drawn(locator), part).toBeGreaterThan(0.4);
                    await page.waitForTimeout(touch ? 0 : 250);   // the .15s fade to its full strength
                    const g = got[got[part] ? `bubble: ${part}` : part] = await painted(locator);
                    expect.soft({ color: g.color, strength: g.strength }, `${theme} ${name}: ${part}`).toEqual({ color: dim, strength: 1 });
                    expect.soft(g.contrast, `${theme} ${name}: ${part}`).toBeGreaterThanOrEqual(4.5);
                }
            }
            console.log(`CONTRAST ${theme} ${name} ${JSON.stringify(got)}`);
            if (!touch) await page.mouse.move(0, 0);
        }
    }
    await d.close();
    await p.close();
});
