// chat-thinking.spec.mjs — Calm view's finished log leaves thinking blocks out (src/sidebar/transcript/thinking-quiet.tsx):
// what a real layout shows that jsdom cannot. The live thinking line folds away when its turn settles instead of
// jumping, not at all under reduced motion, and the settings row brings finished thinking back with no reload.
// `THINKING_PICS=<dir>` also writes pictures of each state.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const PICS = process.env.THINKING_PICS;
const DESKTOP = { width: 1100, height: 800 }, PHONE = { width: 390, height: 844 };

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** A page with this device's view preferences seeded, and a run of our own added to the fake world and opened. */
async function open(hash, { viewport = DESKTOP, prefs = {}, reducedMotion = "no-preference", events, status = "done", kind = "agent" }) {
    const page = await browser.newPage({ viewport, reducedMotion });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((p) => { for (const [k, v] of Object.entries(p)) localStorage.setItem("wml-chat:" + k, JSON.stringify(v)); }, prefs);
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.evaluate(({ hash, events, status, kind }) => {
        const ts = Date.now() - 3_600_000;
        const all = events.map((e, i) => ({ id: hash, ts: ts + i * 1000, save: false, session: { hash, turn: e.step || 0 }, ...e }));
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind, status, createdTs: ts, lastTs: ts + 60_000, pendingApprovals: 0, saved: false, task: "Which of the three fares is cheapest?" }, all);
    }, { hash, events, status, kind });
    await page.locator(`.chat-row[data-session="laptop:${hash}"]`).last().click();
    await page.locator(".chat-transcript .msg.user").waitFor();
    return { page, errors };
}

const task = { kind: "agent", task: "Which of the three fares is cheapest?", model: "qwen3:32b", maxSteps: 10 };
const call = (step, code) => ({ kind: "agent-step", step, seq: step, tool: "exec", approval: "readonly", toolMs: 12, arguments: { js: code }, result: "3" });
const think = (step, reasoning) => ({ kind: "agent-step", step, reasoning });
const ANSWER = "The basic fare is the cheapest, at 96 euros. It has no checked bag, so with one it costs more than the standard fare.";
const FINISHED = [
    task,
    think(1, "The page lists three fare cards. Count them first."), call(1, "document.querySelectorAll('.fare').length"),
    think(2, "Now read the prices off the cards."), call(2, "[...document.querySelectorAll('.price')].length"),
    think(3, "All three prices are in hand. The basic one is lowest, but its bag rule changes the comparison, so say both."),
    { kind: "agent-result", summary: ANSWER, steps: 3 },
];

const thoughts = (page) => page.locator(".chat-transcript .athought");
const shot = async (page, name) => {
    if (!PICS) return;
    for (const theme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: theme });
        await page.screenshot({ path: path.join(PICS, `${name}-${theme}.png`), animations: "disabled" });
    }
};

test("a finished run shows no thinking until the setting asks for it, and the detailed view always does", async () => {
    const { page, errors } = await open("aaaa1111", { events: FINISHED });
    await expect(page.locator(".chat-transcript .msg.asst")).toContainText("cheapest");
    await expect(thoughts(page)).toHaveCount(0);
    await expect(page.locator(".thought-leaving")).toHaveCount(0);
    await shot(page, "finished-setting-off");

    await page.locator(".chat-gear-btn").first().click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const sw = page.getByRole("switch", { name: "Show thinking in finished replies" });
    await expect(sw).not.toBeChecked();
    await shot(page, "settings-row");
    await sw.click();
    await expect(sw).toBeChecked();
    // By the keyboard: at this width the sheet's back button is partly under the session list, which takes a click.
    await page.getByRole("button", { name: "Close settings" }).press("Enter");
    await expect(thoughts(page).first()).toBeVisible();
    await shot(page, "finished-setting-on");

    // The same device, the next load.
    expect(await page.evaluate(() => localStorage.getItem("wml-chat:view.thinking"))).toBe("true");
    expect(errors).toEqual([]);
    await page.close();
});

test("a phone's width, setting off", async () => {
    const { page } = await open("aaaa2222", { viewport: PHONE, events: FINISHED });
    await expect(page.locator(".chat-transcript .msg.asst")).toContainText("cheapest");
    await expect(thoughts(page)).toHaveCount(0);
    await shot(page, "finished-off-390");
    await page.close();
});

test("a run stopped on a thought keeps it", async () => {
    const { page } = await open("aaaa3333", { events: [task, think(1, "Three cards. The cheapest hides its bag rule behind a link, so"), { kind: "agent-result", summary: "", steps: 1, cancelled: true }] });
    await expect(thoughts(page)).toHaveCount(1);
    await expect(thoughts(page)).toBeVisible();
    await shot(page, "stopped-mid-thought");
    await page.close();
});

/** Stream a thought and then the reply under it, and settle the turn: what the reply's top did, frame by frame. */
async function settle(page, hash) {
    const emit = (ev) => page.evaluate(({ hash, ev }) => globalThis.__chatFake.emit(`laptop:${hash}`, { id: hash, ts: Date.now(), save: false, session: { hash, turn: 1 }, ...ev }), { hash, ev });
    const reasoning = "All three prices are in hand, and the basic one is lowest.";
    await emit({ kind: "agent-stream", step: 1, localStep: 1, reasoning });
    await expect(page.locator(".athinking.live")).toBeVisible();
    await emit({ kind: "agent-stream", step: 1, localStep: 1, reasoning, content: ANSWER });
    await expect(page.locator(".chat-transcript .msg.asst.streaming")).toContainText("standard fare");
    await shot(page, "live-reply");
    return page.evaluate(async ({ hash, reasoning, answer }) => {
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const sample = () => ({
            top: [...document.querySelectorAll(".chat-transcript .msg.asst")].at(-1)?.getBoundingClientRect().top ?? null,
            leaving: document.querySelector(".thought-leaving")?.getBoundingClientRect().height ?? null,
        });
        const frames = [sample()];
        const emit = (ev) => globalThis.__chatFake.emit(`laptop:${hash}`, { id: hash, ts: Date.now(), save: false, session: { hash, turn: 1 }, ...ev });
        emit({ kind: "agent-step", step: 1, reasoning });
        emit({ kind: "agent-result", summary: answer, steps: 1 });
        const end = performance.now() + 1500;
        while (performance.now() < end) { await frame(); frames.push(sample()); }
        return frames;
    }, { hash, reasoning, answer: ANSWER });
}

test("the live thinking line folds away when its turn settles, and the reply under it does not jump", async () => {
    const { page, errors } = await open("aaaa4444", { events: [task], status: "running" });
    const frames = await settle(page, "aaaa4444");
    const heights = frames.map((f) => f.leaving).filter((h) => h != null);
    expect(heights.length).toBeGreaterThan(3);
    expect(heights[0]).toBeGreaterThan(heights.at(-1));
    const tops = frames.map((f) => f.top).filter((t) => t != null);
    const moved = tops[0] - tops.at(-1);
    const step = Math.max(...tops.slice(1).map((t, i) => Math.abs(t - tops[i])));
    console.log(`settle: the reply moved ${moved.toFixed(1)}px in all, at most ${step.toFixed(1)}px in one frame; the thought block was ${heights[0].toFixed(1)}px`);
    expect(step).toBeLessThan(Math.max(12, moved * 0.5));
    await expect(page.locator(".thought-leaving")).toHaveCount(0);
    await expect(thoughts(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("under reduced motion nothing folds: the line is gone as the turn settles", async () => {
    const { page } = await open("aaaa5555", { events: [task], status: "running", reducedMotion: "reduce" });
    const frames = await settle(page, "aaaa5555");
    expect(frames.map((f) => f.leaving).filter((h) => h != null && h > 0)).toEqual([]);
    await expect(thoughts(page)).toHaveCount(0);
    await page.close();
});

test("a chat reply's thinking folds away once: collapsing, expanding and a Calm view toggle do not play it again", async () => {
    const hash = "aaaa6666";
    const ask = {
        kind: "chat", id: `${hash}-1`, streaming: false,
        request: { model: "qwen3:32b", extend: null, messages: [{ role: "user", content: "Which of the three fares is cheapest?" }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
        config: { system: null, model: "qwen3:32b", think: null, schema: false, toolIds: null, maxTokens: null, save: false },
    };
    const { page, errors } = await open(hash, { events: [ask], status: "running", kind: "chat" });
    const emit = (ev) => page.evaluate(({ hash, ev }) => globalThis.__chatFake.emit(`laptop:${hash}`, { id: `${hash}-1`, ts: Date.now(), save: false, session: { hash, turn: 1 }, ...ev }), { hash, ev });
    const reasoning = "All three prices are in hand, and the basic one is lowest.";
    const thinking = page.locator(".chat-transcript details.thinking");
    const body = page.locator(".chat-transcript .msg.asst .asst-body");
    const chevron = page.locator(".chat-transcript .msg.asst .who-toggle");
    await emit({ kind: "chat-stream", reasoning });
    await expect(thinking).toBeVisible();
    await emit({ kind: "chat-stream", reasoning, content: ANSWER });
    await expect(page.locator(".chat-transcript .msg.asst.streaming")).toContainText("standard fare");

    // Every `.thought-leaving` put on the page from here on, however briefly.
    await page.evaluate(() => {
        globalThis.__folds = 0;
        new MutationObserver((records) => {
            for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1 && (n.matches(".thought-leaving") || n.querySelector(".thought-leaving"))) globalThis.__folds++;
        }).observe(document.body, { childList: true, subtree: true });
    });
    const folds = () => page.evaluate(() => globalThis.__folds);
    await emit({ kind: "chat-result", content: ANSWER, sources: null, structured: false, model: "qwen3:32b", extend: null, reasoning, usage: null });
    await expect.poll(folds, { message: "the settled reply folds its thinking away" }).toBeGreaterThan(0);
    await expect(page.locator(".thought-leaving")).toHaveCount(0);
    await expect(thinking).toHaveCount(0);
    await page.evaluate(() => { globalThis.__folds = 0; });

    // Pointed at from the gutter, not from the reply: the hidden arrow must take the pointer itself.
    await chevron.click();
    await expect(body).toHaveClass(/\bfolded\b/);
    await chevron.click();
    await expect(body).not.toHaveClass(/\b(folded|closing|opening)\b/);
    expect(await folds()).toBe(0);
    await expect(thinking).toHaveCount(0);

    const toggleCalm = async () => {
        await page.locator(".chat-gear-btn").first().click();
        await page.getByRole("menuitemcheckbox", { name: /^Calm view/ }).click();
        await page.keyboard.press("Escape");
    };
    await toggleCalm();
    await expect(thinking).toHaveCount(1);
    await toggleCalm();
    await expect(thinking).toHaveCount(0);
    expect(await folds()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
});
