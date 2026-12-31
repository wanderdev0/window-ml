// card-focus.spec.mjs — where the keyboard goes when an approval card appears: a card does not take the focus from a field
// the person is typing in, and one that takes it answers a key only after the person has acted in it. Only a real browser
// moves the focus between a page and the card's frame; the rules by themselves are in tests/person-field.test.mjs and
// tests/card-acted.test.mjs.
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

const HOLD = 400;   // DECK_INPUT_HOLD_MS
const YES = ".card-foot .appr-btn.yes:not(.remember)";
let ext, fake, site;

test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model" });
    site = await startPageServer({});
    ext = await launchExtension();
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", autoApproveReadonly: false });
});
test.afterAll(async () => { await ext?.close(); await fake?.stop(); await site?.stop(); });

const activeId = (page) => page.evaluate(() => document.activeElement?.id);
const approvals = () => ext.sw.evaluate(() => globalThis.__mlApprovals.list());

/** A page holding `html`, its tab, and a run of the person's that asks `gates` times and then ends. */
async function pageWith(html, gates = 1) {
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    await page.evaluate((h) => { document.body.insertAdjacentHTML("beforeend", h); }, html);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).at(-1)?.id, page.url());
    const before = fake.calls().length;
    fake.setScript([...Array.from({ length: gates }, (_, i) => ({ tool: "exec", args: { js: `document.title = 'RAN${i + 1}'; 'ok'` } })), { content: "Done." }]);
    return {
        page, tabId,
        run: () => ext.sw.evaluate((t) => { void globalThis.__mlStartUserRunForTest(t, { task: "set the title with exec", surface: "hud" }, { approvalRouting: "both" }); }, tabId),
        /** The command shortcut, from the worker on: the browser's own delivery of the key cannot be made here. */
        shortcut: () => ext.sw.evaluate((t) => chrome.tabs.sendMessage(t, { type: "ML_OPEN_COMPOSER" }), tabId),
        card: () => page.frames().find((f) => f.url().includes("sidebar.html")),
        /** Refuse what still waits, let the run end, close the page. */
        end: async () => {
            await expect.poll(async () => {
                for (const g of await approvals()) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, false), g.key);
                return fake.calls().length - before;
            }, { timeout: 20_000 }).toBe(gates + 1);
            await page.close();
        },
    };
}
/** The card is drawn and its answers are open. */
async function open(p) {
    await expect.poll(() => !!p.card(), { timeout: 15_000 }).toBe(true);
    await expect(p.card().locator(YES)).toBeVisible({ timeout: 15_000 });
    await expect(p.card().locator(`${YES}.hold`)).toHaveCount(0, { timeout: 5000 });
}
/** The card waits still, a moment after a key that must answer nothing. */
async function waits(p, title = "") {
    await p.page.waitForTimeout(300);
    expect((await approvals()).length, "the approval still waits").toBe(1);
    if (title) expect(await p.page.title()).toBe(title);
}

// --- the field the person is typing in ---

const FIELDS = {
    "a text input": ["<input id=f>", (page) => page.locator("#f").click(), (page) => page.evaluate(() => document.getElementById("f").value)],
    "an editable element": ["<div id=f contenteditable style='min-height:2em;border:1px solid'></div>", (page) => page.locator("#f").click(), (page) => page.evaluate(() => document.getElementById("f").textContent)],
    "a field in a frame": ["<iframe id=f srcdoc='<input id=i>'></iframe>", (page) => page.frameLocator("#f").locator("#i").click(), (page) => page.evaluate(() => document.getElementById("f").contentDocument.getElementById("i").value)],
};
for (const [what, [html, enter, read]] of Object.entries(FIELDS))
    test(`${what}: every letter typed while the card appears reaches it, and Enter and Escape there answer nothing`, async () => {
        const p = await pageWith(html);
        await enter(p.page);
        let typed = "", after = 0;
        const put = async () => { const c = "abcdefghijklmnopqrstuvwxyz"[typed.length % 26]; await p.page.keyboard.press(c); typed += c; };
        await put();
        await p.run();
        for (let i = 0; i < 400 && after < 20; i++) {
            await put();
            if (p.card() && await p.card().locator(YES).count()) after++;
            await p.page.waitForTimeout(40);
        }
        expect(after, "letters were typed while the card stood there").toBe(20);
        expect(await read(p.page), "every letter reached the field").toBe(typed);
        expect(await activeId(p.page)).toBe("f");
        await open(p);
        for (const k of ["Enter", "Escape"]) await p.page.keyboard.press(k);
        await waits(p);
        await p.end();
    });

test("the shortcut brings the person from their field to the card and answers nothing; Enter answers after the hold, and the focus goes back", async () => {
    const p = await pageWith("<input id=f>");
    await p.page.locator("#f").click();
    await p.page.keyboard.press("a");
    await p.run();
    await open(p);
    expect(await activeId(p.page), "the card left the focus where it was").toBe("f");
    await p.shortcut();
    await expect.poll(() => activeId(p.page), { timeout: 5000 }).toBe("ml-sb-card");
    await waits(p);
    expect(await p.card().locator(".card-cmp-input, .card-cmp").count(), "the command bar did not open").toBe(0);
    await p.page.keyboard.press("Enter");
    await expect.poll(() => p.page.title(), { timeout: 10_000 }).toBe("RAN1");
    await expect.poll(() => activeId(p.page), { timeout: 5000 }).toBe("f");
    await p.end();
});

test("the shortcut and then Enter inside the hold answer nothing", async () => {
    const p = await pageWith("<input id=f>");
    await p.page.locator("#f").click();
    await p.page.keyboard.press("a");
    await p.run();
    await expect.poll(async () => p.card() ? p.card().locator(`${YES}.hold`).count() : 0, { timeout: 15_000, intervals: [5] }).toBe(1);
    await p.shortcut();
    await expect.poll(() => activeId(p.page), { timeout: 5000, intervals: [5] }).toBe("ml-sb-card");
    const held = await p.card().locator(`${YES}.hold`).count();
    await p.page.keyboard.press("Enter");
    expect(held, "the key was pressed inside the hold").toBe(1);
    await waits(p);
    await p.end();
});

// --- a card that has the focus ---

/** A card that took the focus from a field the page focused, its answers open. */
async function taken(gates = 1) {
    const p = await pageWith("<input id=f>", gates);
    await p.page.evaluate(() => document.getElementById("f").focus());
    await p.run();
    await expect.poll(() => activeId(p.page), { timeout: 15_000 }).toBe("ml-sb-card");
    await open(p);
    return p;
}
const KEEP = process.platform === "darwin" ? "Meta+k" : "Control+k";
const actOn = (p) => p.card().locator(".card-head").first().click();

test("taken as it appears: Enter, twice, a letter and the keep key answer nothing; after a press in the card Enter answers", async () => {
    const p = await taken();
    for (const k of ["Enter", "Enter", "x", "Enter", KEEP]) await p.page.keyboard.press(k);
    await waits(p);
    await actOn(p);
    await waits(p);
    await p.page.keyboard.press("Enter");
    await expect.poll(() => p.page.title(), { timeout: 10_000 }).toBe("RAN1");
    await p.end();
});

test("taken as it appears: Tab in the card is acting in it, and Enter then presses what Tab reached", async () => {
    const p = await taken();
    const at = () => p.card().evaluate(() => document.activeElement?.className ?? "");
    for (let i = 0; i < 40 && !/\byes\b/.test(await at()); i++) await p.page.keyboard.press("Tab");
    expect(await at()).toMatch(/\byes\b/);
    await waits(p);
    await p.page.keyboard.press("Enter");
    await expect.poll(() => p.page.title(), { timeout: 10_000 }).toBe("RAN1");
    await p.end();
});

test("taken as it appears: Escape refuses once the hold is over", async () => {
    const p = await taken();
    await p.page.keyboard.press("Escape");
    await expect.poll(async () => (await approvals()).length, { timeout: 5000 }).toBe(0);
    expect(await p.page.title()).not.toBe("RAN1");
    await p.end();
});

test("acting in the card moves none of its buttons, so no new hold starts", async () => {
    const p = await taken();
    const at = () => p.card().evaluate(() => [...document.querySelectorAll(".card-foot .appr-btn")].map((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    const before = await at();
    expect(before).toHaveLength(3);
    expect(Math.max(...before.map(([, y]) => y)), "the answers stand in one row").toBeLessThan(Math.min(...before.map(([, y, , h]) => y + h)));
    await expect(p.card().locator(`${YES} .kb`), "no hint for a key that does nothing yet").toBeHidden();
    await actOn(p);
    await expect(p.card().locator(`${YES} .kb`)).toBeVisible();
    expect(await at()).toEqual(before);
    expect(await p.card().locator(`${YES}.hold`).count()).toBe(0);
    await p.end();
});

test("the card opens at its height: its parts sliding in do not count as height", async () => {
    const p = await taken();
    const { heights, places } = await p.card().evaluate(async () => {
        // The card's parts slide in again, and the card measures itself meanwhile.
        const own = () => document.querySelector(".card-app");
        const heights = [];
        addEventListener("resize", () => heights.push(innerHeight));
        for (const e of own().querySelectorAll(".card-body .action > *, .card-foot")) { e.style.animation = "none"; void e.offsetHeight; e.style.animation = ""; }
        own().querySelector(".card-body").appendChild(document.createElement("i")).remove();   // asks for a new measure
        const top = () => document.querySelector(".card-foot .appr-btn.yes").closest(".card-foot").offsetTop;
        const at = new Set([top()]);
        const end = performance.now() + 900;
        while (performance.now() < end) { await new Promise((r) => requestAnimationFrame(r)); at.add(top()); }
        return { heights, places: [...at] };
    });
    expect(heights, "the frame's height did not change").toEqual([]);
    expect(places, "the answers' row stands at one place").toHaveLength(1);
    await p.end();
});

test("the card names the shortcut in one line of its header, however long the key's name is", async () => {
    const p = await taken();
    const line = p.card().locator(".card-head .appr-keys");
    await expect(line).toBeVisible();
    // The widened letters stand in for a system whose font is wider than this one's.
    for (const [name, wider] of [["", 0], ["Alt+Space", 0], ["Ctrl+Shift+Space", 0], ["Ctrl+Shift+Space", 1.5]]) {
        const at = await line.evaluate((el, [name, wider]) => {
            const head = el.closest(".card-head"), title = head.querySelector(".card-head-txt"), h = el.getBoundingClientRect().height;
            head.style.letterSpacing = `${wider}px`;
            const kbd = el.querySelector("kbd");
            if (name) kbd.textContent = name;
            // Unrounded: a title a sliver too narrow is already drawn with dots.
            const shown = title.getBoundingClientRect().width;
            title.style.flexShrink = 0;
            const whole = title.getBoundingClientRect().width;
            title.style.flexShrink = "";
            const r = el.getBoundingClientRect(), k = kbd.getBoundingClientRect(), x = head.querySelector(".card-x").getBoundingClientRect();
            return { tall: r.height === h, clear: r.right <= x.left && x.right <= head.getBoundingClientRect().right, title: shown >= whole,
                key: k.left >= r.left && k.right <= r.right && k.top >= r.top && k.bottom <= r.bottom };
        }, [name, wider]);
        expect(at, `${name || "as bound here"}, ${wider}px wider letters`).toEqual({ tall: true, clear: true, title: true, key: true });
    }
    expect(await line.evaluate((el) => el.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(el).fontSize)), "one line").toBe(true);
    await actOn(p);
    await expect(line).toHaveCount(0);
    await p.end();
});

test("the focus lost and given back: the person acts again before Enter answers, also with the focus on Approve", async () => {
    const p = await taken();
    await actOn(p);
    await p.page.locator("#f").click();
    expect(await activeId(p.page)).toBe("f");
    await p.card().evaluate(() => window.focus());
    await expect.poll(() => activeId(p.page), { timeout: 5000 }).toBe("ml-sb-card");
    await p.card().evaluate((s) => document.querySelector(s).focus(), YES);   // the browser forgets it with the frame's focus
    expect(await p.card().evaluate(() => document.activeElement?.className), "Approve has the card's focus").toMatch(/\byes\b/);
    await p.page.keyboard.press("Enter");
    await p.page.keyboard.press("Space");
    await waits(p);
    await actOn(p);
    await p.page.keyboard.press("Enter");
    await expect.poll(() => p.page.title(), { timeout: 10_000 }).toBe("RAN1");
    await p.end();
});

test("the next approval on the card starts over", async () => {
    const p = await taken(2);
    await p.card().locator(YES).click();
    await expect.poll(() => p.page.title(), { timeout: 10_000 }).toBe("RAN1");
    await expect.poll(async () => (await approvals()).length, { timeout: 10_000 }).toBe(1);
    await open(p);
    await p.card().evaluate(() => window.focus());
    await p.page.keyboard.press("Enter");
    await waits(p, "RAN1");
    await p.end();
});

test("a card moved by the window's size takes no key for it", async () => {
    const p = await taken();
    await p.page.setViewportSize({ width: 900, height: 600 });
    await p.page.waitForTimeout(HOLD + 300);
    await p.page.keyboard.press("Enter");
    await waits(p);
    await p.end();
});

// --- how a held answer looks ---

test("a held answer looks held: a split Deny's outline, words and arrow are as dim as Approve", async () => {
    const p = await pageWith("<input id=f>");
    await p.run();
    // How dim each part is drawn, its parents' dimming included; null while the answers are not held.
    const look = async () => !p.card() ? null : p.card().evaluate((yes) => {
        const drawn = (el) => { let o = 1; for (let n = el; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return Math.round(o * 100) / 100; };
        const ok = document.querySelector(yes), wrap = document.querySelector(".card-foot .appr-deny-wrap");
        if (!ok?.classList.contains("hold") || !wrap) return null;
        return { approve: Number(getComputedStyle(ok).opacity), foot: drawn(ok.parentElement), outline: drawn(wrap), halves: [...wrap.children].map(drawn) };
    }, YES).catch(() => null);
    let seen = null;
    await expect.poll(async () => (seen = await look()) !== null, { timeout: 15_000, intervals: [5] }).toBe(true);
    expect(seen.approve).toBe(0.6);
    const dim = Math.round(seen.foot * 60) / 100;
    expect(seen).toMatchObject({ outline: dim, halves: [dim, dim] });
    await open(p);
    expect(await p.card().locator(".card-foot .appr-deny-wrap").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    await p.end();
});
