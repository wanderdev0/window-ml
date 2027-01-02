// chat-step-close.spec.mjs — a step folding shut in the calm chat is taken away only when it has visibly closed: when its close
// animation starts late, and when it begins while the body is still easing to a new height. Against the web build (dist-web/) and
// the fake host. Neither row depends on a slow machine: the first delays the close animation, the second holds the ease mid-way.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const RUN = "laptop:9a8b7c6d";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** A running agent session in a fresh page, and `step(over)` for what its one tool call does next. */
async function session() {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await page.evaluate((key) => {
        const [runtime, hash] = key.split(":");
        const now = Date.now();
        globalThis.__chatFake.addSession({ id: { runtime, hash }, kind: "agent", status: "running", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, title: "Live", task: "find fares", model: "qwen3:32b" },
            [{ id: `${hash}-0`, ts: now, save: true, session: { hash, turn: 0 }, kind: "agent", task: "find fares", model: "qwen3:32b", maxSteps: 30, config: undefined }]);
    }, RUN);
    await page.goto(server.url + `#/s/${encodeURIComponent(RUN)}`);
    await page.locator(".chat-transcript").waitFor();
    const step = (over) => page.evaluate(([key, over]) => {
        const hash = key.split(":")[1];
        globalThis.__chatFake.emit(key, { id: `${hash}-0`, ts: Date.now(), save: true, session: { hash, turn: 0 }, kind: "agent-step", step: 1, seq: 1, tool: "exec", approval: "readonly", arguments: { js: "document.title" }, ...over });
    }, [RUN, over]);
    return { page, errors, step };
}
const LONG = Array.from({ length: 12 }, (_, i) => `row ${i}`).join("\n");

/** Click the step's head and read the body's height on every frame until the body is gone. */
const closeAndWatch = (page) => page.evaluate(() => new Promise((resolve) => {
    const head = document.querySelector('[data-astep-seq="1"] .astep-head');
    const body = document.querySelector('[data-astep-seq="1"] .astep-body');
    const heights = [body.getBoundingClientRect().height];
    const tick = () => { if (!body.isConnected) return resolve(heights); heights.push(body.getBoundingClientRect().height); requestAnimationFrame(tick); };
    head.click();
    requestAnimationFrame(tick);
}));

// --- a close animation that starts late ---

test("a step whose close animation starts late is not taken away with height left", async () => {
    const s = await session();
    await s.step({ result: LONG, toolMs: 20 });
    await s.page.locator('[data-astep-seq="1"] .astep-head').click();
    const body = s.page.locator('[data-astep-seq="1"] .astep-body');
    await body.waitFor();
    // What a busy page does to it: the animation begins well after the click. Here by half a second, every time.
    await s.page.addStyleTag({ content: ".chat.calm .astep-body.closing { animation-delay: .5s !important; }" });
    await expect.poll(() => body.evaluate((el) => el.getAnimations().length)).toBe(0);
    const h = await closeAndWatch(s.page);
    expect(h[0], "the step was open").toBeGreaterThan(100);
    expect(h.at(-1), `the body was removed with this much height left: ${h.map(Math.round).join(" ")}`).toBeLessThan(20);
    expect(s.errors).toEqual([]);
    await s.page.close();
});

// --- a close that begins while the body eases to a new height ---

test("a step closed while its body is easing closes from the height on screen, without a jump up or a snap", async () => {
    const s = await session();
    await s.step({ pending: true });
    await s.page.locator('[data-astep-seq="1"] .astep-head').click();
    const body = s.page.locator('[data-astep-seq="1"] .astep-body');
    await body.waitFor();
    const short = await body.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)).then(() => el.getBoundingClientRect().height));
    // The ease the result starts is held half way, so the close is certain to begin while it is running.
    await s.page.evaluate(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (frames, opts) {
            const a = animate.call(this, frames, opts);
            if (opts?.id === "ease") { a.pause(); a.currentTime = opts.duration / 2; window.__held = { to: parseFloat(frames.at(-1).height) }; }
            return a;
        };
    });
    await s.step({ result: LONG, toolMs: 20 });
    await s.page.waitForFunction(() => window.__held);
    const full = await s.page.evaluate(() => window.__held.to);
    const h = await closeAndWatch(s.page);
    const seen = h.map(Math.round).join(" ");
    expect(h[0], `the ease was half way between ${short} and ${full}: ${seen}`).toBeGreaterThan(short + 20);
    expect(h[0], `the ease was half way between ${short} and ${full}: ${seen}`).toBeLessThan(full - 20);
    expect(Math.max(...h), `the close jumped up before closing: ${seen}`).toBeLessThanOrEqual(h[0] + 2);
    expect(h[1], `the close did not start at the height on screen: ${seen}`).toBeGreaterThan(h[0] * 0.75);
    expect(h.at(-1), `the body was removed with this much height left: ${seen}`).toBeLessThan(20);
    expect(s.errors).toEqual([]);
    await s.page.close();
});
