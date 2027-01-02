// THE CHAT PAGE AS A PLAIN WEB PAGE: dist-web/ served over http, in a browser with NO extension loaded, against the
// fake host's demo world (src/chat/demo-world.ts). Run at a phone's width and a desktop's, because the layout is the
// thing that differs and the transcript is the thing that must not (docs/spec/CHAT_PAGE.md §Testing both places).
//
// The page is driven through its own UI, and the fake host is read back through `window.__chatFake`: what command
// did the approve button send, and did the transcript change because the runtime said so.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import { serveStatic } from "./static-server.mjs";
import { pressOpen } from "./open-answer.mjs";
import { pointerOnlyInfo, newPointerOnly } from "./touch-probe.mjs";

const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const WAITING = "laptop:3f9a0c21", CHAT = "laptop:7b21d4e8", WATCHED = "lab-box:1d2e3f40", CAPPED = "laptop:c0ffee12", POINTERS = "laptop:5e6f7a80";
// A capped run whose tab is still OPEN, against CAPPED, whose page has gone: the two offer different things.
const CAPPED_HERE = "laptop:beef1234";

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** Open the session's ⋮ menu and return its Files row (the files panel's door; it was a header button). */
async function openFilesMenu(page) {
    await page.getByRole("button", { name: "Session options" }).click();
    return page.getByRole("menuitem", { name: /^Files/ });
}
/** Open the files panel the way a person does: ⋮, then Files. */
async function openFilesPanel(page) { await (await openFilesMenu(page)).click(); }
/** A fresh page at a viewport, failing the test on any page error. `prefs` seeds this device's stored view
 *  preferences before the first paint (the web adapter keeps them in localStorage under `wml-chat:`), which is
 *  how a test says which READING RULES it is about rather than inheriting whatever the defaults happen to be. */
async function open(viewport, hash = "", prefs = null, touch = false) {
    // `touch`: the PRIMARY input is a finger (coarse, no hover), which is what makes a narrow window a phone and not a compact one (src/chat/narrow.ts).
    const page = touch ? await (await browser.newContext({ viewport, hasTouch: true, isMobile: true })).newPage() : await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (prefs) await page.addInitScript((p) => {
        for (const [k, v] of Object.entries(p)) { try { localStorage.setItem("wml-chat:" + k, JSON.stringify(v)); } catch { /* no storage */ } }
    }, prefs);
    await page.goto(server.url + hash);
    await page.locator(".chat").waitFor();
    return { page, errors };
}
/** The demo runtime as one from before step 4 (TABLESS_RUN.md) reports itself: every capability but `detachedResume`, so
 *  a run whose tab closed gets the closed-tab bar and the "Resume this run" dialog, as such a runtime and the phone do. */
async function beforeDetachedResume(page) {
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { capabilities: { chat: true, agent: true, tabs: true, detached: true, screenshots: true, highlight: true, sideCalls: true, persistence: true, switchModel: true, attachFiles: true, attachPdf: true } }));
}
/** The reading view with the ORDINARY fold rule — the conservative one, which groups only a run of the same tool.
 *  Named because five tests are about that rule and none of them should break the day its default moves again:
 *  "group all tool calls" is ON by default now, and these are the tests of what it replaced. */
const ORDINARY_FOLD = { "view.groupAll": false };
/** Open the gear menu, where Calm view is a top-level row (the folding toggle is in Settings → This page). */
async function reading(page) {
    await page.locator(".chat-gear-btn").first().click();
}
const calmRow = (page) => page.getByRole("menuitemcheckbox", { name: /^Calm view/ });
// The row in the session's OWN runtime group. A session waiting on you is also listed in "Needs you" at the top, so
// this matches twice; `.last()` is the one where it lives, which is the one every assertion here means.
const row = (page, key) => page.locator(`.chat-row[data-session="${key}"]`).last();
// Without `files.list`: opening a session asks its runtime for the file count, and the assertions here are about what the
// person did. The files panel's own tests read every command.
const commands = (page) => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type !== "files.list"));
/** Choose Agent or Chat on the start page: the switch at the top of it, at every width. */
async function pickKind(page, name) {
    await page.getByRole("radiogroup", { name: "Kind" }).getByRole("radio", { name }).click();
}

test("it runs with no extension: no chrome global, and the bundle loaded nothing that needs one", async () => {
    const { page, errors } = await open(DESKTOP);
    expect(await page.evaluate(() => typeof globalThis.chrome?.runtime)).toBe("undefined");
    await expect(row(page, WAITING)).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("phone: nothing says its piece only on hover @mobile", async () => {
    // The sibling of the tap-target checks above: those ask whether a finger can REACH a control, this asks whether
    // anything the page only says on hover is still sayable with no pointer at all. A web-only affordance is a
    // defect here rather than a difference, because this page IS the phone app's transcript (mobile/AGENTS.md).
    const { page, errors } = await open(PHONE);
    // The list's rows draw no tips since the robot and the page host left them (2026-12-16), so the list may scan zero:
    // the scan inside the session below is the one that shows the scanner finds tips at all.
    const onList = await pointerOnlyInfo(page);
    expect(newPointerOnly(onList.unreachable), "a new hover-only explanation on the phone's list").toEqual([]);

    // And inside a session, where the approval card, the steps and the page chip are drawn.
    await row(page, WAITING).click();
    await expect(page.locator(".astep-approve")).toBeVisible();
    const inSession = await pointerOnlyInfo(page);
    expect(inSession.scanned, "the session draws tips at all").toBeGreaterThan(0);
    expect(newPointerOnly(inSession.unreachable), "a new hover-only explanation inside a session").toEqual([]);

    expect(errors).toEqual([]);
    await page.close();
});

test("phone: the list first, a session on its own, approve through the runtime, and back @mobile", async () => {
    const { page, errors } = await open(PHONE, "", null, true);
    // One pane: the list, grouped by runtime, with the open approval badged.
    await expect(page.locator(".chat-main")).toHaveCount(0);
    await expect(page.locator(".chat-rt", { hasText: "Lab box" }).locator(".chat-chip")).toHaveText("view only");
    await expect(row(page, WAITING).locator(".chat-appr-badge")).toHaveText("1 pending");

    await row(page, WAITING).click();
    await expect(page.locator(".chat-list")).toHaveCount(0);
    await expect(page).toHaveURL(/#\/s\/laptop%3A3f9a0c21$/);
    // `.yes` is TWO buttons on a gate that can be remembered — Approve and Keep — and a thumb needs both.
    const approve = page.locator(".astep-approve .appr-btn.yes:not(.remember)");
    await expect(approve).toBeVisible();
    expect((await page.locator(".astep-approve .appr-btn.remember").boundingBox()).height).toBeGreaterThanOrEqual(40);
    // Touch-sized, at a phone's width.
    const box = await approve.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(40);

    await pressOpen(approve);
    await expect.poll(() => commands(page)).toContainEqual({ type: "approval.answer", session: { runtime: "laptop", hash: "3f9a0c21" }, seq: 2, decision: "approve" });
    // The gate closes because the runtime sent the resolved step, not because the button assumed it would.
    await expect(page.locator(".astep-approve")).toHaveCount(0);
    await expect(page.locator(".chat-waiting")).toHaveCount(0);

    // The back button returns to the list, and the list has caught up with the index.
    await page.getByRole("button", { name: "Back to sessions" }).click();
    await expect(page.locator(".chat-main")).toHaveCount(0);
    await expect(row(page, WAITING).locator(".chat-appr-badge")).toHaveCount(0);
    // No horizontal scroll anywhere at this width.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

test("phone: a runtime this device may only watch gets no composer, and says why @mobile", async () => {
    const { page } = await open(PHONE, `#s=${encodeURIComponent(WATCHED)}`);
    await expect(page.locator(".chat-readonly")).toContainText("watch sessions on Lab box");
    await expect(page.locator(".composer")).toHaveCount(0);
    await page.close();
});

test("desktop: both panes, a message becomes a turn from the runtime, and a refused command says so", async () => {
    const { page, errors } = await open(DESKTOP);
    await expect(page.locator(".chat-list")).toBeVisible();
    await expect(page.locator(".chat-start-box")).toBeVisible();
    await row(page, CHAT).click();
    await expect(page.locator(".chat-list")).toBeVisible();
    await expect(row(page, CHAT)).toHaveClass(/active/);
    await expect(page.locator(".chat-transcript .katex").first()).toBeVisible();

    await page.locator(".composer .cinput").fill("and at 128k?");
    await page.locator(".composer .cinput").press("Enter");
    await expect(page.locator(".chat-transcript")).toContainText("You said: and at 128k?");

    // The runtime refuses: the page says why, in words, rather than doing nothing.
    await page.evaluate(() => { globalThis.__chatFake.handlers["session.send"] = () => ({ ok: false, error: { code: "forbidden", message: "that grant was revoked" } }); });
    await page.locator(".composer .cinput").fill("again");
    await page.locator(".composer .cinput").press("Enter");
    await expect(page.locator(".chat-notice.error")).toContainText("Not allowed from this device: that grant was revoked");
    expect(errors).toEqual([]);
    await page.close();
});

test("phone: what was typed survives leaving the session, a reload, and a send that fails @mobile", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`);
    const box = page.locator(".composer .cinput");
    await box.fill("half a thought");
    // Back to the list and in again, then a reload: the draft is still there.
    await page.locator(".chat-sheet-back").click();
    await row(page, CHAT).click();
    await expect(box).toHaveValue("half a thought");
    // The address follows after the paint; reloading before it would land on the list.
    await expect(page).toHaveURL(/#\/s\//);
    await page.reload();
    await expect(box).toHaveValue("half a thought");

    // The network fails the send: the box empties at once, then the message comes back, with the notice.
    await page.evaluate(() => { globalThis.__chatFake.handlers["session.send"] = () => ({ ok: false, error: { code: "unavailable", message: "network down" } }); });
    await box.fill("a long message I do not want to type twice");
    await box.press("Enter");
    await expect(page.locator(".chat-notice.error")).toContainText("network down");
    await expect(box).toHaveValue("a long message I do not want to type twice");
    // And it is saved, not just shown: a reload keeps it.
    await page.reload();
    await expect(box).toHaveValue("a long message I do not want to type twice");

    // Once it goes through, it is gone from the box and from storage.
    await box.press("Enter");
    await expect(page.locator(".chat-transcript")).toContainText("You said: a long message I do not want to type twice");
    await expect(box).toHaveValue("");
    await page.reload();
    await expect(box).toHaveValue("");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a runtime that lost a session's history keeps what is shown and says so; a deleted one closes", async () => {
    const { page } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    await expect(page.locator(".chat-transcript")).toContainText("Quantising the cache");
    await page.evaluate((k) => globalThis.__chatFake.restart(k, false), CHAT);
    await expect(page.locator(".chat-truncated")).toBeVisible();
    await expect(page.locator(".chat-transcript")).toContainText("Quantising the cache");

    await page.evaluate((k) => globalThis.__chatFake.deleteSession(k), CHAT);
    await expect(page.locator(".chat-start-box")).toBeVisible();
    await expect(row(page, CHAT)).toHaveCount(0);
    await expect(page.locator(".chat-notice")).toContainText("deleted");
    await page.close();
});

test("calm view is what the page opens in, and the toggle hands the panel's detail back", async () => {
    const { page } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await expect(page.locator(".chat")).toHaveClass(/calm/);
    // Calm rides the shared reading attribute, so the step counters the panel draws are quiet here…
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-focus"))).toBe(true);
    await expect(page.locator(".step-pill").first()).toBeHidden();
    // …but nothing has left the document: the toggle brings all of it back, and the approval never quiets.
    await expect(page.locator(".astep-approve")).toBeVisible();
    // The page's tools live in the gear's menu at the bottom-left, rather than in a band across the top.
    await reading(page);
    await calmRow(page).click();
    await expect(page.locator(".chat")).not.toHaveClass(/calm/);
    await expect(page.locator(".step-pill").first()).toBeVisible();
    // The choice is this device's, so it survives a reload.
    await page.reload();
    await expect(page.locator(".chat")).not.toHaveClass(/calm/);
    await page.close();
});

test("notifications: the row says what it will put on a lock screen before it asks, and what a web page cannot do", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const openSettings = async () => {
        await page.locator(".chat-gear-btn").first().click();
        await page.getByRole("menuitem", { name: "Settings" }).click();
    };
    await openSettings();
    // Not asked yet: the promise, both halves of it, and the one press that asks. A prompt nobody opened is answered
    // "no" and then cannot be asked again, so nothing here asks on its own (docs/spec/NOTIFICATIONS.md).
    const row = page.locator(".chat-set-row", { hasText: "Notifications" });
    await expect(row).toContainText("access to the account runs out");
    await expect(row).toContainText("Never what a session is doing");
    await expect(row.getByRole("button", { name: "Allow" })).toBeVisible();
    // Allowed: the row says so, and names the limit that is the web's and not the phone app's. A page cannot be woken
    // at a date, so with the app closed nothing fires and a missed reminder waits.
    await page.context().grantPermissions(["notifications"]);
    await page.reload();
    await page.locator(".chat").waitFor();
    await openSettings();
    const after = page.locator(".chat-set-row", { hasText: "Notifications" });
    await expect(after).toContainText("cannot wake itself");
    await expect(after.getByRole("button", { name: "Allow" })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the page's code size is a setting of its own, and the prose keeps its size", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const size = () => page.evaluate(() => getComputedStyle(document.querySelector(".chat")).getPropertyValue("--code-fs").trim());
    expect(await size()).toBe("12.5px");
    // Settings is on every build: this page's display settings need no runtime behind them.
    await page.locator(".chat-gear-btn").click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await page.getByRole("radio", { name: "Large", exact: true }).first().click();
    expect(await size()).toBe("14px");
    // The docked panels' base size is its own setting, beside it.
    const panelFs = () => page.evaluate(() => getComputedStyle(document.querySelector(".chat")).getPropertyValue("--panel-fs").trim());
    expect(await panelFs()).toBe("12px");
    await page.getByRole("radiogroup", { name: "Panel text size" }).getByRole("radio", { name: "Small" }).click();
    expect(await panelFs()).toBe("11px");
    await expect(page.locator(".chat-set-sample")).toHaveCSS("font-size", "14px");
    // A device preference, so it survives a reload; Escape takes the sheet away.
    await page.reload();
    expect(await size()).toBe("14px");
    // Runtimes: each runtime's own facts, read-only, over the contract: what it offers and the models it lists.
    await page.locator(".chat-gear-btn").click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await page.getByRole("tab", { name: "Runtimes" }).click();
    await page.getByRole("radiogroup", { name: "Runtime" }).getByRole("radio", { name: "Work laptop" }).click();
    await expect(page.locator(".rt-caps")).toContainText("Agent runs");
    // The default first, then A→Z, each tagged with where it runs; an ⓘ says the model access filter is on (and how
    // much it hid), never what the filter is.
    await expect(page.locator(".rt-models li")).toHaveText([/qwen3:32b\s*default\s*local/, /gemma3:27b\s*local/, /litellm\.google\/gemini-flash-latest\s*cloud/, /nomic-embed-text\s*local/]);
    await expect(page.locator(".chat-set-row", { hasText: "Archive folder" })).toContainText("Needs reconnecting in that browser's Settings, 2 months waiting");
    await page.locator(".rt-filtered").hover();
    await expect(page.locator(".cursor-tip")).toContainText("2 of this backend's models are hidden");
    await expect(page.getByRole("region", { name: "Storage" }).or(page.locator("section[aria-label=Storage]"))).toContainText(/keeps no saved sessions|Saved sessions/);
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the session list hides to a rail and comes back, and is out of the tab order while hidden", async () => {
    const { page } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const list = page.locator(".chat-list");
    await expect(list).toBeVisible();
    await expect(page.locator(".chat-rail")).toHaveCount(0);
    await page.locator(".chat-list .head .chat-list-btn").click();
    await expect(list).toBeHidden();
    // What stays at the edge is a rail: the list, a new session, search, and the gear.
    const rail = page.locator(".chat-rail");
    await expect(rail.getByRole("button", { name: "Search sessions" })).toBeVisible();
    await expect(rail.getByRole("button", { name: "Page menu" })).toBeVisible();
    await rail.getByRole("button", { name: "Show the session list" }).click();
    await expect(list).toBeVisible();
    await expect(page.locator(".chat-rail")).toHaveCount(0);
    await page.close();
});

test("a reload keeps the open session", async () => {
    const { page } = await open(PHONE);
    await row(page, CHAT).click();
    await expect(page.locator(".chat-transcript")).toContainText("Quantising the cache");
    await page.reload();
    await expect(page.locator(".chat-transcript")).toContainText("Quantising the cache");
    // Wide display math scrolls in its own box; the page itself never scrolls sideways at a phone's width.
    await expect(page.locator(".katex-display").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator(".katex-display").first().evaluate((el) => getComputedStyle(el).overflowX)).toBe("auto");
    await page.close();
});

// --- a formula wider than the text ---

/** Send a sentence that holds a wide formula and a narrow one, and give back the paragraph of the reply that repeats it. */
async function saidFormula(page) {
    await row(page, CHAT).click();
    const box = page.locator(".chat-main textarea").last();
    await box.fill(String.raw`Sum over the groups: $\text{bytes per token} = 2 \cdot b \left(n_1 h_1 d_1 + n_2 h_2 d_2 + n_3 h_3 d_3 + n_4 h_4 d_4 + n_5 h_5 d_5 + n_6 h_6 d_6\right)$ with $b$ bytes per element.`);
    await box.press("Enter");
    const said = page.locator(".chat-transcript p", { hasText: "You said:" }).last();
    await expect(said).toContainText("bytes per element.");
    await expect(said.locator(".tex-piece").last()).toBeVisible();
    return said;
}

test("phone: a formula in a sentence that is wider than it scrolls to its end by touch and by wheel, and one that fits has nothing to scroll", async () => {
    const { page } = await open(PHONE, "", null, true);
    const pieces = (await saidFormula(page)).locator(".tex-piece"), wide = pieces.filter({ hasText: "n6" });
    // The transcript glides to its newest line first, and a finger put down during that glide holds the transcript.
    await page.locator(".chat-transcript").evaluate((el) => new Promise((done) => {
        let last = -1, still = 0;
        const look = () => { still = el.scrollTop === last ? still + 1 : 0; last = el.scrollTop; if (still >= 20) done(); else requestAnimationFrame(look); };
        look();
    }));
    await wide.scrollIntoViewIfNeeded();
    const at = () => wide.evaluate((el) => ({ left: el.scrollLeft, end: el.scrollWidth - el.clientWidth }));
    const { end } = await at();
    expect(end).toBeGreaterThan(20);
    const box = await wide.boundingBox(), cdp = await page.context().newCDPSession(page);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
    const y = box.y + box.height / 2, from = box.x + box.width - 10;
    // The press lands on the formula, not on something drawn over it.
    expect(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest(".tex-piece"), [from, y])).toBe(true);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
    for (let x = from - 20; x > box.x + 10; x -= 20) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => (await at()).left, { message: "touch" }).toBeGreaterThanOrEqual(end - 1);
    await wide.evaluate((el) => { el.scrollLeft = 0; });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: from, y, deltaX: end + 40, deltaY: 0 });
    await expect.poll(async () => (await at()).left, { message: "wheel" }).toBeGreaterThanOrEqual(end - 1);
    expect(await pieces.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight).length)).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.close();
});

test("a sentence with a formula that fits is copied as one line", async () => {
    const { page } = await open(PHONE);
    const said = await saidFormula(page);
    const copied = await said.evaluate((el) => { getSelection().selectAllChildren(el); return getSelection().toString(); });
    expect(copied).toContain(" with b bytes per element.");
    await page.close();
});

// --- the start page ---

test("phone: starting a chat from the list, and the start page asks only what it must @mobile", async () => {
    const { page, errors } = await open(PHONE);
    // The compose button opens the start page, on Agent: a run on a page is what this page is for.
    await page.locator(".chat-start").click();
    const box = page.locator(".chat-start-box textarea");
    await expect(box).toBeFocused();
    // The kind is a two-way switch above the box, at a phone's width as on a wide page.
    await expect(page.getByRole("radio", { name: "Agent" })).toBeChecked();
    const kinds = page.getByRole("radiogroup", { name: "Kind" });
    await expect(kinds.getByRole("radio")).toHaveCount(2);
    await expect(kinds.getByRole("radio", { name: "Chat" })).toHaveText(/^\s*Chat\s*$/);   // the label alone, no hint line under it
    await pickKind(page, "Chat");
    await expect(page.getByRole("radio", { name: "Chat" })).toBeChecked();
    // A chat on one runtime has nothing to say about where it runs: no tray.
    await expect(page.locator(".chat-start-tray")).toHaveCount(0);

    // One runtime can hold a chat here — the lab box and the desk PC have `agent` and no `chat`, the old Mac is
    // offline — so there is nothing to choose between and the page does not ask; a chat has no "where" either.
    // Named by the DEVICE pill rather than by the `<select>` this used to be: asserting the absence of a control that
    // no longer exists anywhere would pass whatever the page did.
    await expect(page.getByRole("button", { name: /^Device/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toHaveCount(0);

    await box.fill("what is a shared worker?");
    await box.press("Enter");

    // The page opens the session the runtime answered with, and the transcript is the runtime's, not the form's.
    await expect(page).toHaveURL(/#\/s\/laptop%3A/);
    await expect(page.locator(".chat-main")).toContainText("You said: what is a shared worker?");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: with nothing open the page is a start box; an agent run picks a tab, or a new one", async () => {
    const { page, errors } = await open(DESKTOP);
    await beforeDetachedResume(page);
    // No "Pick a session.": the empty page is somewhere to start the next one.
    await expect(page.locator(".chat-pick")).toHaveCount(0);
    const box = page.locator(".chat-start-box textarea");
    await expect(box).toBeVisible();

    // The tab picker is filled from the runtime's own `tabs.list`, so the titles are the runtime's, and it starts on
    // the tab showing in the first window.
    const pill = page.getByRole("button", { name: /^Where it runs/ });
    await expect(pill).toContainText("The front page");
    await pill.click();
    const list = page.getByRole("listbox", { name: "Where it runs" });
    // "New tab" first, then a rule, then the tabs window by window, in the browser's order.
    const options = list.getByRole("option");
    await expect(options.first()).toHaveText("New tab");
    await expect(list.locator(".tp-rule")).toHaveCount(1);
    await expect(options).toHaveText([/New tab/, /No tab/, /The front page.*news\.example/, /Tables — API reference/, /Pointers — the pipe dialect/, /Your cart/, /Inbox \(3\)/, /Flights AMS → LIS/]);
    await expect(list.locator(".tp-window")).toHaveCount(3);
    // A group the runtime can name has a coloured heading; one it cannot (no tabGroups grant) is a plain rule. Both
    // indent their tabs. A runtime-made icon is drawn; a tab without one gets its site's letter.
    await expect(list.locator(".tp-group")).toHaveText([/Research\s*2/]);
    await expect(list.locator(".tp-group-rule")).toHaveCount(1);
    await expect(list.locator(".tp-row.indent")).toHaveCount(3);
    await expect(list.getByRole("option", { name: /The front page/ }).locator("img.tp-fav")).toHaveCount(1);
    await expect(list.getByRole("option", { name: /Inbox/ }).locator(".tp-letter")).toHaveText("M");
    // The host is what fits; hovering it shows the whole address, over the list.
    await list.getByRole("option", { name: /Flights AMS/ }).locator(".tp-host").hover();
    const tip = page.locator(".cursor-tip");
    await expect(tip).toHaveText("https://flights.example/search?from=AMS&to=LIS");
    expect(await tip.evaluate((el) => Number(getComputedStyle(el).zIndex))).toBeGreaterThan(await list.evaluate((el) => Number(getComputedStyle(el).zIndex)));
    // The keyboard walks it: Escape closes without leaving the start page.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(page.locator(".chat-start-box")).toBeVisible();
    // Choosing a new tab adds a URL box, because a tab that does not exist has no title to choose.
    await pill.click();
    await list.getByRole("option", { name: "New tab" }).click();
    await expect(pill).toContainText("New tab");
    await expect(page.locator(".chat-pick-url")).toBeVisible();

    // The model is the chosen runtime's list: its default first and by name, an embedding model left out (it
    // cannot run an agent), and picking another one sends it; the default sends no model at all.
    // It is the tab picker's popover: a filter, the rows A→Z, and where each model runs as a quiet mark (`WhereMark`).
    const modelPill = page.getByRole("button", { name: /^Model:/ });
    await expect(modelPill).toHaveText("qwen3:32b");
    await expect(modelPill).toHaveAccessibleName("Model: Default · qwen3:32b");
    await modelPill.click();
    const models = page.getByRole("listbox", { name: "Model" });
    await expect(models.getByRole("option")).toHaveText(["qwen3:32bdefault", "gemma3:27b", "litellm.google/gemini-flash-latest"]);
    await expect(models.getByRole("option", { name: /gemini-flash-latest/ }).getByLabel("cloud model")).toHaveCount(1);
    await expect(models.getByRole("option", { name: /gemma3:27b/ }).getByLabel("cloud model")).toHaveCount(0);
    await models.getByRole("searchbox", { name: "Filter models" }).fill("gem");
    await expect(models.getByRole("option")).toHaveText(["gemma3:27b", "litellm.google/gemini-flash-latest"]);
    await page.keyboard.press("Enter");
    await expect(models).toHaveCount(0);
    await expect(modelPill).toContainText("gemma3:27b");

    await box.fill("summarise the front page");
    await box.press("Enter");
    await expect(page).toHaveURL(/#\/s\/laptop%3A/);
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", task: "summarise the front page", target: { kind: "blank" }, model: "gemma3:27b" });

    // The compose button brings it back from an open session.
    await page.locator(".chat-list .chat-start").click();
    await expect(page.locator(".chat-start-box textarea")).toBeFocused();
    expect(errors).toEqual([]);
    await page.close();
});

// The device is what decides which models there are, so it is picked FIRST and the model list follows it. It was a
// bare `<select>` in a row of pills until the phone's own start screen had had a proper device pill for months, which
// is the drift AGENTS.md's one-design-language rule exists to catch.
// --- the start page: which device a new session starts on ---

test("the start page opens on THIS browser's own runtime when it is one, though another is listed first", async () => {
    // The demo lists the laptop first; this page is in the desk PC, which is itself a runtime.
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => { globalThis.__chatFakeLocal = "desk-pc"; });
    await page.goto(server.url);
    await expect(page.locator(".chat-start-box")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Device:/ })).toHaveAccessibleName("Device: Desk PC");
    // The laptop is still there to pick.
    await page.getByRole("button", { name: /^Device:/ }).click();
    await expect(page.getByRole("option", { name: /Work laptop/ }).or(page.getByRole("menuitemradio", { name: /Work laptop/ })).first()).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page picks a device before a model, and starts the run on the one picked", async () => {
    const { page, errors } = await open(DESKTOP);
    // Nothing open IS the start page on a desktop; no compose button to press first.
    await expect(page.locator(".chat-start-box")).toBeVisible();

    // Two machines can run an agent here (the laptop and the desk PC), so there is something to ask.
    const devicePill = page.getByRole("button", { name: /^Device:/ });
    await expect(devicePill).toHaveAccessibleName("Device: Work laptop");
    // The device is in the tray under the box, the model inside the box beside send.
    await expect(page.locator(".chat-start-tray").getByRole("button", { name: /^Device:/ })).toHaveCount(1);
    await expect(page.locator(".chat-start-box").getByRole("button", { name: /^Model:/ })).toHaveCount(1);

    await devicePill.click();
    const devices = page.getByRole("listbox", { name: "Device" });
    await expect(devices.getByRole("option")).toHaveText(["Work laptopA browser: a run works on its tabs.", "Desk PCA desktop machine."]);
    await devices.getByRole("option", { name: /^Desk PC/ }).click();
    await expect(devicePill).toHaveAccessibleName("Device: Desk PC");

    // The model list is the CHOSEN device's, not the one the page opened on.
    await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();

    await page.locator(".chat-start-box textarea").fill("check the build");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", runtime: "desk-pc", task: "check the build" });
    expect(errors).toEqual([]);
    await page.close();
});

test("No tab is offered where the runtime starts runs with no page, says what such a run cannot do, and starts one", async () => {
    const { page, errors } = await open(DESKTOP);
    await expect(page.locator(".chat-start-box")).toBeVisible();
    const where = page.getByRole("button", { name: /^Where it runs:/ });
    await where.click();
    // What it cannot do, and that ml.sh asks on every call, is said in the row's tip; nothing is written under the pick.
    await page.getByRole("option", { name: /^No tab/ }).hover();
    const tip = page.locator(".cursor-tip");
    await expect(tip).toContainText("cannot read or act on a page");
    await expect(tip).toContainText("follow the same rules as on a tab");
    await page.getByRole("option", { name: /^No tab/ }).click();
    await expect(where).toHaveAccessibleName("Where it runs: no tab");
    await expect(page.locator('[data-field="no-tab"]')).toHaveCount(0);
    await page.locator(".chat-start-box textarea").fill("sum the logs");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", runtime: "laptop", task: "sum the logs", target: { kind: "detached" } });
    expect(errors).toEqual([]);
    await page.close();
});

test("where a run with no tab can open a page itself, No tab stands in for New tab: first in the list and by keyboard, no URL, and the start names neither", async () => {
    const { page, errors } = await open(DESKTOP);
    // A browser that would refuse a new page: nothing here opens one, so there is nothing to ask a permission for.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { capabilities: { chat: true, agent: true, tabs: true, detached: true, detachedResume: true, persistence: true, switchModel: true, blankStart: { url: "https://pages.example/agent-start.html", granted: false, browser: "Brave", extensionId: "zz9" } } }));
    const where = page.getByRole("button", { name: /^Where it runs:/ });
    await expect(where).toContainText("The front page");
    await where.click();
    const list = page.getByRole("listbox", { name: "Where it runs" });
    await expect(list.getByRole("option")).toHaveText([/^No tab/, /The front page/, /Tables — API reference/, /Pointers — the pipe dialect/, /Your cart/, /Inbox \(3\)/, /Flights AMS → LIS/]);
    await expect(list.getByRole("option", { name: /New tab/ })).toHaveCount(0);
    // One step above the chosen front tab is "No tab": the arrows walk no row that is not drawn.
    // The keys wait for the filter to have focus, which is where the list reads them: an Enter on the button closes it.
    const filter = list.getByRole("searchbox", { name: "Filter tabs" });
    await expect(filter).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(where).toHaveAccessibleName("Where it runs: no tab");
    await expect(page.locator(".chat-pick-url")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /needs permission/ })).toHaveCount(0);
    // Reopened, the arrows walk the drawn rows: down from "No tab" is the first tab.
    await page.keyboard.press("Enter");
    await expect(filter).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(where).toContainText("The front page");
    await page.keyboard.press("Enter");
    await expect(filter).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await page.locator(".chat-start-box textarea").fill("sum the logs");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", task: "sum the logs" });
    expect((await commands(page)).at(-1).target).toEqual({ kind: "detached" });
    expect(errors).toEqual([]);
    await page.close();
});

test("UPGRADE: a new tab remembered as the page before stored it shows as No tab, with no URL field", async () => {
    // Byte for byte what the earlier form left in this browser: its pick by runtime id, with when it was made.
    const { page, errors } = await open(DESKTOP, "", { "view.target": { laptop: { blank: true, pickedAt: 1790000000000 } } });
    const where = page.getByRole("button", { name: /^Where it runs:/ });
    await expect(where).toHaveAccessibleName("Where it runs: no tab");
    await expect(where).toHaveText("No tab");
    await expect(page.locator(".chat-pick-url")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /needs permission/ })).toHaveCount(0);
    await where.click();
    await expect(page.getByRole("option", { name: /^No tab/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("option", { name: /New tab/ })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a start page whose machines all drop says it is reconnecting, and stops saying it when they are back", async () => {
    const { page, errors } = await open(DESKTOP);
    const wait = page.locator(".chat-start-foot .chat-start-wait");
    await page.locator(".chat-start-box textarea").fill("check the build");
    await expect(page.locator(".chat-start-send")).toBeEnabled();
    await expect(wait).toHaveCount(0);
    const online = (on) => page.evaluate((v) => { for (const id of ["laptop", "desk-pc"]) globalThis.__chatFake.setRuntime(id, { online: v }); }, on);
    await online(false);
    await expect(wait).toHaveText("Reconnecting…");
    await expect(wait).toBeVisible();
    await expect(page.locator(".chat-start-send")).toBeDisabled();
    await online(true);
    await expect(wait).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("No tab is not offered by a runtime without capabilities.detached", async () => {
    const { page, errors } = await open(DESKTOP);
    await page.getByRole("button", { name: /^Device:/ }).click();
    await page.getByRole("listbox", { name: "Device" }).getByRole("option", { name: /^Desk PC/ }).click();
    const where = page.getByRole("button", { name: /^Where it runs:/ });
    await where.click();
    await expect(page.getByRole("option", { name: /^New tab/ })).toBeVisible();
    await expect(page.getByRole("option", { name: /^No tab/ })).toHaveCount(0);
    await expect(page.locator('[data-field="no-tab"]')).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// A choice of one is not a choice: asking which device to run on when only one can is a control that reads as
// configurable and is not. The boundary is the whole rule, so it is tested by CROSSING it rather than by opening two
// different worlds — the pill is on screen, a device goes away, and it goes with it.
test("the device pill is drawn only where there is more than one device to choose", async () => {
    const { page, errors } = await open(DESKTOP);
    const devicePill = page.getByRole("button", { name: /^Device:/ });
    await expect(devicePill).toHaveCount(1);

    // The desk PC drops off, so the laptop is the only machine that can start an agent.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("desk-pc", { online: false }));
    await expect(devicePill).toHaveCount(0);
    // The rest of the row is untouched: losing the choice does not lose the start box.
    await expect(page.locator(".chat-start-box textarea")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();

    // And it comes back with the machine, rather than needing the page reopened.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("desk-pc", { online: true }));
    await expect(devicePill).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

// Two rows of prose differing in one word are told apart by READING; a robot beside a speech bubble is told apart at
// a glance. The pair is drawn wherever the kinds appear, and the phone app draws the same two — one design language.
test("the kind is marked by a glyph, and the pills that come and go arrive the same way", async () => {
    const { page, errors } = await open(DESKTOP);
    // The switch at the top: two radios, each with its glyph.
    const switcher = page.getByRole("radiogroup", { name: "Kind" });
    for (const name of ["Agent", "Chat"]) await expect(switcher.getByRole("radio", { name }).locator(".chat-start-kind-icon svg")).toHaveCount(1);

    // The device pill ARRIVES rather than appearing: it is drawn only where there is a choice, so switching kind
    // mounts and unmounts it, and popping in beside a tab pill that fades read as the row jolting.
    await pickKind(page, "Chat");
    await expect(page.getByRole("button", { name: /^Device:/ })).toHaveCount(0);
    await pickKind(page, "Agent");
    await expect(page.getByRole("button", { name: /^Device:/ })).toBeVisible();
    // EVERY pill that comes and goes with the kind arrives the same way. The model pill is the catch: its list is per
    // RUNTIME, not per kind, so it never unmounts on this switch and a one-shot animation only plays on mount — it
    // popped while its neighbours glided until it was keyed to arrive with them.
    for (const name of [/^Device:/, /^Where it runs/, /^Model:/]) {
        expect(await page.getByRole("button", { name }).evaluate((e) => getComputedStyle(e).animationName), `${name} should arrive`).toBe("chat-pill-in");
    }
    // …and the KIND switch does not: it is the control you just pressed, and a button that flies away from under the
    // pointer that chose it reads as a mis-click.
    expect(await switcher.getByRole("radio", { name: "Agent" }).evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
    expect(errors).toEqual([]);
    await page.close();
});

// A new-tab run opens a real page, and a browser with limited site access will not let the extension run there. The
// runtime answers that (`blankStart`), so the choice is blocked BEFORE send rather than refused after it — and what
// is offered depends on who could actually fix it, which is the reason this is a state machine and not a warning.
test("a new tab that cannot be opened blocks the start and offers the routes that exist @mobile", async () => {
    const { page, errors } = await open(PHONE);
    await page.locator(".chat-start").first().click();
    await beforeDetachedResume(page);
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.getByRole("listbox", { name: "Where it runs" }).getByRole("option", { name: "New tab" }).click();

    // REMOTE and holding other sites: those sites are the offer, because nothing here can grant anything there.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", {
        capabilities: { chat: true, agent: true, tabs: true, screenshots: true, highlight: true, sideCalls: true, persistence: true, switchModel: true,
            blankStart: { url: "https://pages.example/agent-start.html", granted: false, origins: ["https://a.example/*"], browser: "Brave", extensionId: "zz9" } },
    }));
    const chip = page.getByRole("button", { name: /New tab needs permission/ });
    await expect(chip).toBeVisible();
    // The start is stopped here, not after send: the dead end is what this replaces.
    await page.locator(".chat-start-box textarea").fill("go and look");
    await expect(page.locator(".chat-start-send")).toBeDisabled();

    await chip.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("https://pages.example/agent-start.html");
    // The web client is not the runtime, so there is no prompt it could raise.
    await expect(dialog.getByRole("button", { name: "Grant access" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "https://a.example/" }).click();
    await expect(dialog).toHaveCount(0);
    // Picking one sets the page the run will actually use.
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", target: { kind: "blank", url: "https://a.example/" } });
    expect(errors).toEqual([]);
    await page.close();
});

test("a runtime that holds no other site is explained in ITS browser, not the reader's @mobile", async () => {
    const { page, errors } = await open(PHONE);
    await page.locator(".chat-start").first().click();
    await beforeDetachedResume(page);
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", {
        capabilities: { chat: true, agent: true, tabs: true, screenshots: true, highlight: true, sideCalls: true, persistence: true, switchModel: true,
            blankStart: { url: "https://pages.example/agent-start.html", granted: false, browser: "Brave", extensionId: "zz9" } },
    }));
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.getByRole("listbox", { name: "Where it runs" }).getByRole("option", { name: "New tab" }).click();
    await page.getByRole("button", { name: /New tab needs permission/ }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Work laptop");
    await expect(dialog).toContainText("brave://extensions/?id=zz9");
    // A run's own tabs need no page opened, so that route is always offered.
    await expect(dialog.getByRole("button", { name: /Use one of its tabs/ })).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

// A runtime's heading is where the thought "on THIS machine" happens, so starting from there should not then ask
// which machine. The `+` is drawn by capability, which also makes its absence the honest signal: the machines showing
// one are the machines that can take work.
test("a runtime's + starts a session on that runtime, and only the ones that can take work have one", async () => {
    const { page, errors } = await open(DESKTOP);
    const head = (id) => page.locator(`.chat-rt-head:has(.chat-rt[data-runtime="${id}"])`);

    // The laptop and the desk PC can start; the lab box is view-only and the old Mac is offline.
    await expect(head("laptop").locator(".chat-rt-add")).toHaveCount(1);
    await expect(head("desk-pc").locator(".chat-rt-add")).toHaveCount(1);
    await expect(head("lab-box").locator(".chat-rt-add")).toHaveCount(0);
    await expect(head("old-mac").locator(".chat-rt-add")).toHaveCount(0);

    // Pressing it arrives with that machine already chosen — the whole point of starting from the heading.
    await head("desk-pc").locator(".chat-rt-add").click();
    await expect(page.getByRole("button", { name: /^Device:/ })).toHaveAccessibleName("Device: Desk PC");
    // And on a kind THAT machine can start: the desk PC runs agents and not chats, so it must not open on Chat.
    await expect(page.getByRole("radio", { name: "Agent" })).toBeChecked();

    await page.locator(".chat-start-box textarea").fill("check the build");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", runtime: "desk-pc" });
    expect(errors).toEqual([]);
    await page.close();
});

// A tab id means nothing on another machine, so changing device drops the target rather than carrying it. It used to
// keep it, and the pill then said "That tab closed · pick another" about a tab that is open and fine on the machine
// you just left — and on a device with no tabs, no list was ever coming that could clear it.
test("changing device goes back to a new tab, rather than keeping a tab the new one never had @mobile", async () => {
    const { page, errors } = await open(PHONE);
    await page.locator(".chat-start").first().click();
    // It starts on the laptop's own foreground tab.
    const tabPill = page.getByRole("button", { name: /^Where it runs/ });
    await expect(tabPill).toContainText("The front page");

    await page.getByRole("button", { name: /^Device:/ }).click();
    await page.getByRole("listbox", { name: "Device" }).getByRole("option", { name: /^Desk PC/ }).click();

    // A new tab, not the laptop's tab and not a complaint about it.
    await expect(tabPill).toContainText("New tab");
    await expect(page.getByText("That tab closed")).toHaveCount(0);
    // "New tab" is the target that actually gets sent, not merely what the pill says.
    await page.locator(".chat-start-box textarea").fill("check the build");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", runtime: "desk-pc", target: { kind: "blank" } });
    expect(errors).toEqual([]);
    await page.close();
});

// The start page's top bar IS a session's top bar: same markup, same rule under it. It holds the way back alone; a
// session's bar leads with its model (AGENTS.md: the phone app and the calm view are one design language).
test("the phone start page's bar is the same bar a session has, with the way back and no model @mobile", async () => {
    const { page, errors } = await open(PHONE);
    await page.locator(".chat-start").first().click();
    const bar = page.locator(".chat-start-top");
    await expect(bar).toHaveClass(/(^|\s)head(\s|$)/);
    await expect(bar).toHaveClass(/chat-head/);
    // It holds the way back alone: the model is inside the box, on a phone as on a wide page.
    await expect(bar.getByRole("button", { name: /^Model:/ })).toHaveCount(0);
    await expect(page.locator(".chat-start-box").getByRole("button", { name: /^Model:/ })).toHaveCount(1);

    // And it is the same bar a real session draws: same classes, same back button beside it.
    await expect(bar.locator(".chat-sheet-back")).toHaveCount(1);
    await page.goto(server.url + `#/s/${encodeURIComponent(CHAT)}`);
    const real = page.locator(".chat-head").first();
    await expect(real.locator(".chat-sheet-back")).toHaveCount(1);
    await expect(real.getByRole("button", { name: /^Model:/ })).toHaveClass(/chat-head-model/);
    expect(errors).toEqual([]);
    await page.close();
});

test("a transcript that arrives from a short ring pages back to its start as you reach the top, and says when it cannot", async () => {
    const RUN = "laptop:5e6f7a80";
    // The whole history, for comparison.
    const full = await open(DESKTOP, `#s=${encodeURIComponent(RUN)}`);
    await expect(full.page.locator(".answer-rendered").first()).toBeVisible();
    // The demo's clock starts at page load, so two pages a second apart differ in their times and nothing else.
    const text = (p) => p.locator(".chat-transcript").innerText().then((t) => t.replace(/\d{1,2}:\d{2}:\d{2}( [AP]M)?/g, "T"));
    const whole = await text(full.page);
    await full.page.close();

    // The same session through a ring that holds only its last few events, as a hub's does.
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(() => { globalThis.__chatFake.ringLimit = 3; });
    await row(page, RUN).click();
    // The edge at the top is on screen in a short transcript, so the earlier pages come in on their own, until the
    // transcript is the whole one and there is no edge left.
    await expect.poll(async () => (await commands(page)).filter((c) => c.type === "session.backfill").length).toBeGreaterThan(0);
    await expect(page.locator(".chat-earlier")).toHaveCount(0);
    await expect.poll(() => text(page)).toBe(whole);
    expect(errors).toEqual([]);
    await page.close();

    // A page the runtime cannot serve says why where the page would have been, and offers it again.
    const failing = await open(DESKTOP);
    await failing.page.evaluate(() => {
        globalThis.__chatFake.ringLimit = 3;
        globalThis.__chatFake.handlers["session.backfill"] = () => ({ ok: false, error: { code: "unavailable", message: "the box is asleep" } });
    });
    await row(failing.page, RUN).click();
    await expect(failing.page.locator(".chat-earlier.err")).toContainText("the box is asleep");
    await expect(failing.page.locator(".chat-notice")).toHaveCount(0);
    await failing.page.evaluate(() => { delete globalThis.__chatFake.handlers["session.backfill"]; });
    await failing.page.getByRole("button", { name: "Try again" }).click();
    await expect(failing.page.locator(".chat-earlier")).toHaveCount(0);
    await failing.page.close();
});

/** The demo session `RUN` with 600 messages an hour old, of which a subscription brings the newest 60. */
async function openLongRun(latencyMs, dropsStart) {
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(({ latencyMs, dropsStart }) => {
        const fake = globalThis.__chatFake, key = "laptop:c0ffee12", hash = "c0ffee12", base = Date.now() - 3600e3;
        for (let i = 1; i <= 600; i++) fake.emit(key, { id: hash, ts: base + i, save: true, session: { hash, turn: 0 }, kind: "agent-say", text: `message number ${i} of the long run` });
        fake.ringLimit = 60;
        fake.ringDropsStart = dropsStart;
        fake.latencyMs = latencyMs;
        location.hash = `#/s/${encodeURIComponent(key)}`;
    }, { latencyMs, dropsStart });
    await expect(page.getByText("message number 600 of")).toBeVisible();
    return { page, errors };
}

test("a reader who scrolls on while an older page loads is not put back where they asked for it", async () => {
    const { page, errors } = await openLongRun(1500, false);
    const transcript = page.locator(".chat-transcript");
    await transcript.hover();
    const place = () => transcript.evaluate((el) => el.scrollTop);
    // Up to where the page is asked for, and a little further. A wheel lands some frames after it is sent, and the
    // transcript grows on the way up: each one comes to rest before the place is read, or `asked` is read too early.
    const rest = (from) => transcript.evaluate((el, from) => new Promise((done) => {
        let last = el.scrollTop, moved = last !== from, still = 0;
        const look = () => {
            still = el.scrollTop === last ? still + 1 : 0;
            moved ||= el.scrollTop !== last;
            last = el.scrollTop;
            if (moved && still >= 10) done(); else requestAnimationFrame(look);
        };
        look();
    }), from);
    for (let at = await place(); at > 700; at = await place()) {
        await page.mouse.wheel(0, -400);
        await rest(at);
    }
    await expect(page.locator(".chat-earlier")).toContainText("Loading earlier events");
    const asked = await place();
    await page.mouse.wheel(0, -300);
    await expect.poll(place).toBeLessThan(asked - 250);
    await transcript.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // What the reader is on now, and where; the page has not landed yet.
    const drawn = await page.locator(".chat-transcript .utext").count();
    const top = (text) => transcript.evaluate((el, text) => [...el.querySelectorAll(".utext")].find((e) => e.textContent === text).getBoundingClientRect().top, text);
    const read = await transcript.evaluate((el) => {
        const box = el.getBoundingClientRect();
        return [...el.querySelectorAll(".utext")].find((e) => e.getBoundingClientRect().bottom > (box.top + box.bottom) / 2).textContent;
    });
    const before = await top(read);
    await expect(page.locator(".chat-earlier")).toContainText("Loading earlier events");
    await expect.poll(() => page.locator(".chat-transcript .utext").count()).toBeGreaterThan(drawn);
    expect(Math.abs(await top(read) - before)).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
    await page.close();
});

test("a long session whose first event did not arrive is drawn from its newest events, and stays drawn as older ones load", async () => {
    const { page, errors } = await openLongRun(100, true);
    const transcript = page.locator(".chat-transcript");
    // Every frame from here on: how many messages are drawn. Messages in between are not lost sight of for one.
    await transcript.evaluate((el) => {
        globalThis.__fewest = Infinity;
        const look = () => { globalThis.__fewest = Math.min(globalThis.__fewest, el.querySelectorAll(".utext").length); requestAnimationFrame(look); };
        look();
    });
    const drawn = await page.locator(".chat-transcript .utext").count();
    await transcript.hover();
    // The window draws what is held first, then pages are asked for: keep scrolling until several have landed.
    await page.waitForFunction((n) => {
        const el = document.querySelector(".chat-transcript");
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
        el.scrollTop -= 100;
        return el.querySelectorAll(".utext").length > n;
    }, drawn + 60, { polling: "raf" });
    expect(await page.evaluate(() => globalThis.__fewest)).toBeGreaterThanOrEqual(drawn);
    expect(errors).toEqual([]);
    await page.close();
});

test("the tab list ends inside the window however short it is, and scrolls instead", async () => {
    for (const height of [360, 460, 700]) {
        const { page, errors } = await open({ width: 1000, height });
        await page.getByRole("button", { name: /^Where it runs/ }).click();
        const list = page.getByRole("listbox", { name: "Where it runs" });
        await expect(list).toBeVisible();
        const box = await list.boundingBox();
        expect(box.y, `top inside at ${height}px`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `bottom inside at ${height}px`).toBeLessThanOrEqual(height);
        // Whatever did not fit is still reachable: the last tab scrolls into view.
        await list.getByRole("option", { name: /Flights AMS/ }).scrollIntoViewIfNeeded();
        await expect(list.getByRole("option", { name: /Flights AMS/ })).toBeInViewport();
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("an answer that cites its own steps renders the tool's output, not a retyping of it", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A5e6f7a80");
    const answer = page.locator(".answer-rendered").first();
    // Every form the renderer has, in one answer: a value quoted mid-sentence, a table and an image embedded as
    // blocks with the model's caption under them, and a link that jumps to the step instead of showing it.
    await expect(answer.locator(".tok-inline > .tok-val")).toHaveText("3");
    await expect(answer.locator(".tok-block .r-df-table")).toBeVisible();
    await expect(answer.locator(".tok-block img")).toBeVisible();
    await expect(answer.locator(".tok-link")).toHaveText("the survey step");
    // What a person reads on the caption: its tip (`.tt-pop`, drawn by the shared layer) is in the DOM but never shown here.
    await expect(answer.locator(".tok-anno").first()).toHaveText("Every fare, cheapest first", { useInnerText: true });
    // The mark that says this came from a tool and not from the model is a COLOUR, and the inline form carries it
    // too — an inline `code` background over the tint is what made a citation read as something typed in backticks.
    const tint = await answer.locator(".tok-inline").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(tint).not.toBe("rgba(0, 0, 0, 0)");
    expect(await answer.locator(".tok-inline > .tok-val").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    expect(errors).toEqual([]);
    await page.close();
});

test("a citation takes you to the step on the FIRST click, not the second", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A5e6f7a80");
    const scroller = page.locator(".chat-transcript");
    await expect(page.locator(".tok-link")).toBeVisible();
    // The transcript follows its newest event, so it opens at the bottom, which is the case this regressed in:
    // clicking a citation opened the step, the step's growth fired the resize handler, and the pin to the bottom
    // overwrote the scroll that was already under way. The second click found the step open, nothing grew, and it
    // worked — which is what made it look like a flaky animation rather than a fight between two behaviours.
    const bottom = await scroller.evaluate((el) => el.scrollTop);
    expect(bottom).toBeGreaterThan(50);
    await page.locator(".tok-link").click();
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(bottom - 40);
    await expect(page.locator('[data-astep-seq="1"]')).toHaveClass(/open/);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the list folds a runtime away, and marks what moved while you were elsewhere", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    // Visible rows: a folded group stays mounted so it can slide, hidden once it has.
    const rows = page.locator(".chat-list .chat-row:visible");
    await expect(rows).toHaveCount(8);

    // Calm: the heading's chevron sits after the name and shows only while the pointer is on the heading.
    const head = page.locator(".chat-rt[data-runtime='laptop']");
    const tri = head.locator(".tri");
    const opacity = () => tri.evaluate((e) => getComputedStyle(e).opacity);
    const after = await head.evaluate((h) => h.querySelector(".tri").getBoundingClientRect().left > h.querySelector(".chat-rt-name").getBoundingClientRect().right);
    expect(after, "the chevron follows the name").toBe(true);
    await page.mouse.move(0, 0);
    await expect.poll(opacity).toBe("0");
    await head.hover();
    await expect.poll(opacity).toBe("1");

    await head.click();
    // Three, not two: folding a machine tidies its group away, and the "Needs you" row survives it. Folding is about
    // what you want to look at; a gate is about what has stopped until you come back to it, and one you have hidden
    // is one you forget. The phone computes its own needs-you list from every session, with no fold filter either.
    await expect(rows).toHaveCount(3);
    await expect(tri).not.toHaveClass(/open/);
    await page.mouse.move(0, 0);
    await expect.poll(opacity).toBe("0");
    await expect(page.locator(".chat-rt[data-runtime='laptop']")).toHaveAttribute("aria-expanded", "false");
    // …and it is this device's choice, so it survives a reload.
    await page.reload();
    await expect(rows).toHaveCount(3);
    await page.locator(".chat-rt[data-runtime='laptop']").click();
    await expect(rows).toHaveCount(8);

    // A session that moves after this device's baseline is unread (a bold title); opening it is catching up with it.
    const unread = page.locator(`.chat-row-wrap.unread:has(.chat-row[data-session="${WAITING}"])`);
    await expect(unread).toHaveCount(0);
    await page.evaluate((k) => globalThis.__chatFake.emit(k, {
        kind: "agent-step", id: `${k}-9`, ts: Date.now(), save: true, session: { hash: k.split(":")[1], turn: 9 },
        step: 3, seq: 9, tool: "exec", arguments: { js: "1" }, result: "1",
    }), WAITING);
    await expect(unread.last()).toBeVisible();
    await row(page, WAITING).click();
    await expect(unread).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a run says which tab it is driving, and peeks at it", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    // The header names the page, not only the machine and the model.
    await expect(page.locator(".chat-lede-sub .chat-page")).toHaveText("flights.example");
    // NOT in the list (Shane, 2026-12-16): a row carries no page host and no robot; its hover card names the tab. A row
    // out of its runtime group ("Needs you") still names the machine, because out of its group that is what it lost.
    for (const k of [CAPPED, WAITING, CHAT, POINTERS]) {
        await expect(row(page, k).locator(".chat-page")).toHaveCount(0);
        await expect(row(page, k).locator(".agent-badge")).toHaveCount(0);
    }
    await expect(row(page, WAITING).locator(".chat-row-rt")).toHaveText("Work laptop");
    // The chip asks the RUNTIME to bring the tab forward, so it works the same over a hub.
    await page.locator(".chat-lede-sub .chat-page").click();
    await expect.poll(() => commands(page)).toContainEqual({ type: "tab.focus", runtime: "laptop", tabId: 41 });

    await page.locator(".chat-lede .chat-peek").click();
    await expect.poll(() => commands(page)).toContainEqual({
        type: "tab.screenshot", runtime: "laptop", target: { session: { runtime: "laptop", hash: "3f9a0c21" } },
    });
    await expect(page.locator(".chat-lightbox img")).toBeVisible();
    await page.locator(".chat-lightbox").click();

    // The browser can only capture the tab its window is showing, so a refusal is a sentence rather than nothing.
    await page.evaluate(() => {
        globalThis.__chatFake.handlers["tab.screenshot"] = () => ({ ok: false, error: { code: "conflict", message: "that tab is not in front in its window, so it cannot be captured" } });
    });
    await page.locator(".chat-lede .chat-peek").click();
    await expect(page.locator(".chat-notice")).toContainText("not in front in its window");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a run whose tab has closed draws no page in its sub-line, not the old host", async () => {
    const { page } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await beforeDetachedResume(page);
    await expect(page.locator(".chat-lede-sub .chat-page")).toHaveCount(0);
    // No tab to capture, so nothing offers to look at one.
    await expect(page.locator(".chat-peek")).toHaveCount(0);
    await expect(page.locator(".chat-resume")).toBeVisible();
    await page.close();
});

test("desktop: a run whose page has gone offers a resume instead of a composer, and picks where", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await beforeDetachedResume(page);

    // The capped run has no open tab, so sending to it would end at a tab that is closed. The page offers the one
    // thing that would work instead, and not both.
    await expect(page.locator(".chat-resume")).toContainText("The tab this run worked in has closed");
    await expect(page.locator(".composer")).toHaveCount(0);

    await page.locator(".chat-resume").click();
    // A DIALOG over the session, not a screen replacing it: the transcript is still behind it.
    await expect(page.locator(".chat-dialog-back")).toBeVisible();
    await expect(page.locator(".chat-transcript")).toBeVisible();
    // The SAME where-picker a fresh run uses — the real one, with the page's own icon — and no message box:
    // resuming takes no turn.
    await expect(page.locator(".chat-dialog .tp-pill-tab")).toContainText("The front page");
    await expect(page.locator('[data-field="text"]')).toHaveCount(0);
    // What it will lose is one press away BEFORE it happens, not drawn by default: the info control opens it.
    await expect(page.locator('[data-field="lost"]')).toBeHidden();
    const info = page.locator(".chat-dialog-title .appr-info");
    await expect(info).toHaveAttribute("aria-expanded", "false");
    await info.click();
    await expect(info, "the control says it is open, for a screen reader as well as the eye").toHaveAttribute("aria-expanded", "true");
    await expect(page.locator('[data-field="lost"]')).toBeVisible();
    await expect(page.locator('[data-field="lost"]')).toContainText("approval grants");

    await page.locator(".chat-dialog .tp-pill-tab").click();
    await page.locator(".tp-pop .tp-title", { hasText: "New tab" }).click();
    await page.locator(".chat-dialog .chat-pick-url").fill("https://plots.example/");
    await page.locator(".chat-dialog-actions .btn.primary").click();

    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({
        type: "session.resume",
        session: { runtime: "laptop", hash: "c0ffee12" },
        target: { kind: "blank", url: "https://plots.example/" },
    });
    // The runtime answered, so the form closes and the transcript gains the seam — and the composer is back, because
    // the run has a page again.
    await expect(page.locator(".resume-divider")).toContainText("resumed on plots.example");
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    await expect(page.locator(".composer")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

/** WCAG relative luminance of an `rgb(r, g, b)` string. */
function luminance(css) {
    const [r, g, b] = css.match(/[\d.]+/g).slice(0, 3).map(Number)
        .map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** The WCAG contrast ratio between two `rgb()` strings, 1:1 (identical) to 21:1 (black on white). */
function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
}

test("the two answers to an approval are both legible, measured rather than eyeballed", async () => {
    // Deny is the OUTLINED half of a consent control, and an outline at `--border` sits near 1.4:1 against the card
    // — drawn, and effectively invisible. That is the wrong thing for one of two answers to a question about what an
    // agent may do, and it is the kind of wrong that looks fine to whoever chose the colour. So it is measured:
    // WCAG wants 3:1 for a non-text UI boundary and 4.5:1 for body-sized text.
    // EVERY answer, not the one that was wrong once. Keep is the third, and it was unreadable in this view for the
    // same class of reason the outline was: `html[data-focus] .appr-btn.yes` outranks the `.remember` rule that
    // clears the filled background, so Keep kept a solid `--fg` pill and drew `--fg` text on it. Contrast 1:1 —
    // a button with nothing on it. Measuring one of three is what let that through, so this measures all three
    // against the ground each actually sits on (its own background when it has one, else the card's).
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    const seen = await page.evaluate(() => {
        const card = document.querySelector(".astep-approve");
        const cardBg = getComputedStyle(card).backgroundColor;
        return [...card.querySelectorAll(".appr-btn")].map((btn) => {
            const cs = getComputedStyle(btn);
            const own = cs.backgroundColor;
            const filled = !/rgba\(.*,\s*0\)$/.test(own) && own !== "transparent";
            // A FILLED button's edge is its fill; an outlined one's is its border. Asking the same question of both
            // would fail Approve, whose border is its own fill by design and so is 1:1 against itself.
            return { label: btn.textContent.trim() || btn.getAttribute("aria-label") || "(icon)", text: cs.color, edge: filled ? own : cs.borderTopColor, ground: filled ? own : cardBg, card: cardBg };
        });
    });
    // The three answers are all there: without the fixture's `grants` there is no Keep, and a measurement that
    // cannot see a button cannot report it as invisible.
    expect(seen.map((b) => b.label)).toContain("Keep");
    for (const b of seen) {
        expect(contrast(b.edge, b.card), `${b.label}: edge against the card`).toBeGreaterThanOrEqual(3);
        expect(contrast(b.text, b.ground), `${b.label}: label against its own ground`).toBeGreaterThanOrEqual(4.5);
    }
    expect(errors).toEqual([]);
    await page.close();
});

// A DISCLOSURE THAT EASES OPEN AND SNAPS SHUT reads as two different controls. Three of them had their own copy
// of "keep the body mounted for as long as the surface animates it", one had none, and deciding on a gate had none
// either — so the card you had just read to approve it blinked out from under you. Recorded with an observer
// rather than polled: the window is 200ms, and a poll that lands either side of it reports the opposite of what
// it measured. What is asserted is the MECHANISM — the node carried `closing` before it was removed — not a
// duration, which would be a flake on a loaded machine.
test("what eases open eases shut: a think block, and the gate you just answered", async () => {
    // A finished run's think blocks are drawn in the reading view only where the device asked for them.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`, { ...ORDINARY_FOLD, "view.thinking": true });
    await page.addInitScript(() => {
        globalThis.__closed = [];
        new MutationObserver((rs) => {
            for (const r of rs) for (const n of r.removedNodes) {
                if (n.nodeType !== 1) continue;
                for (const el of [n, ...n.querySelectorAll?.("*") ?? []]) {
                    if (el.matches?.(".astep-body, .astep-approve")) globalThis.__closed.push(`${el.classList.contains("astep-approve") ? "gate" : "body"}:${el.classList.contains("closing")}`);
                }
            }
        }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    const think = page.locator(".athought .astep-head").first();
    await think.waitFor();
    await think.click();
    await expect(page.locator(".athought .astep-body")).toHaveCount(1);
    await think.click();
    await expect(page.locator(".athought .astep-body")).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.__closed)).toContain("body:true");

    // The gate: open the step as a reader would, answer it, and watch the card leave rather than vanish.
    const gated = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await gated.page.addInitScript(() => {
        globalThis.__closed = [];
        new MutationObserver((rs) => {
            for (const r of rs) for (const n of r.removedNodes) {
                if (n.nodeType !== 1) continue;
                for (const el of [n, ...n.querySelectorAll?.("*") ?? []]) {
                    if (el.matches?.(".astep-approve")) globalThis.__closed.push(`gate:${el.classList.contains("closing")}`);
                }
            }
        }).observe(document, { childList: true, subtree: true });
    });
    await gated.page.reload();
    await gated.page.locator(".astep-approve").waitFor();
    await gated.page.locator(".astep-approve .appr-btn.yes:not(.remember)").click();
    await expect(gated.page.locator(".astep-approve")).toHaveCount(0);
    expect(await gated.page.evaluate(() => globalThis.__closed)).toContain("gate:true");
    expect(errors).toEqual([]);
    expect(gated.errors).toEqual([]);
    await page.close();
    await gated.page.close();
});

// A GATE THE RUNTIME NO LONGER HOLDS still had live buttons. `approval.answer` does not refuse one it has
// forgotten — it resolves nothing and reports `resolved: false` — so pressing Approve did nothing at all and said
// nothing, which is worse than being told no. The step's own `awaitingApproval` is this client's reduction of an
// event stream that never got a terminal event, so it stays true for ever; the runtime's status is the other
// reading, and it is the one that decides whether the controls are drawn.
test("a gate the run ended without answering keeps what was asked and loses the buttons", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await expect(page.locator(".astep-approve .appr-btn.yes")).toHaveCount(2);   // Approve and Keep, while it is live
    await expect(page.locator(".appr-dead")).toHaveCount(0);

    // The runtime settles the session without ever resolving the gate — a run that died with its host.
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "interrupted", pendingApprovals: 0 }), WAITING);

    await expect(page.locator(".astep-approve .appr-btn")).toHaveCount(0);
    await expect(page.locator(".appr-dead")).toHaveText(/nothing left to approve/);
    // What was ASKED is still on screen: the card is the only place the intent sentence lives.
    await expect(page.locator(".astep-approve")).toContainText("transavia.com");
    // AND NOTHING IS STILL IN FLIGHT. A step stays `pending` until a terminal event for it arrives and a run that
    // died never sends one, so the rail went on pulsing and the row went on saying "running…" beside a card saying
    // the run had ended — two claims about one step, one of them from a clock that stopped.
    await expect(page.locator(".astep.tool.pending")).toHaveCount(0);
    await expect(page.locator(".pending-note")).toHaveCount(0);
    // …NOR WAITING ON ANYONE. The amber gate rail is the third voice saying the same stopped clock, and it sat
    // beside the sentence saying there was nothing left to approve.
    await expect(page.locator(".astep.tool.awaiting")).toHaveCount(0);
    // AND THE DOT IS NOT GREEN. With nothing in flight the status falls through to `ok`, which drew a call that
    // never ran as one that had succeeded — the one cue here a reader takes at a glance. It is not a failure
    // either, so: warn.
    await expect(page.locator(".astep.tool .dot.warn")).toHaveCount(1);
    await expect(page.locator(".astep.tool .dot.ok")).toHaveCount(1);   // the step that DID run keeps its own
    // And the TRANSCRIPT says how it ended, not only the row in the list: a history and a state cannot be
    // reconciled from each other by someone reading one of them.
    await expect(page.locator(".arun-cut")).toHaveText(/interrupted/);
    expect(errors).toEqual([]);
    await page.close();
});

// A RUN OF THE SAME TOOL FOLDS INTO ONE ROW in the reading view. The rule itself is unit-tested
// (step-streak.test.mjs); what is here is that the fold reaches the screen and opens again. The REVEAL half — a
// citation landing on a step inside a folded streak — is in sidebar-agent-step.test.js, where `revealSeq` can be
// set directly; that is the hazard, because a citation that silently did nothing would be a new way to break the
// thing `scrollToStepSeq` exists to prevent.
test("a run of the same tool folds into one row, and opens again", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    await page.evaluate(() => {
        const key = "laptop:5e6f7a80", hash = "5e6f7a80", now = Date.now();
        // Six more `exec` turns after the run's own steps: adjacent, one tool each, nothing said between them.
        for (let i = 0; i < 6; i++) {
            globalThis.__chatFake.emit(key, {
                kind: "agent-step", id: `${hash}-run${i}`, ts: now + i, save: true, session: { hash, turn: 0 },
                step: 10 + i, seq: 300 + i, tool: "exec", arguments: { js: `${i}` },
                result: i === 1 ? "Error: nope" : `${i}`, toolMs: 100,
            });
        }
    });
    await page.goto(`${server.url}#s=laptop%3A5e6f7a80`);
    const streak = page.locator(".astreak");
    await expect(streak).toHaveCount(1);
    // It says what the six rows could not: how many, how many failed, how long.
    await expect(streak.locator(".astreak-n")).toHaveText("× 6");
    await expect(streak.locator(".astreak-bad")).toHaveText("1 failed");
    // ...but the calm view, which this page opens in, does not draw the failure count: the model usually recovers.
    await expect(streak.locator(".astreak-bad")).toBeHidden();
    // The members are NOT drawn while it is folded — that is the whole point.
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(0);

    await streak.locator(".astreak-head").click();
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(1);
    await streak.locator(".astreak-head").click();
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(0);

    // THE RAIL CLOSES IT TOO. It is the one thing on screen saying where the group ends, so it is what a reader
    // points at to be rid of it — and it was a `border`, which takes no clicks.
    await streak.locator(".astreak-head").click();
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(1);
    await streak.locator(".astreak-body > .fold-rail").click();
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(0);

    // AND NONE OF IT REACHES THE BUSY VIEW. That is the developer's whole trace, where a collapsed row shows the
    // value the call RETURNED — so the rows there are distinguishable, the argument for folding them never applies,
    // and the fold is asked for behind `focusMode` rather than styled away. Turning calm off must restore every row.
    await reading(page);
    await calmRow(page).click();
    await expect(page.locator(".astreak")).toHaveCount(0);
    await expect(page.locator('[data-astep-seq="303"]')).toHaveCount(1);
    // …and the preview that makes them distinguishable is on screen, which is the reason the rule differs at all.
    await expect(page.locator('[data-astep-seq="303"] .astep-preview')).toBeVisible();

    expect(errors).toEqual([]);
    await page.close();
});

// "GROUP ALL TOOL CALLS" — the ⋮ menu's toggle, off by default. The ordinary rule above is conservative because it
// is GUESSING at which rows a reader can tell apart; this one was asked for, so almost every clause goes. What is
// here is the two that do NOT, because neither is about legibility: a gate is a decision waiting on a human, and a
// citation must still reach a step the toggle has just hidden. The rule itself is unit-tested (step-streak).
test("group all tool calls: a mixed run becomes one row, a pending gate does not join it, and a citation still reaches inside", async () => {
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(() => {
        const key = "laptop:5e6f7a80", hash = "5e6f7a80", now = Date.now();
        const step = (i, tool, over = {}) => globalThis.__chatFake.emit(key, {
            kind: "agent-step", id: `${hash}-g${i}`, ts: now + i, save: true, session: { hash, turn: 0 },
            step: 40 + i, seq: 400 + i, tool, arguments: {}, result: "ok", toolMs: 100, ...over,
        });
        // Three different tools in a row, which the ordinary rule refuses outright.
        step(0, "exec"); step(1, "look"); step(2, "python_exec", { token: "beef123" });
        // An answer CITING the last of them, so the jump below has something real to resolve. Emitted before the
        // gate: a terminal result clears every pending flag, which would otherwise take the gate with it.
        globalThis.__chatFake.emit(key, {
            kind: "agent-result", id: `${hash}-gans`, ts: now + 10, save: true, session: { hash, turn: 0 },
            steps: 43, hitCap: false, summary: "I read [the airlines](@tool:beef123) off the page.",
        });
        // Then a gate, and two ordinary calls after it.
        step(3, "fetch_url", { pending: true, awaitingApproval: true, result: undefined,
                               renderIn: { type: "action", verb: "fetch", target: "https://ex.example/x" } });
        step(4, "exec"); step(5, "exec");
    });
    await page.goto(`${server.url}#s=laptop%3A5e6f7a80`);

    // In Settings → This page, with the page's other display preferences (not the ⋮ menu: it is the fine half of
    // Calm view's choice, and a row there could not say it only applies inside calm view).
    const openGroupAllSettings = async () => {
        await page.locator(".chat-gear-btn").first().click();
        await page.getByRole("menuitem", { name: "Settings" }).click();
        await page.getByRole("tab", { name: "This page" }).click();
    };
    await openGroupAllSettings();
    const row = page.getByRole("switch", { name: "Group all tool calls" });
    await expect(row).toBeChecked();   // ON by default in the reading view

    // TURNED OFF, the ordinary rule produces no MIXED group at all — it cannot, by construction — which is what
    // the toggle is for and what makes the assertions after it mean something.
    await row.uncheck();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.locator(".astreak-calls")).toHaveCount(0);
    await openGroupAllSettings();
    await row.check();
    await page.getByRole("button", { name: "Close settings" }).click();

    // The mixed run is one row now, counted in CALLS and naming every tool, because it can no longer name one.
    // Found BY that — "N tool calls" is what a multi-tool row says and a single-tool one never does, so this
    // cannot drift onto one of the session's own same-tool groups the way `hasText: "python_exec"` did.
    // Picked by `look`, which only this test emits: the demo session's own first turn (a remark plus an `exec`, then
    // two `python_exec`) folds into a "3 tool calls" row of its own, now that a turn's remark no longer blocks its calls.
    const mixed = page.locator(".astreak").filter({ has: page.locator(".astreak-tools", { hasText: "look" }) });
    await expect(mixed.locator(".astreak-calls")).toContainText("3 tool calls");
    await expect(mixed.locator(".astreak-tools")).toHaveText("exec, look, python_exec");

    // THE GATE IS NOT IN ANY OF THEM. A decision waiting on a human is not machinery, whatever the toggle says.
    await expect(page.locator(".astep-approve")).toHaveCount(1);
    await expect(page.locator(".astreak .astep-approve")).toHaveCount(0);
    await expect(page.locator('[data-astep-seq="403"]')).toHaveCount(1);
    // …while an ordinary call beside it IS hidden, or the assertion above would mean nothing.
    await expect(page.locator('[data-astep-seq="401"]')).toHaveCount(0);

    // AND A CITATION STILL REACHES INSIDE. The step it names is in a closed group; clicking must open it, or we
    // have built a new way to make a citation silently do nothing.
    await page.locator(".tok-link").filter({ hasText: "the airlines" }).first().click();
    await expect(page.locator('[data-astep-seq="402"]')).toHaveCount(1);

    // The preference is this DEVICE's, like Calm view, and the menu says so rather than the row having to.
    // (The round trip through storage is `tests/chat-view-prefs.test.mjs`; a reload here would lose the steps
    // this test emitted, since the fake host's history lives in the page.)
    await openGroupAllSettings();
    await expect(row).toBeChecked();
    expect(errors).toEqual([]);
    await page.close();
});

// TWO THINGS CLAIM THE TOP-RIGHT CORNER of a wide calm page. There is no header band there, so the session's ⋮ is a
// floating button in the corner — and the approval bar, when the gate has scrolled out of reach, is the first
// in-flow element of the same pane. The ⋮ landed on the band, a pixel from "Review ›". Both are still reachable, so
// nothing fails and nothing throws: it is only wrong to look at, which is why it is measured.
test("the ⋮ and the approval bar share the corner without landing on each other", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 400 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}#/s/${encodeURIComponent(WAITING)}`);
    await page.locator(".chat-main").waitFor();
    // The bar's whole condition is the gate being out of reach, and the view opens parked on it — so scroll back to
    // the top of the run, which is what a person reading what it did before the gate would do.
    await page.locator(".astep-approve").waitFor();
    // The card opens from nothing over its entrance and the view follows it down while it does: scroll back once it has settled.
    await page.waitForFunction(() => document.querySelector(".astep-approve").getAnimations().every((a) => a.playState !== "running"));
    await page.evaluate(() => { document.querySelector(".chat-transcript").scrollTop = 0; });
    await page.locator(".chat-waiting").waitFor();
    const seen = await page.evaluate(() => {
        const box = (sel) => { const e = document.querySelector(sel); return e ? e.getBoundingClientRect().toJSON() : null; };
        return { bar: box(".chat-waiting"), go: box(".chat-waiting-go"), corner: box(".chat-more-corner .hbtn") || box(".chat-more-corner") };
    });
    expect(seen.corner).not.toBeNull();
    expect(seen.go.right, "Review sits clear of the ⋮").toBeLessThanOrEqual(seen.corner.left);
    // On the band's one line rather than hanging off it: a 36px button centred on a ~40px strip.
    expect(seen.corner.top).toBeGreaterThanOrEqual(seen.bar.top - 1);
    expect(seen.corner.bottom).toBeLessThanOrEqual(seen.bar.bottom + 1);
    expect(errors).toEqual([]);
    await page.close();
});

// The calm view SAVES A ROW by pulling the pointer chip up onto the `ran in 1.6s` line with a negative margin. That
// line is not always drawn — `RanFor` renders nothing without a tool time — and when it is missing the chip was
// pulled onto the output cell instead and sat over the last lines of the result. Geometry is the only way to ask
// this: both arrangements have exactly the same DOM, and the one that is wrong is wrong by 1.6em.
test("the pointer chip joins the footer line when there is one, and keeps its own row when there is not", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
    const steps = page.locator(".astep.tool");
    await steps.first().waitFor();
    const n = await steps.count();
    // Steps open collapsed, and nothing inside one is in the DOM until it is opened.
    for (let i = 0; i < n; i++) await steps.nth(i).locator(".astep-head").click();
    await expect(page.locator(".astep-token").first()).toBeVisible();
    const seen = await page.evaluate(() => [...document.querySelectorAll(".astep.tool")].map((s) => {
        const box = (e) => (e ? { top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom } : null);
        return { chip: box(s.querySelector(".astep-token")), out: box([...s.querySelectorAll(".io")].pop()), ran: box(s.querySelector(".r-ranfor")) };
    }));
    expect(seen.length).toBeGreaterThan(1);
    // Both arrangements are on this page, or the test is only checking one of them.
    expect(seen.some((x) => x.ran)).toBe(true);
    expect(seen.some((x) => !x.ran)).toBe(true);
    for (const x of seen) {
        if (!x.chip) continue;
        if (x.ran) expect(Math.abs(x.chip.top - x.ran.top)).toBeLessThan(6);          // tucked onto that line
        else expect(x.chip.top).toBeGreaterThanOrEqual(x.out.bottom - 1);             // clear of the output cell
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("at a phone's width the pointer chip lies on no part of a cold start's run time @mobile", async () => {
    const hash = "f0110415", key = `laptop:${hash}`;
    const { page, errors } = await open(PHONE, "", { "view.groupAll": false }, true);
    await page.evaluate(([k, h]) => globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Cold start" }), [key, hash]);
    const emit = (e) => page.evaluate(([k, h, ev]) => globalThis.__chatFake.emit(k, { id: h, ts: Date.now(), save: true, session: { hash: h, turn: 0 }, ...ev }), [key, hash, e]);
    await emit({ kind: "agent", task: "Cold start", model: "fake", maxSteps: 10 });
    await emit({ kind: "agent-step", step: 1, seq: 1, tool: "python_exec", token: "c15a59e", arguments: { code: "1" }, result: "1", toolMs: 5500, remoteMs: { durationMs: 30, bootMs: 3900 }, renderIn: { type: "python-in", mode: "script", code: "1" }, renderOut: { type: "python-out", value: "1" } });
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    await page.locator(".astreak-head, .astep-head").first().waitFor();
    for (const head of await page.locator(".astreak:not(.open) > .astreak-head").all()) await head.click();
    const step = page.locator('.astep.tool[data-astep-seq="1"]');
    if (!/\bopen\b/.test(await step.getAttribute("class"))) await step.locator(".astep-head").click();
    await expect(step.locator(".astep-token .tok-chip")).toBeVisible();
    // Each drawn box of the line's words: clear of the chip, and itself what is drawn at its middle.
    const bad = () => step.evaluate((s) => {
        const line = s.querySelector(".r-ranfor");
        line.scrollIntoView({ block: "center" });
        const range = document.createRange(), walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT), hit = [];
        const at = s.querySelector(".astep-token .tok-chip").getBoundingClientRect();
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            if (!n.textContent.trim()) continue;
            range.selectNodeContents(n);
            for (const r of range.getClientRects()) {
                if (r.left < at.right && r.right > at.left && r.top < at.bottom && r.bottom > at.top) hit.push(`under the chip: ${n.textContent}`);
                if (!line.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) hit.push(`not drawn: ${n.textContent}`);
            }
        }
        return hit;
    });
    for (const width of [390, 340]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(bad, { message: `${width}px` }).toEqual([]);
    }
    expect(errors).toEqual([]);
    await page.context().close();
});

test("desktop: a picker inside a dialog opens against its own pill, not somewhere else on the page", async () => {
    // The pickers place their popovers in VIEWPORT coordinates (position: fixed). Any ancestor with a transform —
    // including the identity one an `animation-fill-mode: both` leaves behind after a dialog's entrance — becomes
    // their containing block instead, and the list lands a whole card away from the pill that opened it. Nothing
    // about that is visible in the markup, so it is asserted geometrically.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await beforeDetachedResume(page);
    await page.locator(".chat-resume").click();
    const pill = page.locator(".chat-dialog .tp-pill-tab");
    await pill.click();
    const pop = page.locator(".tp-pop");
    await expect(pop).toBeVisible();
    const [p1, p2] = [await pill.boundingBox(), await pop.boundingBox()];
    expect(Math.abs(p2.x - p1.x)).toBeLessThan(8);                       // lined up with the pill's left edge
    expect(p2.y - (p1.y + p1.height)).toBeGreaterThanOrEqual(0);         // directly below it…
    expect(p2.y - (p1.y + p1.height)).toBeLessThan(24);                  // …by the anchor's small gap, not a card
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the copy button on your own prompt stays lit while you reach for it", async () => {
    // The row holding these buttons hangs BELOW the bubble, outside it, so `:hover` on the message alone went false
    // the moment the pointer set off towards them: they faded to nothing while staying clickable, which reads as
    // buttons that run away. The reach is the test — hovering them is not enough, because that always worked.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const msg = page.locator(".msg.user").first();
    const acts = msg.locator(".umsg-acts");
    const copy = acts.locator('button[aria-label="Copy this message"]');
    await expect(acts).toHaveCSS("opacity", "0");
    await msg.hover();
    // Over the bubble they show in full, as the time beside them does.
    await expect(acts).toHaveCSS("opacity", "1");
    // Now leave the message for the buttons, which is where it broke.
    await copy.hover();
    await expect(acts).toHaveCSS("opacity", "1");
    // The timestamp shares the row with them and is a third of it, so crossing it must not count as leaving either.
    await msg.locator(".mrow .time").hover();
    await expect(acts).toHaveCSS("opacity", "1");
    await copy.click();
    await expect(msg.locator(".umsg-acts svg")).toHaveCount(2);   // still there, and the tick swapped in
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a run whose tab is still open gets its composer, not a resume", async () => {
    // The distinction is the tab, not the status: two ways to continue one run is one too many.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await expect(page.locator(".composer")).toBeVisible();
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the session's ⋮ floats over the messages, and the column keeps out from under it ---

const WORDS = "a longer cell of words that wraps";
const WIDE_TABLE = "The figures.\n\n| Region | What happened in it | What is planned next | Who owns it |\n|---|---|---|---|\n" +
    ["North", "South", "East", "West"].map((r) => `| ${r} | ${WORDS} | ${WORDS} | Team ${r} |`).join("\n") + "\n\n" +
    Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1} after the table, long enough to fill the line and wrap in the column.`).join("\n\n");
/** A session whose reply is a table as wide as the column, with enough under it to scroll its header row up to the ⋮. */
async function openWideTable(width) {
    const { page, errors } = await open({ width, height: 800 });
    await page.evaluate((summary) => {
        const f = globalThis.__chatFake, h = "f0110416";
        f.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Quarterly figures" });
        const emit = (e) => f.emit("laptop:" + h, { id: h, ts: Date.now(), save: true, session: { hash: h, turn: 0 }, ...e });
        emit({ kind: "agent", task: "Quarterly figures", model: "fake", maxSteps: 10 });
        emit({ kind: "agent-result", steps: 1, hitCap: false, summary });
    }, WIDE_TABLE);
    await page.goto(server.url + "#/s/laptop%3Af0110416");
    await page.locator(".md-table").waitFor();
    return { page, errors };
}
/** Scroll the table's header row to 14px under the transcript's top, which is level with the ⋮. */
async function headerToTheTop(page) {
    await expect.poll(() => page.evaluate(() => {
        const s = document.querySelector(".chat-transcript");
        const off = () => document.querySelector(".md-table tr").getBoundingClientRect().top - s.getBoundingClientRect().top - 14;
        s.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
        s.scrollTop += off();
        return Math.abs(off()) <= 1;
    })).toBe(true);
}
/** The boxes that share the pane's top and foot. `barred` is the transcript's scrollbar, which the foot does not have. */
const cornerBoxes = (page) => page.evaluate(() => {
    const box = (sel) => document.querySelector(sel)?.getBoundingClientRect().toJSON() ?? null;
    const t = document.querySelector(".chat-transcript");
    return { main: box(".chat-main"), btn: box(".chat-more-corner .hbtn"), col: box(".chat-transcript > div"), wrap: box(".md-table-wrap"), head: box(".md-table tr"),
        foot: box(".composer-row") ?? box(".chat-resume") ?? box(".chat-notab") ?? box(".chat-readonly"), barred: t.offsetWidth - t.clientWidth };
});
/** The same boxes with the class the room hangs on taken off and put back: what the pane draws with no room kept. */
async function withoutTheRoom(page) {
    await page.evaluate(() => document.querySelector(".chat-main").classList.remove("has-corner"));
    const boxes = await cornerBoxes(page);
    await page.evaluate(() => document.querySelector(".chat-main").classList.add("has-corner"));
    return boxes;
}
/** In a pane that makes room, what stands at the foot has the column's edges (the scrollbar apart). A wide pane draws it
 *  narrower than the column, and the control below holds that unchanged. */
function expectFootInLine(b, what = "the box") {
    expect(Math.abs(b.foot.left - b.col.left), `${what} starts where the column does`).toBeLessThanOrEqual(1);
    expect(Math.abs(b.foot.right - b.barred - b.col.right), `${what} ends where it does`).toBeLessThanOrEqual(1);
}
/** The ⋮ lies on neither the column nor the table, and a press at the header row's right end reaches the table. */
async function expectClearOfTheCorner(page) {
    const b = await cornerBoxes(page);
    const shown = Math.min(b.head.right, b.wrap.right);
    expect(b.head.top, "the header row is level with the button").toBeLessThan(b.btn.bottom);
    expect(b.col.right, "the column ends before the button").toBeLessThan(b.btn.left);
    expect(shown, "so does what shows of the table").toBeLessThan(b.btn.left);
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".md-table-wrap"), [shown - 2, b.head.top + b.head.height / 2])).toBe(true);
    return b;
}

test("the ⋮ lies on no part of a wide table or its column at 1280 with the files panel open, nor in the narrowest pane", async () => {
    const { page, errors } = await openWideTable(1280);
    await openFilesPanel(page);
    await page.locator(".fp").waitFor();
    await headerToTheTop(page);
    const open1280 = await expectClearOfTheCorner(page);
    expectFootInLine(open1280);
    expect(Math.abs((open1280.col.left - open1280.main.left) - (open1280.main.right - open1280.col.right - open1280.barred)), "the column stays centred").toBeLessThanOrEqual(1);

    const edge = await page.locator(".chat-dock-right > .dock-edge").boundingBox();
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 300);
    await page.mouse.down();
    await page.mouse.move(10, edge.y + 300, { steps: 5 });
    await page.mouse.up();
    await headerToTheTop(page);
    const narrowest = await expectClearOfTheCorner(page);
    expectFootInLine(narrowest);
    expect(narrowest.main.width, "the panel took all it may").toBeLessThan(open1280.main.width / 2);
    const bare = await withoutTheRoom(page);
    expect(Math.abs(narrowest.col.left - bare.col.left), "nothing is on the left to avoid, so the column gives none of it up").toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("a pane with room for the ⋮ already draws the column and the box where they were: 1280 closed, 1600 with the files panel open", async () => {
    for (const [width, panel] of [[1280, false], [1600, true]]) {
        const { page, errors } = await openWideTable(width);
        if (panel) { await openFilesPanel(page); await page.locator(".fp").waitFor(); }
        await headerToTheTop(page);
        const kept = await expectClearOfTheCorner(page), bare = await withoutTheRoom(page);
        for (const name of ["col", "wrap", "head", "foot"]) expect(kept[name], `${name} at ${width}`).toEqual(bare[name]);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("what stands where the composer does keeps the column's edges in a pane that makes room for the ⋮", async () => {
    const noTab = (page) => setBackground(page, CAPPED, { running: 1, waiting: 0, noTab: true });
    for (const [key, bar, arrange] of [[WATCHED, ".chat-readonly"], [CAPPED, ".chat-notab", noTab], [CAPPED, ".chat-resume", beforeDetachedResume]]) {
        const { page, errors } = await open({ width: 1000, height: 800 }, `#/s/${encodeURIComponent(key)}`);
        await arrange?.(page);
        await page.locator(`.chat-main > ${bar}`).waitFor();
        // The second pane is under the width where the two insets differ, so the bar is shifted to stay in line.
        for (const pane of [null, 300]) {
            if (pane) await page.evaluate((w) => { Object.assign(document.querySelector(".chat-main").style, { flex: "none", width: `${w}px` }); }, pane);
            // `.chat-notab` stands beside the composer, so the bar is measured by its own name.
            const b = { ...await cornerBoxes(page), foot: await page.evaluate((sel) => document.querySelector(sel).getBoundingClientRect().toJSON(), `.chat-main > ${bar}`) };
            const at = `${bar} in ${pane ? `a ${pane}px pane` : "the whole pane"}`;
            if (pane) expect(b.main.width, `${at}: the pane took its width`).toBe(pane);
            expect(b.col.right, `${at}: the column ends before the button`).toBeLessThan(b.btn.left);
            expectFootInLine(b, at);
        }
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- pinned sessions: the Pinned section's order, and a row's menu ---

test("desktop: pinned rows are put in order by dragging them or with Alt+arrows, and keep it across a reload", async () => {
    const { page, errors } = await open(DESKTOP);
    const pinnedKeys = () => page.locator(".chat-pinned .chat-row").evaluateAll((els) => els.map((e) => e.dataset.session));
    for (const key of [CHAT, CAPPED, POINTERS]) {
        await page.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`).first().click();
        await page.getByRole("menuitem", { name: "Pin to the top" }).click();
    }
    // A new pin goes on the end, and the section stays in the order pins were made, not in recency.
    await expect.poll(pinnedKeys).toEqual([CHAT, CAPPED, POINTERS]);

    // A mouse drag of the last row to the top: it moves, the others make room, and the release opens nothing.
    const row = (key) => page.locator(`.chat-pinned .chat-row[data-session="${key}"]`);
    await page.waitForFunction(() => !document.querySelector(".chat-pinned").getAnimations({ subtree: true }).some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity));
    const from = await row(POINTERS).boundingBox(), to = await row(CHAT).boundingBox();
    const before = page.url();
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + 40, from.y + from.height / 2 + (to.y - 4 - from.y) * i / 8);
    await expect(page.locator(".chat-pinned .chat-row-wrap.dragging")).toHaveCount(1);
    await page.mouse.up();
    await expect.poll(pinnedKeys).toEqual([POINTERS, CHAT, CAPPED]);
    await expect(page.locator(".chat-pinned .chat-row-wrap[style*=translate]")).toHaveCount(0);
    expect(page.url()).toBe(before);

    // A plain click still opens the chat.
    await row(CHAT).click();
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(CHAT)));

    // The keyboard: Alt+ArrowDown moves the focused row and keeps the focus on it.
    await row(POINTERS).focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect.poll(pinnedKeys).toEqual([CHAT, POINTERS, CAPPED]);
    await expect(row(POINTERS)).toBeFocused();
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("Alt+ArrowUp");   // already first: nothing moves
    await expect.poll(pinnedKeys).toEqual([POINTERS, CHAT, CAPPED]);

    // A device pref: a reload keeps it.
    await page.reload();
    await expect.poll(pinnedKeys).toEqual([POINTERS, CHAT, CAPPED]);
    expect(errors).toEqual([]);
    await page.close();
});

test("phone (touch): a long press lifts a pinned row for a drag, and a quick swipe over the rows still scrolls @mobile", async () => {
    const ctx = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    await ctx.addInitScript((pins) => { try { localStorage.setItem("wml-chat:view.pinned", JSON.stringify(pins)); } catch { /* no storage */ } }, [CHAT, CAPPED, POINTERS]);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.goto(server.url);
        const pinnedKeys = () => page.locator(".chat-pinned .chat-row").evaluateAll((els) => els.map((e) => e.dataset.session));
        await expect.poll(pinnedKeys).toEqual([CHAT, CAPPED, POINTERS]);
        await page.waitForFunction(() => !document.querySelector(".chat-pinned").getAnimations({ subtree: true }).some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity));
        // Real touch input, through the browser's own gesture pipeline: a tap() would never hold, and a pointer
        // event dispatched by hand would never scroll.
        const cdp = await ctx.newCDPSession(page);
        const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
        const box = async (key) => page.locator(`.chat-pinned .chat-row[data-session="${key}"]`).boundingBox();
        // Every row the gesture ever lifted, so a lift that came and went between two polls is still seen.
        await page.evaluate(() => {
            window.__lifted = 0;
            new MutationObserver(() => { if (document.querySelector(".chat-pinned .chat-row-wrap.dragging")) window.__lifted++; })
                .observe(document.querySelector(".chat-pinned"), { subtree: true, attributes: true, attributeFilter: ["class"] });
        });

        // A QUICK SWIPE is a scroll, never a lift: the finger is moving before the long press could land.
        const scroller = page.locator(".chat-list-scroll");
        const top0 = await scroller.evaluate((e) => e.scrollTop);
        const from = await box(CAPPED);
        await touch("touchStart", from.x + 60, from.y + from.height / 2);
        for (let i = 1; i <= 8; i++) await touch("touchMove", from.x + 60, from.y + from.height / 2 - i * 25);
        await touch("touchEnd");
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => window.__lifted)).toBe(0);
        expect(await pinnedKeys()).toEqual([CHAT, CAPPED, POINTERS]);
        const scrolls = await scroller.evaluate((e) => e.scrollHeight > e.clientHeight);
        if (scrolls) expect(await scroller.evaluate((e) => e.scrollTop)).toBeGreaterThan(top0);
        // THE LIST MUST BE STILL before the press. A touch on a list the swipe's fling is still moving stops the fling
        // and starts no press, in the browser as on a phone: measured, every lift came LONG_PRESS_MS (+1 to 3 ms) after
        // the touch, a press during the fling never lifted at all, and the lift landed 4 of 10 times after the swipe
        // against 10 of 10 without it. A fixed wait was a guess at when the fling ends; this waits for it, and fails
        // if the list never comes to rest.
        const still = () => scroller.evaluate((e) => new Promise((resolve) => {
            const t0 = performance.now();
            let top = e.scrollTop, since = t0;
            const tick = () => {
                const now = performance.now();
                if (e.scrollTop !== top) { top = e.scrollTop; since = now; }
                if (now - since >= 200) resolve(true);
                else if (now - t0 >= 3000) resolve(false);
                else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        }));
        expect(await still(), "the list came to rest after the swipe").toBe(true);
        await scroller.evaluate((e) => { e.scrollTop = 0; });
        expect(await still(), "the list is still at the top").toBe(true);

        // A LONG PRESS lifts the row, and the drag that follows moves it, not the list.
        const last = await box(POINTERS), first = await box(CHAT);
        await touch("touchStart", last.x + 60, last.y + last.height / 2);
        await page.waitForTimeout(500);
        await expect(page.locator(".chat-pinned .chat-row-wrap.dragging")).toHaveCount(1);
        // Counted from the lift on, as scroll EVENTS: a fling left over from the swipe above may still be landing
        // before this, and a scrollTop compared across it was flaky by a pixel.
        await scroller.evaluate((e) => { window.__scrolled = 0; e.addEventListener("scroll", () => window.__scrolled++); });
        const steps = 8, dist = first.y - 4 - last.y;
        for (let i = 1; i <= steps; i++) await touch("touchMove", last.x + 60, last.y + last.height / 2 + dist * i / steps);
        expect(await page.evaluate(() => window.__scrolled)).toBe(0);
        await touch("touchEnd");
        await expect.poll(pinnedKeys).toEqual([POINTERS, CHAT, CAPPED]);
        // The release opened nothing.
        await expect(page.locator(".chat-pinned .chat-row.active")).toHaveCount(0);
        expect(errors).toEqual([]);
    } finally {
        await ctx.close();
    }
});

test("desktop: a row's menu pins a session to the top, and deletes one only after asking", async () => {
    const { page, errors } = await open(DESKTOP);
    const menuOf = (key) => page.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`);
    // Pin: the session moves out of its runtime's group into Pinned, and a reload keeps it there (a device pref).
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Pin to the top" }).click();
    await expect(page.locator(".chat-pinned").locator(`.chat-row[data-session="${CHAT}"]`)).toBeVisible();
    await expect(page.locator(".chat-group:not(.chat-pinned)").locator(`.chat-row[data-session="${CHAT}"]`)).toHaveCount(0);
    // …and the RUNTIME is told, because its pin is the one that keeps the session from being expired or evicted.
    await expect.poll(async () => (await commands(page)).find((c) => c.type === "session.pin")).toMatchObject({ pinned: true, session: { hash: CHAT.split(":")[1] } });
    await page.reload();
    await expect(page.locator(".chat-pinned").locator(`.chat-row[data-session="${CHAT}"]`)).toBeVisible();

    // A runtime past its pin limit refuses, says so, and the list does not keep a pin the runtime would not.
    await page.evaluate(() => { globalThis.__chatFake.handlers["session.pin"] = () => ({ ok: false, error: { code: "conflict", message: "at most 100 sessions can be pinned; unpin one first" } }); });
    await menuOf(CAPPED).click();
    await page.getByRole("menuitem", { name: "Pin to the top" }).click();
    await expect(page.locator(".chat-notice.error")).toContainText("at most 100 sessions can be pinned");
    await expect(page.locator(".chat-pinned").locator(`.chat-row[data-session="${CAPPED}"]`)).toHaveCount(0);
    await page.evaluate(() => { delete globalThis.__chatFake.handlers["session.pin"]; });

    // Rename: the runtime's title, so what the row shows is what the runtime stored, after its upsert.
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    const field = page.getByRole("textbox", { name: "Session name" });
    await expect(field).toBeFocused();
    await expect(page.locator(".chat-dialog-hint")).toHaveText("Clear to let the model name it.");
    await field.fill("  KV   cache sizing  ");
    await field.press("Enter");
    await expect.poll(async () => (await commands(page)).find((c) => c.type === "session.rename")).toMatchObject({ title: "  KV   cache sizing  " });
    await expect(page.locator(`.chat-row[data-session="${CHAT}"] .row-title`)).toHaveText("KV cache sizing");

    // A runtime this device may only watch offers no delete.
    await menuOf(WATCHED).click();
    await expect(page.getByRole("menuitem", { name: "Delete…" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Delete asks first; Cancel sends nothing.
    await menuOf(CAPPED).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText("Plot the fare prices");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await commands(page)).filter((c) => c.type === "session.delete")).toEqual([]);
    // Confirmed, the RUNTIME deletes it and the row goes because the runtime said so.
    await menuOf(CAPPED).click();
    await page.getByRole("menuitem", { name: "Delete…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(row(page, CAPPED)).toHaveCount(0);
    expect((await commands(page)).filter((c) => c.type === "session.delete").map((c) => c.session.hash)).toEqual(["c0ffee12"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the list shows the last month, and the search page holds every session with its date", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const list = page.locator(".chat-list");
    await expect(list.locator(".chat-row", { hasText: "Tokyo in four days" })).toHaveCount(0);
    await expect(list.locator(".chat-older-n")).toHaveText("48");

    // The HEADER's search button, not the runtime's "Older sessions" row: that row carries its runtime into the
    // device filter (its own test below), and this one is about the page holding every session there is.
    await list.getByRole("button", { name: "Search sessions" }).click();
    const search = page.locator(".chat-search");
    await expect(search.locator("input")).toBeFocused();
    await expect(search.locator(".chat-search-row")).toHaveCount(40);
    await expect(search.locator(".chat-search-row").first().locator(".chat-search-date")).toHaveText(/\S/);
    const toEnd = () => search.locator(".chat-sheet-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await toEnd();
    await expect(search.locator(".chat-search-row")).toHaveCount(56);
    // Past what the page holds, the runtime's ARCHIVE: asked for a page at a time, and each of its rows marked.
    await expect(async () => { await toEnd(); expect(await search.locator(".chat-search-row").count()).toBe(86); }).toPass();
    await expect(search.locator(".chat-search-arch")).toHaveCount(30);
    // A runtime whose archive folder lost its permission says so at the foot: search still works, the copy is paused.
    await expect(search.locator(".chat-search-foot")).toContainText("Reconnect Work laptop's archive folder");
    await expect(search.locator(".chat-search-foot")).toContainText("2 months are not yet copied");
    expect((await commands(page)).some((c) => c.type === "sessions.list")).toBe(true);

    // A search matches the PAGE a run is on, not only its title, and reaches months back.
    await search.locator("input").fill("flights");
    await expect(search.locator(".chat-search-row")).toHaveCount(3);
    // …and into the archive, once typing pauses: 4 listed, 3 archived.
    await search.locator("input").fill("tokyo");
    await expect(search.locator(".chat-search-row")).toHaveCount(7);
    // A word only an archived session's ANSWER holds is found by the runtime, with the snippet that says why.
    await search.locator("input").fill("gluten");
    await expect(search.locator(".chat-search-row")).toHaveCount(2);
    await expect(search.locator(".chat-search-snip mark").first()).toHaveText("gluten");
    // Opening an archived row brings it back first, and then it is an ordinary session.
    await search.locator(".chat-search-row").first().click();
    await expect.poll(async () => (await commands(page)).some((c) => c.type === "session.unarchive")).toBe(true);
    await expect(page.locator(".chat-lede-title")).toHaveText("Why does my sourdough collapse? (again)");
    await page.getByRole("button", { name: "Search sessions" }).first().click();
    // Escape closes it from anywhere on the page, not only from inside the box.
    await search.locator(".chat-search-label").click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".chat-search")).toHaveCount(0);
    await page.getByRole("button", { name: "Search sessions" }).first().click();
    await page.locator(".chat-search input").fill("tokyo");
    // Opening one puts the search page away.
    await search.locator(".chat-search-row").first().click();
    await expect(page.locator(".chat-search")).toHaveCount(0);
    await expect(page.locator(".chat-lede-title")).toHaveText("Tokyo in four days");
    expect(errors).toEqual([]);
    await page.close();
});

test("a runtime's older sessions open in place, and the way past them carries that device", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const list = page.locator(".chat-list");

    // UNDER THE RUNTIME, not at the foot of the whole list: the row counts that runtime's own history, so it is
    // inside the group whose heading names the machine, and a runtime with nothing older has no row at all.
    // Matched by its own HEADING, not by its text: "Needs you" holds a row that names the machine too, so a
    // hasText match lands on that group instead and quietly asserts nothing.
    const groupOf = (name) => list.locator(".chat-group").filter({ has: page.locator(".chat-rt", { hasText: name }) });
    await expect(groupOf("Work laptop").locator(".chat-older-n")).toHaveText("48");
    await expect(groupOf("Desk PC").locator(".chat-older")).toHaveCount(0);

    // IT OPENS IN PLACE. These sessions are already here — the index holds them and the list is simply not reaching
    // back far enough — so sending the reader to another view to look at a row five pixels away was a round trip to
    // nowhere.
    const laptop = groupOf("Work laptop");
    // Beside the counter the way out is a GLYPH, with its words in a tooltip and an accessible name, and it ARRIVES
    // WITH THE POINTER on the line it belongs to — permanently visible it was a third mark on the quietest line in
    // the group. It is also the size of the row's own `⋮`, since the two sit in one column an inch apart.
    const search = laptop.getByRole("button", { name: "Search all history on Work laptop" });
    await expect(search.locator(".tt-pop")).toHaveCount(1);
    await expect(search).toHaveCSS("opacity", "0");
    await laptop.locator(".chat-older").hover();
    await expect(search).toHaveCSS("opacity", "1");
    const [sBox, mBox] = [await search.boundingBox(), await laptop.locator(".chat-row-more").first().boundingBox()];
    expect([sBox.width, sBox.height]).toEqual([mBox.width, mBox.height]);

    const rows = () => laptop.locator(".chat-row-wrap").count();
    const before = await rows();
    await laptop.getByRole("button", { name: /^48 older$/ }).click();
    expect(await rows()).toBe(before + 10);
    await expect(laptop.locator(".chat-older-n")).toHaveText("38");
    await expect(page.locator(".chat-search")).toHaveCount(0, "and nothing navigated");
    // The rows that just arrived say so, once: the line is at the BOTTOM of the group, so the press moves nothing
    // within sight unless they do.
    await expect(laptop.locator(".chat-row-wrap.revealed")).toHaveCount(10);

    // And the way past what is held CARRIES its runtime: the search page opens already filtered to it, so finding
    // the session you were just looking at does not mean naming the device again under the heading that had just
    // named it. It appears once the reader has shown they are looking backwards, which is also the only point at
    // which "search all of this one's history" is the question — before that the line answers it.
    // Beside the counter it is a GLYPH, with its words in a tooltip and an accessible name; they become visible only
    // when it is the last control on the line, which is what stops a lone magnifying glass being unnameable. And it
    // is the size of the row's own `⋮`, since the two sit in one column an inch apart.
    await search.click();
    const devices = page.locator(".chat-search-devices");
    await expect(devices.getByRole("button", { name: "Work laptop" })).toHaveAttribute("aria-pressed", "true");
    await expect(devices.getByRole("button", { name: "All devices" })).toHaveAttribute("aria-pressed", "false");

    // The HEADER's search button asks about everything, and never inherits whichever row was clicked last.
    await list.getByRole("button", { name: "Search sessions" }).click();
    await expect(devices.getByRole("button", { name: "All devices" })).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
    await page.close();
});

test("one session, one menu: the list's dots and the chat's offer the same things", async () => {
    // These drifted into two sets for the same object — the list's offered pin, rename and delete, the chat's
    // offered look, export and copy — so which options existed depended on which corner you had clicked. The phone
    // had one sheet for both (mobile/src/session-actions.tsx); this keeps the page from drifting back.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const labels = async (sel) => page.locator(`${sel} .chat-menu-item .chat-menu-label`)
        .evaluateAll((els) => els.map((e) => e.firstChild?.textContent?.trim()));

    await page.locator(".chat-row-more").first().click();
    expect(await labels(".chat-row-menu")).toEqual(["Summary", "Pin to the top", "Add to group…", "Rename…", "Look at the page", "Copy session id", "Delete…"]);
    await page.keyboard.press("Escape");

    // The open session's menu: the same list, plus the one thing that can only be done where a transcript is held.
    await row(page, WAITING).click();
    await page.locator(".chat-head-more").first().click();
    // (Files is the open session's alone: the runtime has given it a file count, and the panel is a page-level thing.)
    expect(await labels(".chat-head-menu")).toEqual(["Summary", "Files", "Pin to the top", "Add to group…", "Rename…", "Look at the page", "Export chat…", "Copy session id", "Delete…"]);
    // CALM VIEW IS NOT AMONG THEM. It is how the page reads, not something done to this session, and it lives in the
    // gear with the other page-wide choices — it used to be here too, behind a condition on the window's width.
    await expect(page.locator(".chat-head-menu")).not.toContainText("Calm view");
    expect(errors).toEqual([]);
    await page.close();
});

test("Summary opens the session's summary page from a row's menu and from the open session's, over the transcript on a phone", async () => {
    // docs/spec/SESSION_SUMMARY.md: the page reads the index row live, draws a line only where a source answers it,
    // and on a phone is a dismissable overlay that leaves the transcript where it was.
    const { page, errors } = await open(DESKTOP);
    const lineOf = (field) => page.locator(`.sum-line[data-field="${field}"] dd`);
    await page.locator(`.chat-row-wrap:has(.chat-row[data-session="${WAITING}"]) .chat-row-more`).first().click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    const dialog = page.getByRole("dialog", { name: "Cheapest AMS → LIS fare" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".sum-hash-id")).toHaveText(WAITING.split(":")[1]);
    await expect(lineOf("state")).toHaveText("waiting on you");
    await expect(lineOf("asks")).toHaveText("1 pending");
    await expect(lineOf("model")).toHaveText("qwen3:32b");
    await expect(lineOf("tab")).toContainText("flights.example");
    // The tabs not built yet each say what they will hold, in one line.
    await dialog.getByRole("tab", { name: "Files" }).click();
    await expect(dialog.locator(".sum-empty")).toHaveText(/files/i);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.close();

    // A phone: the open session's ⋮, the page over the transcript, and closing it leaves the transcript as it was.
    const phone = await open(PHONE, `#s=${encodeURIComponent(WAITING)}`);
    const p = phone.page;
    await expect(p.locator(".chat-head-more").first()).toBeVisible();
    const at = p.url();
    await p.locator(".chat-head-more").first().click();
    await p.getByRole("menuitem", { name: "Summary" }).click();
    const sheet = p.getByRole("dialog", { name: "Cheapest AMS → LIS fare" });
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
    // The page has an address now (`s/<key>/summary`, SESSION_SUMMARY.md): closing it puts the session's back, and the
    // transcript under it never moved.
    await expect.poll(() => p.url(), { message: "closing the summary returns the address to the session's" }).toBe(at);
    await expect(p.locator(".chat-transcript")).toBeVisible();
    expect([...errors, ...phone.errors]).toEqual([]);
    await p.close();
});

/**
 * Hover `trigger`, wait for the cursor tip, and return what is drawn at the tip's centre: true when it is the tip.
 * The tip has `pointer-events: none`, which `elementFromPoint` skips, so it is switched on for the one probe.
 */
async function tipIsOnTop(page, trigger) {
    await trigger.hover();
    const tip = page.locator(".cursor-tip").last();
    await expect(tip).toBeVisible();
    return tip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        el.style.pointerEvents = "auto";
        const hit = el.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        el.style.pointerEvents = "";
        return !!hit && el.contains(hit);
    });
}

test("a cursor tip paints over the dialog and the popover it was hovered in", async () => {
    // The tip was under the modal: `.chat .cursor-tip { z-index: 70 }` outranked the tip's own layer and sat below the
    // backdrop's 80, so the "Pick a tab" (i) opened its tip behind the card.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await page.locator(".chat-lede-sub .chat-pagepick-go").click();
    const dialog = page.getByRole("dialog", { name: "Pick a tab" });
    await expect(dialog).toBeVisible();
    expect(await tipIsOnTop(page, dialog.getByRole("button", { name: "What carries over" })), "the (i) tip over the dialog").toBe(true);
    // The tab picker's list is a popover inside the dialog; a row's host has the full address as its tip.
    await dialog.locator(".tp-pill-tab").click();
    const host = page.locator(".tp-list .tp-host").first();
    await expect(host).toBeVisible();
    expect(await tipIsOnTop(page, host), "a tab row's address tip over the picker's list").toBe(true);
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
    await page.close();
});

test("the session summary fits the window and scrolls inside it, on a phone and on a desktop", async () => {
    // It was the generic `wide` card (520px) with no height bound: the resources tab ran off a phone's screen and
    // could not be scrolled to its Close.
    for (const [vp, minWidth] of [[PHONE, PHONE.width - 32], [DESKTOP, 700]]) {
        const { page, errors } = await open(vp, `#s=${encodeURIComponent(WAITING)}`);
        await page.locator(".chat-head-more").first().click();
        await page.getByRole("menuitem", { name: "Summary" }).click();
        const dialog = page.getByRole("dialog", { name: "Cheapest AMS → LIS fare" });
        await expect(dialog).toBeVisible();
        await dialog.getByRole("tab", { name: "Resources" }).click();
        const box = await dialog.evaluate((el) => {
            const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, overflowY: cs.overflowY, transform: cs.transform };
        });
        // The card is `overflow: hidden`; the scroller is the page inside it (sidebar.css, `.chat-dialog > .sum-page`).
        const page_ = dialog.locator(".sum-page");
        const scroller = await page_.evaluate((el) => getComputedStyle(el).overflowY);
        const label = `${vp.width}x${vp.height}`;
        expect(box.top, `${label}: the card's top is on screen`).toBeGreaterThanOrEqual(0);
        expect(box.bottom, `${label}: the card's foot is on screen`).toBeLessThanOrEqual(vp.height);
        expect(box.left, `${label}: the card's left edge is on screen`).toBeGreaterThanOrEqual(0);
        expect(box.right, `${label}: the card's right edge is on screen`).toBeLessThanOrEqual(vp.width);
        expect(box.width, `${label}: the card is not squashed to the generic dialog's width`).toBeGreaterThanOrEqual(minWidth);
        expect(box.overflowY, `${label}: the card itself does not scroll, so its scrollbar cannot sit on its rounded edge`).toBe("hidden");
        expect(scroller, `${label}: the page inside the card scrolls when it is taller than the window`).toBe("auto");
        // A transform makes the card the containing block of the pickers' fixed popovers (sidebar.css, `.chat-dialog`).
        expect(box.transform, `${label}: no transform on the card`).toBe("none");
        // Squeeze the window under the card's content: its Close is still reachable by scrolling the page inside the card.
        await page.setViewportSize({ width: vp.width, height: 240 });
        // The card must actually overflow at this height, or the scroll below proves nothing.
        const overflows = await page_.evaluate((el) => el.scrollHeight > el.clientHeight);
        expect(overflows, `${label} squeezed to 240px: the page's content is taller than its box, so it scrolls`).toBe(true);
        const close = dialog.getByRole("button", { name: "Close" });
        await close.scrollIntoViewIfNeeded();
        await expect(close).toBeInViewport();
        const fits = await dialog.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight);
        expect(fits, `${label} squeezed to 240px: the card stays inside the window`).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- the session summary's usage chart: the hover overlay lies on the plot at the measured width ---

test("the usage chart's hover overlay lies on its plot at a desktop's width", async () => {
    // The chart is drawn 1:1 at its measured width and the overlay is placed in percent of THAT width. Placed in the default
    // 320-unit width (`VB_W`) it would cover only the left part of a 700px+ plot; jsdom has no ResizeObserver, so only a
    // browser can tell. The gridlines span exactly the plot's left..right.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    await page.locator(".chat-head-more").first().click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("tab", { name: "Usage" }).click();
    const plot = dialog.locator(".sum-chart .sum-plot");
    await expect(plot).toBeVisible();
    // Wait for the ResizeObserver to widen the figure past the 320 default.
    await expect.poll(() => dialog.locator(".sum-chart svg").evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(500);
    const r = await dialog.locator(".sum-chart").evaluate((el) => {
        const g = [...el.querySelectorAll("line.sum-grid")].map((l) => l.getBoundingClientRect());
        const o = el.querySelector(".sum-plot").getBoundingClientRect();
        return { gl: Math.min(...g.map((x) => x.left)), gr: Math.max(...g.map((x) => x.right)), ol: o.left, or: o.right };
    });
    expect(Math.abs(r.ol - r.gl), "the overlay's left edge is on the plot's left edge").toBeLessThanOrEqual(2);
    expect(Math.abs(r.or - r.gr), "the overlay's right edge is on the plot's right edge").toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
    await page.close();
});

test("a thing that cannot be done stays on the menu and says why, in words, not a tooltip", async () => {
    // Dropping the row taught nothing and made the menu a different shape every time; a greyed row with a tooltip
    // would be worse again, since a disabled control is not hoverable and a phone has no hover at all. So the reason
    // is a second line, and `aria-disabled` keeps the row in the tab order to be read.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const dots = page.locator(".chat-row-more");
    await dots.nth((await dots.count()) - 1).click();
    const look = page.locator(".chat-row-menu .chat-menu-item", { hasText: "Look at the page" });
    await expect(look).toHaveAttribute("aria-disabled", "true");
    await expect(look.locator(".chat-menu-note")).toHaveText(/not on a tab/);
    // And it does nothing when pressed, rather than being merely painted grey. FORCED, because Playwright honours
    // `aria-disabled` and will not click it otherwise — which is itself the evidence that the row is properly
    // marked rather than just dimmed. The menu staying open is what says no handler ran.
    await look.click({ force: true });
    await expect(page.locator(".chat-row-menu")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the attention list: an inbox above the gear, problems counted, each said for where it is fixed, suggestions dismissable", async () => {
    const { page, errors } = await open(DESKTOP);
    // Two problems (the laptop's lapsed archive folder, the box's code this page does not know) and one suggestion.
    const btn = page.locator(".chat-list-foot .chat-att-btn");
    await expect(btn).toContainText("Needs attention");
    await expect(btn.locator(".chat-att-n")).toHaveText("2");
    await btn.click();
    const sheet = page.getByRole("main", { name: "Needs attention" });
    const items = sheet.locator(".chat-att-item");
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText("The archive folder needs reconnecting");
    // Neither runtime's settings can be changed from here, so each says where it is fixed rather than offering a button.
    await expect(items.nth(0)).toContainText("It is fixed on Work laptop.");
    await expect(sheet.locator(".chat-att-fix")).toHaveCount(0);
    await expect(sheet).toContainText("does not know");
    const tip = items.filter({ hasText: "No utility model" });
    await tip.getByRole("button", { name: "Dismiss" }).click();
    await expect(items).toHaveCount(2);
    // Dismissed on this device: it stays away after a reload, and the count never included it. The list is in the
    // address (#/attention), so the reload reopens it rather than needing the button again.
    await page.reload();
    await expect(page).toHaveURL(/#\/attention$/);
    await expect(items).toHaveCount(2);
    await expect(btn.locator(".chat-att-n")).toHaveText("2");
    // Off any tooltip first: a first Escape over one only mutes it.
    await page.mouse.move(600, 300);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a tab group folds from its heading, starts as the browser's strip has it, and stays as it was left", async () => {
    const { page, errors } = await open(DESKTOP);
    // Folded in the browser's own strip: the picker starts it folded, its tabs out of the list and out of the arrows' way.
    await page.evaluate(() => { globalThis.__chatFake.tabGroups[0].collapsed = true; });
    const pill = page.getByRole("button", { name: /^Where it runs/ });
    await pill.click();
    const list = page.getByRole("listbox", { name: "Where it runs" });
    const research = list.getByRole("button", { name: /^Research, 2 tabs/ });
    await expect(research).toHaveAttribute("aria-expanded", "false");
    await expect(list.getByRole("option", { name: /Tables — API reference/ })).toHaveCount(0);
    // Typing opens every group: a match inside a fold is still found.
    await list.getByRole("searchbox", { name: "Filter tabs" }).fill("Tables");
    await expect(list.getByRole("option", { name: /Tables — API reference/ })).toHaveCount(1);
    await list.getByRole("searchbox", { name: "Filter tabs" }).fill("");
    // A click opens it, and the choice is this device's from then on, over the browser's.
    await research.click();
    await expect(research).toHaveAttribute("aria-expanded", "true");
    await expect(list.getByRole("option", { name: /Tables — API reference/ })).toHaveCount(1);
    // The arm: a line in the group's colour beside its tabs.
    expect(await list.locator(".tp-grp").first().evaluate((el) => getComputedStyle(el, "::before").backgroundColor)).toBe("rgb(138, 180, 248)");
    await page.reload();
    await page.evaluate(() => { globalThis.__chatFake.tabGroups[0].collapsed = true; });
    await pill.click();
    await expect(research).toHaveAttribute("aria-expanded", "true");
    await research.click();
    await expect(research).toHaveAttribute("aria-expanded", "false");
    expect(errors).toEqual([]);
    await page.close();
});

test("a chosen tab that closes is never swapped for another: the pill says so and starting waits for a new pick", async () => {
    const { page, errors } = await open(DESKTOP);
    const box = page.locator(".chat-start-box textarea");
    const pill = page.getByRole("button", { name: /^Where it runs/ });
    const list = page.getByRole("listbox", { name: "Where it runs" });
    const close = (title) => page.evaluate((t) => { const f = globalThis.__chatFake; f.tabs = f.tabs.filter((x) => x.title !== t); }, title);
    const starts = async () => (await commands(page)).filter((c) => c.type === "agent.start");

    // Chosen, then closed before the list is next asked for: the refresh keeps the choice and says it closed. It used
    // to move to the tab in front, which would have started the run on a page nobody picked.
    await pill.click();
    await list.getByRole("option", { name: /Your cart/ }).click();
    await expect(pill).toContainText("Your cart");
    await close("Your cart");
    await pill.click();
    await page.keyboard.press("Escape");
    await expect(pill).toContainText("That tab closed");
    await box.fill("check out");
    await box.press("Enter");
    await expect(page.locator(".chat-start-send")).toBeDisabled();
    expect(await starts()).toEqual([]);

    // Closed while the list is OPEN: the row is still there and can be picked, and the runtime refuses the start
    // rather than running it elsewhere. What was typed stays, to be sent again.
    await pill.click();
    await expect(list.getByRole("option", { name: /Inbox/ })).toHaveCount(1);
    await close("Inbox (3)");
    await list.getByRole("option", { name: /Inbox/ }).click();
    await box.press("Enter");
    await expect.poll(async () => (await starts()).length).toBe(1);
    await expect(page.locator(".chat-start-box textarea")).toHaveValue("check out");
    await expect(page).not.toHaveURL(/#\/s\//);
    // Picking a tab that is open starts there, and only there.
    await pill.click();
    await list.getByRole("option", { name: /Flights AMS/ }).click();
    await box.press("Enter");
    await expect(page).toHaveURL(/#\/s\/laptop%3A/);
    const last = (await starts()).at(-1);
    const flights = await page.evaluate(() => globalThis.__chatFake.tabs.find((t) => /Flights/.test(t.title)).tabId);
    expect(last.target).toEqual({ kind: "tab", tabId: flights });
    expect(errors).toEqual([]);
    await page.close();
});

test("the box's bottom row and the tray each fit one line at the start box's full width, however long the tab title and the model name", async () => {
    const { page } = await open({ width: 1280, height: 800 });
    await page.evaluate(() => {
        const f = globalThis.__chatFake;
        f.tabs[0].title = "Verify TLS certificates, instead of disabling verification for the whole session, by default";
        f.models[0].id = "qwen3.8-flash-next-extra-long-name:vision";
    });
    // The page asked before the names changed: switch kinds to ask again.
    await pickKind(page, "Chat");
    await pickKind(page, "Agent");
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toContainText("Verify TLS");
    for (const row of [".chat-start-foot", ".chat-start-tray-row"]) {
        const tops = await page.locator(`${row} > *`).evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).position !== "fixed").map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)));
        expect(Math.max(...tops) - Math.min(...tops), `${row} items' centres: ${tops.join(", ")}`).toBeLessThanOrEqual(4);
    }
    await page.close();
});

// --- a picker's scrollbar never moves its text, and takes no room beside the rows ---
//
// A list long enough to scroll draws a scrollbar, and filtering it short takes the scrollbar away. The bar lives in the
// popup's right-hand padding (`.tp-list`), so the rows are the popup's inner width with a bar or without one: nothing
// shifts, the rows above the list end where its rows end, and no empty strip sits beside the rows. Every picker that
// uses `.tp-list` is measured: Model and Where it runs (rows above the list, filtered short), Kind and Device (short
// lists that must keep their width).

/** A page in a browser that draws CLASSIC scrollbars: headless Chromium hides them (`--hide-scrollbars`), and a hidden
 *  scrollbar takes no room, so it cannot show a shift. The list's bar is a styled `::-webkit-scrollbar`, which is never
 *  an overlay bar, so it has width on macOS too; `scrolls` asserts that before anything is compared. */
async function openWithScrollbars(viewport) {
    const own = await chromium.launch({ channel: "chromium", ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--disable-features=OverlayScrollbar"] });
    const page = await own.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    const close = page.close.bind(page);
    page.close = async () => { await close(); await own.close(); };
    return { page, errors };
}

/** Make the start page ask its runtime for models and tabs again, by moving to the other device and back. */
async function askAgain(page) {
    const devicePill = page.getByRole("button", { name: /^Device:/ });
    await devicePill.click();
    await page.getByRole("listbox", { name: "Device" }).getByRole("option", { name: /^Desk PC/ }).click();
    await devicePill.click();
    await page.getByRole("listbox", { name: "Device" }).getByRole("option", { name: /^Work laptop/ }).click();
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeVisible();
}

/** The popup's geometry: its box, the right edge of its CONTENT (inside its padding), the list's bar width, and the
 *  right edge of every row inside the list and of every row above it. */
function measurePop(pop) {
    return pop.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const list = el.querySelector(".tp-list");
        const rowRight = (row) => (row.closest(".tp-rowwrap") ?? row).getBoundingClientRect().right;
        const inList = [...list.querySelectorAll(".tp-row")].filter((x) => x.getBoundingClientRect().height > 0);
        const above = [...el.querySelectorAll(".tp-row")].filter((x) => !list.contains(x));
        return {
            left: r.left, width: r.width, contentRight: r.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth),
            bar: list.offsetWidth - list.clientWidth, over: list.scrollHeight > list.clientHeight,
            listRights: inList.map(rowRight), aboveRights: above.map(rowRight),
            texts: Object.fromEntries([...el.querySelectorAll(".tp-title")].map((t) => [t.textContent, t.getBoundingClientRect().left])),
        };
    });
}

/** Every row, in the list or above it, ends at the popup's content edge: no strip reserved beside the rows. */
function expectFlush(m, state) {
    expect(m.listRights.length, `${state}: the list has rows`).toBeGreaterThan(0);
    for (const right of [...m.listRights, ...m.aboveRights]) {
        expect(Math.abs(right - m.contentRight), `${state}: a row ends at ${right}, the popup's content at ${m.contentRight}`).toBeLessThanOrEqual(0.5);
    }
}

/** Open a picker with a LONG list, measure, filter it short, measure again: the bar is real, then gone, and nothing moved. */
async function gutterProbe(page, { pill, listName, filterName, query, rowText }) {
    await pill.click();
    const pop = page.getByRole("listbox", { name: listName });
    await expect(pop).toBeVisible();
    await page.waitForTimeout(400);
    const long = await measurePop(pop);
    // The precondition: a bar that takes no room cannot show a shift, so a 0 here is a failure, never a pass.
    expect(long.bar, "the long list draws a scrollbar that takes room").toBeGreaterThan(0);
    expect(long.over, "the long list scrolls").toBe(true);
    expect(long.aboveRights.length, "there is a row above the list").toBeGreaterThan(0);
    await pop.getByRole("searchbox", { name: filterName }).fill(query);
    await page.waitForTimeout(400);
    const short = await measurePop(pop);
    expect(short.over, "the filtered list does not scroll").toBe(false);
    expectFlush(long, "long");
    expectFlush(short, "short");
    expect(Math.abs(short.left - long.left), `popup left ${long.left} -> ${short.left}`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(short.width - long.width), `popup width ${long.width} -> ${short.width}`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(short.texts[rowText] - long.texts[rowText]), `row text left ${long.texts[rowText]} -> ${short.texts[rowText]}`).toBeLessThanOrEqual(0.5);
}

test("the model picker's rows stay put when filtering takes its scrollbar away, and fill the popup's width", async () => {
    const { page, errors } = await openWithScrollbars(DESKTOP);
    await page.evaluate(() => {
        const f = globalThis.__chatFake;
        for (let i = 0; i < 40; i++) f.models.push({ id: `bulk-model-${String(i).padStart(2, "0")}:7b`, where: "local" });
        f.models.push({ id: "qwen-short:1b", where: "local" });
    });
    await askAgain(page);
    await gutterProbe(page, { pill: page.getByRole("button", { name: /^Model:/ }), listName: "Model", filterName: "Filter models", query: "qwen", rowText: "qwen-short:1b" });
    expect(errors).toEqual([]);
    await page.close();
});

test("the tab picker's rows stay put when filtering takes its scrollbar away, and fill the popup's width", async () => {
    const { page, errors } = await openWithScrollbars(DESKTOP);
    await page.evaluate(() => {
        const f = globalThis.__chatFake;
        for (let i = 0; i < 40; i++) f.tabs.push({ tabId: 100 + i, url: `https://bulk.example/${i}`, title: `Bulk tab ${i}`, active: false, windowId: 1, index: 10 + i, groupId: 5 });
        f.tabs.push({ tabId: 200, url: "https://zeta.example/", title: "Zeta short tab", active: false, windowId: 1, index: 60 });
    });
    await askAgain(page);
    await gutterProbe(page, { pill: page.getByRole("button", { name: /^Where it runs/ }), listName: "Where it runs", filterName: "Filter tabs", query: "Zeta", rowText: "Zeta short tab" });
    expect(errors).toEqual([]);
    await page.close();
});

test("the device picker's short list keeps the popup's full width", async () => {
    const { page, errors } = await openWithScrollbars(DESKTOP);
    for (const [pill, name] of [[/^Device:/, "Device"]]) {
        await page.getByRole("button", { name: pill }).click();
        const pop = page.getByRole("listbox", { name });
        await expect(pop).toBeVisible();
        await page.waitForTimeout(300);
        const m = await measurePop(pop);
        expect(m.over, `${name}: the list does not scroll`).toBe(false);
        expectFlush(m, name);
        await page.keyboard.press("Escape");
        await expect(pop).toBeHidden();
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("the model pill waits as a placeholder of its own size, then arrives like the pills beside it", async () => {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.addInitScript(() => { globalThis.__chatFakeLatencyMs = 700; });
    await page.goto(server.url);
    const wait = page.getByRole("status", { name: "Loading models" });
    await expect(wait).toBeVisible();
    const rowBox = () => page.locator(".chat-start-foot").boundingBox();
    const before = await rowBox();
    const pill = page.getByRole("button", { name: /^Model:/ });
    await expect(pill).toBeVisible();
    await expect(wait).toHaveCount(0);
    await expect(pill).toHaveClass(/tp-pill-in/);
    // The row kept its height: the placeholder held the pill's place.
    expect(Math.abs((await rowBox()).height - before.height)).toBeLessThanOrEqual(1);
    // Away to a session and back: the LIST is remembered, so there is no placeholder to wait behind this time…
    await page.locator(".chat-row").first().click();
    await page.locator(".chat-list .chat-start").click();
    await expect(page.getByRole("status", { name: "Loading models" })).toHaveCount(0);
    // …but it still arrives the way the device and tab pills do. Whether its list had to be fetched is this pill's
    // private business; from outside the row they appear together, and one popping while the others glide is the
    // thing you notice. (This used to assert the opposite, on the reasoning that a cached list is simply there.)
    await expect(pill).toHaveClass(/tp-pill-in/);
    await page.close();
});

// The tab pill fills in the same way, because it sits next to the model pill and used to do something else: a pressable
// pill reading "Loading tabs…", which looks like a CHOSEN value and opens onto an empty list. One row, one idea of what
// "not ready" looks like. Unlike the model list, a tab list is not remembered across a remount — it is what the browser
// has open right now — so this asserts the first load only, and not that a second open skips it.
test("the tab pill waits as the same placeholder as the model pill, rather than as pressable text", async () => {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.addInitScript(() => { globalThis.__chatFakeLatencyMs = 700; });
    await page.goto(server.url);

    // Everything that must hold WHILE the pills wait is read in ONE snapshot, polled until it is the waiting state.
    // The fake answers 700 ms after mount, and one retrying assertion after another (five round trips on a loaded
    // runner) outlasts that: the last of them found the model pill already arrived and failed on "element not
    // found" (run 40643231355, both tries).
    const waiting = () => page.evaluate(() => {
        const status = (label) => document.querySelector(`.chat-start-col [role="status"][aria-label="${label}"]`);
        const shimmers = (el) => !!el && el.getClientRects().length > 0 && el.classList.contains("tp-pill-wait");
        return {
            // The shimmer, not the word: nothing to read and nothing to press while there is no list behind it.
            tabs: shimmers(status("Loading tabs")),
            pressable: document.querySelectorAll('button[aria-label^="Where it runs"]').length,
            word: document.body.textContent.includes("Loading tabs…"),
            // It waits as the same animation the model pill is waiting with, right beside it.
            models: shimmers(status("Loading models")),
        };
    });
    await expect.poll(waiting).toEqual({ tabs: true, pressable: 0, word: false, models: true });

    const wait = page.getByRole("status", { name: "Loading tabs" });
    const pill = page.getByRole("button", { name: /^Where it runs/ });
    await expect(pill).toBeVisible();
    await expect(wait).toHaveCount(0);
    await expect(pill).toHaveClass(/tp-pill-in/);
    await page.close();
});

test("tabs the runtime could not list are counted in a warning at the top of the list, with where to allow them", async () => {
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(() => { globalThis.__chatFake.tabsWithheld = 7; });
    const pill = page.getByRole("button", { name: /^Where it runs/ });
    await pill.click();   // opening asks for the list again, which now reports them
    const list = page.getByRole("listbox", { name: "Where it runs" });
    const warn = list.getByRole("note");
    await expect(warn).toContainText("7 open tabs are not listed: the extension may only read the sites you allowed it.");
    // This device cannot grant for that runtime (the web build has no extension), so it says where it is allowed.
    await expect(warn).toContainText("Allowed in that browser's extension settings");
    await expect(warn.getByRole("button")).toHaveCount(0);
    // It is about the whole list: filtering hides it, and the listed tabs are all still there.
    await expect(list.getByRole("option")).toHaveCount(7);
    await list.getByRole("searchbox", { name: "Filter tabs" }).fill("cart");
    await expect(warn).toHaveCount(0);
    await list.getByRole("searchbox", { name: "Filter tabs" }).fill("");
    // One is said as one; none says nothing.
    await page.evaluate(() => { globalThis.__chatFake.tabsWithheld = 1; });
    await page.keyboard.press("Escape");
    await pill.click();
    await expect(warn).toContainText("1 open tab is not listed");
    await page.evaluate(() => { globalThis.__chatFake.tabsWithheld = 0; });
    await page.keyboard.press("Escape");
    await pill.click();
    await expect(list.getByRole("option").first()).toBeVisible();
    await expect(warn).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("this page's theme: chosen from the gear, applied at once, kept per device, and the same choice in Settings", async () => {
    const page = await browser.newPage({ viewport: DESKTOP, colorScheme: "dark" });
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    const theme = () => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    expect(await theme()).toBe("dark");   // the system's, as the extension's Auto means
    await page.locator(".chat-list-foot .chat-gear-btn").click();
    const menu = page.getByRole("menu", { name: "Page menu" });
    // The choices are in a flyout of their own, which is not drawn until its row opens it.
    await expect(page.getByRole("menuitemradio")).toHaveCount(0);
    await menu.getByRole("menuitem", { name: /Theme for this page/ }).click();
    const fly = page.getByRole("menu", { name: "Theme for this page" });
    // The extension is on Auto here, so following it would mean the same as System: no fourth choice.
    await expect(fly.getByRole("menuitemradio")).toHaveText(["System", "Light", "Dark"]);
    await expect(fly.getByRole("menuitemradio", { name: "System" })).toHaveAttribute("aria-checked", "true");
    await fly.getByRole("menuitemradio", { name: "Light" }).click();
    expect(await theme()).toBe("light");
    // Picking closes the flyout and leaves the menu, whose row now names the choice.
    await expect(page.getByRole("menuitemradio")).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: /Theme for this page/ })).toContainText("Light");
    await page.reload();
    await page.locator(".chat").waitFor();
    expect(await theme()).toBe("light");
    await page.locator(".chat-list-foot .chat-gear-btn").click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const seg = page.getByRole("radiogroup", { name: "Theme" });
    await expect(seg.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    await seg.getByRole("radio", { name: "System" }).click();
    expect(await theme()).toBe("dark");
    await page.close();
});

test("closing a step eases to a stop: nothing under it snaps once the body has gone", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    const step = page.locator(".astep.tool", { hasText: "exec" }).first();
    await step.waitFor();
    if (!/\bopen\b/.test(await step.getAttribute("class"))) { await step.locator(".astep-head").click(); await page.waitForTimeout(400); }
    // What sits under the step, frame by frame through the close. The body kept 16px of padding at `height: 0`, and the
    // step kept its open margins until the body unmounted, so the last frame jumped ~22px after an easing that had
    // slowed to 3px a frame.
    const ys = await step.evaluate(async (el) => {
        const next = el.nextElementSibling || el.parentElement.nextElementSibling;
        const out = [];
        el.querySelector(".astep-head").click();
        const t0 = performance.now();
        while (performance.now() - t0 < 450) { await new Promise(requestAnimationFrame); out.push(next.getBoundingClientRect().top); }
        return out;
    });
    const moves = ys.slice(1).map((y, i) => y - ys[i]).filter((d) => Math.abs(d) > 0.05);
    expect(moves.length, "it animated over several frames").toBeGreaterThan(4);
    const biggest = Math.max(...moves.map(Math.abs));
    expect(Math.abs(moves.at(-1)), `the last frame's move (${moves.map((d) => d.toFixed(1)).join(" ")})`).toBeLessThan(Math.max(4, biggest * 0.25));
    await expect(step).not.toHaveClass(/\bopen\b/);
    expect(errors).toEqual([]);
});

/** Settings → Devices, opened fresh (the panel reads the membership when it mounts). */
async function openDevices(page) {
    if (!(await page.getByRole("tab", { name: "Devices" }).count())) {
        await page.locator(".chat-list-foot .chat-gear-btn").click();
        await page.getByRole("menuitem", { name: "Settings" }).click();
    } else {
        await page.getByRole("tab", { name: "This page" }).click();
    }
    await page.getByRole("tab", { name: "Devices" }).click();
}

test("pairing a device: find it by its code, compare fingerprints, grant only what this device holds", async () => {
    const { page, errors } = await open(DESKTOP);
    // A label is the offering device's own word: markup in it is text, never HTML.
    await page.evaluate(() => globalThis.__pairFake.addOffer("HACK 0001", { label: "<img src=x onerror=window.__owned=1>", role: "client", fingerprint: "0000aaaa1111" }));
    await openDevices(page);
    await expect(page.locator(".pair-card").first()).toContainText("“Shane's phone”");
    await page.getByRole("button", { name: "Pair a device" }).click();

    // A code nobody is waiting under says so, rather than failing in general words.
    await page.getByLabel("Its code").fill("ZZZZ 9999");
    await page.getByRole("button", { name: "Find it" }).click();
    await expect(page.getByRole("alert")).toContainText("No device is waiting under that code");

    // Typed any old way: lower case, a hyphen.
    await page.getByLabel("Its code").fill("7k3m-q9xd");
    await page.getByRole("button", { name: "Find it" }).click();
    await expect(page.locator(".pair-h").first()).toHaveText("“Kitchen tablet” wants to join as a device");
    await expect(page.locator(".pair-fp")).toHaveText("a41c 9e07 d3b2");
    // This phone passes on only what it holds (view, drive, screen): no approve, no desktop, no install on offer.
    const boxes = page.locator(".pair-grant .pair-check");
    await expect(boxes).toHaveText([/See sessions/, /Start and steer/, /See its screen/]);
    await expect(page.getByRole("checkbox", { name: /See sessions/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /See its screen/ })).not.toBeChecked();
    await page.getByRole("checkbox", { name: /See its screen/ }).check();
    // The confirm is the answer to the question on screen, not an OK.
    await page.getByRole("button", { name: "They match: pair it" }).click();
    await expect(page.locator(".pair-h").first()).toHaveText("Paired");
    expect(await page.evaluate(() => globalThis.__pairFake.confirmed.map((c) => [c.label, c.grant.scopes.join(",")])))
        .toEqual([["Kitchen tablet", "view,drive,screen"]]);

    // "They don't match" pairs nothing and says why that matters.
    await page.getByRole("button", { name: "Pair another" }).click();
    await page.getByLabel("Its code").fill("HACK0001");
    await page.getByRole("button", { name: "Find it" }).click();
    await expect(page.locator(".pair-h").first()).toContainText("<img src=x onerror=window.__owned=1>");
    expect(await page.evaluate(() => globalThis.__owned)).toBeUndefined();
    await page.getByRole("button", { name: "They don't match" }).click();
    await expect(page.locator(".pair-h").first()).toHaveText("Nothing was paired");
    expect(await page.evaluate(() => globalThis.__pairFake.confirmed.length)).toBe(1);
    expect(errors).toEqual([]);
});

test("pairing a device: a named grant is one tap, and ticking a box by hand becomes Custom", async () => {
    // The question a person can actually answer while holding a phone is how much they trust the thing, not six
    // independent switches. The switches stay underneath; which profile is selected is DERIVED from them, so the two
    // cannot disagree.
    const { page, errors } = await open(DESKTOP);
    await openDevices(page);
    await page.getByRole("button", { name: "Pair a device" }).click();
    await page.getByLabel("Its code").fill("7K3M Q9XD");
    await page.getByRole("button", { name: "Find it" }).click();

    // This phone may pass on view, drive and screen, so both profiles it can grant in FULL are offered. There is no
    // row for one it could not complete: the hub would refuse that, as an error about a certificate, long after the tap.
    await expect(page.locator(".pair-profile")).toHaveText([/Watch only/, /Use it/]);
    await expect(page.locator(".pair-profile.on")).toHaveText(/Use it/, "the default grant is view + drive, which is Use it");

    await page.getByRole("radio", { name: /Watch only/ }).click();
    await expect(page.getByRole("checkbox", { name: /See sessions/ })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: /Start and steer/ })).not.toBeChecked();

    // A box ticked by hand is no longer any named grant, and the row says so instead of staying on a stale name.
    await page.getByRole("checkbox", { name: /See its screen/ }).check();
    await expect(page.locator(".pair-profile.on")).toHaveText(/Custom/);
    await expect(page.locator(".pair-profile.custom")).toBeVisible();

    await page.getByRole("button", { name: "They match: pair it" }).click();
    await expect(page.locator(".pair-h").first()).toHaveText("Paired");
    expect(await page.evaluate(() => globalThis.__pairFake.confirmed.map((c) => c.grant.scopes.join(","))))
        .toEqual(["view,screen"]);
    // A profile names scopes and nothing else: pairing rights are their own question and revoking is not a choice.
    expect(await page.evaluate(() => globalThis.__pairFake.confirmed.map((c) => [c.grant.mayPair, c.grant.mayRevoke])))
        .toEqual([[false, false]]);
    expect(errors).toEqual([]);
});

test("joining an account: the code and this device's fingerprint, then the account once the other side confirms", async () => {
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(() => globalThis.__pairFake.setMembership(null));
    await openDevices(page);
    await expect(page.locator(".pair-h").first()).toHaveText("This device is in no account");
    // Creating says where the root would live and what losing it costs, before anyone relies on it.
    await page.getByRole("button", { name: "Create an account" }).click();
    const warn = page.getByRole("note");
    await expect(warn).toContainText("The root key is kept only in this site's data in this browser.");
    await expect(warn).toContainText("nothing can be paired or renewed");
    await page.getByRole("button", { name: "Back" }).click();
    await page.getByRole("button", { name: "Join an account" }).click();
    await page.getByRole("button", { name: "Get a code" }).click();
    await expect(page.locator(".pair-code")).toHaveText("7K3M Q9XD");
    await expect(page.locator(".pair-fp")).toHaveText("3f9a 0c21 b7e4");
    // The QR carries the offer's text: what is drawn is exactly what the encoder makes of it, module for module.
    const qr = page.getByRole("img", { name: /Pairing QR code/ });
    await expect(qr).toBeVisible();
    const { encode } = await import("uqr");
    const want = encode(`WMLPAIR:1:7K3MQ9XD:3F9A0C21B7E4${"0".repeat(52)}`, { ecc: "M", border: 2 }).data.flat().filter(Boolean).length;
    expect(Number(await qr.getAttribute("data-modules"))).toBe(want);
    // …and it SCANS: where the browser has a barcode reader (macOS, Android; not Linux CI), the drawing decodes to it.
    const scanned = await page.evaluate(async () => {
        if (!("BarcodeDetector" in window)) return null;
        const img = new Image();
        img.src = "data:image/svg+xml;utf8," + encodeURIComponent(new XMLSerializer().serializeToString(document.querySelector(".pair-qr")));
        await img.decode();
        const c = document.createElement("canvas");
        c.width = c.height = 400;
        c.getContext("2d").drawImage(img, 0, 0, 400, 400);
        return (await new BarcodeDetector({ formats: ["qr_code"] }).detect(c)).map((g) => g.rawValue);
    });
    if (scanned) expect(scanned).toEqual([`WMLPAIR:1:7K3MQ9XD:3F9A0C21B7E4${"0".repeat(52)}`]);
    await expect(page.getByRole("status")).toContainText(/works for [0-9]:[0-5][0-9]/);

    // The hub gave up on it: said with what to do, and the form is back for another go.
    await page.evaluate(() => globalThis.__pairFake.fail("timed-out"));
    await expect(page.getByRole("alert")).toContainText("Nobody answered the code in time");
    // Cancelling withdraws the offer: nothing is left answerable under the code.
    await page.getByRole("button", { name: "Get a code" }).click();
    await expect(page.locator(".pair-code")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(await page.evaluate(() => globalThis.__pairFake.waiting)).toBeNull();

    // And answered from the other side: this device is in the account, as what it chose to be called.
    await page.getByRole("button", { name: "Join an account" }).click();
    await page.getByLabel("Call this device").fill("Kitchen tablet");
    await page.getByRole("button", { name: "Get a code" }).click();
    await expect(page.locator(".pair-code")).toBeVisible();
    await page.evaluate(() => globalThis.__pairFake.answer());
    await expect(page.locator(".pair-h").first()).toHaveText("“Kitchen tablet”, a device");
    await expect(page.getByRole("button", { name: "Pair a device" })).toHaveCount(0);
    await expect(page.locator(".pair-card").first()).toContainText("Pair new devices on the one that holds the account's root");
    expect(errors).toEqual([]);
});

test("the devices on the account: which is this one, when each was seen, and removing one only after saying what it costs", async () => {
    const { page, errors } = await open(DESKTOP);
    await openDevices(page);
    const list = page.getByRole("region", { name: "Devices on this account" });
    const rows = list.locator(".pair-dev");
    await expect(rows).toHaveCount(4);
    const row = (name) => rows.filter({ hasText: name });
    // The one in your hand says so, and cannot be removed from here.
    await expect(row("Shane's phone").locator(".pair-dev-self")).toHaveText("This device");
    await expect(row("Shane's phone").getByRole("button", { name: "Remove…" })).toHaveCount(0);
    // Last seen is on every row; what each may do is in words.
    await expect(row("Kitchen tablet").locator(".pair-dev-seen")).toContainText("Seen");
    await expect(row("Kitchen tablet")).toContainText("See sessions");
    await expect(row("Work laptop")).toContainText("No scopes: it drives nothing");
    await expect(row("Work laptop")).toContainText("Can pair other devices");
    await expect(row("Work laptop")).toContainText("Signs revocations for this account");
    // A certificate's end is when it needs renewing; a lapsed one says to pair again.
    await expect(row("Kitchen tablet")).toContainText(/needs renewing within \d+ days/);
    await expect(row("Old phone")).toContainText("expired: pair it again");
    await expect(list).toContainText("A device stays until it is removed");

    // The revocation signer: the cost first, and a button that says it is going ahead anyway.
    await row("Work laptop").getByRole("button", { name: "Remove…" }).click();
    await expect(row("Work laptop")).toContainText("unable to remove ANY device");
    await row("Work laptop").getByRole("button", { name: "Keep it" }).click();
    await expect(rows).toHaveCount(4);

    // An ordinary device: one confirmation, then it is gone and the list says so.
    await row("Kitchen tablet").getByRole("button", { name: "Remove…" }).click();
    await row("Kitchen tablet").getByRole("button", { name: "Remove it" }).click();
    await expect(rows).toHaveCount(3);
    await expect(list.getByRole("status")).toContainText("“Kitchen tablet” was removed");

    // The connection history is folded until asked for, newest first.
    const history = page.locator(".pair-history");
    await expect(history.locator(".pair-log")).toHaveCount(0);
    await history.locator("summary").click();
    await expect(history.locator(".pair-log li").first()).toContainText("revoked");
    expect(errors).toEqual([]);
});

test("opening the page at an address writes no history: the hash is never wiped and pushed back", async () => {
    const page = await browser.newPage({ viewport: DESKTOP });
    await page.addInitScript(() => {
        globalThis.__historyWrites = [];
        for (const f of ["pushState", "replaceState"]) { const o = history[f].bind(history); history[f] = (a, b, u) => { globalThis.__historyWrites.push(`${f} ${u}`); return o(a, b, u); }; }
    });
    for (const hash of [`#/s/${encodeURIComponent(CHAT)}`, "#/settings/devices", "#/search"]) {
        await page.goto(`${server.url}${hash}`);
        await expect(page.locator(".chat")).toBeVisible();
        await page.waitForTimeout(300);
        expect(await page.evaluate(() => globalThis.__historyWrites), hash).toEqual([]);
        expect(new URL(page.url()).hash).toBe(hash);
    }
    await page.close();
});

test("addresses: a link opens a view and its tab, the address follows what is on screen, and back undoes a step", async () => {
    // A path, as someone would type or paste it; the server sends it to its hash, where the page routes.
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}settings/devices`);
    await expect(page).toHaveURL(/#\/settings\/devices$/);
    await expect(page.getByRole("tab", { name: "Devices" })).toHaveAttribute("aria-selected", "true");

    // Another tab rewrites the address in place: back does not step through tabs.
    await page.getByRole("tab", { name: "Runtimes" }).click();
    await expect(page).toHaveURL(/#\/settings\/runtimes$/);

    // Closing Settings and opening it again from the gear: back from there closes it.
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page).not.toHaveURL(/#\/settings/);
    await page.locator(".chat-list-foot .chat-gear-btn").click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL(/#\/settings\//);
    await page.goBack();
    await expect(page.getByRole("tablist", { name: "Settings" })).toHaveCount(0);

    // BACK, THEN A LINK, at once: the link set in back's own `hashchange` (after the router has read back) must open its
    // view and keep its address. The writer once mirrored the state back had just read over the newer address, so
    // `#/search` came up as the list. That needs the render's effect to land between the link and the router reading
    // it, an order a browser forms only by load, so this row cannot force it: the writer's guard is pinned by
    // tests/chat-core.test.mjs ("address writer: an address that moved on since it was read is never written over").
    await page.locator(".chat-list-foot .chat-gear-btn").click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page).toHaveURL(/#\/settings\//);
    await page.evaluate(() => { addEventListener("hashchange", () => { queueMicrotask(() => { location.hash = "#/search"; }); }, { once: true }); history.back(); });
    await expect(page.getByRole("main", { name: /Search/ })).toBeVisible();
    await expect(page).toHaveURL(/#\/search$/);

    // The other views have addresses too, and a reload keeps the one you are on.
    await page.goto(`${server.url}#/search`);
    await expect(page.getByRole("main", { name: /Search/ })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("main", { name: /Search/ })).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the phone app's start page is the standalone client, not the demo @mobile", async () => {
    // `dist-app/index.html` is the standalone client, served as a site of its own. The demo world
    // (window.__chatFake) must never be what it opens.
    const { serveStatic } = await import("./static-server.mjs");
    const app = await serveStatic("dist-app");
    const page = await browser.newPage({ viewport: PHONE });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.goto(app.url);
        await expect(page.locator(".pair-h").first()).toHaveText("This device is in no account");
        await expect(page.getByRole("button", { name: "Create an account" })).toBeVisible();
        expect(await page.evaluate(() => typeof globalThis.__chatFake)).toBe("undefined");
        expect(errors).toEqual([]);
    } finally {
        await page.close();
        await app.close();
    }
});

test("a waiting count is the accent in the calm view and the warning yellow outside it @mobile", async () => {
    // Something waiting on you is the app ASKING, not a warning that something went wrong, so in the reading view it
    // is the accent — the colour the phone app draws the same state in. The busy developer view keeps the yellow,
    // where it sits among the other machinery and a second accent would say nothing. It is the same at either
    // pointer size: the touch-only cyan existed because yellow read as an alarm in a phone's frame, which is not a
    // problem the accent has.
    const notice = async (opts) => {
        const ctx = await browser.newContext({ viewport: PHONE, ...opts });
        const page = await ctx.newPage();
        await page.goto(server.url);
        const v = await page.evaluate(() => {
            const mk = (host) => getComputedStyle(host.appendChild(Object.assign(document.createElement("span"), { className: "chat-appr-badge" }))).backgroundColor;
            return { calm: mk(document.querySelector(".chat.calm")), plain: mk(document.body) };
        });
        await ctx.close();
        return v;
    };
    const touch = { hasTouch: true, isMobile: true };
    expect(await notice({ colorScheme: "dark" })).toEqual({ calm: "rgb(99, 102, 241)", plain: "rgb(234, 179, 8)" });
    expect(await notice({ colorScheme: "dark", ...touch })).toEqual({ calm: "rgb(99, 102, 241)", plain: "rgb(234, 179, 8)" });
    expect(await notice({ colorScheme: "light" })).toEqual({ calm: "rgb(99, 102, 241)", plain: "rgb(202, 138, 4)" });
});

test("phone (touch): the tab picker opens without raising the keyboard, and stays open when the keyboard comes @mobile", async () => {
    // A touch phone, not a narrow desktop: a coarse pointer, touch input, and the keyboard as a window resize.
    const ctx = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.goto(server.url);
        await page.locator(".chat").waitFor();
        await page.locator(".chat-start").tap();
        const pill = page.getByRole("button", { name: /^Where it runs/ });
        await pill.tap();
        const list = page.getByRole("listbox", { name: "Where it runs" });
        await expect(list).toBeVisible();
        // Nothing asked to type yet, so the filter does not have focus (which is what raises a phone's keyboard).
        expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("INPUT");
        // Tapping the filter raises the keyboard, which reaches the page as a shorter window. The list used to close
        // on any resize, so on Android it opened, the keyboard came up, and both were gone. Now it re-fits.
        await list.locator("input").tap();
        await page.setViewportSize({ width: PHONE.width, height: 480 });
        await page.waitForTimeout(200);
        await expect(list).toBeVisible();
        await page.keyboard.type("docs");
        await expect(list.getByRole("option", { name: /Tables/ })).toBeVisible();
        const box = await list.boundingBox();
        expect(box.y + box.height, "the list fits the window the keyboard left").toBeLessThanOrEqual(480);
        expect(errors).toEqual([]);
    } finally { await ctx.close(); }
});

// THE MODEL'S OWN ACCOUNT OF A CALL — the reserved `title` argument — and WHERE it is allowed to be drawn. It is
// in the tool name's tip everywhere, and inline in the reading view in two places: inside an OPEN group, because
// expanding a folded run is the gesture that means "I am investigating what happened", and on a row no group holds,
// where nothing else says what the call was for. In the busy view the row already carries the value the call returned.
test("a call's own title: in the tip always, inline in the reading view on a lone row and inside an open group", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    await page.evaluate(() => {
        const key = "laptop:5e6f7a80", hash = "5e6f7a80", now = Date.now();
        for (let i = 0; i < 4; i++) {
            globalThis.__chatFake.emit(key, {
                kind: "agent-step", id: `${hash}-t${i}`, ts: now + i, save: true, session: { hash, turn: 0 },
                step: 60 + i, seq: 600 + i, tool: "exec", toolMs: 90,
                arguments: { js: `${i}`, title: `Read fare ${i}` }, result: `${i}`,
            });
        }
        // …and one call of another tool, which no group holds.
        globalThis.__chatFake.emit(key, {
            kind: "agent-step", id: `${hash}-lone`, ts: now + 9, save: true, session: { hash, turn: 0 },
            step: 70, seq: 700, tool: "fetch_url", toolMs: 90,
            arguments: { url: "https://example.com/fares", title: "Open the fares page" }, result: "ok",
        });
    });
    await page.goto(`${server.url}#s=laptop%3A5e6f7a80`);
    const streak = page.locator(".astreak").filter({ hasText: "exec" }).first();
    await expect(streak).toBeVisible();

    // FOLDED: nothing inline for the group's rows (they are not even drawn); the row no group holds says its own.
    await expect(streak.locator(".astep-said")).toHaveCount(0);
    await expect(page.locator('[data-astep-seq="700"] .astep-said')).toHaveText("“Open the fares page”", { useInnerText: true });

    await streak.locator(".astreak-head").click();
    const said = page.locator('[data-astep-seq="601"] .astep-said');
    await expect(said).toBeVisible();
    await expect(said).toHaveText("“Read fare 1”", { useInnerText: true });

    // It is in the TIP too, under the tool's own description, so it is readable without opening anything.
    await expect(page.locator('[data-astep-seq="601"] .astep-head .tt-said')).toHaveText("“Read fare 1”");

    // THE BUSY VIEW NEVER DRAWS IT INLINE. A collapsed row there carries the value the call RETURNED, which is
    // what a developer is reading; a model's claim about itself is not that.
    await reading(page);
    await calmRow(page).click();
    await expect(page.locator('[data-astep-seq="601"]')).toBeVisible();   // the row is back, unfolded
    await expect(page.locator('[data-astep-seq="601"] .astep-said')).toBeHidden();
    await expect(page.locator('[data-astep-seq="700"] .astep-said')).toBeHidden();
    expect(errors).toEqual([]);
    await page.close();
});

// A TIP A FINGER CAN READ. The jsdom test (tooltip-layer) owns the rule; what is here is that a real browser
// reports `pointerType: "touch"` for a tap, which is the single fact the rule turns on and the one thing no unit
// test can establish. Without it every tip on a phone flashes and goes, and its prose is unreachable.
test("phone (touch): tapping a step's dot opens its tip, and the tap still opens the step @mobile", async () => {
    const ctx = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.goto(`${server.url}#/s/${encodeURIComponent(WAITING)}`);
        const step = page.locator(".astep.tool").first();
        await expect(step).toBeVisible();
        await expect(page.locator(".tt-layer")).toBeHidden();

        // PROBE (flaky: the tip never opens). "The tap missed a row that had moved under it" and "the tip opened and
        // something took it down" look identical a screenshot later, and the rule's last pointer (#2098) is one fact
        // short in both: it says the rule saw a touch, not whether the finger was on the dot or the row had shifted,
        // and nothing at all about a tip that came up and went. Recorded around the tap, dumped only when the
        // assertion fails.
        await page.evaluate(() => {
            const out = [];
            const at = () => {
                const r = document.querySelector(".astep.tool .astep-head .dot")?.getBoundingClientRect();
                return r ? [r.left, r.top, r.width, r.height].map(Math.round) : null;
            };
            const log = (ev, extra = {}) => out.push({ t: Math.round(performance.now()), ev, ...extra, box: at(), rows: document.querySelectorAll(".astep").length });
            window.__ttProbe = out;
            document.addEventListener("pointerdown", (e) => log("pointerdown", {
                type: e.pointerType,
                target: e.target?.getAttribute?.("class") ?? "",
                inTip: !!e.target?.closest?.(".tt"),
                xy: [Math.round(e.clientX), Math.round(e.clientY)],
                hit: (() => { const h = document.elementFromPoint(e.clientX, e.clientY); return h ? `${h.tagName.toLowerCase()}.${h.getAttribute("class") ?? ""}` : null; })(),
            }), true);
            document.addEventListener("scroll", (e) => log("scroll", {
                on: e.target === document ? "document" : (e.target.getAttribute?.("class") ?? e.target.nodeName),
                top: Math.round(e.target.scrollTop ?? -1),
            }), true);
            window.addEventListener("blur", () => log("blur"));
            new MutationObserver((ms) => {
                for (const m of ms) if (m.target.classList?.contains("tt-layer")) log("layer", { hidden: m.target.hidden, text: (m.target.textContent ?? "").slice(0, 40) });
            }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
            log("install");
            // The box every 50 ms, so a row that MOVES with no event to say so (a layout change, not a scroll) is in
            // the timeline rather than inferred from a tap that landed somewhere else.
            const tick = setInterval(() => log("box"), 50);
            setTimeout(() => clearInterval(tick), 3000);
        });
        // TAP AFTER THE PAGE HAS ARRIVED. The approval card rises from nothing (`chat-ask-in`, --calm-reflow-ms, 420 ms,
        // chat.css) and the transcript follows each frame of it with its glide, so a tap dispatched during that rise is
        // aimed at a dot that keeps moving — and Playwright computes the point, then dispatches. Three CI runs caught
        // exactly that: dot box [26,335,10,10], tap at [31,340], dot at [26,319..325,10,10] when the pointerdown arrived,
        // `scrollTop` 7..10 mid-glide, hit `button.astep-head` under the finger (no tip for a control), and in one of
        // them the up landed somewhere else again so the step never opened. Measured natively, the unwaited tap lands at
        // 190-272 ms with `chat-ask-in` still running. So wait for the state the tap means: every FINITE animation done
        // (the same idiom `popupCutoffs` uses below) and the transcript at its bottom, unchanged since the last frame,
        // which is the follow with nothing left to do. Not a longer timeout: a page that never stops animating fails
        // here instead of flipping a coin at the tap.
        await page.waitForFunction(() => {
            const moving = document.getAnimations().some((a) => a.effect?.getComputedTiming().iterations !== Infinity
                && (a.playState === "running" || a.playState === "pending"));
            if (moving) return false;
            const t = document.querySelector(".chat-transcript");
            if (!t) return false;
            const snap = `${t.scrollHeight}/${t.clientHeight}/${t.scrollTop}`;
            const was = window.__ttRest;
            window.__ttRest = snap;
            return was === snap && t.scrollHeight - t.clientHeight - t.scrollTop <= 1;
        });
        await step.locator(".astep-head .dot").first().tap();
        const tip = page.locator(".tt-layer");
        // INSTRUMENT (flaky: the tip stays hidden): a failure carries the last pointer the tip rule saw.
        try {
            await expect(tip).toBeVisible();
        } catch (e) {
            const seen = await page.evaluate(() => ({
                last: window.__ttLastPointer ?? "the rule never ran",
                probe: window.__ttProbe ?? [],
                open: [...document.querySelectorAll(".astep.open")].map((s) => s.getAttribute("data-astep-seq")),
                layer: (() => { const l = document.querySelector(".tt-layer"); return l ? { hidden: l.hidden, text: l.textContent } : "no layer"; })(),
            }));
            throw new Error(`${e.message}\n the tip rule's last pointer: ${JSON.stringify(seen)}`);
        }
        await expect(tip).toContainText("Completed successfully");
        // AND IT IS STILL THERE A MOMENT LATER. This assertion is the whole reason the test is not a lie: the tap
        // that opens a tip is very often the same tap that SCROLLS — it opens the step, the transcript grows, its
        // stick-to-bottom scrolls, and a tip that hides on scroll was gone inside a hundred milliseconds. The
        // first `toBeVisible` polls, so it caught the tip before that and passed over a broken feature. A demo
        // found it, by looking a beat later than the test did.
        await page.waitForTimeout(500);
        await expect(tip).toBeVisible();
        // The figures the dot was given: when it happened and how long the TOOL took.
        await expect(tip.locator(".dot-when")).toContainText(/\d\d:\d\d:\d\d/);
        // AND THE TAP WAS NOT STOLEN — trading what someone meant to do for a tooltip they did not ask for would
        // be the wrong way to make this reachable.
        await expect(step).toHaveClass(/\bopen\b/);

        // The next tap anywhere puts it away, which is the gesture people already use.
        await page.locator(".chat-transcript").tap({ position: { x: 5, y: 5 } });
        await expect(tip).toBeHidden();
        expect(errors).toEqual([]);
    } finally { await ctx.close(); }
});

// NO POPUP IS CUT OFF, by the window OR by whatever clips it. This is a different failure from "off the screen",
// which the touch probe below already measures, and it is the quieter one: the gear's menu rises inside
// `.chat-list`, which sets `overflow: hidden` because the pane slides out from under the page — so a menu that
// outgrows the column is not merely untidy, its right-hand side is GONE, and that is the side a toggle's tick is
// on. It was found by a row whose gloss made the menu wider than the list, not by anything the menu itself did,
// which is why the check is general: any row added anywhere can cause it, in a place nobody was looking.
const popupCutoffs = (page) => page.evaluate(async () => {
    // Measured at rest: every menu here pops with a scale, and a menu mid-pop is smaller than the one that lands.
    await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
    const out = [], round = (n) => Math.round(n);
    for (const pop of document.querySelectorAll('[role=menu], .chat-menu, .chat-dialog')) {
        const r = pop.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(pop).visibility === "hidden") continue;
        const name = (pop.getAttribute("aria-label") || pop.className || "popup").trim().slice(0, 40);
        if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1)
            out.push(`off the window: "${name}" at ${round(r.left)}..${round(r.right)} x ${round(r.top)}..${round(r.bottom)} in ${innerWidth}x${innerHeight}`);
        // A `fixed` popup is laid out against the window and is NOT clipped by an ancestor's overflow, so walking
        // them would report a cut that does not happen. (Strictly a transformed ancestor would make one a
        // containing block again; nothing here does, and a false NEGATIVE is the safe direction for a guard.)
        if (getComputedStyle(pop).position === "fixed") continue;
        for (let el = pop.parentElement; el; el = el.parentElement) {
            const cs = getComputedStyle(el);
            if (!/hidden|clip|auto|scroll/.test(cs.overflowX + " " + cs.overflowY)) continue;
            const b = el.getBoundingClientRect();
            if (r.right > b.right + 1 || r.left < b.left - 1 || r.bottom > b.bottom + 1 || r.top < b.top - 1)
                out.push(`"${name}" is cut off by .${String(el.className).split(" ")[0]} (${round(r.left)}..${round(r.right)} outside ${round(b.left)}..${round(b.right)})`);
        }
    }
    return out;
});

test("no menu is cut off — by the window or by the column it opens in", async () => {
    for (const viewport of [DESKTOP, PHONE]) {
        const page = await browser.newPage({ viewport, ...(viewport === PHONE ? { hasTouch: true, isMobile: true } : {}) });
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const where = viewport === PHONE ? "phone" : "desktop";
        try {
            // The PAGE's menu, from the list and from a session — on a wide screen it rises from the list's foot
            // and on a phone it drops from the list's header, which are two different sets of edges to be cut by.
            for (const hash of ["", `#/s/${encodeURIComponent(WAITING)}`]) {
                await page.goto(server.url + hash);
                await page.locator(".chat").waitFor();
                if (hash && viewport === PHONE) continue;   // the list (and its gear) is not on screen beside a session here
                await page.locator(".chat-gear-btn").first().click();
                await expect(page.locator(".chat-gear-menu")).toBeVisible();
                expect(await popupCutoffs(page), `${where}, the gear's menu on ${hash || "the list"}`).toEqual([]);
                // …and with its longest row open, which is where a sub-list can reach past the column.
                await page.getByRole("menuitem", { name: /Theme for this page/ }).click();
                expect(await popupCutoffs(page), `${where}, the gear's menu with Theme open`).toEqual([]);
                // The first Escape closes the flyout and the second the menu (the next `goto` only changes the hash).
                await page.keyboard.press("Escape");
                await page.keyboard.press("Escape");
                await expect(page.locator(".chat-gear-menu")).toBeHidden();
            }
            // A SESSION ROW's own menu, which opens against the list's right edge rather than rising from its foot.
            await page.goto(server.url);
            await page.locator(".chat-row").first().hover();
            const rowMenu = page.locator(".chat-row-wrap .hbtn, .chat-row-more").first();
            if (await rowMenu.count()) {
                await rowMenu.click();
                expect(await popupCutoffs(page), `${where}, a session row's menu`).toEqual([]);
            }
            expect(errors).toEqual([]);
        } finally {
            await page.close();
        }
    }
});

test("phone (touch): no view scrolls sideways, and everything a finger taps is at least 40px @mobile", async () => {
    // Measured, not eyeballed: every button, tab, option and menu row on every view, on a touch phone. Text fields and
    // links inside a sentence are exempt (a finger taps INTO a field; a link's target is its line). What this caught
    // the day it was written: 22px icon buttons in the headers and rows, 30px runtime headings, a 23px "Dismiss".
    const ctx = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const probe = () => page.evaluate(async () => {
        // Measured at rest: the list's rows slide in from the left as the page opens, and a row mid-slide is not a row
        // off the screen.
        // (Finite ones only: a loading shimmer runs forever.)
        await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
        const W = innerWidth, out = [];
        if (document.documentElement.scrollWidth > W + 1) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth}px)`);
        const name = (e) => (e.getAttribute("aria-label") || e.textContent || e.className).trim().replace(/\s+/g, " ").slice(0, 40);
        for (const e of document.querySelectorAll("button, [role=button], [role=tab], [role=radio], [role=option], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], summary")) {
            const r = e.getBoundingClientRect();
            if (!r.width || !r.height || getComputedStyle(e).visibility === "hidden" || e.closest("[inert],[aria-hidden=true]")) continue;
            // Sideways, anything; above or below, only what floats (a menu, a list): a page's content scrolls to it.
            const floats = e.closest("[role=menu], .chat-menu, .tp-pop");
            // For what floats, the POPUP must be on the screen; its rows may scroll inside it.
            const fr = floats?.getBoundingClientRect();
            if (r.right > W + 1 || r.left < -1 || (fr && (fr.top < -1 || fr.bottom > innerHeight + 1))) out.push(`off the screen: "${name(e)}"`);
            // A chip inside a line of text takes the finger with a hidden area around it (`::after`), so measure that.
            if (e.hasAttribute("data-inline-target")) {
                const a = getComputedStyle(e, "::after");
                const grow = (v) => -parseFloat(v) || 0;
                if (Math.min(r.width + grow(a.left) + grow(a.right), r.height + grow(a.top) + grow(a.bottom)) < 40) out.push(`${Math.round(r.width)}x${Math.round(r.height)} with no larger area: "${name(e)}"`);
                continue;
            }
            // A round button is round: as wide as it is tall, not stretched across a column.
            if (e.classList.contains("hbtn") && Math.abs(r.width - r.height) > 2) out.push(`a round button drawn ${Math.round(r.width)}x${Math.round(r.height)}: "${name(e)}"`);
            if (Math.min(r.width, r.height) < 40) out.push(`${Math.round(r.width)}x${Math.round(r.height)}: "${name(e)}"`);
        }
        return out;
    });
    try {
        for (const hash of ["", "#/s/laptop%3A3f9a0c21", "#/s/laptop%3A7b21d4e8", "#/settings/page", "#/settings/runtimes", "#/settings/devices", "#/search", "#/attention"]) {
            await page.goto(server.url + hash);
            await page.locator(".chat").waitFor();
            await page.waitForTimeout(300);
            expect(await probe(), `view ${hash || "(the list)"}`).toEqual([]);
        }
        // The gear's menu on a phone: it rose from a gear at the TOP of the screen, off the screen entirely.
        await page.goto(server.url);
        await page.locator(".chat").waitFor();
        await page.locator(".chat-list .head .chat-gear-btn").tap();
        await expect(page.getByRole("menu", { name: "Page menu" })).toBeVisible();
        expect(await probe(), "the gear's menu, open").toEqual([]);
        await page.goto(server.url);
        await page.locator(".chat-start").tap();
        expect(await probe(), "the start page").toEqual([]);
        await page.getByRole("button", { name: /^Where it runs/ }).tap();
        expect(await probe(), "the start page with the tab picker open").toEqual([]);
        expect(errors).toEqual([]);
    } finally { await ctx.close(); }
});

test("a session's model is at the top of its page and switches it; a runtime or session that cannot says why", async () => {
    for (const vp of [PHONE, DESKTOP]) {
        const { page, errors } = await open(vp, `#s=${encodeURIComponent(CHAT)}`);
        const pill = () => page.getByRole("button", { name: /^Model: / });
        const list = page.getByRole("listbox", { name: "Model" });
        await expect(pill()).toBeVisible();

        // The laptop switches: the pill shows what the runtime's index now says.
        await pill().click();
        await list.getByRole("option", { name: "gemma3:27b" }).click();
        await expect(pill()).toHaveAccessibleName("Model: gemma3:27b");
        const sent = (await commands(page)).filter((c) => c.type === "session.model");
        expect(sent.map((c) => c.model)).toEqual(["gemma3:27b"]);

        // A session whose loop is in a page: the runtime refuses, and the list says whose the model is from then on.
        await page.evaluate(() => { globalThis.__chatFake.handlers["session.model"] = () => ({ ok: false, error: { code: "unsupported", message: "the page script owns this session's model" } }); });
        await pill().click();
        await list.getByRole("option", { name: "qwen3:32b" }).click();
        await expect(page.locator(".chat-notice.error")).toContainText("the page script owns");
        await pill().click();
        await expect(list.getByRole("note")).toContainText("belongs to the page script");
        await expect(list.getByRole("option").first()).toHaveAttribute("aria-disabled", "true");
        await page.keyboard.press("Escape");
        await expect(list).toBeHidden();

        // A runtime that cannot switch at all: the same list, disabled, saying so.
        await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { capabilities: { chat: true, agent: true } }));
        await pill().click();
        await expect(list.getByRole("note")).toContainText("cannot switch a session's model");
        expect(errors, `at ${vp.width}px`).toEqual([]);
        await page.close();
    }
});

test("the start page's model: inside the box, on a wide page and on a phone @mobile", async () => {
    for (const [vp, where] of [[DESKTOP, ".chat-start-box"], [PHONE, ".chat-start-box"]]) {
        const { page, errors } = await open(vp);
        if (vp === PHONE) await page.locator(".chat-start").click();
        const pill = page.getByRole("button", { name: /^Model: / });
        await expect(pill).toBeVisible();
        expect(await pill.evaluate((e, sel) => !!e.closest(sel), where), `at ${vp.width}px it sits in ${where}`).toBe(true);
        expect(errors).toEqual([]);
        await page.close();
    }
});

/** A Y4M video of one QR code, for Chromium's fake camera: raw 4:2:0 frames, the code's modules drawn black on white. */
async function qrVideo(text) {
    const { encode } = await import("uqr");
    const { writeFileSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const q = encode(text, { ecc: "M", border: 4 });
    const W = 480, H = 480, cell = Math.floor(W / q.size), off = Math.floor((W - cell * q.size) / 2);
    const y = Buffer.alloc(W * H, 255);
    q.data.forEach((row, r) => row.forEach((on, c) => {
        if (!on) return;
        for (let dy = 0; dy < cell; dy++) y.fill(0, (off + r * cell + dy) * W + off + c * cell, (off + r * cell + dy) * W + off + (c + 1) * cell);
    }));
    const uv = Buffer.alloc((W / 2) * (H / 2), 128);
    const frame = Buffer.concat([Buffer.from("FRAME\n"), y, uv, uv]);
    const file = path.join(mkdtempSync(path.join(tmpdir(), "qr-")), "qr.y4m");
    writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(frame)]));
    return file;
}

/** A page whose camera films `video`, on the web build, opened at Settings → Devices → Pair a device. */
async function pairWithCamera(video, { noNativeReader = false } = {}) {
    const b = await chromium.launch({ channel: "chromium", args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${video}`] });
    const ctx = await b.newContext({ viewport: PHONE, permissions: ["camera"] });
    // WebKit has no BarcodeDetector, so an iPhone reads with jsQR: take the browser's reader away to read the same way.
    if (noNativeReader) await ctx.addInitScript(() => { delete globalThis.BarcodeDetector; });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${server.url}#/settings/devices`);
    await page.getByRole("button", { name: "Pair a device" }).click();
    return { b, page, errors };
}

test("scanning the new device's QR code: a match needs no comparing, a code naming other keys is refused @mobile", async () => {
    // The right code: the demo's waiting tablet, with its fingerprint in full.
    const good = await pairWithCamera(await qrVideo(`WMLPAIR:1:7K3MQ9XD:A41C9E07D3B2${"0".repeat(52)}`));
    try {
        await good.page.getByRole("button", { name: "Scan its QR code" }).click();
        await expect(good.page.locator(".pair-checked")).toHaveText("Scanned: the QR code named this device's keys, and they match.", { timeout: 15_000 });
        // Nothing to compare by eye: no fingerprint, no "do these match?", just what it may do.
        await expect(good.page.locator(".pair-card .pair-fp")).toHaveCount(0);
        await good.page.getByRole("button", { name: "Pair it", exact: true }).click();
        await expect(good.page.locator(".pair-h").first()).toHaveText("Paired");
        expect(await good.page.evaluate(() => globalThis.__pairFake.confirmed.map((c) => c.label))).toEqual(["Kitchen tablet"]);
        // The camera is off once it has read the code.
        expect(await good.page.evaluate(() => document.querySelectorAll("video").length)).toBe(0);
        expect(good.errors).toEqual([]);
    } finally { await good.b.close(); }

    // The same code, but a fingerprint that is not the waiting device's: refused, with no way to go on. Read by jsQR,
    // the reader every WebKit (the iPhone app, Safari) uses.
    const bad = await pairWithCamera(await qrVideo(`WMLPAIR:1:7K3MQ9XD:${"F".repeat(64)}`), { noNativeReader: true });
    expect(await bad.page.evaluate(() => typeof globalThis.BarcodeDetector)).toBe("undefined");
    try {
        await bad.page.getByRole("button", { name: "Scan its QR code" }).click();
        await expect(bad.page.locator(".pair-h").first()).toHaveText("Nothing was paired", { timeout: 15_000 });
        await expect(bad.page.locator(".pair-card").first()).toContainText("named other keys");
        await expect(bad.page.getByRole("button", { name: /pair it/i })).toHaveCount(0);
        expect(await bad.page.evaluate(() => globalThis.__pairFake.confirmed.length)).toBe(0);
        expect(bad.errors).toEqual([]);
    } finally { await bad.b.close(); }
});

/** A session of `turns` chat turns on the laptop, added through the fake host; answers with its key. */
async function longThread(page, turns, hash = `long${turns}`) {
    return page.evaluate(({ turns, hash }) => {
        const now = Date.now();
        const events = [];
        for (let i = 0; i < turns; i++) {
            const base = { id: `${hash}-${i}`, ts: now - (turns - i) * 1000, save: true, session: { hash, turn: i } };
            events.push({ ...base, kind: "chat", streaming: false,
                request: { model: "qwen3:32b", extend: null, messages: [{ role: "user", content: `Question ${i}` }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
                config: { system: null, model: "qwen3:32b", think: null, schema: false, toolIds: null, maxTokens: null, save: true } });
            events.push({ ...base, ts: base.ts + 500, kind: "chat-result", model: "qwen3:32b", extend: null, reasoning: null,
                sources: null, structured: false, usage: null, content: `Answer ${i} to that question.` });
        }
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "chat", status: "done",
            createdTs: now - turns * 1000, lastTs: now, pendingApprovals: 0, title: `${turns} turns`, model: "qwen3:32b" }, events);
        return `laptop:${hash}`;
    }, { turns, hash });
}

/** Scroll the open transcript to its top with a reader's own gesture (a bare scrollTop leaves the page following the newest turn). */
async function toTop(page) {
    await page.evaluate(() => { const t = document.querySelector(".chat-transcript"); t.dispatchEvent(new WheelEvent("wheel", { deltaY: -500, bubbles: true })); t.scrollTop = 0; });
}

// --- a long transcript: a window of the newest turns, drawn further up as the reader reaches the top ---

test("a long transcript draws its newest turns only, and reaching the top draws more", async () => {
    const { page, errors } = await open(PHONE);
    const key = await longThread(page, 400);
    await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
    await page.locator(".chat-transcript").getByText("Answer 399").waitFor();

    // Bounded: a 400-turn session draws a window, not 400 turns. (Measured before this existed: 34k nodes at 1000.)
    const drawn = () => page.locator(".chat-transcript .msg.user").count();
    expect(await drawn()).toBeLessThan(120);
    expect(await drawn()).toBeGreaterThan(20);
    await expect(page.locator(".chat-window-rest")).toContainText("earlier in this session");
    // The oldest turns are NOT in the DOM: this is a window, not a CSS trick.
    await expect(page.locator(".chat-transcript").getByText("Answer 0", { exact: false })).toHaveCount(0);

    // Reaching the top draws more by itself (no button where IntersectionObserver exists); that the turn under the eye
    // does not move is chat-scroll.spec.mjs, which measures it.
    const was = await drawn();
    await toTop(page);
    await expect.poll(drawn).toBeGreaterThan(was);
    expect(errors).toEqual([]);
    await page.close();
});

test("growing the window adds to the TOP: the newest turn is still drawn, whatever was asked for", async () => {
    const { page, errors } = await open(PHONE);
    const key = await longThread(page, 300, "grow1");
    await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
    await page.locator(".chat-transcript").getByText("Answer 299").waitFor();
    const drawn = () => page.locator(".chat-transcript .msg.user").count();
    const first = await drawn();
    for (let i = 0; i < 3; i++) {
        const was = await drawn();
        await toTop(page);
        await expect.poll(drawn).toBeGreaterThan(was);
    }
    expect(await drawn()).toBeGreaterThan(first);
    // The end of the conversation is what a transcript is anchored to: growing it must never push the newest out.
    await expect(page.locator(".chat-transcript").getByText("Answer 299")).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("a citation to a step the window no longer draws brings it back, rather than doing nothing", async () => {
    const { page, errors } = await open(DESKTOP);
    // Pad the cited run with enough later steps that its FIRST step falls outside what the transcript draws. Emitted
    // while the session is closed, so they are in its log when it is opened.
    await page.evaluate(() => {
        const key = "laptop:5e6f7a80", hash = "5e6f7a80", now = Date.now();
        // BETWEEN the cited step (1) and the answer (at step 3), so the answer carrying the citation stays drawn
        // while the step it names is pushed out of the window.
        for (let i = 0; i < 140; i++) {
            globalThis.__chatFake.emit(key, {
                kind: "agent-step", id: `${hash}-pad${i}`, ts: now + i, save: true, session: { hash, turn: 0 },
                step: 1 + (i + 1) / 200, seq: 100 + i, tool: "exec", arguments: { js: `${i}` }, result: `${i}`,
            });
        }
    });
    await page.goto(`${server.url}#s=laptop%3A5e6f7a80`);
    await expect(page.locator(".tok-link")).toBeVisible();
    // The cited step is NOT drawn: it is far enough back that the window holds it out.
    await expect(page.locator('[data-astep-seq="1"]')).toHaveCount(0);
    await expect(page.locator(".chat-window-rest")).toBeVisible();

    // Clicking the citation is what a reader does next, and it has to land on the step it names.
    await page.locator(".tok-link").click();
    await expect(page.locator('[data-astep-seq="1"]')).toHaveCount(1);
    await expect(page.locator('[data-astep-seq="1"]')).toHaveClass(/open/);
    expect(errors).toEqual([]);
    await page.close();
});

// A fade PROMISES there is more that way. Drawn at rest it promises it about nothing, and a dimmed first line with
// clear space above it reads as precisely the cut-off document the fade was added to soften — which is what the
// session list did, over its own first group heading, while sitting at the top of a list that fits on screen.
test("an edge fades only where the document continues past it", async () => {
    const { page, errors } = await open(PHONE);
    const alpha = (sel, pseudo) => page.evaluate(([s, p]) => {
        const el = document.querySelector(s);
        if (!el) return null;
        const cs = getComputedStyle(el, p);
        return cs.display === "none" ? 0 : parseFloat(cs.opacity);
    }, [sel, pseudo]);

    // The list, at its top: nothing continues above, so the top never fades; the bottom fades exactly when the list
    // is longer than the screen. Measured, not assumed: whether the demo world's list fits depends on the viewport and
    // on how many sessions it holds, and a test that assumed "fits" broke when one was added.
    const list = page.locator(".chat-list-scroll");
    await list.waitFor();
    await expect.poll(() => alpha(".chat-list-scroll", "::before")).toBe(0);
    const overflows = await list.evaluate((el) => el.scrollHeight > el.clientHeight + 1);
    await expect.poll(() => alpha(".chat-list-scroll", "::after")).toBe(overflows ? 1 : 0);
    if (overflows) {
        // At its end, the bottom no longer continues, so it stops fading and the top starts.
        await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await expect.poll(() => alpha(".chat-list-scroll", "::after")).toBe(0);
        await expect.poll(() => alpha(".chat-list-scroll", "::before")).toBe(1);
        await list.evaluate((el) => { el.scrollTop = 0; });
    }

    // A transcript long enough to scroll, which opens pinned to its newest turn: the end is reached, the start is
    // several screens up, so the top fades and the bottom does not.
    const key = await longThread(page, 30, "fade");
    await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
    await page.locator(".chat-transcript").getByText("Answer 29").waitFor();
    await expect.poll(() => alpha(".chat-transcript", "::after")).toBe(0);
    await expect.poll(() => alpha(".chat-transcript", "::before")).toBe(1);

    // And the other way round once the reader is back at the start.
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = 0; });
    await expect.poll(() => alpha(".chat-transcript", "::before")).toBe(0);
    await expect.poll(() => alpha(".chat-transcript", "::after")).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
});

// IN-CHAT OPTIONS ON A WIDE PAGE. The calm view has no header band by design, which left the session's own actions —
// looking at its page, exporting it — with no door at all on the view that is the default.
test("the wide chat's ⋮ carries the session's own options, and Export chat writes a file", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await page.locator(".chat-transcript").waitFor();
    await page.locator(".chat-more-float").click();
    const menu = page.locator(".chat-head-menu");
    await expect(menu).toContainText("Export chat");

    await menu.getByRole("menuitem", { name: /Export chat/ }).click();
    const dialog = page.locator(".chat-dialog");
    await expect(dialog.locator("h2")).toHaveText("Export chat");
    // Three shapes, and this page can print, so PDF is among them.
    await expect(dialog.locator(".chat-export-opt")).toHaveCount(3);

    // The file is really written: the export goes through the services seam to the platform's own saveFile, and
    // nothing before this checked that the chat page had one wired at all.
    const [download] = await Promise.all([
        page.waitForEvent("download"),
        dialog.getByRole("button", { name: "Export" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^ml-(chat|agent)-.*\.(md|zip)$/);
    await expect(dialog).toHaveCount(0);   // and it closes behind itself
    expect(errors).toEqual([]);
    await page.close();
});

// The collapse chevron has no gutter to sit in at a phone's width, and on the left of the footer row it was the one
// control in the transcript lined up with nothing — under the paragraph's first character, as if it belonged to it.
test("the answer's collapse control sits in the gutter on a wide page and with the other controls on a phone @mobile", async () => {
    const x = async (page, sel) => (await page.locator(sel).first().boundingBox()).x;
    const wide = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await wide.page.locator(".msg.asst .who-toggle").waitFor();
    expect(await x(wide.page, ".msg.asst .who-toggle")).toBeLessThan(await x(wide.page, ".msg.asst .md"));
    expect(wide.errors).toEqual([]);
    await wide.page.close();

    const phone = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`);
    await phone.page.locator(".msg.asst .who-toggle").waitFor();
    expect(await x(phone.page, ".msg.asst .who-toggle")).toBeGreaterThan(await x(phone.page, ".msg.asst .mrow .icon-btn"));
    expect(phone.errors).toEqual([]);
    await phone.page.close();
});

// Continue is the ONE thing a capped run offers, and the panel's pill is sized for a 360px column where everything
// is small together. On a page this wide that same pill read as a footnote under the line that had just said the
// run stopped — a chip among the prose rather than the way onward.
test("the Continue pill is sized as an action on a wide page, not as a chip", async () => {
    // CAPPED_HERE, not CAPPED: Continue is only offered on a run whose page still holds it.
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED_HERE)}`);
    const wrap = page.locator(".continue-wrap");
    await expect(wrap).toBeVisible();
    const box = await wrap.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(34);
    // Both halves of the split control fill it: a chevron half shorter than the button leaves a seam down the pill.
    expect((await page.locator(".continue-more").boundingBox()).height).toBe(box.height);
    expect(errors).toEqual([]);
    await page.close();
});

// "waiting on you" beside "1 approval" is the same fact in two voices. The badge is the one that says how many and
// reads at a glance, so where there is a count the count IS the status.
test("a session waiting on you says so once, as one badge", async () => {
    const { page, errors } = await open(DESKTOP);
    const meta = row(page, WAITING).locator(".chat-row-meta");
    await expect(meta.locator(".chat-appr-badge")).toHaveText("1 pending");
    await expect(meta).not.toContainText("waiting on you");
    await expect(meta.locator(".chat-status")).toHaveCount(0);
    // A status with no count of its own still speaks: the badge only replaces what it can say better.
    await expect(row(page, CAPPED).locator(".chat-status")).toHaveText("stopped at its step cap");
    expect(errors).toEqual([]);
    await page.close();
});

// A GATE THAT HAS NOT BEEN DRAWN YET IS NOT A GATE THAT IS OUT OF REACH, and reading the two alike put the bar on
// screen for a few frames of every reload: the summary says an approval is pending before the transcript's events
// have arrived, so there was no card to find, and the bar announced a gate about to appear right under it.
// Recorded with an observer rather than polled, because a flash is exactly what a poll misses.
test("the approval bar does not flash on load when the gate is right there", async () => {
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
        globalThis.__barSeen = 0;
        new MutationObserver((records) => {
            for (const r of records) for (const n of r.addedNodes) {
                if (n.nodeType === 1 && (n.matches?.(".chat-waiting") || n.querySelector?.(".chat-waiting"))) globalThis.__barSeen++;
            }
        }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${server.url}#/s/${encodeURIComponent(WAITING)}`);

    // The gate itself lands and is on screen, so the bar has nothing to say.
    await page.locator(".astep-approve").waitFor();
    await expect(page.locator(".astep-approve")).toBeInViewport();
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => globalThis.__barSeen)).toBe(0);
    await expect(page.locator(".chat-waiting")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// A card with neither a fix nor a Dismiss reads as a message that ignored you. The answer — it clears when the
// machine it is about is put right, and not before — belongs in a corner, not on every card.
test("a card that cannot be dismissed says why, by pointer and by tap", async () => {
    const { page, errors } = await open(DESKTOP, "#/attention");
    const cards = page.locator(".chat-att-item");
    const stuck = cards.filter({ hasText: "archive folder needs reconnecting" });
    const dismissable = cards.filter({ hasText: "No utility model" });

    // Only where there is nothing to press: a card you CAN dismiss has no question to answer.
    await expect(stuck.locator(".chat-att-why")).toHaveCount(1);
    await expect(dismissable.locator(".chat-att-dismiss")).toHaveCount(1);
    await expect(dismissable.locator(".chat-att-why")).toHaveCount(0);

    // Tapping says it IN the card. The panel's tooltip cannot: a touch tap begins with the pointerdown that hides it.
    await expect(stuck.locator(".chat-att-why-note")).toHaveCount(0);
    await stuck.locator(".chat-att-why").click();
    await expect(stuck.locator(".chat-att-why-note")).toContainText("until it is put right on Work laptop");
    await stuck.locator(".chat-att-why").click();
    await expect(stuck.locator(".chat-att-why-note")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// `width: 100%` is not redundant beside `margin: 0 auto`. The scroller is a flex COLUMN, so the column is a flex
// item, and auto side margins on one centre it at its CONTENT width rather than filling to the cap — which made
// every chat as wide as its own longest line, so the column moved when you changed session.
test("every session's column is the same width, whatever is in it", async () => {
    const { page, errors } = await open(DESKTOP);
    const widths = [];
    for (const key of [WAITING, CHAT, CAPPED]) {
        await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
        await page.locator(".chat-transcript > div").waitFor();
        await page.waitForTimeout(100);
        widths.push(Math.round((await page.locator(".chat-transcript > div").boundingBox()).width));
    }
    expect(new Set(widths).size, `column widths differed: ${widths.join(", ")}`).toBe(1);
    // And it is the reading measure, not whatever the content happened to need.
    expect(widths[0]).toBeGreaterThan(600);
    expect(errors).toEqual([]);
    await page.close();
});

// The notes sit UNDER the results, so one about a machine the filter has excluded reads as being about the results
// above it: picking Lab box and being told to reconnect Work laptop's folder looks like Lab box is the one at fault.
test("the archive-folder note follows the device filter, rather than speaking for every machine", async () => {
    const { page, errors } = await open(DESKTOP, "#/search");
    const foot = page.locator(".chat-search-foot");
    const devices = page.locator(".chat-search-devices");

    // Across every device, the lapsed one is named.
    await expect(foot).toContainText("Work laptop's archive folder");

    // Narrowed to a machine that has no such problem, it says nothing at all.
    await devices.getByRole("button", { name: "Lab box" }).click();
    await expect(foot).toHaveCount(0);

    // Narrowed to the machine it IS about, it comes back.
    await devices.getByRole("button", { name: "Work laptop" }).click();
    await expect(foot).toContainText("Work laptop's archive folder");
    expect(errors).toEqual([]);
    await page.close();
});

// Being invisible at rest does not make a thing take no room. The fold chevron sat between a runtime's name and its
// badge, so a heading with a badge held a chevron-shaped hole in the middle of itself — which reads as the badge
// having drifted away from the name.
test("a runtime's fold chevron sits after everything its heading says, not inside it", async () => {
    const { page, errors } = await open(DESKTOP);
    const head = page.locator(".chat-rt", { hasText: "Lab box" });
    const x = async (sel) => (await head.locator(sel).boundingBox()).x;
    const [name, chip, tri] = [await x(".chat-rt-name"), await x(".chat-chip"), await x(".tri")];
    expect(chip).toBeGreaterThan(name);
    expect(tri).toBeGreaterThan(chip);
    // And the badge follows the name closely, rather than across a gap left for something you cannot see.
    const nameBox = await head.locator(".chat-rt-name").boundingBox();
    expect(chip - (nameBox.x + nameBox.width)).toBeLessThan(12);
    expect(errors).toEqual([]);
    await page.close();
});

// A fade you have not earned yet must not be on screen AT ALL. It used to default to drawn and be taken away once
// the scroller had been measured, so a session opened at its start showed the fade for a frame and you watched it
// leave. Sampled every frame from before the app loads, because one look after the fact sees only the end state.
test("opening a session that is already at its start never shows the fade at all @mobile", async () => {
    const page = await browser.newPage({ viewport: PHONE });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
        globalThis.__fades = [];
        const tick = () => {
            const el = document.querySelector(".chat-transcript");
            if (el) {
                const top = getComputedStyle(el, "::before"), bot = getComputedStyle(el, "::after");
                globalThis.__fades.push([top.display === "none" ? 0 : parseFloat(top.opacity), parseFloat(bot.opacity)]);
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
    await page.goto(`${server.url}#/s/${encodeURIComponent(CHAT)}`);
    await page.locator(".chat-transcript").getByText("Per token, the cache holds").waitFor();
    await page.waitForTimeout(400);

    // This transcript fits, so nothing continues in either direction and neither fade was ever entitled to draw.
    const fades = await page.evaluate(() => globalThis.__fades);
    expect(fades.length).toBeGreaterThan(5);   // the sampler really ran
    expect(Math.max(...fades.map((f) => f[0]))).toBe(0);
    expect(Math.max(...fades.map((f) => f[1]))).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
});

// The back button used to be positioned absolutely over the corner while this bar carried 60px of padding to dodge
// it — two mechanisms placing two things that belong together, and it read as exactly that: a chevron adrift above a
// pill that had drifted the other way. The bar now holds the way back alone, and the model is inside the box.
test("starting a session on a phone leads with the way back; the model is in the box @mobile", async () => {
    const { page, errors } = await open(PHONE);
    await page.getByRole("button", { name: "New session" }).click();
    const bar = page.locator(".chat-start-top");
    await expect(bar).toBeVisible();
    const back = bar.locator(".chat-sheet-back");
    const model = page.locator(".chat-start-box .tp-pill-model");
    await expect(back).toBeVisible();
    await expect(model).toBeVisible();
    await expect(bar.locator(".tp-pill-model")).toHaveCount(0);

    // The bar is above the page, the back button at its start.
    const [b, m, whole] = [await back.boundingBox(), await model.boundingBox(), await bar.boundingBox()];
    expect(b.x - whole.x).toBeLessThan(24);
    expect(b.y + b.height).toBeLessThan(m.y);
    expect(errors).toEqual([]);
    await page.close();
});

// Every other row on this panel is a short string that right-aligns into a tidy column; a wrapping SET of chips is
// not that kind of value, and squeezed into 60% at the right it came out centre-ragged. And the storage bars each
// sized their own value column, so a row of bars ended in three different places — the one thing bars are for.
test("the runtime panel's lists read as lists: chips left and full width, bars ending together", async () => {
    const { page, errors } = await open(DESKTOP, "#/settings/runtimes");
    const caps = page.locator(".rt-caps");
    await expect(caps).toBeVisible();

    // The chips start at the row's left edge and every wrapped line starts there too.
    const xs = await caps.locator(".chat-chip").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
    expect(new Set(xs.filter((x, i) => i === 0 || x < xs[i - 1])).size).toBe(1);
    // And the label above them is a label, not a 240px column turned on its side.
    const label = await caps.locator("xpath=../div[@class='chat-set-label']").boundingBox();
    expect(label.height).toBeLessThan(60);

    // Every bar ends at the same place, whatever its figure reads.
    const rights = await page.locator(".stor-tools .stor-toolbar").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().right)));
    expect(rights.length).toBeGreaterThan(1);
    expect(new Set(rights).size, `bars ended at ${rights.join(", ")}`).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
});

// The storage history was a picture you could not ask anything of, and the largest sessions were names you then had to
// go and find. The chart reads out any day under the pointer, and a listed session opens as a chat on its own runtime.
test("the runtime's storage chart reads out a day, and a largest session opens as a chat", async () => {
    const { page, errors } = await open(DESKTOP, "#/settings/runtimes");
    const plot = page.locator(".tc-plot");
    await plot.scrollIntoViewIfNeeded();
    const box = await plot.boundingBox();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2);
    const tip = page.locator(".cursor-tip");
    await expect(tip).toContainText("Total");
    await expect(page.locator(".rc-cross")).toHaveCount(1);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 120);
    await expect(tip).toHaveCount(0);

    // Every figure in the list ends in one column, buttons or not.
    const rows = page.locator(".stor-largest .stor-open");
    expect(await rows.count()).toBeGreaterThan(1);
    const rights = await rows.evaluateAll((els) => els.map((e) => Math.round(e.lastElementChild.getBoundingClientRect().right)));
    expect(new Set(rights).size, `sizes ended at ${rights.join(", ")}`).toBe(1);

    const name = (await rows.first().locator("span").first().textContent()).trim();
    await rows.first().click();
    await expect(page).toHaveURL(/#\/s\/laptop%3A/);
    await expect(page.locator(".stor")).toHaveCount(0);
    await expect(page.locator(".chat-list .chat-row.active")).toContainText(name);
    expect(errors).toEqual([]);
    await page.close();
});

// The list and the phone's list are the same list. Four things had drifted: the status sat LAST, after a hostname of
// a different width on every row; the agent marker was a panel badge at 0.75em inside a .86em line, so it read at
// about two-thirds of the words beside it; the meta line wrapped; and what needs you was only findable by knowing
// which machine it was on.
test("the session list reads as the phone's: status first, one line, and what needs you at the top", async () => {
    const { page, errors } = await open(DESKTOP);
    const row = page.locator(`.chat-list .chat-row[data-session="${WAITING}"]`).last();
    const meta = row.locator(".chat-row-meta");
    const x = async (sel) => (await meta.locator(sel).boundingBox()).x;

    // WHERE IT STANDS, then WHERE IT LIVES. What it is (the robot) and its page host left the row (Shane, 2026-12-16);
    // the hover card says both.
    expect(await x(".chat-appr-badge")).toBeLessThan(await x(".chat-row-rt"));
    await expect(meta.locator(".agent-badge, .chat-page")).toHaveCount(0);

    // One line, whatever is on it — a status that drops to a second row is in a different place on every row.
    for (const h of await page.locator(".chat-list .chat-row-meta").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
        expect(h).toBeLessThan(20);
    }

    // And what is waiting on you is the first group, however many machines there are — and it LEAVES its own group
    // while it is up there: the same row twice within one screen reads as a bug.
    const groups = page.locator(".chat-list .chat-group");
    await expect(groups.first()).toHaveClass(/chat-needs-you/);
    await expect(groups.first().locator(".chat-row")).toHaveCount(1);
    await expect(page.locator(`.chat-list .chat-row[data-session="${WAITING}"]`)).toHaveCount(1);

    // Pinning from up here cannot move the row, so it says so instead: the press did something.
    await expect(groups.first().locator(".chat-row-pin")).toHaveCount(0);
    await page.locator(".chat-needs-you .chat-row-wrap").getByRole("button", { name: /options/i }).click();
    await page.getByRole("menuitem", { name: /^Pin to the top/ }).click();
    await expect(groups.first().locator(".chat-row-pin")).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

// A capped run was offering BOTH ways forward at once, and only one of them could work: Continue is delivered
// through the page that still holds the run, so on a run whose tab has closed the runtime answers "the page no
// longer holds this run" and the press does nothing. The bolder of the two buttons was the one that could not.
test("a capped run offers the one way forward that works, not both", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    await beforeDetachedResume(page);
    // Its tab is open, so it carries on in place — and there is nothing to resume onto.
    await expect(page.locator(".continue-wrap")).toBeVisible();
    await expect(page.locator(".chat-resume")).toHaveCount(0);

    // Its page has gone, so the offer is to put it back on one. Continue would reach nothing.
    await page.goto(`${server.url}#/s/${encodeURIComponent(CAPPED)}`);
    await beforeDetachedResume(page);
    await expect(page.locator(".chat-resume")).toBeVisible();
    await expect(page.locator(".continue-wrap")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// And resuming ASKS HOW FAR, because a resume that re-homes a run and leaves it stopped is two presses for one
// intention: you opened this to make it go.
test("resuming a run picks its budget and carries it on in one press", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED)}`);
    await beforeDetachedResume(page);
    await page.getByRole("button", { name: "Resume on a page" }).click();
    const dialog = page.locator(".chat-dialog");
    await expect(dialog.locator("h2")).toHaveText("Resume this run");
    await expect(dialog.locator(".chat-seg-opt")).toHaveCount(3);
    await dialog.getByRole("radio", { name: "50 steps" }).click();
    await dialog.getByRole("button", { name: "Resume and go" }).click();

    // The command carried the budget, and the run is going rather than sitting on a page waiting to be pressed again.
    await expect.poll(async () => (await commands(page)).filter((c) => c.type === "session.resume").at(-1)?.maxSteps).toBe(50);
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// One corner, two buttons, two different primitives: the copy is an icon button and its neighbour is a code-block
// tool. The box had been copied across once and the metrics had not, so they stood 20px and 18px side by side, on a
// text baseline rather than a line of their own.
test("the buttons in an output cell's corner are one set, not two", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(WAITING)}`);
    await page.locator(".astep", { hasText: "exec" }).first().locator("button").first().click();
    const corner = page.locator(".r-outcorner").first();
    await expect(corner.locator("button")).toHaveCount(2);

    const boxes = await corner.locator("button").evaluateAll((els) => els.map((e) => {
        const r = e.getBoundingClientRect();
        return { h: Math.round(r.height), top: Math.round(r.top), right: Math.round(r.right) };
    }));
    expect(new Set(boxes.map((b) => b.h)).size, `heights differed: ${boxes.map((b) => b.h)}`).toBe(1);
    expect(new Set(boxes.map((b) => b.top)).size, `tops differed: ${boxes.map((b) => b.top)}`).toBe(1);
    // Side by side in one row, close together — not scattered across the corner.
    const gaps = boxes.slice(1).map((b, i) => b.right - b.h - boxes[i].right);
    for (const g of gaps) expect(Math.abs(g)).toBeLessThan(30);
    expect(errors).toEqual([]);
    await page.close();
});

// A notice is centred on the COLUMN being read, not the window — beside a session list the window's middle is off to
// one side of the thread. But the measurement outlived the thing measured: going back to the list unmounts that pane
// and the notice stayed where it had been, which on a phone put it half off the left of the screen, where it can be
// neither read nor dismissed.
test("a notice stays on screen when the pane it was centred on goes away @mobile", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    await page.locator(".continue-run").waitFor();
    // Twice in one tick: the first press sets the run going, so the second is refused and says so.
    await page.evaluate(() => {
        const b = document.querySelector(".continue-run");
        b.click();
        b.click();
    });
    const notices = page.locator(".chat-notices");
    await expect(notices).toBeVisible();

    await page.locator(".chat-sheet-back").click();
    await expect(page.locator(".chat-list")).toBeVisible();
    await expect(notices).toBeVisible();
    const box = await notices.boundingBox();
    const width = page.viewportSize().width;
    expect(box.x, `notice starts at ${box.x}`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `notice ends at ${box.x + box.width} of ${width}`).toBeLessThanOrEqual(width);
    expect(errors).toEqual([]);
    await page.close();
});

// A step that CANNOT close has nothing to animate, and the guard for that said `awaiting` — but a gated step in calm
// closes like any other, because the intent line above it says what is being asked. So the one step you are most
// likely to be poking at snapped shut while every step beside it eased.
test("a gated step closes the way every other step closes", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(WAITING)}`);
    const heights = async (name) => page.evaluate(async (tool) => {
        const step = [...document.querySelectorAll(".astep")].find((e) => e.textContent.includes(tool));
        const head = step.querySelector("button");
        head.click();
        await new Promise((r) => setTimeout(r, 400));
        const opened = step.getBoundingClientRect().height;
        head.click();
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => requestAnimationFrame(r));
        return { opened, afterTwoFrames: step.getBoundingClientRect().height };
    }, name);

    // Two frames in, a step that is easing shut has barely moved. One that snapped has already lost most of itself.
    for (const tool of ["exec", "fetch_url"]) {
        const { opened, afterTwoFrames } = await heights(tool);
        expect(opened).toBeGreaterThan(80);
        expect(afterTwoFrames, `${tool} snapped instead of easing`).toBeGreaterThan(opened * 0.9);
    }
    expect(errors).toEqual([]);
    await page.close();
});

// Continuing has to CARRY ON. The demo set the summary to `running` and emitted nothing else, but the transcript is
// built from EVENTS, not from the summary — so the run still read as stopped at its cap, the button stayed, and
// pressing it again was refused with "only a run stopped at its step cap can continue".
test("continuing a capped run carries it on, and the offer goes with it", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    const steps = () => page.locator(".astep").count();
    const before = await steps();
    await expect(page.locator(".continue-wrap")).toBeVisible();

    await page.locator(".continue-run").click();
    await expect.poll(steps).toBeGreaterThan(before);
    await expect(page.locator(".continue-wrap")).toHaveCount(0);
    // And it is not still asking: pressing again is what produced the refusal.
    await expect(page.locator(".chat-notice")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// WATCHING A RUN THINK is the only thing on the page that tells a slow step from a stuck one, so it is simply on.
// It was a CHOICE for a machine on the account, because every `agent-stream` event carried the whole answer so far
// rather than the part that is new — 118 MB for a five-minute turn. A remote preview now carries a bounded tail at a
// fixed rate, which measured 1.70 MB for the same turn and does not grow with it, so there is nothing left to choose
// between and the control that asked is gone. What is pinned here is that the flag is still SENT.
test("a run streams its thinking, with nothing to ask about it", async () => {
    const { page, errors } = await open(DESKTOP);
    await page.locator(".chat-start-box textarea").waitFor();
    await expect(page.getByRole("button", { name: /^Thinking:/ })).toHaveCount(0);

    await page.locator(".chat-start-box textarea").fill("summarise this");
    await page.locator(".chat-start-box textarea").press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", stream: true });

    // A CHAT is not an agent run and never asked: it streams its reply through its own path, so the flag that
    // belongs to a run's thinking must not appear on one.
    await page.locator(".chat-list .chat-start").click();
    await pickKind(page, "Chat");
    await page.locator(".chat-start-box textarea").fill("just a question");
    await page.locator(".chat-start-box textarea").press("Enter");
    const chat = (await commands(page)).at(-1);
    expect(chat.stream, "no flag at all, rather than a false one").toBe(undefined);
    expect(errors).toEqual([]);
    await page.close();
});

test("an account with nobody to sign a removal says so, and only once a hub is able to mean it", async () => {
    // The seam the unit tests cannot reach: the hub's answer is a signal written by the host (`accountRevoker`), and
    // this is it arriving in the DOM. The rule itself is tests/hub-revocation.test.mjs (all four decode rows) and the
    // wording is tests/chat-core.test.mjs; what is checked here is that the card appears at all, and that the two
    // silences leave the inbox exactly as it was.
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(() => {
        globalThis.__pairFake.setMembership({
            label: "Shane's phone", role: "client", hubUrl: "wss://hub.example", fingerprint: "5ab0e19c44d2",
            root: true, mayPair: true, principal: "5ab0e19c".repeat(8),
            renewable: true, notAfterMs: Date.now() + 80 * 86_400_000,
        });
    });
    await page.locator(".chat-att-btn, .chat-gear-btn").first().click();
    const card = page.locator(".chat-att-item", { hasText: "remove another" });

    // A HUB THAT CANNOT SAY SAYS NOTHING. `unknown` is an older hub, a record that did not verify, and an account
    // nobody has asked about: a warning fired on any of them would be wrong far more often than right.
    await page.evaluate(() => globalThis.__pairFake.setRevoker("unknown"));
    await expect(card).toHaveCount(0);
    await page.evaluate(() => globalThis.__pairFake.setRevoker("signer"));
    await expect(card).toHaveCount(0);

    // Only a hub that keeps the record and holds none.
    await page.evaluate(() => globalThis.__pairFake.setRevoker("none"));
    await expect(card.first()).toBeVisible();
    // What FAILS, rather than a verdict on the account: the removal works where you make it and reaches nothing else.
    await expect(card.first()).toContainText("go on trusting the removed device");
    await expect(card.first()).toContainText("root key");
    await expect(card.first().getByRole("button", { name: "Pair a device" })).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the signer refreshes its pairing from the inbox: one press to the code, saying who should scan it", async () => {
    // The one device on an account that cannot renew itself is the one that signs revocations, and its quarter is a
    // refreshed pairing. The inbox used to send it to "the device holding the account's root key", which has no
    // button for this, so the single device needing a human was the one being misdirected.
    const { page, errors } = await open(DESKTOP);

    // This device is now the signer, with its window closing.
    await page.evaluate(() => {
        globalThis.__pairFake.setMembership({
            label: "Shane's phone", role: "client", hubUrl: "wss://hub.example", fingerprint: "5ab0e19c44d2",
            root: false, mayPair: true, principal: "5ab0e19c".repeat(8),
            mayRevoke: true, renewable: true, notAfterMs: Date.now() + 5 * 86_400_000,
        });
    });

    // The inbox says it, in the words that do not make somebody wonder what they lose.
    await page.locator(".chat-att-btn, .chat-gear-btn").first().click();
    const card = page.locator(".chat-att-item", { hasText: "access runs out" }).first();
    await expect(card).toContainText("refreshes its pairing");
    await expect(card).toContainText("Nothing is lost");
    await expect(card).not.toContainText("Open that one");

    // ONE PRESS to the code, not to a list: the item says what to do and this is it being done.
    await card.getByRole("button", { name: "Refresh pairing" }).click();
    const refresh = page.locator("section[aria-label='Refresh pairing']");
    await expect(refresh).toContainText("the one grant a renewal may never re-issue");
    // TYPING IS A ROUTE, and on a laptop-only account it is the only sane one: the signer is the extension runtime
    // and the root is the standalone client, two browsers on one machine with no camera pointed at either screen.
    // A heading that said only "scan" read as though scanning were the only way, which this would have caught.
    await expect(refresh).toContainText("Nothing is lost");

    await refresh.getByRole("button", { name: "Show the code" }).click();
    // The code, and WHO IS SUPPOSED TO SCAN IT: a device that may pair, which is not this one.
    await expect(page.locator("section[aria-label='Refresh pairing'] p", { hasText: "Settings → Devices → Pair a device" }))
        .toContainText("On Work laptop");
    await expect(page.locator("section[aria-label='Refresh pairing'] h3")).toContainText("or type the code");
    await expect(page.locator("section[aria-label='Refresh pairing'] .pair-code")).toBeVisible();
    // The QR itself, by its own class and with real modules in it: `svg` alone would match any icon on the page.
    const qr = page.locator("section[aria-label='Refresh pairing'] svg.pair-qr");
    await expect(qr).toBeVisible();
    expect(Number(await qr.getAttribute("data-modules"))).toBeGreaterThan(50);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a status line only where nothing else shows liveness ---

/** The watched run's one tool call RETURNS: from here the model is thinking about it, and nothing on screen says so. */
const toolReturned = (page) => page.evaluate((k) => {
    const hash = k.split(":").pop();
    globalThis.__chatFake.emit(k, {
        kind: "agent-step", id: `${hash}-1r`, ts: Date.now(), save: false, session: { hash, turn: 1 },
        step: 1, seq: 1, tool: "python_exec", arguments: {}, result: "ok", toolMs: 1200,
    });
}, WATCHED);

test("a tool in flight is shown by its own step, so the reading view drops the status line until it returns", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WATCHED)}`, ORDINARY_FOLD);
    const note = page.locator(".pending-note");
    // The run's python_exec is still running and its step pulses: a "Running Python…" line under it says it twice.
    await expect(page.locator(".astep.tool.pending")).toBeVisible();
    await expect(note).toBeHidden();
    // It returns: now the model is thinking about the result, and the footer is the only thing that says so.
    await toolReturned(page);
    await expect(note).toBeVisible();
    await expect(note).toContainText("Thinking about the Python output");
    expect(errors, "no page errors").toEqual([]);
});

test("while the model streams, the reading view drops the status line and the pulse — the words ARE the signal", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WATCHED)}`, ORDINARY_FOLD);
    const note = page.locator(".pending-note");
    // A running run with nothing arriving: the footer is the only thing saying so, and it says it.
    await toolReturned(page);
    await expect(note).toBeVisible();

    // Now the model starts streaming. `LiveStream` draws the reply a line above, so the footer's phrase would
    // be a clone of that reply's first line, and the pulse a second copy of the fact that it is moving.
    await page.evaluate((k) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9,
        content: "A man walks into a bar", tokens: 12,
    }), WATCHED);
    await expect(page.locator(".msg.asst.streaming")).toBeVisible();
    await expect(page.locator(".msg.asst.streaming")).toContainText("A man walks into a bar");
    await expect(note, "the status line goes while the reply is being written").toBeHidden();
    await expect(page.locator(".msg.asst.streaming .live-dot"), "and so does the lone pulse").toBeHidden();

    // The DETAILED view is instrumentation, not reading: it keeps both.
    await reading(page);
    await calmRow(page).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".pending-note"), "the panel-style view keeps its running bar").toBeVisible();
    expect(errors, "no page errors").toEqual([]);
});

test("an answer streaming in holds each citation's place by its label, and settling into the real one does not grow it in again", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WATCHED)}`, ORDINARY_FOLD);
    await page.evaluate((k) => {
        const hash = k.split(":").pop();
        globalThis.__chatFake.emit(k, {
            kind: "agent-step", id: `${hash}-1r`, ts: Date.now(), save: false, session: { hash, turn: 1 },
            step: 1, seq: 1, tool: "python_exec", token: "d1e2f30", arguments: {}, result: "42", toolMs: 1200,
        });
    }, WATCHED);
    const text = "The count is in. ![the count](@tool:d1e2f30) That is all of them.";
    await page.evaluate(([k, content]) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9, content, tokens: 20,
    }), [WATCHED, text]);
    const live = page.locator(".msg.asst.streaming");
    await expect(live.locator(".tok-streaming"), "the embed holds its place by its label").toHaveText("the count");
    await expect(live, "and never as the literal Markdown").not.toContainText("@tool:");

    await page.evaluate(([k, summary]) => globalThis.__chatFake.emit(k, {
        kind: "agent-result", id: `${k.split(":").pop()}-ans`, ts: Date.now(), save: true,
        session: { hash: k.split(":").pop(), turn: 9 }, steps: 9, hitCap: false, summary,
    }), [WATCHED, text]);
    await expect(live).toHaveCount(0);
    const settled = page.locator(".msg.asst").last();
    await expect(settled.locator(".tok-val"), "the real value takes its place (a short one, inline)").toHaveText("42");
    await expect(settled.locator(".tok-streaming")).toHaveCount(0);
    // The live bubble and the settled answer are different elements: without the hand-over the answer the reader
    // just watched vanished and grew back in from nothing.
    const growing = await settled.evaluate((el) => el.getAnimations().filter((a) => a.effect?.target === el).length);
    expect(growing, "the settled answer is not animated in as a new arrival").toBe(0);
    expect(errors, "no page errors").toEqual([]);
});

test("a streamed THOUGHT also silences the status line, which would otherwise count the same tokens twice", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WATCHED)}`, ORDINARY_FOLD);
    await toolReturned(page);
    await expect(page.locator(".pending-note")).toBeVisible();
    await page.evaluate((k) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9,
        reasoning: "let me think about this one", reasoningTokens: 9,
    }), WATCHED);
    // The thought block renders it with its own ticking count; "Thinking… (9 tok)" underneath is the same
    // number said twice, which is what the screenshots showed.
    await expect(page.locator(".pending-note")).toBeHidden();
    expect(errors, "no page errors").toEqual([]);
});

test("a call being written keeps its progress line in the reading view, and a pulsing clock says when it has gone quiet", async () => {
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.clock.install();
    await page.goto(server.url + `#s=${encodeURIComponent(WATCHED)}`);
    await page.locator(".chat-transcript").waitFor();
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-focus")), "the reading view quiets previews").toBe(true);
    // Unfinished: a call whose arguments are complete is written, and a written call has nothing more due, so no quiet clock.
    const args = JSON.stringify({ code: "import math\nfor i in range(3):\n    print(math.sqrt(i))" }).slice(0, -12);
    await page.evaluate(([k, a]) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9,
        calls: [{ index: 0, name: "python_exec", args: a, chars: a.length }],
    }), [WATCHED, args]);
    const line = page.locator(".live-call .astep-preview");
    // Focus mode hides a tool row's preview as chrome, and this one went with it: in the reading view a stalled call
    // and a slow one looked the same again.
    await expect(line, "the progress line is not hidden as chrome").toBeVisible();
    await expect(line).toContainText("writing…");
    await page.clock.fastForward(6000);
    // Said by a pulsing clock, not a yellow line: the words are its accessible name and its tip.
    const quiet = page.locator(".live-call .live-call-quiet");
    await expect(quiet, "and it says when nothing has arrived").toBeVisible();
    await expect(quiet).toHaveAttribute("aria-label", /no output for \d+s/);
    await expect(page.locator(".live-call .live-call-stall"), "without the loud line").toBeHidden();
    expect(await quiet.evaluate((el) => getComputedStyle(el).animationName), "pulsing, as a wait still going on").toBe("live-call-quiet");
    await quiet.hover();
    await page.clock.fastForward(1000);   // the tip's hover delay
    await expect(page.locator(".cursor-tip, [role=tooltip]").filter({ hasText: /no output for \d+s/ }).first(), "its words on hover").toBeVisible();
    // The next fragment clears it.
    await page.evaluate(([k, a]) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9,
        calls: [{ index: 0, name: "python_exec", args: a + " ", chars: a.length + 1 }],
    }), [WATCHED, args]);
    await expect(quiet, "gone once text arrives again").toHaveCount(0);
    expect(errors, "no page errors").toEqual([]);
});

test("an answer written as a call streams in as the reply in the reading view, and settles without growing in again", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WATCHED)}`);
    const text = "## The count\n\nThere are **42** of them, all accounted for.";
    const emitCall = (args) => page.evaluate(([k, a]) => globalThis.__chatFake.emit(k, {
        kind: "agent-stream", id: k.split(":").pop(), ts: Date.now(), save: false,
        session: { hash: k.split(":").pop(), turn: 9 }, step: 9, localStep: 9,
        calls: [{ index: 0, name: "answer", args: a, chars: a.length }],
    }), [WATCHED, args]);
    const args = JSON.stringify({ text });
    await emitCall(args.slice(0, 40));
    const reply = page.locator(".live-answer .msg.asst.streaming");
    // It used to be drawn as a tool block ("answer · writing…") with its text indented under it, which jumped into the
    // reply column when it landed, and arrived in chunks instead of the reading view's word-by-word fade.
    await expect(reply, "drawn as the reply").toBeVisible();
    await expect(page.locator('.live-call[data-tool="answer"]'), "not as a call").toBeHidden();
    await emitCall(args.slice(0, -2));
    await expect(reply).toContainText("all accounted for");

    await page.evaluate(([k, summary]) => globalThis.__chatFake.emit(k, {
        kind: "agent-result", id: `${k.split(":").pop()}-ans`, ts: Date.now(), save: true,
        session: { hash: k.split(":").pop(), turn: 9 }, steps: 9, hitCap: false, summary,
    }), [WATCHED, text]);
    await expect(reply).toHaveCount(0);
    const settled = page.locator(".msg.asst").last();
    await expect(settled).toContainText("all accounted for");
    const growing = await settled.evaluate((el) => el.getAnimations().filter((a) => a.effect?.target === el).length);
    expect(growing, "the settled answer is not animated in as a new arrival").toBe(0);

    // The detailed view keeps the call: it is instrumentation, and the call is what the model sent.
    await reading(page);
    await calmRow(page).click();
    await page.keyboard.press("Escape");
    await emitCall(args.slice(0, 40));
    await expect(page.locator('.live-call[data-tool="answer"]')).toBeVisible();
    await expect(page.locator(".live-answer")).toBeHidden();
    expect(errors, "no page errors").toEqual([]);
});

// --- following the newest turn ---

test("opening a running step at the bottom keeps the page following its output", async () => {
    const { page, errors } = await open(DESKTOP);
    const hash = "f011040d", key = `laptop:${hash}`;
    const emit = (e) => page.evaluate(([k, h, ev]) => globalThis.__chatFake.emit(k, { id: h, ts: Date.now(), save: ev.kind !== "agent-stream", session: { hash: h, turn: 0 }, ...ev }), [key, hash, e]);
    await page.evaluate(([k, h]) => globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "running", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Count to forty" }), [key, hash]);
    await emit({ kind: "agent", task: "Count to forty", model: "fake", maxSteps: 10 });
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const scroller = page.locator(".chat-transcript");
    await scroller.waitFor();
    const gap = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    const code = Array.from({ length: 40 }, (_, i) => `print("line ${i}")`).join("\n");
    // As a streamed run sends it: the call written first, then the step that replaces it, which the reader opens.
    const args = JSON.stringify({ code });
    await emit({ kind: "agent-stream", step: 1, localStep: 1, calls: [{ index: 0, name: "python_exec", args, chars: args.length }] });
    await emit({ kind: "agent-step", step: 1, seq: 1, pending: true, tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code } });
    const head = page.locator('.astep.tool[data-astep-seq="1"] .astep-head');
    await head.waitFor();
    await page.waitForTimeout(400);
    // The click is a gesture, and opening the step grows the page; the follow's own glide down to the new bottom was
    // read as the reader scrolling away, and the page stopped following just as the output began.
    await head.click();
    let out = "";
    for (let i = 0; i < 16; i++) {
        out += `line ${i}\n`;
        await emit({ kind: "agent-step", step: 1, seq: 1, streamOutput: out });
        await page.waitForTimeout(120);
    }
    expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight), "the page has somewhere to scroll").toBe(true);
    await expect.poll(gap, { timeout: 3000 }).toBeLessThan(40);
    expect(errors, "no page errors").toEqual([]);
});

// The other half: a tap opening a FINISHED step is someone about to read it, so the follow yields. Reduced motion makes the
// order certain: the step grows in one frame and the follow jumps rather than glides, which is the order run 46139651961
// (job 140962739070) caught by chance, with the tapped dot carried from 335 px to -121 px and its tip taken down.
test("opening a finished step on a phone keeps its head on screen rather than following the bottom @mobile", async () => {
    const ctx = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
        await page.goto(`${server.url}#/s/${encodeURIComponent(WAITING)}`);
        const step = page.locator(".astep.tool").first();
        const head = step.locator(".astep-head");
        await expect(head).toBeVisible();
        await page.waitForTimeout(300);
        await head.tap();
        await expect(step).toHaveClass(/\bopen\b/);
        const scroller = page.locator(".chat-transcript");
        expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight), "opening the step gave the page somewhere to scroll").toBe(true);
        await page.waitForTimeout(500);
        const [h, v] = await Promise.all([head.boundingBox(), scroller.boundingBox()]);
        expect(h && v && h.y >= v.y - 1 && h.y + h.height <= v.y + v.height + 1, `the tapped head is still in the transcript's view (head ${JSON.stringify(h)}, view ${JSON.stringify(v)})`).toBe(true);
        expect(errors, "no page errors").toEqual([]);
    } finally { await ctx.close(); }
});

// A wheel that brings the reader back TO the bottom re-sticks (onScroll), and output streamed within the gesture's
// window is followed: the observer's own unstick is for a tap that opens a step, never a scroll (review of #2202).
test("wheeling back to the bottom keeps the page following output streamed straight after", async () => {
    const { page, errors } = await open(PHONE);
    const hash = "f011040e", key = `laptop:${hash}`;
    const emit = (e) => page.evaluate(([k, h, ev]) => globalThis.__chatFake.emit(k, { id: h, ts: Date.now(), save: ev.kind !== "agent-stream", session: { hash: h, turn: 0 }, ...ev }), [key, hash, e]);
    await page.evaluate(([k, h]) => globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "running", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Count to forty" }), [key, hash]);
    await emit({ kind: "agent", task: "Count to forty", model: "fake", maxSteps: 10 });
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const scroller = page.locator(".chat-transcript");
    await scroller.waitFor();
    const gap = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    const code = Array.from({ length: 40 }, (_, i) => `print("line ${i}")`).join("\n");
    await emit({ kind: "agent-step", step: 1, seq: 1, pending: true, tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code } });
    const head = page.locator('.astep.tool[data-astep-seq="1"] .astep-head');
    await head.waitFor();
    await head.click();
    let out = "";
    const more = async (n) => {
        for (let i = 0; i < n; i++) {
            out += `line ${out.length}\n`;
            await emit({ kind: "agent-step", step: 1, seq: 1, streamOutput: out });
            await page.waitForTimeout(60);
        }
    };
    await more(6);
    expect(await scroller.evaluate((el) => el.scrollHeight > el.clientHeight), "the page has somewhere to scroll").toBe(true);
    await expect.poll(gap, { timeout: 3000 }).toBeLessThan(40);
    // The reader's wheel, on the transcript itself (not the running step, whose gestures keep the follow anyway): up, then
    // back down to the bottom.
    const wheel = (dy, top) => scroller.evaluate((el, [d, t]) => { el.dispatchEvent(new WheelEvent("wheel", { deltaY: d, bubbles: true })); el.scrollTop = t === null ? el.scrollTop + d : el.scrollHeight; }, [dy, top]);
    await wheel(-300, null);
    await page.waitForTimeout(100);
    expect(await gap(), "the wheel up left the bottom").toBeGreaterThan(40);
    await wheel(600, "bottom");
    await page.waitForTimeout(50);
    const h0 = await scroller.evaluate((el) => el.scrollHeight);
    await more(8);
    expect(await scroller.evaluate((el) => el.scrollHeight) - h0, "the page grew after the wheel").toBeGreaterThan(40);
    await expect.poll(gap, { timeout: 3000 }).toBeLessThan(40);
    expect(errors, "no page errors").toEqual([]);
});

// --- a press holds the follow ---

/** A session that scrolls, with a settled answer holding a link, a finished step (with `tree`, one whose value is a
 *  JSON tree; with `result`, one returning that value), and (with `running`) a step still running. `stream(ms)` then
 *  grows it by a line every `ms` and `hush()` stops that. */
async function followed(page, hash, { running = false, tree = false, table = false, result = "1" } = {}) {
    const key = `laptop:${hash}`;
    await page.evaluate(([k, h, running, tree, table, result]) => {
        const f = globalThis.__chatFake;
        const emit = (turn, ev) => f.emit(k, { id: h, ts: Date.now(), save: ev.kind !== "agent-stream", session: { hash: h, turn }, ...ev });
        f.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "running", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Compare fares" });
        emit(0, { kind: "agent", task: "Compare fares", model: "fake", maxSteps: 30 });
        const filler = Array.from({ length: 40 }, (_, i) => `- fare ${i}`).join("\n");
        emit(0, { kind: "agent-result", steps: 0, hitCap: false, summary: `${filler}\n\nThe [fare table](https://example.com/fares) has them all, as listed above for both legs.` });
        emit(1, { kind: "agent", task: "And the return leg?", model: "fake", maxSteps: 30 });
        if (tree) {
            const value = JSON.stringify({ stops: [1, 2, 3, 4, 5, 6] });
            emit(1, { kind: "agent-step", step: 1, seq: 1, tool: "python_exec", arguments: { code: "1" }, result: value, renderOut: { type: "python-out", value }, toolMs: 90 });
        } else if (table) emit(1, { kind: "agent-step", step: 1, seq: 1, tool: "exec", arguments: { js: "1" }, result: "ok", renderOut: { type: "table", columns: ["leg", "fare"], rows: [["out", 40], ["return", 55]] }, toolMs: 90 });
        else emit(1, { kind: "agent-step", step: 1, seq: 1, tool: "exec", arguments: { js: "1" }, result, toolMs: 90, ...(result === "1" ? {} : { renderOut: { type: "python-out", value: result } }) });
        if (running) emit(1, { kind: "agent-step", step: 2, seq: 2, pending: true, tool: "python_exec", arguments: { code: "1" }, renderIn: { type: "python-in", mode: "script", code: "1" } });
        let n = 0, text = "";
        globalThis.__more = () => {
            text += `- return ${n++}\n`;
            if (running) emit(1, { kind: "agent-step", step: 2, seq: 2, streamOutput: text });
            else emit(1, { kind: "agent-stream", step: 2, localStep: 2, content: text, tokens: n });
        };
        globalThis.__clicked = [];
        window.addEventListener("click", (e) => { const a = e.target.closest?.("a"); if (a) { globalThis.__clicked.push(a.textContent); e.preventDefault(); } }, true);
    }, [key, hash, running, tree, table, result]);
    await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
    await page.locator(`main[data-session="${key}"] .astep.tool`).first().waitFor();
    const scroller = page.locator(".chat-transcript");
    const top = () => scroller.evaluate((el) => el.scrollTop);
    const height = () => scroller.evaluate((el) => el.scrollHeight);
    const gap = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    // The streamed answer's first draw, before any press: positions read after it hold still until `stream()`.
    await page.evaluate(() => globalThis.__more());
    await page.waitForTimeout(400);
    await expect.poll(gap).toBeLessThan(2);
    return {
        top, height, gap,
        stream: () => page.evaluate(() => { globalThis.__iv = setInterval(globalThis.__more, 100); }),
        hush: () => page.evaluate(() => clearInterval(globalThis.__iv)),
        clicked: () => page.evaluate(() => globalThis.__clicked),
        /** Wait until the transcript is `px` taller than `from`. */
        grew: (from, px = 60) => expect.poll(height).toBeGreaterThan(from + px),
        link: page.locator('.chat-transcript a[href="https://example.com/fares"]'),
        head: (seq) => page.locator(`.chat-transcript .astep.tool[data-astep-seq="${seq}"] > .astep-head`),
    };
}
/** The middle of the first line box of `locator`. */
const lineMiddle = (locator) => locator.evaluate((e) => { const r = e.getClientRects()[0]; return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; });

for (const [name, viewport] of [["desktop", DESKTOP], ["phone width", PHONE]]) {
    test(`${name}: a press on a settled link while an answer streams holds the transcript, reaches the link, and then catches up`, async () => {
        const { page, errors } = await open(viewport, "", ORDINARY_FOLD);
        const w = await followed(page, "f0110501");
        const p = await lineMiddle(w.link);
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        const held = await w.top();
        await w.stream();
        await w.grew(await w.height());
        expect(await w.top(), "nothing scrolls while the pointer is down").toBe(held);
        await w.hush();
        await page.mouse.up();
        expect(await w.clicked(), "the click reaches what was pressed").toEqual(["fare table"]);
        await expect.poll(w.gap).toBeLessThan(2);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });
}

test("a press that lands mid-glide stops the glide, and the release brings the bottom back", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110502");
    const seen = await page.evaluate(async () => {
        const el = document.querySelector(".chat-transcript"), link = el.querySelector('a[href="https://example.com/fares"]');
        const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const from = el.scrollHeight;
        globalThis.__more();
        // The first frame on which the glide has begun and has not arrived.
        for (let i = 0; i < 60 && !(el.scrollHeight > from && gap() > 1 && gap() < el.scrollHeight - from - 1); i++) await frame();
        const mid = gap();
        link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1 }));
        const at = el.scrollTop;
        for (let i = 0; i < 20; i++) await frame();
        const after = el.scrollTop;
        link.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        return { mid, at, after };
    });
    expect(seen.mid, "the press began with the glide under way").toBeGreaterThan(1);
    expect(seen.after).toBe(seen.at);
    await expect.poll(w.gap).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a press during which nothing arrives scrolls nothing on release", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110503");
    // A few px off the bottom: near enough that the follow stays on.
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop -= 20; });
    await page.waitForTimeout(200);
    const at = await w.top(), p = await lineMiddle(w.link);
    await page.mouse.click(p.x, p.y, { delay: 100 });
    await page.waitForTimeout(300);
    expect(await w.top()).toBe(at);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

for (const [name, held] of [["a press", 0], ["a press longer than a tap's window", 1400]]) test(`${name} that opens a finished step while an answer streams leaves its head where it was pressed`, async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, held ? "f011050d" : "f0110504");
    const head = w.head(1), p = await lineMiddle(head);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    const at = (await head.boundingBox()).y;
    await w.stream();
    await w.grew(await w.height());
    await w.hush();
    if (held) await page.waitForTimeout(held);
    await page.mouse.up();
    await expect(head.locator("..")).toHaveClass(/\bopen\b/);
    await page.waitForTimeout(400);
    expect(Math.abs((await head.boundingBox()).y - at)).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

for (const streams of [false, true]) {
    test(`a press that opens a branch of a JSON tree leaves it where it was pressed, ${streams ? "while an answer streams" : "with nothing streaming"}`, async () => {
        const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
        const w = await followed(page, streams ? "f0110509" : "f0110508", { tree: true });
        await w.head(1).click();
        const branch = page.locator(".chat-transcript .jt-clickable", { hasText: "stops" }).last();
        await branch.waitFor();
        await page.waitForTimeout(1300);   // past the tap's window (USER_SCROLL_MS) of the click that opened the step
        await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await expect.poll(w.gap).toBeLessThan(2);
        await page.waitForTimeout(300);
        const p = await lineMiddle(branch), rows = await page.locator(".chat-transcript .jt-row").count();
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        const at = (await branch.boundingBox()).y;
        if (streams) { await w.stream(); await w.grew(await w.height()); await w.hush(); }
        else await page.waitForTimeout(100);
        await page.mouse.up();
        await expect.poll(() => page.locator(".chat-transcript .jt-row").count()).toBeGreaterThan(rows + 3);
        await page.waitForTimeout(400);
        expect(Math.abs((await branch.boundingBox()).y - at)).toBeLessThan(2);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });
}

test("a press that opened a branch leaves it in place for lines that stream long after it", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011050c", { tree: true });
    await w.head(1).click();
    const branch = page.locator(".chat-transcript .jt-clickable", { hasText: "stops" }).last();
    await branch.waitFor();
    await page.waitForTimeout(1300);   // past the tap's window (USER_SCROLL_MS) of the click that opened the step
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(300);
    const p = await lineMiddle(branch), rows = await page.locator(".chat-transcript .jt-row").count();
    await page.mouse.click(p.x, p.y, { delay: 100 });
    await expect.poll(() => page.locator(".chat-transcript .jt-row").count()).toBeGreaterThan(rows + 3);
    const at = (await branch.boundingBox()).y;
    await page.waitForTimeout(1300);   // past this press's window too
    await w.stream();
    await w.grew(await w.height());
    await w.hush();
    await page.waitForTimeout(400);
    expect(Math.abs((await branch.boundingBox()).y - at)).toBeLessThan(2);
    expect(Math.abs(at - p.y), "the release left it under the pointer").toBeLessThan(30);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a press that opens a branch in the same frame as its release leaves it where it was pressed", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011050b", { tree: true });
    await w.head(1).click();
    await page.locator(".chat-transcript .jt-clickable", { hasText: "stops" }).last().waitFor();
    await page.waitForTimeout(1300);   // past the tap's window (USER_SCROLL_MS) of the click that opened the step
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(300);
    const seen = await page.evaluate(async () => {
        const branch = [...document.querySelectorAll(".chat-transcript .jt-clickable")].filter((e) => e.textContent.includes("stops")).pop();
        const inner = document.querySelector(".chat-transcript").firstElementChild;
        const frame = () => new Promise((r) => requestAnimationFrame(r)), y = () => branch.getBoundingClientRect().y;
        const from = y(), tall = inner.offsetHeight;
        branch.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1 }));
        await frame();
        await frame();
        // A task right after a frame: the release's own task runs before the next one, so the page's resize is reported
        // only once the hold is over.
        await new Promise((r) => setTimeout(r));
        let frames = 0;
        const count = () => { frames++; requestAnimationFrame(count); };
        requestAnimationFrame(count);
        branch.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        branch.click();
        await new Promise((r) => setTimeout(r));
        await new Promise((r) => setTimeout(r));
        const before = frames;
        await new Promise((r) => setTimeout(r, 400));
        return { before, grew: inner.offsetHeight - tall, moved: Math.abs(y() - from) };
    });
    expect(seen.before, "the release ran before the next frame").toBe(0);
    expect(seen.grew, "the branch opened").toBeGreaterThan(50);
    expect(seen.moved).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a press by a reader who has scrolled up leaves them there, though lines arrived during it", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011050a");
    await w.link.hover();
    for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -50); await page.waitForTimeout(50); }
    await page.waitForTimeout(1300);   // the wheel's own window (USER_SCROLL_MS) is over
    expect(await w.gap(), "well off the bottom").toBeGreaterThan(100);
    const at = await w.top(), p = await lineMiddle(w.link);
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await w.stream();
    await w.grew(await w.height());
    await w.hush();
    await page.mouse.up();
    expect(await w.clicked()).toEqual(["fare table"]);
    await page.waitForTimeout(400);
    expect(await w.top()).toBe(at);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a press on the running step's head leaves the follow going", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110505", { running: true });
    await w.head(2).click();   // open, so its output grows the page
    await page.waitForTimeout(400);
    const p = await lineMiddle(w.head(2));
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    const held = await w.top();
    await w.stream();
    await expect.poll(w.top, "the follow goes on under this press").toBeGreaterThan(held + 20);
    await w.hush();
    await page.mouse.up();
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("dragging a selection while an answer streams selects text, and the follow goes on after the release", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110506");
    const box = await w.link.boundingBox();
    // From the plain words after the link: a drag that begins on a link drags the link.
    await page.mouse.move(box.x + box.width + 6, box.y + box.height / 2);
    await page.mouse.down();
    const held = await w.top();
    await w.stream();
    await page.mouse.move(box.x + box.width + 200, box.y + box.height / 2, { steps: 5 });
    await page.waitForTimeout(1300);   // longer than a tap's window (USER_SCROLL_MS)
    expect(await w.top()).toBe(held);
    await page.mouse.up();
    expect(await page.evaluate(() => String(getSelection()))).toContain("them all");
    await w.grew(await w.height());
    await w.hush();
    await expect.poll(w.gap).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("touch: a finger held on a link while an answer streams reaches it, and a finger that scrolls still scrolls @mobile", async () => {
    const { page, errors } = await open(PHONE, "", ORDINARY_FOLD, true);
    const w = await followed(page, "f0110507");
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    const p = await lineMiddle(w.link);
    await touch("touchStart", [p]);
    const held = await w.top();
    // Lines at once, and waited for in the page: a finger held for half a second is a long press, which sends no click.
    await page.evaluate(async () => {
        const el = document.querySelector(".chat-transcript"), from = el.scrollHeight;
        for (let i = 0; i < 4; i++) globalThis.__more();
        while (el.scrollHeight < from + 60) await new Promise((r) => requestAnimationFrame(r));
    });
    expect(await w.top(), "nothing scrolls while the finger is down").toBe(held);
    await touch("touchEnd", []);
    await expect.poll(w.clicked).toEqual(["fare table"]);
    await expect.poll(w.gap).toBeLessThan(2);
    await w.stream();
    // Past a tap's window, so the drag below starts on a transcript that scrolls nothing of its own accord.
    // A finger moving down the screen scrolls up the transcript, and the reader is left there.
    await touch("touchStart", [{ x: 200, y: 300 }]);
    for (let i = 1; i <= 12; i++) { await touch("touchMove", [{ x: 200, y: 300 + i * 30 }]); await page.waitForTimeout(16); }
    await touch("touchEnd", []);
    await page.waitForTimeout(600);
    expect(await w.gap()).toBeGreaterThan(100);
    const there = await w.top();
    await w.grew(await w.height());
    expect(Math.abs(await w.top() - there)).toBeLessThan(2);
    await w.hush();
    expect(errors, "no page errors").toEqual([]);
    await page.context().close();
});

// Which tap stops the follow: one that OPENED something, asked of the pressed control itself. Each with both pointers.
for (const pointer of ["mouse", "touch"]) {
    /** A page for `pointer` with a followed session, and that pointer's `down(locator)`, `up()` and `tap(locator)`. */
    const tapped = async (hash, options) => {
        const touch = pointer === "touch";
        const { page, errors } = await open(touch ? PHONE : DESKTOP, "", ORDINARY_FOLD, touch);
        const w = await followed(page, hash, options);
        const cdp = touch ? await page.context().newCDPSession(page) : null;
        const down = async (locator) => {
            const p = await lineMiddle(locator);
            if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
            else { await page.mouse.move(p.x, p.y); await page.mouse.down(); }
        };
        const up = () => (cdp ? cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }) : page.mouse.up());
        const done = async () => { expect(errors, "no page errors").toEqual([]); await (touch ? page.context().close() : page.close()); };
        return { page, w, cdp, down, up, done, tap: async (locator) => { await down(locator); await up(); } };
    };
    const tag = pointer === "touch" ? " @mobile" : "";
    /** Press `locator` while text streams, release, and let more lines arrive before the stream stops. */
    const pressWhileStreaming = async ({ w, down, up }, locator) => {
        await down(locator);
        await w.stream();
        await w.grew(await w.height(), 20);
        await up();
        await w.grew(await w.height());
        await w.hush();
    };

    test(`${pointer}: a link tapped while text streams leaves the follow on${tag}`, async () => {
        const t = await tapped("f0110511");
        await pressWhileStreaming(t, t.w.link);
        expect(await t.w.clicked()).toEqual(["fare table"]);
        await expect.poll(t.w.gap).toBeLessThan(2);
        await t.done();
    });

    test(`${pointer}: a finished step opened while text streams stops the follow, and its head stays where it was${tag}`, async () => {
        const t = await tapped("f0110512");
        const head = t.w.head(1), at = (await head.boundingBox()).y;
        await pressWhileStreaming(t, head);
        await expect(head).toHaveAttribute("aria-expanded", "true");
        await t.page.waitForTimeout(400);
        expect(Math.abs((await head.boundingBox()).y - at)).toBeLessThan(2);
        expect(await t.w.gap()).toBeGreaterThan(40);
        await t.done();
    });

    if (pointer === "touch") test("touch: a tap whose click comes well after its release opens what was under the finger @mobile", async () => {
        const t = await tapped("f01105a1");
        const head = t.w.head(1), at = (await head.boundingBox()).y, p = await lineMiddle(head);
        // The browser sends a tap's click on its own, later than the release, to what stands at the point by then.
        const send = (type) => t.page.evaluate(([type, p]) => document.elementFromPoint(p.x, p.y).dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerType: "touch", clientX: p.x, clientY: p.y, buttons: type === "pointerdown" ? 1 : 0 })), [type, p]);
        await send("pointerdown");
        await t.w.stream();
        await t.w.grew(await t.w.height(), 20);
        await t.w.hush();
        await send("pointerup");
        await t.page.waitForTimeout(150);
        expect(Math.abs((await head.boundingBox()).y - at), "the transcript waits for the click").toBeLessThan(2);
        await t.page.evaluate((p) => document.elementFromPoint(p.x, p.y).click(), p);
        await expect(head).toHaveAttribute("aria-expanded", "true");
        await t.page.waitForTimeout(700);
        expect(Math.abs((await head.boundingBox()).y - at)).toBeLessThan(2);
        await t.done();
    });

    test(`${pointer}: a JSON tree branch opened while text streams stops the follow, and its row stays where it was${tag}`, async () => {
        const t = await tapped("f0110519", { result: JSON.stringify({ fares: Array.from({ length: 6 }, (_, i) => ({ leg: i, price: 100 + i })) }) });
        // Open the step (the reading view draws its value as a tree) with no tap of the reader's, then back to the bottom.
        const step = t.page.locator('.chat-transcript .astep.tool[data-astep-seq="1"]');
        await t.w.head(1).evaluate((b) => b.click());
        const row = step.locator(".jt-row.jt-clickable", { hasText: "fares" }).last();
        await row.waitFor();
        await t.page.waitForTimeout(600);
        await t.page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await expect.poll(t.w.gap).toBeLessThan(2);
        await t.page.waitForTimeout(200);
        const at = (await row.boundingBox()).y, rows = await step.locator(".jt-row").count();
        await pressWhileStreaming(t, row);
        await expect.poll(() => step.locator(".jt-row").count()).toBeGreaterThan(rows);
        await t.page.waitForTimeout(400);
        expect(Math.abs((await row.boundingBox()).y - at)).toBeLessThan(2);
        expect(await t.w.gap()).toBeGreaterThan(40);
        await expect(row).toHaveAttribute("aria-expanded", "true");
        await t.done();
    });

    test(`${pointer}: a step closed while text streams leaves the follow on${tag}`, async () => {
        const t = await tapped("f0110513");
        const head = t.w.head(1);
        await t.tap(head);
        await expect(head).toHaveAttribute("aria-expanded", "true");
        await t.page.waitForTimeout(1300);   // past the opening tap's window
        // Opening it left the bottom; back there, the follow is on again.
        await t.page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
        await expect.poll(t.w.gap).toBeLessThan(2);
        await t.page.waitForTimeout(200);
        await pressWhileStreaming(t, head);
        await expect(head).toHaveAttribute("aria-expanded", "false");
        await expect.poll(t.w.gap).toBeLessThan(2);
        await t.done();
    });

    test(`${pointer}: a step opened in one session says nothing about the session opened just after${tag}`, async () => {
        const t = await tapped("f0110514");
        await t.page.evaluate(() => { globalThis.__moreThere = globalThis.__more; });
        await followed(t.page, "f0110515");
        await t.tap(t.w.head(1));
        await expect(t.w.head(1)).toHaveAttribute("aria-expanded", "true");
        await t.page.evaluate(() => { location.hash = "#/s/" + encodeURIComponent("laptop:f0110514"); });
        await t.page.locator('main[data-session="laptop:f0110514"] .astep.tool').first().waitFor();
        await expect.poll(t.w.gap).toBeLessThan(2);
        const from = await t.w.height();
        for (let i = 0; i < 4; i++) { await t.page.evaluate(() => globalThis.__moreThere()); await t.page.waitForTimeout(100); }
        expect(await t.w.height()).toBeGreaterThan(from + 60);
        await expect.poll(t.w.gap).toBeLessThan(2);
        await t.done();
    });

    test(`${pointer}: a scroll up just after a tap still stops the follow${tag}`, async () => {
        const t = await tapped("f0110516");
        await t.tap(t.w.link);
        await t.w.stream();
        if (t.cdp) {
            await t.cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 300 }] });
            for (let i = 1; i <= 8; i++) { await t.cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y: 300 + i * 30 }] }); await t.page.waitForTimeout(16); }
            await t.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        } else await t.page.mouse.wheel(0, -300);
        await t.page.waitForTimeout(600);
        const there = await t.w.top();
        expect(await t.w.gap()).toBeGreaterThan(100);
        await t.w.grew(await t.w.height());
        await t.w.hush();
        expect(Math.abs(await t.w.top() - there)).toBeLessThan(2);
        await t.done();
    });
}

test("Enter on a step's head opens it and stops the follow; Enter on a link leaves it on", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110517");
    await w.link.focus();
    await page.keyboard.press("Enter");
    await w.stream();
    await w.grew(await w.height());
    await w.hush();
    await expect.poll(w.gap).toBeLessThan(2);
    await w.head(1).focus();
    await page.keyboard.press("Enter");
    await expect(w.head(1)).toHaveAttribute("aria-expanded", "true");
    await w.stream();
    await w.grew(await w.height());
    await w.hush();
    expect(await w.gap()).toBeGreaterThan(40);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// The reply's two ways open: its preview, which says no state, and its chevron, whose fold swaps only after an
// animation. Lines arrive during the hold, so a release that read the old state would jump over them.
for (const by of [".asst-collapsed", ".who-toggle"]) test(`a folded reply opened by its ${by.slice(1)} while text streams stops the follow, and its fold stays where it was`, async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, by === ".who-toggle" ? "f011051c" : "f0110518");
    // The first reply's own fold; the reply streaming below it has one of its own.
    const msg = page.locator(".chat-transcript .msg.asst").first(), fold = msg.locator(".who-toggle");
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await fold.evaluate((b) => b.click());   // folded with no tap of the reader's, and back to the bottom
    await expect(msg.locator(".asst-collapsed")).toBeVisible();
    await page.waitForTimeout(600);
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(200);
    const p = await lineMiddle(msg.locator(by)), at = (await fold.boundingBox()).y;
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await w.stream();
    await w.grew(await w.height(), 20);
    await page.mouse.up();
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await w.grew(await w.height());
    await w.hush();
    await page.waitForTimeout(600);
    expect(Math.abs((await fold.boundingBox()).y - at)).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// A press made in the page, so it reaches a control the reading view draws quietly, with lines arriving during it.
test("a reply switched to raw while text streams stops the follow", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011051d");
    const seen = await page.evaluate(async () => {
        const el = document.querySelector(".chat-transcript"), raw = el.querySelector(".msg.asst .raw-btn");
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        const from = el.scrollHeight;
        raw.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1 }));
        for (let i = 0; i < 4; i++) globalThis.__more();
        while (el.scrollHeight < from + 60) await frame();
        raw.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
        raw.click();
        await new Promise((r) => setTimeout(r, 400));
        // The switch changes the height above the view, so what is asked is whether the lines after it are followed.
        const at = el.scrollTop, then = el.scrollHeight;
        for (let i = 0; i < 4; i++) globalThis.__more();
        while (el.scrollHeight < then + 60) await frame();
        await new Promise((r) => setTimeout(r, 400));
        return { label: raw.textContent, moved: Math.abs(el.scrollTop - at) };
    });
    expect(seen.label, "the reply is drawn raw").toBe("nice");
    expect(seen.moved).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a folded output says it is open at its click, before its row has left", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A5e6f7a80");
    const answer = page.locator(".answer-rendered").first();
    const embed = answer.locator(".tok-block").filter({ has: page.locator(".r-df-table") });
    await embed.scrollIntoViewIfNeeded();
    await embed.locator(".fold-rail").click();
    const folded = answer.locator(".tok-folded");
    await expect(folded).toHaveAttribute("aria-expanded", "false");
    await page.waitForTimeout(600);
    expect(await folded.evaluate(async (row) => { row.click(); await Promise.resolve(); await new Promise((r) => setTimeout(r)); return row.getAttribute("aria-expanded"); })).toBe("true");
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// With reduced motion a step opens in one frame and the follow jumps, so only the observer's rule stands between a key's
// activation, which has no release, and a head carried off.
test("Enter on a tall step's head leaves it where it is, with reduced motion", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const w = await followed(page, "f011051a", { result: JSON.stringify(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`leg${i}`, i]))) });
    const head = w.head(1), at = (await head.boundingBox()).y;
    await head.evaluate((b) => b.focus({ preventScroll: true }));
    await page.keyboard.press("Enter");
    await expect(head).toHaveAttribute("aria-expanded", "true");
    await page.waitForTimeout(600);
    expect(Math.abs((await head.boundingBox()).y - at)).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("\"show more\" in a JSON tree pressed while text streams stops the follow", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011051b", { result: JSON.stringify(Array.from({ length: 250 }, (_, i) => i)) });
    const step = page.locator('.chat-transcript .astep.tool[data-astep-seq="1"]');
    await w.head(1).evaluate((b) => b.click());
    const more = step.locator("button.jt-more").last();
    await more.waitFor({ state: "attached" });
    await page.waitForTimeout(600);
    await more.evaluate((b) => b.scrollIntoView({ block: "nearest" }));   // the value's own cell scrolls inside
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(200);
    const p = await lineMiddle(more), rows = await step.locator(".jt-row").count();
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    const at = await w.top();
    await w.stream();
    await w.grew(await w.height(), 20);
    await page.mouse.up();
    await expect.poll(() => step.locator(".jt-row").count()).toBeGreaterThan(rows);
    await w.grew(await w.height());
    await w.hush();
    await page.waitForTimeout(400);
    expect(Math.abs(await w.top() - at)).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

/** Press `on` and release over the transcript with no click, while four lines stream. Answers the gap to the bottom once they are drawn. */
const pressWithNoClick = (page, on) => page.evaluate(async (on) => {
    const el = document.querySelector(".chat-transcript"), target = on ? el.querySelector(on) : el;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const from = el.scrollHeight;
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, buttons: 1 }));
    for (let i = 0; i < 4; i++) globalThis.__more();
    while (el.scrollHeight < from + 60) await frame();
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 400));
    return el.scrollHeight - el.scrollTop - el.clientHeight;
}, on);

test("a press on the transcript's own background leaves the follow on, though a step was opened before it", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f011051e");
    await w.head(1).click();
    await expect(w.head(1)).toHaveAttribute("aria-expanded", "true");
    await page.waitForTimeout(600);
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(200);
    expect(await pressWithNoClick(page, null)).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a press on a reply's raw switch that is released off it leaves the follow on", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    await followed(page, "f011051f");
    expect(await pressWithNoClick(page, ".msg.asst .raw-btn")).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a drag of a table's column grip, which hears its own press, leaves the follow on, though a step was opened before it", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const w = await followed(page, "f0110520", { table: true });
    await w.head(1).click();
    await expect(w.head(1)).toHaveAttribute("aria-expanded", "true");
    await page.waitForTimeout(600);
    await page.locator(".chat-transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(w.gap).toBeLessThan(2);
    await page.waitForTimeout(200);
    const grip = await page.locator(".chat-transcript .r-df-resize").first().boundingBox();
    const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.evaluate(async () => {
        const el = document.querySelector(".chat-transcript"), from = el.scrollHeight;
        for (let i = 0; i < 4; i++) globalThis.__more();
        while (el.scrollHeight < from + 60) await new Promise((r) => requestAnimationFrame(r));
    });
    await page.mouse.move(at.x + 40, at.y, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    expect(await w.gap()).toBeLessThan(2);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// --- what a remote client is not offered ---

test("the Run state panel is not offered here: it reads this browser's own runs, and a remote client has none", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    await page.locator(".chat-gear-btn").first().click();
    // Panels may be offered for other reasons; whichever it lists, the run's state is not among them.
    const panels = page.getByRole("menuitem", { name: "Panels" });
    if (await panels.count()) await panels.click();
    await expect(page.getByRole("menuitemcheckbox", { name: /Run state/ })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a returned value, as text and as a tree ---

test("a returned value drawn as a tree is the size its text is, at the page's code size", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A3f9a0c21", { "view.calm": false });
    const step = page.locator('[data-astep-seq="1"]');
    if (!(await step.getAttribute("class")).includes("open")) await step.locator(".astep-head, summary, [role=button]").first().click();
    const cell = step.locator(".r-py-val");
    const fs = (loc) => loc.evaluate((el) => getComputedStyle(el).fontSize);
    const textFs = await fs(cell.locator("pre.code").first());
    await cell.getByRole("button", { name: "tree" }).click();
    // A `.jt-row` is 0.86em of what holds it, and the tree's box already carried the code size: the tree drew at 0.86
    // of the text it replaced.
    expect(await fs(cell.locator(".jt-value .jt-row").first())).toBe(textFs);
    expect(textFs).toBe(await page.evaluate(() => getComputedStyle(document.querySelector(".chat")).getPropertyValue("--code-fs").trim()));
    expect(errors).toEqual([]);
    await page.close();
});

// --- "This model sees images" on the start page, as the Commander offers it (docs/spec/FILE_ATTACHMENTS.md) ---

test("the start page offers 'This model sees images' for a model whose vision is not reported, assumes it does, and remembers what the person says per model", async () => {
    const { page, errors } = await open(DESKTOP);
    const eye = page.locator(".chat-start-box .cmp-vis");
    const modelPill = page.getByRole("button", { name: /^Model:/ });
    const pickModel = async (name) => {
        await modelPill.click();
        await page.getByRole("listbox", { name: "Model" }).getByRole("option", { name }).click();
    };
    // The default (an Ollama model, whose vision is probed) and another local one: no toggle.
    await expect(modelPill).toHaveText("qwen3:32b");
    await expect(eye).toHaveCount(0);
    await pickModel(/gemma3:27b/);
    await expect(eye).toHaveCount(0);
    // A cloud model nobody said anything about: assumed to see images, drawn as the assumption.
    await pickModel(/gemini-flash-latest/);
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect(eye).toHaveClass(/assumed/);
    await expect(eye).toHaveAccessibleName("This model sees images");
    // The person says it does not: that is their word, and it stays across the kind and across another model.
    await eye.click();
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect(eye).not.toHaveClass(/assumed/);
    await pickKind(page, "Chat");
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await pickKind(page, "Agent");
    await pickModel(/gemma3:27b/);
    await pickModel(/gemini-flash-latest/);
    await expect(eye).toHaveAttribute("aria-pressed", "false");

    const box = page.locator(".chat-start-box textarea");
    await box.fill("read the chart");
    await box.press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", model: "litellm.google/gemini-flash-latest" });
    expect((await commands(page)).at(-1)).not.toHaveProperty("vision");

    // The word outlives the page: a reload still has it, and turning it back on is carried.
    await page.goto(server.url);
    await pickModel(/gemini-flash-latest/);
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await eye.click();
    await box.fill("read the chart again");
    await box.press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "agent.start", task: "read the chart again", vision: true });

    // A chat asks the same question of its model, and the stored word needs no second click.
    await page.goto(server.url);
    await pickKind(page, "Chat");
    await pickModel(/gemini-flash-latest/);
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await box.fill("what is in it");
    await box.press("Enter");
    await expect.poll(async () => (await commands(page)).at(-1)).toMatchObject({ type: "chat.start", text: "what is in it", vision: true });
    expect(errors).toEqual([]);
    await page.close();
});

// --- the composer's send hint ---

test("the send hint, once typed past, keeps its line's height and gives up its width", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const hint = page.locator(".composer-foot .chint");
    await expect(hint).toBeVisible();
    const foot = page.locator(".composer-foot");
    const before = await foot.evaluate((el) => el.getBoundingClientRect().height);
    expect(await hint.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(50);
    await page.locator(".composer .cinput").fill("x");
    // What follows the hint on its line (the run's token figures) must start the line, not wait where the hint ended.
    await expect.poll(() => hint.evaluate((el) => el.getBoundingClientRect().width)).toBe(0);
    expect(await foot.evaluate((el) => el.getBoundingClientRect().height)).toBe(before);
    expect(errors).toEqual([]);
    await page.close();
});

test("compact (mouse): the send hint stays, since keyboard hints are phone chrome a compact window keeps; a touch phone hides it", async () => {
    const compact = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`);
    await expect(compact.page.locator(".composer-foot .chint")).toBeVisible();
    expect(compact.errors).toEqual([]);
    await compact.page.close();
    const phone = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, null, true);
    await expect(phone.page.locator(".composer .cinput")).toBeVisible();
    await expect(phone.page.locator(".composer-foot .chint")).toBeHidden();
    expect(phone.errors).toEqual([]);
    await phone.page.close();
});

// --- the fold rail: the line down an open call or an embedded output closes it, as an open group's does ---

test("an open call's rail says what it does and closes it, through the same eased close", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A3f9a0c21");
    const step = page.locator('[data-astep-seq="1"]');
    await step.locator(".astep-head").click();
    await expect(step).toHaveClass(/open/);
    const rail = step.locator(".astep-body > .fold-rail");
    await rail.hover();
    await expect(page.locator(".cursor-tip")).toHaveText("Collapse this call");
    await rail.click();
    // The body is held for the close animation, then goes: the same two beats the header's own toggle has.
    await expect(step.locator(".astep-body.closing")).toHaveCount(1);
    await expect(step.locator(".astep-body")).toHaveCount(0);
    await expect(step).not.toHaveClass(/open/);
    expect(errors).toEqual([]);
    await page.close();
});

test("an embedded output's rail folds it to one row naming it, without jumping to its step, and the row opens it again", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A5e6f7a80");
    const answer = page.locator(".answer-rendered").first();
    const embed = answer.locator(".tok-block").filter({ has: page.locator(".r-df-table") });
    await expect(embed).toHaveCount(1);
    await embed.scrollIntoViewIfNeeded();
    const rail = embed.locator(".fold-rail");
    await rail.hover();
    await expect(page.locator(".cursor-tip")).toHaveText("Collapse this output");
    await rail.click();
    await expect(answer.locator(".tok-body.closing")).toHaveCount(1);
    const folded = answer.locator(".tok-folded");
    await expect(folded).toHaveText("Every fare, cheapest first");
    await expect(answer.locator(".r-df-table")).toHaveCount(0);
    // Folding is not following: the row is still in front of the reader, and no step was opened for them. (Not the
    // scroll offset: a transcript pinned to its bottom moves up by itself when the answer gets shorter.)
    await expect(folded).toBeInViewport();
    await expect(page.locator(".astep.tool.open")).toHaveCount(0);

    // The row leaves over the calm view's collapse beat before the body comes back, and the body's open lasts a fraction of a
    // second: a poll can fall either side of it, so a frame watcher records that it was ever there.
    await page.evaluate(() => { window.__opened = false; const f = () => { if (document.querySelector(".tok-body.opening")) window.__opened = true; else if (!window.__opened) requestAnimationFrame(f); }; f(); });
    await folded.click();
    await expect(answer.locator(".r-df-table")).toHaveCount(1);
    await page.waitForFunction(() => window.__opened === true);
    // …and by keyboard, which the rail is not: the folded row is a button of its own.
    await answer.locator(".tok-block .fold-rail").first().click();
    await answer.locator(".tok-folded").focus();
    await page.keyboard.press("Enter");
    await expect(answer.locator(".tok-folded")).toHaveCount(0);
 });

// --- the input box stacks once a line would wrap beside its controls ---

test("a paragraph gets the box's full width, the controls drop under it, and a short line brings them back", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const row = page.locator(".composer .composer-row");
    const box = row.locator(".cinput");
    // "Attach a file" where the runtime takes text files too (`capabilities.attachFiles`), else "Attach an image".
    const attach = row.getByRole("button", { name: /^Attach (an image|a file)$/ });
    const rect = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    await box.fill("a short line");
    await expect(row).not.toHaveClass(/stacked/);
    const inline = await rect(box);

    await box.fill("a paragraph long enough that it can no longer sit on one line beside the attach button, the model and send, so it wraps ".repeat(2));
    await expect(row).toHaveClass(/stacked/);
    const [wide, plus, r] = [await rect(box), await rect(attach), await rect(row)];
    expect(wide.w).toBeGreaterThan(inline.w + 60);
    expect(wide.w).toBeGreaterThan(r.w - 40);
    // The text sits ABOVE the controls, and send stays at the right.
    expect(plus.y).toBeGreaterThanOrEqual(wide.y + wide.h - 2);
    const send = await rect(row.getByRole("button", { name: /^(Send|Stop the run)$/ }));
    expect(send.x + send.w).toBeGreaterThan(r.x + r.w - 60);
    // The caret stays in the box through the switch: it is reordered, never remounted.
    await expect(box).toBeFocused();

    // Back to a line that fits: one row again. And a newline stacks however short the text is.
    await box.fill("short again");
    await expect(row).not.toHaveClass(/stacked/);
    await box.fill("two\nlines");
    await expect(row).toHaveClass(/stacked/);
    await box.fill("");
    await expect(row).not.toHaveClass(/stacked/);
    expect(errors).toEqual([]);
    await page.close();
});

// The PLACEHOLDER is not text. Chrome counts a wrapped placeholder in an empty textarea's `scrollHeight`, so at a width
// where it wraps beside the controls the box stacked, an empty stacked box unstacks, and the two flipped every render:
// the composer, and the transcript above it, jumped up and down for as long as the box stayed empty. A placeholder long
// enough to wrap at any width stands in for the screen size that showed it.
test("an empty box whose placeholder would wrap stays on one row, still", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const row = page.locator(".composer .composer-row");
    const box = row.locator(".cinput");
    await box.evaluate((el) => { el.placeholder = "Send a message to continue, ".repeat(6); });
    // An edit makes the box re-measure, and clearing it leaves it empty with only the placeholder in it.
    await box.fill("x");
    await row.evaluate((el) => {
        window.__flips = 0;
        new MutationObserver(() => { window.__flips++; }).observe(el, { attributes: true, attributeFilter: ["class"] });
    });
    await box.fill("");
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__flips)).toBeLessThanOrEqual(1);
    await expect(row).not.toHaveClass(/stacked/);
    // …and the placeholder stays on one line: the empty box is no taller than one line of text.
    const empty = await box.evaluate((el) => el.getBoundingClientRect().height);
    await box.fill("x");
    expect(empty).toBeLessThanOrEqual(await box.evaluate((el) => el.getBoundingClientRect().height));
    expect(errors).toEqual([]);
    await page.close();
});

// The way it was found: resizing the window across 760px (NARROW_PX), where the page switches between one pane and two
// and draws the session's composer again, empty. Just above it the two-pane composer is narrow enough for the
// placeholder to wrap. Down to phone width and back up, each width held long enough for a loop to show.
test("resizing the window across the pane breakpoint never sets the empty box flipping", async () => {
    const { page, errors } = await open({ width: 960, height: 800 }, `#/s/${encodeURIComponent(CHAT)}`);
    await expect(page.locator(".composer .cinput")).toBeVisible();
    await page.evaluate(() => {
        window.__flips = 0;
        new MutationObserver((ms) => { for (const m of ms) if (m.target.classList?.contains("composer-row")) window.__flips++; })
            .observe(document.body, { attributes: true, attributeFilter: ["class"], subtree: true });
    });
    const flips = [];
    const widths = [];
    for (let w = 900; w >= 600; w -= 20) widths.push(w);
    for (const w of [...widths, ...[...widths].reverse()]) {
        await page.setViewportSize({ width: w, height: 800 });
        const before = await page.evaluate(() => window.__flips);
        await page.waitForTimeout(150);
        flips.push([w, (await page.evaluate(() => window.__flips)) - before]);
    }
    expect(flips.filter(([, n]) => n > 1), "widths where the box kept flipping").toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

test("the busy view draws no fold rails: it keeps the panel's own disclosures", async () => {
    const { page, errors } = await open(DESKTOP, "#s=laptop%3A5e6f7a80", { "view.calm": false });
    await page.locator('[data-astep-seq="1"] .astep-head').click();
    await expect(page.locator('[data-astep-seq="1"]')).toHaveClass(/open/);
    await expect(page.locator(".fold-rail")).toHaveCount(0);
});

// --- the page's own text weights ---

test("normal text is light and emphasis medium, not the browser's 400 and 700", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const weight = (sel) => page.evaluate((s) => getComputedStyle(document.querySelector(s)).fontWeight, sel);
    expect(await weight("body")).toBe("300");
    expect(await weight(".md p")).toBe("300");
    expect(await weight(".md strong")).toBe("500");
    // Anything with an explicit weight of its own keeps it: a title is still a title against a 300 body.
    expect(await weight(".row-title")).toBe("500");
    expect(errors).toEqual([]);
    await page.close();
});

// --- a bad ending's list dot: there until this device has shown you the session ---

test("a capped session's list dot goes once it has been open here and stays gone across a reload; an unopened one, and a running one, keep theirs", async () => {
    // The demo world stamps its sessions from `Date.now()` at load, so a reload would make every session newer than
    // its mark, as if each had moved on. A real session's stamps are fixed; a fixed clock makes these so too.
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.clock.setFixedTime(new Date("2026-10-19T12:00:00Z"));
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    const shown = (key) => page.locator(`.chat-row[data-session="${key}"] .dot`).last().evaluate((e) => getComputedStyle(e).visibility);
    // The UPGRADE: nothing stored, so every bad ending shows its dot, as it did before.
    await expect.poll(() => shown(CAPPED)).toBe("visible");
    await expect.poll(() => shown(CAPPED_HERE)).toBe("visible");

    await row(page, CAPPED).click();
    await expect.poll(() => shown(CAPPED)).toBe("hidden");
    expect(await shown(CAPPED_HERE)).toBe("visible");
    // A run still working is not news to be read: opening it leaves its dot.
    await row(page, WATCHED).click();
    await page.waitForTimeout(300);
    expect(await shown(WATCHED)).toBe("visible");

    // Back with no session open (the hash would open one, which would mark it again): the mark was stored.
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await expect(page.locator(".chat-row.active")).toHaveCount(0);
    await expect.poll(() => shown(CAPPED_HERE)).toBe("visible");
    expect(await shown(CAPPED)).toBe("hidden");
    // The status words stay: only the dot that says "look" went.
    await expect(page.locator(`.chat-row[data-session="${CAPPED}"] .chat-status`).last()).toHaveText("stopped at its step cap");
    expect(errors).toEqual([]);
    await page.close();
});

// --- the row's hover card and the summary page say which tab a session is on now ---

test("desktop: a row's hover card names the kind, the tab it is on now by title and site, and the machine when there are several", async () => {
    const { page, errors } = await open(DESKTOP);
    await expect.poll(() => page.locator(".chat-list .chat-row").first().evaluate((e) => e.getAnimations().length), { timeout: 5000 }).toBe(0);
    const field = (k) => page.locator(`.hc-card .sum-line[data-field="${k}"] dd`);
    // POINTERS: an agent run on tab 41, still on the page it was recorded on, so the card has its title.
    await row(page, POINTERS).locator(".row-title .hc").hover();
    await expect(page.locator(".hc-card")).toBeVisible();
    await expect(field("kind")).toHaveText("Agent run");
    await expect(field("tab")).toHaveText("Flights AMS → LIS — flights.example");
    // The demo lists several runtimes, so the machine is named.
    await expect(field("runtime")).toHaveText("Work laptop");
    await page.mouse.move(900, 600);
    await expect(page.locator(".hc-card")).toHaveCount(0);
    // CAPPED: its tab closed (a page with no tab id), so it is on none.
    await row(page, CAPPED).locator(".row-title .hc").hover();
    await expect(field("tab")).toHaveText("No tab");
    await page.mouse.move(900, 600);
    // CHAT: a plain chat was never on a tab, and the card says nothing about one.
    await row(page, CHAT).locator(".row-title .hc").hover();
    await expect(field("kind")).toHaveText("Chat");
    await expect(field("tab")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the summary page closes with an X at the top right, copies its id, and its Tab line brings that tab to the front", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await page.locator(".chat-head-more").first().click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    const sheet = page.getByRole("dialog", { name: "Cheapest AMS → LIS fare" });
    await expect(sheet).toBeVisible();
    // No Close button at the foot: the way out is the X beside the title, at the top right of the card.
    await expect(sheet.locator(".chat-dialog-actions")).toHaveCount(0);
    const x = sheet.getByRole("button", { name: "Close" });
    const [xb, tb, card] = [await x.boundingBox(), await sheet.locator(".sum-title").boundingBox(), await sheet.boundingBox()];
    expect(xb.x, "the X is right of the title").toBeGreaterThan(tb.x + tb.width - 1);
    expect(card.x + card.width - (xb.x + xb.width), "and near the card's right edge").toBeLessThan(40);
    expect(xb.y - card.y, "and at its top").toBeLessThan(40);
    // The id has its copy button beside it.
    await expect(sheet.locator(".sum-hash")).toContainText("3f9a0c21");
    // The copy button copies the hash alone: not the title, not `runtime:hash`.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const hash = (await sheet.locator(".sum-hash-id").textContent()).trim();
    expect(hash).toBe(WAITING.split(":")[1]);
    await sheet.locator(".sum-hash").getByRole("button", { name: "Copy the session id" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(hash);
    // The Tab line names the tab it is on now, by title and whole address, and is the way to it.
    await expect(sheet.locator('.sum-line[data-field="page"]')).toHaveCount(0);
    const tab = sheet.locator('.sum-line[data-field="tab"] .sum-go');
    await expect(tab).toHaveText("Flights AMS → LIS — https://flights.example/search?from=AMS&to=LIS");
    // The Tab line is the page's ONLY way-to-somewhere: no other line is a `.sum-go` button.
    await expect(sheet.locator(".sum-go")).toHaveCount(1);
    await tab.click();
    await expect.poll(() => commands(page)).toContainEqual({ type: "tab.focus", runtime: "laptop", tabId: 41 });
    await x.click();
    await expect(sheet).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a session whose tab privacy mode covers (a tab id, no address, no title) says 'address not known' on the card and the Summary page, and names no title or site", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`);
    await page.evaluate((key) => globalThis.__chatFake.updateSummary(key, { page: { url: "", tabId: 41 }, currentPage: undefined }), POINTERS);
    await page.locator(".chat-list .chat-row").first().waitFor();
    await row(page, POINTERS).locator(".row-title .hc").hover();
    await expect(page.locator(".hc-card .sum-line[data-field=\"tab\"] dd")).toHaveText("address not known");
    await page.mouse.move(900, 600);
    await page.locator(".chat-head-more").first().click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    const sheet = page.getByRole("dialog", { name: "Fares, cited" });
    await expect(sheet.locator('.sum-line[data-field="tab"] dd')).toHaveText("address not known");
    await expect(sheet).not.toContainText("flights.example");
    await expect(sheet).not.toContainText("Flights AMS");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a session on no tab has a Tab line that says so and is not a button", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await page.locator(".chat-head-more").first().click();
    await page.getByRole("menuitem", { name: "Summary" }).click();
    const sheet = page.getByRole("dialog", { name: "Plot the fare prices" });
    await expect(sheet.locator('.sum-line[data-field="tab"] dd')).toHaveText("No tab");
    await expect(sheet.locator('.sum-line[data-field="tab"] button')).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a row's hover card opens at the pointer, not offset by the row's entrance animation ---

/**
 * Hovers a row title once its animated element (the `.chat-row`, or a revealed row's `.chat-row-wrap`) has no
 * animation left, and asserts the hover card opens just below the pointer and inside the window.
 */
async function expectCardAtPointer(page, title, animated) {
    // A bounded wait on the condition, not a sleep: while the entrance animation runs the transform is set and the card
    // would be misplaced for a reason other than the fill. Reaching the cap fails the row.
    await expect.poll(() => title.evaluate((e, sel) => e.closest(sel).getAnimations().length, animated), { timeout: 5000 }).toBe(0);
    await title.scrollIntoViewIfNeeded();
    const box = await title.boundingBox();
    const at = { x: box.x + 20, y: box.y + box.height / 2 };
    await page.mouse.move(at.x - 3, at.y);
    await page.mouse.move(at.x, at.y);
    const card = page.locator(".hc-card");
    await expect(card).toBeVisible();
    const r = await card.boundingBox();
    expect(r.y, "the card starts just below the pointer").toBeGreaterThanOrEqual(at.y);
    expect(r.y, "and not rows further down").toBeLessThan(at.y + 60);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(DESKTOP.width);
    expect(r.y + r.height).toBeLessThanOrEqual(DESKTOP.height);
}

test("desktop: a session row's hover card opens just below the pointer, inside the window, once the list has settled", async () => {
    const { page, errors } = await open(DESKTOP);
    // The entrance animation (chat-row-in) has ended; a fill that held its last keyframe left every row a containing block
    // for `position: fixed`, so the card was placed relative to the row and drawn rows below the pointer.
    await expectCardAtPointer(page, page.locator(".chat-list .chat-row .row-title .hc").nth(2), ".chat-row");
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a row revealed by 'N older' opens its hover card just below the pointer too", async () => {
    const { page, errors } = await open(DESKTOP);
    // The revealed row's own entrance (chat-older-in, on `.chat-row-wrap.revealed`) is the second fill that held a
    // transform; the first row above never reaches it.
    const laptop = page.locator(".chat-list .chat-group").filter({ has: page.locator(".chat-rt", { hasText: "Work laptop" }) });
    await laptop.getByRole("button", { name: /^48 older$/ }).click();
    const revealed = laptop.locator(".chat-row-wrap.revealed");
    await expect(revealed).toHaveCount(10);
    await expectCardAtPointer(page, revealed.first().locator(".row-title .hc"), ".chat-row-wrap");
    expect(errors).toEqual([]);
    await page.close();
});

// --- an idle page animates nothing forever ---

test("a busy session's list dot pulses when it appears, then rests at full colour; nothing on the idle page animates forever", async () => {
    const { page, errors } = await open(DESKTOP);
    const dot = page.locator(".chat-list .dot.pending").first();
    await expect(dot).toBeVisible();
    expect(await dot.evaluate((d) => getComputedStyle(d).animationName), "it still draws the eye").toBe("pulse");
    // Three one-second pulses, and then it is still: the page has nothing left to composite.
    await expect.poll(() => page.evaluate(() => document.getAnimations()
        .filter((a) => a.playState === "running" && a.effect?.getTiming().iterations === Infinity)
        .map((a) => `${a.animationName} on ${a.effect?.target?.className}`)), { timeout: 6000 }).toEqual([]);
    await expect.poll(() => dot.evaluate((d) => getComputedStyle(d).opacity), { timeout: 6000, message: "it rests at full colour" }).toBe("1");
    expect(errors).toEqual([]);
    await page.close();
});

// --- the composer's usage figure follows the session while it is open ---

// The footer's figure is the LATEST sample's prompt+completion. It is drawn by the composer, a child of the open
// pane, and must move when a new sample arrives on the open session, not only after the session is left and re-opened.
test("an open chat session's footer usage figure follows a new usage sample without re-opening", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CHAT)}`);
    const gauge = page.locator(".composer-foot .usage-gauge");
    await expect(gauge.locator(".tt-pop")).toContainText("236");
    for (const [turn, tokens] of [[1, 300], [2, 350], [3, 399]]) {
        await page.evaluate(([k, turn, tokens]) => {
            const hash = k.split(":")[1], ts = Date.now() + turn * 10;
            const base = { id: `${hash}-${turn}`, ts, save: true, session: { hash, turn } };
            globalThis.__chatFake.emit(k, { ...base, kind: "chat", streaming: false,
                request: { model: "qwen3:32b", extend: null, messages: [{ role: "user", content: `again ${turn}` }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
                config: { system: null, model: "qwen3:32b", think: null, schema: false, toolIds: null, maxTokens: null, save: true } });
            globalThis.__chatFake.emit(k, { ...base, ts: ts + 1, kind: "chat-result", model: "qwen3:32b", extend: null, reasoning: null, sources: null, structured: false,
                usage: { promptTokens: tokens - 10, completionTokens: 10, totalTokens: tokens }, content: `answer ${turn}` });
        }, [CHAT, turn, tokens]);
    }
    await expect(page.getByText("answer 3")).toBeVisible();
    // The demo's model has no known window, so the bare figure and the tooltip both carry the number.
    await expect(page.locator(".composer-foot .usage-total")).toHaveText("399 tok");
    await expect(gauge.locator(".tt-pop")).toContainText("399 tokens in context");
    expect(errors).toEqual([]);
    await page.close();
});

// --- the running token totals: off the calm page's composer line, on the session's Summary ---

test("the calm page draws no token totals under the composer and keeps the gauge in its place; the dev view and the Summary tab give the same figures", async () => {
    for (const viewport of [{ width: 1100, height: 800 }, PHONE]) {
        const at = `#s=${encodeURIComponent(CHAT)}`;
        const foot = async (page) => {
            await expect(page.locator(".composer-foot .usage-gauge")).toBeVisible();
            return page.locator(".composer-foot").evaluate((f) => {
                const g = f.querySelector(".usage-gauge").getBoundingClientRect(), box = f.parentElement.querySelector(".composer-row").getBoundingClientRect();
                // What the line is taller than the tallest thing still on it (14 px is its min-height): empty height.
                const tallest = Math.max(14, ...[...f.children].map((c) => c.getBoundingClientRect().height));
                return { spare: Math.round(f.getBoundingClientRect().height - tallest), gap: Math.round(box.right - g.right) };
            });
        };
        const dev = await open(viewport, at, { "view.calm": false });
        const stats = dev.page.locator(".composer-foot .run-stats");
        await expect(stats).toContainText(/[\d,]+ in\s*[\d,]+ out/);
        const [, inn, out] = (await stats.locator(".rstat").allTextContents()).join(" ").match(/([\d,]+) in ([\d,]+) out/).map(String);
        const before = await foot(dev.page);
        await dev.page.close();

        const { page, errors } = await open(viewport, at);
        await expect(page.locator(".composer-foot .run-stats")).toHaveCount(0);
        // Polled: the calm page's gauge slides in from the right (`chat-foot-from-right`), and each read takes both edges at once.
        await expect.poll(async () => (await foot(page)).gap, { message: "the gauge ends where it did against the message box" }).toBe(before.gap);
        expect((await foot(page)).spare, "the line holds no empty height").toBe(0);
        await page.getByRole("button", { name: "Session options" }).click();
        await page.getByRole("menuitem", { name: /^Summary/ }).click();
        await expect(page.locator('.sum-line[data-field="tokens"] dd')).toHaveText(`${inn} in, ${out} out`);
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- a task's output box: a new read leaves the reader where they are ---

/** `line 000 …` to `line 0nn …`, as a cell prints them, one of them per `[from, to)`. */
const printed = (from, to, extra = {}) => Array.from({ length: to - from }, (_, i) => `line ${String(from + i).padStart(3, "0")} ${extra[from + i] ?? "value"}`).join("\n");

/** The tasks page with the running Python task's detail open, showing `text` under its heading, with line times when `timed`. */
async function openTaskOutput(viewport, timed, text, touch = false) {
    const { page, errors } = await open(viewport, "#/tasks", null, touch);
    let rev = 0;
    /** Answer the next read with `next`, and wait until it is drawn. */
    const print = async (next) => {
        const full = `stdout (so far, read ${++rev}):\n${next}`;
        await page.evaluate(([t, r, m]) => {
            // A time of its own for every line, so every row prints one in its gutter.
            let off = 0;
            const marks = t.split("\n").map((line, i) => { const at = off; off += line.length + 1; return [at, Date.now() + i * 1000]; });
            globalThis.__chatTasks.outputs.t2 = { text: t, rev: r, ...(m ? { marks } : {}) };
        }, [full, `r${rev}`, timed]);
        await expect(page.locator(".task-out")).toContainText(`read ${rev}):`);
    };
    await page.evaluate(() => { globalThis.__chatTasks.outputs.t2 = { text: "starting", rev: "r0" }; });
    await page.locator('.task-row[data-task="t2"] .task-disc').click();
    await expect(page.locator(".task-out")).toContainText("starting");
    await print(text);
    return { page, errors, print };
}

/** How far below the output box's top the text `needle` stands, in px. */
const heightOf = (page, needle) => page.evaluate((n) => {
    const box = document.querySelector(".task-out");
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = node.data.indexOf(n);
        if (at < 0) continue;
        const r = document.createRange();
        r.setStart(node, at); r.setEnd(node, at + n.length);
        return r.getBoundingClientRect().top - box.getBoundingClientRect().top;
    }
    return null;
}, needle);
const scrollOutput = (page, top) => page.evaluate((t) => new Promise((done) => {
    const box = document.querySelector(".task-out");
    box.scrollTop = t;
    requestAnimationFrame(() => requestAnimationFrame(done));   // after the box heard its own scroll
}), top);
const fromEnd = (page) => page.evaluate(() => { const b = document.querySelector(".task-out"); return b.scrollHeight - b.scrollTop - b.clientHeight; });

for (const timed of [false, true]) {
    const how = timed ? "with line times" : "without times";
    test(`task output ${how}: scrolled up, the same line stays at the same height as lines drop off the start; at the end it follows`, async () => {
        const { page, errors, print } = await openTaskOutput(DESKTOP, timed, printed(0, 60));
        expect(await fromEnd(page)).toBeLessThanOrEqual(4);
        await print(printed(10, 70));
        await expect.poll(() => fromEnd(page)).toBeLessThanOrEqual(4);
        await scrollOutput(page, 300);
        const needle = await page.evaluate(() => {
            const b = document.querySelector(".task-out"), top = b.getBoundingClientRect().top;
            const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                for (const m of node.data.matchAll(/line \d{3}/g)) {
                    const r = document.createRange();
                    r.setStart(node, m.index); r.setEnd(node, m.index + m[0].length);
                    if (r.getBoundingClientRect().top >= top + 20) return m[0];
                }
            }
        });
        const was = await heightOf(page, needle);
        await print(printed(18, 85));
        expect(Math.abs(await heightOf(page, needle) - was)).toBeLessThan(2);
        expect(await fromEnd(page)).toBeGreaterThan(50);
        expect(errors).toEqual([]);
        await page.close();
    });

    test(`task output ${how}: a selection the next read still holds stays selected`, async () => {
        const { page, errors, print } = await openTaskOutput(DESKTOP, timed, printed(0, 60));
        await scrollOutput(page, 200);
        await page.evaluate(() => {
            const walker = document.createTreeWalker(document.querySelector(".task-out"), NodeFilter.SHOW_TEXT);
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const at = node.data.indexOf("line 030 value");
                if (at >= 0) { document.getSelection().setBaseAndExtent(node, at, node, at + "line 030 value".length); return; }
            }
        });
        const selected = () => page.evaluate(() => document.getSelection().toString());
        expect(await selected()).toBe("line 030 value");
        await print(printed(12, 80));
        expect(await selected()).toBe("line 030 value");
        expect(errors).toEqual([]);
        await page.close();
    });

    test(`task output ${how}: the current find match stays the current one and the box is not scrolled back to it`, async () => {
        const marks = { 5: "needle", 30: "needle", 55: "needle" };
        const { page, errors, print } = await openTaskOutput(DESKTOP, timed, printed(0, 90, marks));
        await page.getByRole("button", { name: "Find in output" }).click();
        // A match at the start of a line paints that line's text only, never the time gutter beside it.
        await page.locator(".r-find-q").fill("line");
        await expect.poll(() => page.evaluate(() => [...new Set([...CSS.highlights.values()].flatMap((h) => [...h].map(String)))])).toEqual(["line"]);
        await page.locator(".r-find-q").fill("needle");
        await expect(page.locator(".r-find-n")).toHaveText("1 of 3");
        await page.getByRole("button", { name: "Next match" }).click();
        await expect(page.locator(".r-find-n")).toHaveText("2 of 3");
        await expect.poll(async () => Math.abs(await heightOf(page, "line 030") - 80)).toBeLessThan(40);
        // The reader goes elsewhere; the match stays the current one.
        await scrollOutput(page, 1200);
        const was = await heightOf(page, "line 066");
        await print(printed(12, 100, marks));
        await expect(page.locator(".r-find-n")).toHaveText("1 of 2");
        expect(Math.abs(await heightOf(page, "line 066") - was)).toBeLessThan(2);
        // It drops out, with the lines above the view: the find moves on to the next, and the reader is not moved to it.
        await print(printed(40, 110, marks));
        await expect(page.locator(".r-find-n")).toHaveText("1 of 1");
        expect(Math.abs(await heightOf(page, "line 066") - was)).toBeLessThan(2);
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("task output on a phone: the row has the last lines, the pane has the find; Escape and Back close it and nothing under it", async () => {
    const { page, errors } = await open(PHONE, `#s=${encodeURIComponent(WAITING)}`, null, true);
    await setBackground(page, WAITING, { running: 2, waiting: 0 });
    await page.locator(".tasks-pill").click();
    await page.locator('.sum-tasks .task-row[data-task="t2"] .task-disc').click();
    await expect(page.locator(".task-out")).toContainText("fold 2/5");
    await expect(page.locator(".task-out-find, .task-out-times")).toHaveCount(0);
    const opener = page.getByRole("button", { name: "Open output" });
    expect((await opener.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await opener.click();
    const pane = page.getByRole("dialog", { name: "Task output" });
    await expect(pane.getByRole("button", { name: "Close", exact: true })).toBeFocused();
    for (const control of [page.locator(".task-out-find"), page.locator(".task-out-times")]) {
        const r = await control.boundingBox();
        expect(r.height).toBeGreaterThanOrEqual(44);
        expect(r.width).toBeGreaterThanOrEqual(44);
    }
    await page.locator(".task-out-find").click();
    await expect(page.locator(".r-find-q")).toBeFocused();
    for (const b of await page.locator(".task-outwrap .r-find button").all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Escape");
    await expect(page.locator(".r-find")).toHaveCount(0);
    await expect(pane).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(pane).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(page.locator(".sum-tasks .task-out")).toBeVisible();
    await opener.click();
    await expect(pane).toBeVisible();
    await page.goBack();
    await expect(pane).toHaveCount(0);
    await expect(page.locator(".sum-tasks .task-out")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".sum-tasks")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- background tasks on a row, and the banner for a run with no tab ---

const setBackground = (page, key, background) => page.evaluate(([k, b]) => globalThis.__chatFake.updateSummary(k, { background: b }), [key, background]);

test("a row marks its background tasks in both views, and draws nothing for a lone noTab or no field at all", async () => {
    for (const calm of [false, true]) {
        const { page, errors } = await open(DESKTOP, "", { "view.calm": calm });
        // UPGRADE: the demo's rows carry no `background`, as the index wrote them before it existed.
        await expect(row(page, CAPPED).locator(".chat-task-mark")).toHaveCount(0);
        await setBackground(page, CAPPED, { running: 2, waiting: 1 });
        await expect(row(page, CAPPED).locator(".chat-task-mark")).toHaveText("2 running · 1 result waiting");
        await setBackground(page, CAPPED, { running: 0, waiting: 0, noTab: true });
        await expect(row(page, CAPPED).locator(".chat-task-mark")).toHaveCount(0);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("a run with no tab shows a banner, keeps the composer, and the page pick in the header opens the attach form", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    // The demo runtime resumes with no tab (`detachedResume`), so a run whose tab closed keeps its composer, not the bar.
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("page: none ▾");

    await setBackground(page, CAPPED, { running: 1, waiting: 0, noTab: true });
    await expect(page.locator(".chat-notab")).toHaveText("This run has no tab. 1 running in background. A result is read at its next turn.");
    // The banner says; the chip acts. "Bring it here" is gone.
    await expect(page.locator(".chat-notab button")).toHaveCount(0);
    await page.locator(".chat-lede-sub .chat-pagepick-go").click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Pick a tab");
    await expect(page.locator(".chat-dialog .tp-pill-tab")).toBeVisible();
    // Over the composer, not in its place: the bar stays under the backdrop.
    await expect(page.locator(".composer")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the attach form offers the tab picked last time when it opens again, and so does the start page", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    const pill = page.locator(".chat-dialog .tp-pill-tab");
    await page.locator(".chat-lede-sub .chat-pagepick-go").click();
    await expect(pill).toContainText("The front page");
    await pill.click();
    await page.locator(".tp-pop .tp-title", { hasText: "Your cart" }).click();
    await expect(pill).toContainText("Your cart");
    await page.locator(".chat-dialog-actions .btn", { hasText: "Cancel" }).click();
    await expect(page.locator(".chat-dialog")).toHaveCount(0);

    await page.reload();
    await page.locator(".chat-lede-sub .chat-pagepick-go").click();
    await expect(pill, "the pick outlives the dialog and a reload").toContainText("Your cart");
    await page.locator(".chat-dialog-actions .btn", { hasText: "Cancel" }).click();
    await page.goto(page.url().replace(/#.*$/, "#/"));
    await expect(page.getByRole("button", { name: /^Where it runs/ }), "one memory per runtime, shared with the start page").toContainText("Your cart");
    expect(errors).toEqual([]);
    await page.close();
});

test("a run whose tab closed, on the demo runtime (detachedResume), draws no old host and offers the composer and its chip, not the bar", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED)}`);
    // The twin of the closed-tab rows pinned to `beforeDetachedResume`: what the default runtime draws on the same state.
    await expect(page.locator(".chat-lede-sub .chat-page")).toHaveCount(0);
    await expect(page.locator(".chat-peek")).toHaveCount(0);
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Resume on a page" })).toHaveCount(0);
    await expect(page.locator(".composer")).toBeVisible();
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("page: none ▾");
    // One way forward, not two (the pinned row's rule): a send resumes it with no tab, so Continue is not offered.
    await expect(page.locator(".continue-wrap")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("UPGRADE: a runtime without detachedResume keeps the 'tab closed' bar and the banner's Bring it here", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    // The demo runtime's capabilities as a runtime from before step 4 sent them: `detached` meant `agent.start` only.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { capabilities: { chat: true, agent: true, tabs: true, detached: true, persistence: true } }));
    await expect(page.locator(".chat-resume")).toBeVisible();
    await expect(page.locator(".chat-pagepick")).toHaveCount(0);
    await setBackground(page, CAPPED, { running: 0, waiting: 0, noTab: true });
    await page.locator(".chat-notab .chat-resume-go").click();
    await expect(page.locator(".chat-dialog .tp-pill-tab")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("the first send to a run whose tab closed resumes it with no tab; a refused resume keeps the text and sends nothing", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    const sent = async () => (await commands(page)).filter((c) => c.session?.hash === CAPPED.split(":")[1]).map((c) => c.type);
    // REFUSED: the runtime could not hold it. The composer keeps what was typed, and no `session.send` goes out.
    await page.evaluate(() => {
        const fake = globalThis.__chatFake, send = fake.send.bind(fake);
        fake.__send = send;
        fake.send = async (c, o) => (c.type === "session.resume" ? (fake.commands.push(c), { ok: false, error: { code: "failed", message: "this browser could not hold that session with no tab" } }) : send(c, o));
    });
    const box = page.locator(".composer .cinput");
    await box.fill("carry on from there");
    await box.press("Enter");
    await expect(box).toHaveValue("carry on from there");
    expect(await sent()).toEqual(["session.resume"]);

    // ACCEPTED: one press resumes it with no tab, then sends; the chip still reads no page.
    await page.evaluate(() => { const fake = globalThis.__chatFake; fake.send = fake.__send; });
    await box.press("Enter");
    await expect.poll(sent).toEqual(["session.resume", "session.resume", "session.send"]);
    await expect(box).toHaveValue("");
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("page: none ▾");
    await expect(page.locator(".chat-notab")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the page chip waits for a running turn to end, and reads the tab's title on a run with a tab", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    // A run with no page at all: nothing to show as a read-only chip, so the header says picking waits. (With a page, a busy run shows the chip.)
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "running", page: undefined }), CAPPED);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-wait")).toHaveText("page: none · picking a tab waits for the turn to end");
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveCount(0);
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "capped", page: { url: "https://fares.example/search", title: "Fare search", tabId: 9 } }), CAPPED);
    // The demo runtime says `detachTab`, so a run with a tab opens the picker, whose "No tab" row detaches it.
    await expect(page.locator(".chat-lede-sub .chat-pagepick")).toHaveText("Fare search ▾");
    expect(errors).toEqual([]);
    await page.close();
});

test("a running run that has its page shows the read-only chip and no pick, and a click on the chip brings the tab forward and opens no picker", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "running", page: { url: "https://fares.example/search", title: "Fare search", tabId: 41 } }), CAPPED);
    const chip = page.locator(".chat-lede-sub .chat-page");
    await expect(chip).toBeVisible();
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveCount(0);
    await expect(page.locator(".chat-pagepick-go")).toHaveCount(0);
    await chip.click();
    // The click is handled (it asked the runtime to bring the tab forward), and no tab can be picked while the turn runs.
    await expect.poll(() => commands(page)).toContainEqual({ type: "tab.focus", runtime: "laptop", tabId: 41 });
    await expect(page.getByRole("heading", { name: "Pick a tab" })).toHaveCount(0);
    await expect(page.locator(".chat-dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the attach form on a run with a tab says what a detach keeps once No tab is chosen, and what a move keeps before", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "capped", page: { url: "https://fares.example/search", title: "Fare search", tabId: 9 } }), CAPPED);
    await page.locator(".chat-lede-sub .chat-pagepick").click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Pick a tab");
    const info = page.locator(".chat-dialog-title .appr-info"), lost = page.locator('[data-field="lost"]');
    await info.click();
    await expect(lost, "a move to another tab: the resume text").toContainText("approval grants");
    await page.locator(".chat-dialog .tp-pill-tab").click();
    await page.getByRole("option", { name: /^No tab/ }).click();
    // Leaving the tab is not moving to another: the tab keeps its page and its approvals, and the run takes its own things.
    await expect(lost).toContainText("The tab it leaves keeps its page and the approvals given in it");
    await expect(lost).not.toContainText("on the page you pick");
    expect(errors).toEqual([]);
    await page.close();
});

test("a device without the grant to resume gets no page picker and no Bring it here", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(CAPPED)}`);
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { grants: [{ scope: "view" }] }));
    await setBackground(page, CAPPED, { running: 1, waiting: 0, noTab: true });
    await expect(page.locator(".chat-notab")).toHaveText("This run has no tab. 1 running in background. A result is read at its next turn.");
    await expect(page.locator(".chat-pagepick-go")).toHaveCount(0);
    await expect(page.locator(".chat-notab button")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the header's one device and its page pick ---

const knowOnly = (page, ids) => page.evaluate((keep) => { for (const id of ["laptop", "lab-box", "desk-pc", "old-mac"]) if (!keep.includes(id)) globalThis.__chatFake.removeRuntime(id); }, ids);
const whereOf = (page) => page.locator(".chat-lede-sub, .chat-head-sub").first();

test("the device's name is in the sub-line only when two runtimes are known, and an offline second one keeps it", async () => {
    for (const [name, viewport, sub] of [["wide: the transcript's first line", DESKTOP, ".chat-lede-sub"], ["compact: the header", SPLIT, ".chat-head-sub"]]) {
        // CAPPED has a page, so the sub-line exists at one runtime too (the page is what it says then).
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CAPPED)}`);
        await expect(page.locator(sub), `${name}: four runtimes`).toContainText("Work laptop");
        await knowOnly(page, ["laptop"]);
        await expect(page.locator(sub), `${name}: one runtime hides the name`).not.toContainText("Work laptop");
        await expect(page.locator(sub + " .chat-pagepick"), "and keeps the page pick (the tab closed: no old host)").toHaveText("page: none ▾");
        await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { online: true }));
        expect(errors).toEqual([]);
        await page.close();
        // Two known: shown; the second going offline keeps it.
        const two = await open(viewport, `#/s/${encodeURIComponent(CAPPED)}`);
        await knowOnly(two.page, ["laptop", "desk-pc"]);
        await expect(two.page.locator(sub), `${name}: two runtimes show it`).toContainText("Work laptop");
        await two.page.evaluate(() => globalThis.__chatFake.setRuntime("desk-pc", { online: false }));
        await expect(two.page.locator(sub), `${name}: the second going offline keeps it`).toContainText("Work laptop");
        await two.page.evaluate(() => globalThis.__chatFake.setRuntime("desk-pc", { online: true }));
        await expect(two.page.locator(sub)).toContainText("Work laptop");
        expect(two.errors).toEqual([]);
        await two.page.close();
    }
});

test("with one runtime and no page the sub-line is not drawn at all, at compact and at wide", async () => {
    for (const [viewport, sub] of [[SPLIT, ".chat-head-sub"], [DESKTOP, ".chat-lede-sub"]]) {
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`);
        await knowOnly(page, ["laptop"]);
        // A chat has no page. The head draws no empty line; the transcript's first line keeps only the model, with no leading dot.
        if (sub === ".chat-head-sub") await expect(page.locator(sub)).toHaveCount(0);
        else expect((await page.locator(".chat-lede-sub").innerText()).trim().startsWith("·")).toBe(false);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("the composer draws no page pick in any state; the header draws it, and a busy run with no tab says picking waits", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED)}`);
    const composerPick = page.locator(".composer .chat-pagepick");
    // Idle, no tab: the pick is in the header.
    await expect(page.locator(".composer")).toBeVisible();
    await expect(composerPick).toHaveCount(0);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("page: none ▾");
    // Busy, no tab: the header says picking waits, with no chip of the old page and no pick.
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "running" }), CAPPED);
    await expect(page.locator(".chat-lede-sub .chat-page")).toHaveCount(0);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-wait")).toHaveText("page: none · picking a tab waits for the turn to end");
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveCount(0);
    await expect(composerPick).toHaveCount(0);
    // On a tab, between turns: still none in the composer, a pick in the header.
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "capped", page: { url: "https://fares.example/search", title: "Fare search", tabId: 9 } }), CAPPED);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("Fare search ▾");
    await expect(composerPick).toHaveCount(0);
    // This device may not resume: no pick anywhere, the chip stays.
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { grants: [{ scope: "view" }] }));
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveCount(0);
    await expect(composerPick).toHaveCount(0);
    await expect(page.locator(".chat-lede-sub .chat-page")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

for (const [name, viewport, touch] of [["compact 460px", { width: 460, height: 900 }, false], ["phone 390px", PHONE, true]]) {
    test(`${name}, two runtimes and the pick showing: no dot of the sub-line is left at the end of a line`, async () => {
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CAPPED)}`, null, touch);
        // A tab with a long title: with the one page element, "device · page: none ▾" fits one line, so the title is what makes the line wrap.
        await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "capped", page: { url: "https://fares.example/search", title: "Fare search results for the cheapest flights from Lisbon to Reykjavik", tabId: 9 } }), CAPPED);
        await expect(page.locator(".chat-head-sub .chat-pagepick-go")).toContainText("Fare search results");
        // MEASURED: everything after each dot, up to the end of its part, lies on the dot's own line, so no wrap falls between a dot
        // and the text it leads. (The part's own top would not do: a part split across lines starts on the dot's line too.)
        const rows = await page.evaluate(() => [...document.querySelectorAll(".chat-head-sub .chat-where-sep")].map((sep) => {
            const range = document.createRange();
            range.setStartAfter(sep);
            range.setEndAfter(sep.parentElement.lastChild);
            return { sepTop: Math.round(sep.getBoundingClientRect().top), textTops: [...new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)))] };
        }));
        expect(rows.length, "device and pick: one dot").toBe(1);
        // Within half a line (a button's box sits a couple of pixels above its text); a wrap moves the text a whole line (~18px).
        for (const r of rows) { for (const t of r.textTops) expect(Math.abs(t - r.sepTop), JSON.stringify(rows)).toBeLessThan(8); }
        // And the line does wrap at this width, so the row means something: the parts are not all on one line.
        const tops = await page.evaluate(() => [...new Set([...document.querySelectorAll(".chat-head-sub .chat-where-part")].map((p) => Math.round(p.getBoundingClientRect().top)))]);
        expect(tops.length, "the sub-line wrapped").toBeGreaterThan(1);
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("compact 460px: the sub-line shows exactly one page element, the pick with no old host for a run whose tab closed, and the pick with the title for a live tab", async () => {
    const { page, errors } = await open({ width: 460, height: 900 }, `#/s/${encodeURIComponent(CAPPED)}`);
    const one = page.locator(".chat-head-sub .chat-page, .chat-head-sub .chat-pagepick");
    // CAPPED's tab closed: its summary still holds the url, with no tabId.
    await expect(one).toHaveCount(1);
    await expect(one).toHaveText("page: none ▾");
    expect(await page.locator(".chat-head-sub").innerText()).not.toContain("flights.example");
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "capped", page: { url: "https://fares.example/search", title: "Fare search", tabId: 9 } }), CAPPED);
    await expect(one).toHaveCount(1);
    await expect(one).toHaveText("Fare search ▾");
    expect(await page.locator(".chat-head-sub").innerText()).not.toContain("fares.example");
    expect(errors).toEqual([]);
    await page.close();
});

test("compact: the header's page pick opens the attach form, and the composer holds none", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CAPPED)}`);
    await expect(page.locator(".composer .chat-pagepick")).toHaveCount(0);
    await page.locator(".chat-head-sub .chat-pagepick-go").click();
    await expect(page.locator(".chat-dialog h2")).toHaveText("Pick a tab");
    expect(errors).toEqual([]);
    await page.close();
});

test("a no-tab run draws its banner only while tasks are outstanding, and keeps the composer without it", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    // CAPPED_HERE has its tab, so canResume is false and the composer stands; noTab on it is the held-with-no-tab case.
    // The banner is each update's sign of arrival, so every absence below is checked after one that drew it.
    await setBackground(page, CAPPED_HERE, { running: 1, waiting: 0, noTab: true });
    await expect(page.locator(".chat-notab")).toBeVisible();
    await page.evaluate(([key]) => globalThis.__chatFake.updateSummary(key, { page: { url: "https://shop.example.com/" }, background: { running: 0, waiting: 0, noTab: true } }), [CAPPED_HERE]);
    await expect(page.locator(".chat-lede-sub .chat-pagepick-go")).toHaveText("page: none ▾");
    await expect(page.locator(".chat-notab")).toHaveCount(0);
    await expect(page.locator(".composer")).toBeVisible();
    await setBackground(page, CAPPED_HERE, { running: 0, waiting: 1, noTab: true });
    await expect(page.locator(".chat-notab")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("an idle no-tab run on a runtime with no page pick says so to a view-only device, with no button", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", { grants: [{ scope: "view" }], capabilities: { chat: true, agent: true } }));
    await setBackground(page, CAPPED_HERE, { running: 0, waiting: 0, noTab: true });
    await expect(page.locator(".chat-notab")).toHaveText("This run has no tab.");
    await expect(page.locator(".chat-notab button")).toHaveCount(0);
    await expect(page.locator(".chat-pagepick-go")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a run that still has its tab keeps the composer and shows no banner", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CAPPED_HERE)}`);
    await expect(page.locator(".chat-notab")).toHaveCount(0);
    await expect(page.locator(".chat-resume")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the files panel: a plain file tree beside the chat, listed through the fake host with no chrome ---

test("files panel, desktop: closed until opened, a folder lists on opening, and the open state survives a reload", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await expect(page.locator(".chat-files-btn"), "no standalone Files button in the header").toHaveCount(0);
    await expect(await openFilesMenu(page)).toHaveAccessibleName(/^Files — \d+ files$/);
    await expect(page.locator(".fp")).toHaveCount(0);
    await page.getByRole("menuitem", { name: /^Files/ }).click();
    await expect(page.locator(".fp")).toBeVisible();
    await page.locator(".fp-row", { hasText: "attached" }).first().dblclick();
    // Each handle folder holds one file, so it is drawn as that file with its handle after the name (`only`), and opening attached/ lists nothing more.
    await expect(page.locator(".fp-row", { hasText: "report.pdf" }).first().locator(".fp-handle")).toHaveText("3fa91c2");
    await expect(page.locator(".fp-row", { hasText: "keys.env" }).locator(".fp-hidden")).toBeVisible();
    await expect(page.locator(".fp-row", { hasText: "keys.env" }).locator(".fp-handle")).toHaveText("c41d7a0");
    await expect(page.locator(".fp-row", { hasText: "quarterly report.txt" }).locator(".fp-sees")).toBeVisible();
    await expect(page.locator(".fp-ro"), "only attached/ itself differs from the writable root; nothing under it says so again").toHaveCount(1);
    await expect(page.locator(".fp-row", { hasText: "attached" }).first().locator(".fp-ro")).toHaveCount(1);
    const listed = (await page.evaluate(() => globalThis.__chatFake.commands)).filter((c) => c.type === "files.list" && c.limit !== 1).map((c) => c.path);
    expect(listed).toEqual(["", "attached"]);
    await page.reload();
    await page.locator(".chat").waitFor();
    await expect(page.locator(".fp")).toBeVisible();
    // The dock's tab bar is the panel's header now: its close is the tab's own ✕, which arrives with the pointer.
    await page.getByRole("tab", { name: "Files" }).hover();
    await page.getByRole("button", { name: "Close Files" }).click();
    await expect(page.locator(".fp")).toHaveCount(0);
    // The menu's row is a toggle: a pick opens the panel, and a second pick closes it.
    await openFilesPanel(page);
    await expect(page.locator(".fp")).toBeVisible();
    await openFilesPanel(page);
    await expect(page.locator(".fp"), "the Files row closes an open panel").toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the Files row is in the session's ⋮ menu exactly when the runtime lists files, in every header, and there is no Files button", async () => {
    const SPLIT_W = { width: 460, height: 900 };
    // the corner ⋮ of the wide calm page, the wide header band (calm off) and the compact window's header
    for (const [label, viewport, prefs] of [["wide calm corner", DESKTOP, null], ["wide header", DESKTOP, { "view.calm": false }], ["compact header", SPLIT_W, null]]) {
        for (const listed of [true, false]) {
            const { page, errors } = await open(viewport, "", prefs);
            await page.evaluate((l) => { globalThis.__chatFake.filesListed = l; }, listed);
            await page.evaluate((h) => { location.hash = h; }, `#/s/${encodeURIComponent(CHAT)}`);
            await page.locator(".chat-transcript").waitFor();
            const row = await openFilesMenu(page);
            await expect(row, `${label}, files ${listed ? "listed" : "not listed"}`).toHaveCount(listed ? 1 : 0);
            await expect(page.locator(".chat-files-btn"), `${label}: no standalone button`).toHaveCount(0);
            await expect(page.locator(".chat-head, .chat-more-corner").getByRole("button", { name: /files/i }), `${label}: nothing in the header is named Files`).toHaveCount(0);
            if (listed) {
                await expect(page.locator(".fp")).toHaveCount(0);
                await row.click();
                await expect(page.locator(".fp"), `${label}: the row opens the panel`).toBeVisible();
                await expect(page.getByRole("menu", { name: "Session options" })).toHaveCount(0);
            }
            expect(errors).toEqual([]);
            await page.close();
        }
    }
});

test("the session header is short: a desktop window's header is at most 50px, and a phone's bar keeps its height", async () => {
    for (const [label, viewport, prefs, touch] of [["wide header", DESKTOP, { "view.calm": false }, false], ["compact header", { width: 460, height: 900 }, null, false]]) {
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`, prefs, touch);
        await page.locator(".chat-head").waitFor();
        const h = await page.locator(".chat-head").evaluate((el) => el.getBoundingClientRect().height);
        expect(h, `${label}: header is ${h}px tall (was ~61px with 10px above and below the title block)`).toBeLessThanOrEqual(50);
        // never below what a 36px icon button needs
        expect(h, `${label}: ${h}px`).toBeGreaterThanOrEqual(40);
        expect(errors).toEqual([]);
        await page.close();
    }
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, null, true);
    await page.locator(".chat-head").waitFor();
    const h = await page.locator(".chat-head").evaluate((el) => el.getBoundingClientRect().height);
    expect(h, `phone: the bar is ${h}px (out of scope for the trim)`).toBeGreaterThanOrEqual(70);
    expect(errors).toEqual([]);
    await page.close();
});

test("the session header's two lines of text start at the same left edge: phone, compact and wide", async () => {
    for (const [label, viewport, prefs, touch] of [["phone", PHONE, null, true], ["compact", { width: 460, height: 900 }, null, false], ["wide", DESKTOP, { "view.calm": false }, false]]) {
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`, prefs, touch);
        await page.locator(".chat-head .chat-head-sub").waitFor();
        // the TEXT's left edge, not its box's: the phone's first line is a button with padding of its own
        const [first, second] = await page.locator(".chat-head .chat-head-title").evaluate((el) => {
            const left = (root) => {
                const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, (n) => n.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
                const range = document.createRange();
                range.selectNodeContents(walk.nextNode());
                return range.getBoundingClientRect().left;
            };
            return [left(el), left(el.querySelector(".chat-head-sub"))];
        });
        expect(Math.abs(first - second), `${label}: the first line starts at ${first}px, the line under it at ${second}px`).toBeLessThan(0.5);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("the time under a short message of yours is one line, below the bubble and inside the page: desktop and phone", async () => {
    for (const [label, viewport, touch] of [["desktop", DESKTOP, false], ["compact", { width: 460, height: 900 }, false], ["phone", PHONE, true]]) {
        const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`, null, touch);
        await page.evaluate((key) => {
            const f = globalThis.__chatFake, q = f.held.get(key).log[0].event;
            f.emit(key, { ...q, id: "short-1", ts: Date.now(), session: { ...q.session, turn: 1 }, request: { ...q.request, messages: [{ role: "user", content: "Ok?" }] } });
        }, CHAT);
        const bubble = page.locator(".msg.user", { hasText: "Ok?" });
        await bubble.locator(".mrow .time").waitFor();
        const m = await bubble.evaluate((el) => {
            const range = document.createRange();
            range.selectNodeContents(el.querySelector(".mrow .time"));
            const t = range.getBoundingClientRect(), lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
            return { lines: lines.size, timeTop: t.top, timeLeft: t.left, bubbleBottom: el.getBoundingClientRect().bottom };
        });
        expect(m.lines, `${label}: ${JSON.stringify(m)}`).toBe(1);
        expect(m.timeTop, `${label}: the time starts under the bubble`).toBeGreaterThanOrEqual(m.bubbleBottom);
        expect(m.timeLeft, `${label}: the time is inside the page`).toBeGreaterThanOrEqual(0);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("files panel, grid: every tile's icon box is the same height and every name the same distance from its tile's top, whatever its thumbnail state", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const f = (name, n, o = {}) => ({ name, size: 20000 + n * 777, mtimeMs: 1795100000000 + n * 1000, ...o });
    // One folder holding a tile in each state: drawn (png, jpeg, webp), never asked (svg, txt, csv), refused, failed,
    // masked, hidden, and a folder.
    const children = [
        f("plot.png", 0), f("photo.jpg", 1), f("icon.webp", 2), f("logo.svg", 3), f("notes.txt", 4), f("data.csv", 5),
        f("secret.png", 6, { thumb: "refuse" }), f("broken.png", 7, { thumb: "error" }), f("[REDACTED:key].png", 8),
        f("hidden.png", 9, { hidden: true }), { name: "plots", children: [] },
    ];
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children }]]);
    await openFilesPanel(page);
    await page.getByRole("radio", { name: "Grid view" }).click();
    await page.locator(".fp-tile", { hasText: "agent" }).first().dblclick();
    await expect(page.locator('.fp-tile[data-thumb="drawn"]')).toHaveCount(3);
    const asked = async () => (await page.evaluate(() => globalThis.__chatFake.commands)).filter((c) => c.type === "files.thumbnail").length;
    await expect.poll(asked).toBe(5);
    const tiles = await page.locator(".fp-tile").evaluateAll((ts) => ts.map((t) => {
        const r = t.getBoundingClientRect(), box = t.querySelector(".fp-tile-icon").getBoundingClientRect(), name = t.querySelector(".fp-name");
        return { name: name.textContent, thumb: t.dataset.thumb, box: Math.round(box.height), nameTop: Math.round(name.getBoundingClientRect().top - r.top) };
    }));
    expect(tiles.map((t) => t.name).sort()).toEqual([...children.map((c) => c.name)].sort());
    for (const t of tiles) expect(t, `${t.name} (${t.thumb})`).toMatchObject({ box: tiles[0].box, nameTop: tiles[0].nameTop });
    expect(errors).toEqual([]);
    await page.close();
});

for (const [where, size] of [["desktop", DESKTOP], ["phone", PHONE]]) test(`files panel, grid, ${where} width: a name takes up to two lines, and one too long for two shows its start and its ending`, async () => {
    const { page, errors } = await open(size, `#/s/${encodeURIComponent(CHAT)}`);
    const LONG = "quarterly_revenue_by_region_and_product_2026_final_v3.xlsx", MARKED = "my-invoice\u202E.js", MIDDLE = "quarterly_\u202Erevenue_by_region_and_product.xlsx", MIDDLE_SHOWN = "quarterly_\u27e8U+202E\u27e9revenue", TURNED = "annual_results_and_summary\u202Excod.exe", HEBREW = "\u05d3\u05d5\u05d7 \u05e8\u05d1\u05e2\u05d5\u05e0\u05d9 \u05e2\u05dc \u05d4\u05d4\u05db\u05e0\u05e1\u05d5\u05ea \u05dc\u05e4\u05d9 \u05d0\u05d6\u05d5\u05e8 \u05d5\u05de\u05d5\u05e6\u05e8.pdf";
    const children = ["a.md", MARKED, LONG, MIDDLE, HEBREW, TURNED].map((name, i) => ({ name, size: 900 + i, mtimeMs: 1795100000000 }));
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children }]]);
    await openFilesPanel(page);
    await page.getByRole("radio", { name: "Grid view" }).click();
    await page.locator(".fp-tile", { hasText: "agent" }).first().dblclick();
    const name = (text) => page.locator(".fp-tile .fp-name", { hasText: text });
    await expect(name(LONG)).toHaveAttribute("data-fit", "cut");
    const lines = (l) => l.evaluate((n) => Math.round(n.clientHeight / parseFloat(getComputedStyle(n).lineHeight)));
    expect(await lines(name("a.md"))).toBe(1);
    // Whole on two lines, broken before its marker. The name is short enough for a system font wider than macOS's.
    await expect(name("invoice")).toHaveAttribute("data-fit", "words");
    await expect(name("invoice")).toHaveText("my-invoice\u27e8U+202E\u27e9.js");
    expect(await lines(name("invoice"))).toBe(2);
    expect(await name("invoice").evaluate((n) => n.scrollHeight <= n.clientHeight && n.scrollWidth <= n.clientWidth)).toBe(true);
    // Every marker is one box inside its tile's name: in a name that fits, and in the middle of one that is cut.
    await expect(name(MIDDLE_SHOWN)).toHaveAttribute("data-fit", "cut");
    for (const who of [name("invoice"), name(MIDDLE_SHOWN)]) expect(await who.evaluate((n) => {
        const box = n.getBoundingClientRect(), rs = [...n.querySelector("[aria-hidden] .ctl-mark, :scope > bdi .ctl-mark").getClientRects()];
        return rs.length === 1 && rs[0].left >= box.left - 1 && rs[0].right <= box.right + 1;
    })).toBe(true);
    expect(await lines(name(LONG))).toBe(2);
    const end = name(LONG).locator(".fp-name-end");
    expect((await end.textContent()).endsWith("_v3.xlsx")).toBe(true);
    expect(await end.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
    // Drawn as written this one would read `...summaryexe.docx`. Its ending is drawn in stored order, left to right, `.exe` last.
    const turned = await page.locator(".fp-name-end", { hasText: "xcod.exe" }).evaluate((n) => {
        const xs = [], w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), r = document.createRange();
        for (let t = w.nextNode(); t; t = w.nextNode()) for (let i = 0; i < t.length; i++) { r.setStart(t, i); r.setEnd(t, i + 1); xs.push(r.getBoundingClientRect().left); }
        return { text: n.textContent, inOrder: xs.every((x, i) => i === 0 || x > xs[i - 1]) };
    });
    expect(turned.text.endsWith("xcod.exe")).toBe(true);
    expect(turned.inOrder).toBe(true);
    // A right-to-left name starts at the right: its first letter is inside the line, its last is cut.
    const seen = await page.locator(".fp-name-start", { hasText: "\u05d3\u05d5\u05d7" }).evaluate((n) => {
        const box = n.getBoundingClientRect(), t = document.createTreeWalker(n, NodeFilter.SHOW_TEXT).nextNode(), r = document.createRange();
        const inside = (i) => { r.setStart(t, i); r.setEnd(t, i + 1); const b = r.getBoundingClientRect(); return b.left >= box.left - 1 && b.right <= box.right + 1; };
        return [inside(0), inside(t.length - 1)];
    });
    expect(seen).toEqual([true, false]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the files panel's views and path bar: a tree, a list or a grid of one folder, and a bar that only navigates ---

test("files panel views: the list sorts with folders first and says so in aria-sort, the grid draws kind icons, and the view survives a reload", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    await expect(page.getByRole("radio", { name: "Tree view" })).toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "List view" }).click();
    await expect(page.locator(".fp-list")).toBeVisible();
    const name = page.locator(".fp-th-name");
    await expect(name).toHaveAttribute("aria-sort", "ascending");
    await page.locator(".fp-lrow", { hasText: "agent" }).first().dblclick();
    await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
    await page.locator(".fp-sort", { hasText: "Size" }).click();
    await expect(page.locator(".fp-th-size")).toHaveAttribute("aria-sort", "ascending");
    await page.locator(".fp-sort", { hasText: "Size" }).click();
    await expect(page.locator(".fp-th-size")).toHaveAttribute("aria-sort", "descending");
    await expect(page.locator(".fp-lrow").first().locator(".fp-name")).toHaveText(/./);
    await page.getByRole("radio", { name: "Grid view" }).click();
    await expect(page.locator(".fp-tile .fp-kind-icon").first()).toBeVisible();
    await expect(page.locator(".fp-tile", { hasText: "out.json" }).locator(".fp-kind-code")).toHaveCount(1);
    await page.getByRole("button", { name: "Up to the parent folder" }).click();
    await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("Files");
    await page.reload();
    await page.locator(".chat").waitFor();
    await expect(page.getByRole("radio", { name: "Grid view" })).toHaveAttribute("aria-checked", "true");
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel path bar: completes by prefix from the keyboard, says in words that a path does not exist, Escape cancels, and the tree expands to the path", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    const input = page.getByRole("combobox", { name: "Path" });
    await page.locator(".fp-path").click({ position: { x: 150, y: 5 } });
    await expect(input).toBeFocused();
    await input.fill("AT");
    await expect(page.getByRole("option", { name: /attached/ })).toBeVisible();
    await input.press("Tab");
    await expect(input).toHaveValue("attached/");
    await input.fill("nope");
    await input.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "No such folder: nope" })).toBeVisible();
    await input.press("Escape");
    await expect(input).toHaveCount(0);
    await page.locator(".fp-path-edit").click();
    await page.getByRole("combobox", { name: "Path" }).fill("../x");
    await page.getByRole("combobox", { name: "Path" }).press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "No such folder" })).toBeVisible();
    await page.getByRole("combobox", { name: "Path" }).fill("agent");
    await page.getByRole("combobox", { name: "Path" }).press("Enter");
    await expect(page.locator(".fp-row", { hasText: "agent" }).first()).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
    expect(errors).toEqual([]);
    await page.close();
});

// --- the files panel's selection: one click selects, a double click opens, and the bar moves no row ---

test("files panel selection: click, double click, Cmd and Shift click and the keys, and the rows stay put when the bar appears", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const children = [{ name: "plots", children: [] }, ...["a.txt", "b.txt", "c.txt", "d.txt", "e.txt", "f.txt", "g.txt"].map((name) => ({ name, size: 10, mtimeMs: 1795100000000 }))];
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children }]]);
    await openFilesPanel(page);
    const mod = await page.evaluate(() => /Mac/i.test(navigator.userAgentData?.platform || navigator.platform)) ? "Meta" : "Control";
    const bar = page.locator(".fp-selcount");
    const crumb = page.locator(".fp-crumb[aria-current=location]");
    const places = () => page.locator(".fp-body [data-sel]").evaluateAll((rs) => rs.map((r) => { const b = r.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }));
    const selected = () => page.locator(".fp-body [data-sel]").evaluateAll((rs) => rs.filter((r) => (r.closest(".fp-lrow, .fp-tilewrap") ?? r.closest("li")).getAttribute("aria-selected") === "true").map((r) => r.querySelector(".fp-name").textContent));

    for (const [view, row] of [["Tree view", ".fp-row"], ["List view", ".fp-lrow"], ["Grid view", ".fp-tile"]]) {
        await page.getByRole("radio", { name: view }).click();
        const at = (name) => page.locator(row, { hasText: name }).first();
        // The list and the grid are then already in agent/: the tree's arrow moved the path bar there.
        if (view === "Tree view") await at("agent").locator(".tri").click();
        await at("a.txt").waitFor();
        await expect(bar, `${view}: nothing selected to start`).toHaveCount(0);
        const before = await places();
        await at("b.txt").click();
        await expect(bar).toHaveText("1 selected");
        expect(await places(), `${view}: no row moved or resized when the bar appeared`).toEqual(before);
        if (view === "List view") {
            const off = await at("b.txt").evaluate((r) => { const mid = (s) => { const b = r.querySelector(s).getBoundingClientRect(); return (b.top + b.bottom) / 2; }; return Math.abs(mid(".fp-name") - mid(".fp-size")); });
            expect(off, "the name is level with the other columns").toBeLessThanOrEqual(1);
        }
        await at("e.txt").click({ modifiers: [mod] });
        await expect.poll(selected).toEqual(["b.txt", "e.txt"]);
        await at("c.txt").click();
        await at("f.txt").click({ modifiers: ["Shift"] });
        await expect.poll(selected, view).toEqual(["c.txt", "d.txt", "e.txt", "f.txt"]);
        expect(await page.evaluate(() => String(getSelection())), `${view}: Shift-click selected no text`).toBe("");

        await at("c.txt").click();
        await page.keyboard.press(view === "Grid view" ? "ArrowRight" : "ArrowDown");
        await expect.poll(selected, view).toEqual(["d.txt"]);
        await page.keyboard.press(view === "Grid view" ? "Shift+ArrowRight" : "Shift+ArrowDown");
        await expect.poll(selected, view).toEqual(["d.txt", "e.txt"]);
        // The keyboard's focus is drawn, on the row it is on.
        const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { name: document.activeElement.querySelector(".fp-name")?.textContent, style: s.outlineStyle, width: parseFloat(s.outlineWidth) }; });
        expect(ring, view).toMatchObject({ name: "e.txt", style: "solid", width: 2 });
        await page.keyboard.press("Escape");
        await expect(bar).toHaveCount(0);
        await expect(page.locator(".fp"), `${view}: the panel stays`).toBeVisible();
        expect(await places(), `${view}: nor when it went`).toEqual(before);
        if (view === "List view") {
            // The menu of several rows, opened at the panel's right edge, stays inside the window.
            await at("b.txt").click();
            await at("c.txt").click({ modifiers: [mod] });
            await at("c.txt").locator(".fp-lkind").click({ button: "right" });
            const menu = page.locator(".fp-menu");
            await expect(menu).toContainText("Hide 2 items from the model");
            await expect.poll(async () => { const b = await menu.boundingBox(); return b.x + b.width <= page.viewportSize().width; }).toBe(true);
            await page.keyboard.press("Escape");
            await expect(menu).toHaveCount(0);
            await expect(bar, "the press that closed the menu kept the selection").toHaveText("2 selected");
            await page.keyboard.press("Escape");
            await expect(bar).toHaveCount(0);
        }
        if (view === "Grid view") {
            // Down goes to the tile under, not the next one along.
            const tops = await page.locator(".fp-tile").evaluateAll((ts) => ts.map((t) => t.getBoundingClientRect().top));
            const perLine = tops.filter((t) => t === tops[0]).length;
            expect(perLine, "positive control: more than one line").toBeLessThan(tops.length);
            const names = await page.locator(".fp-tile .fp-name").allTextContents();
            await page.locator(".fp-tile").nth(1).click();
            await page.keyboard.press("ArrowDown");
            await expect.poll(selected).toEqual([names[1 + perLine]]);
            await page.keyboard.press("Escape");
        }
    }

    // A double click opens: a folder in the grid, the preview of a file, and Escape over the preview closes only that.
    await page.locator(".fp-tile", { hasText: "a.txt" }).dblclick();
    await expect(page.getByRole("dialog", { name: "File a.txt" })).toBeVisible();
    // The overlay listens for Escape from an effect, which runs after the paint that showed it.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "File a.txt" })).toHaveCount(0);
    await expect(bar, "the same press did not clear the selection").toHaveText("1 selected");
    await page.locator(".fp-tile", { hasText: "plots" }).click();
    await expect(crumb, "one click opens no folder").toHaveText("agent");
    await page.locator(".fp-tile", { hasText: "plots" }).dblclick();
    await expect(crumb).toHaveText("plots");
    await expect(bar, "another folder: nothing selected").toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel selection, by touch: a long press selects, and a tap opens a folder", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, { "view.files": true, "view.filesMode": "list" }, true);
    await page.locator(".fp-lrow", { hasText: "agent" }).first().waitFor();
    const row = page.locator(".fp-lrow", { hasText: "agent" }).first();
    const box = await row.locator(".fp-name").boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await expect(page.locator(".fp-selcount"), "held, it selects").toHaveText("1 selected");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".fp-crumb[aria-current=location]"), "and opens nothing").toHaveText("Files");
    await page.getByRole("button", { name: "Clear selection" }).tap();
    await expect(page.locator(".fp-selcount")).toHaveCount(0);
    await row.locator(".fp-name").tap();
    await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
    // With several selected, a selected row's ⋮ is how a finger reaches the selection's menu.
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children: ["a.txt", "b.txt"].map((name) => ({ name, size: 10, mtimeMs: 1795100000000 })) }]]);
    for (const [i, name] of ["a.txt", "b.txt"].entries()) {
        const b = await page.locator(".fp-lrow", { hasText: name }).locator(".fp-name").boundingBox();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
        await expect(page.locator(".fp-selcount")).toHaveText(`${i + 1} selected`);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await page.locator(".fp-lrow", { hasText: "b.txt" }).locator(".fp-more-btn").tap();
    await expect(page.locator(".fp-menu .chat-menu-item")).toHaveText(["Hide 2 items from the model", "Move to…", "Delete…"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel, by touch: a row of a folder on disk is as tall as a row of the session's files, in the tree and the list", async () => {
    for (const mode of ["tree", "list"]) {
        const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, { "view.files": true, "view.filesMode": mode }, true);
        const rows = page.locator(mode === "tree" ? ".fp-row" : ".fp-lrow");
        const heights = () => rows.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
        await rows.filter({ hasText: "agent" }).first().waitFor();
        const shelf = await heights();
        await page.locator(".fp-root").tap();
        await page.locator(".fp-root-menu").getByText("work", { exact: true }).tap();
        await rows.filter({ hasText: "README.md" }).waitFor();
        await expect(page.locator(".fp-more-btn"), "a folder on disk is read-only: no row has a menu").toHaveCount(0);
        const disk = await heights();
        expect(Math.min(...disk), `${mode}: ${disk} beside ${shelf}`).toBeGreaterThanOrEqual(40);
        expect(Math.min(...disk)).toBe(Math.min(...shelf));
        expect(errors).toEqual([]);
        await page.close();
    }
});

// The longest a list row prints: a ten-character size, a two-digit day and hour, and a name far past the column.
/** The dock width of the mouse row below: narrower than the table needs on an unfixed build. */
const LIST_NARROW_DOCK = 340;
const LIST_LONG = { size: 1048474, mtimeMs: new Date(2026, 10, 28, 12, 58).getTime() };
const LIST_NAMES = ["calibration-dump-of-the-second-sensor-array-kept-for-the-audit.csv", "photograph-of-the-second-sensor-array-as-it-was-mounted.png"];
const LIST_FILES = [
    { name: "agent", children: LIST_NAMES.map((name) => ({ name, ...LIST_LONG })) },
    { name: "attached", readonly: true, children: [{ name: "a1b2c3d", readonly: true, children: [{ name: LIST_NAMES[0], ...LIST_LONG, turn: 1, readonly: true, hidden: true }] }] },
];
/** Open each folder of `LIST_FILES` in the list view and check the table against the panel, and with a mouse the name's tip. */
async function listStaysInside(page, touch) {
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, LIST_FILES]);
    for (const folder of ["agent", "attached"]) {
        const dir = page.locator(`.fp-lrow[data-sel="${folder}"] .fp-name`);
        await (touch ? dir.tap() : dir.dblclick());
        const row = page.locator(".fp-lrow.fp-file").first();
        await expect(row.locator(".fp-size")).toHaveText("1023.9 KiB");
        if (folder === "attached") await expect(row.locator(".fp-handle")).toHaveText("a1b2c3d");
        const got = await page.locator(".fp-body").evaluate((body) => ({
            over: body.scrollWidth - body.clientWidth,
            right: body.getBoundingClientRect().right,
            menus: [...body.querySelectorAll(".fp-lrow.fp-file .fp-more-btn")].map((b) => b.getBoundingClientRect().right),
            name: body.querySelector(".fp-lrow.fp-file .fp-name").getBoundingClientRect().width,
        }));
        expect(got.over, `${folder}: the table is wider than the panel by this`).toBe(0);
        if (folder === "agent") expect(got.menus.length).toBe(LIST_NAMES.length);
        for (const right of got.menus) expect(right).toBeLessThanOrEqual(got.right);
        expect(got.name, `${folder}: px of the name left`).toBeGreaterThanOrEqual(30);
        if (!touch) {
            await row.locator(".fp-name").hover();
            await expect(page.locator(".cursor-tip")).toHaveText(LIST_NAMES[0]);
            await page.mouse.move(0, 0);
        }
        await page.getByRole("button", { name: "Up to the parent folder" }).click();
    }
}

for (const width of [390, 360]) {
    test(`files panel list at ${width} px by touch: the table stays inside the panel with the longest size and time`, async () => {
        const { page, errors } = await open({ width, height: 844 }, `#/s/${encodeURIComponent(CHAT)}`, { "view.files": true, "view.filesMode": "list" }, true);
        await page.locator(".fp-lrow", { hasText: "agent" }).first().waitFor();
        await listStaysInside(page, true);
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("files panel list in a narrow dock with a mouse: the table stays inside the panel, and a cut name has its tip", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`, { "view.filesMode": "list" });
    await openFilesPanel(page);
    const dock = page.locator(".chat-dock-right");
    const edge = await dock.locator(".dock-edge").boundingBox();
    const from = (await dock.boundingBox()).width;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 + (from - LIST_NARROW_DOCK), edge.y + 200, { steps: 4 });
    await page.mouse.up();
    expect(Math.round((await dock.boundingBox()).width)).toBe(LIST_NARROW_DOCK);
    await listStaysInside(page, false);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel: a selected row of a folder on disk keeps its highlight under the pointer, in the tree, the list and the grid", async () => {
    for (const mode of ["tree", "list", "grid"]) {
        const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`, { "view.files": true, "view.filesMode": mode });
        await page.locator(".fp-root").click();
        await page.locator(".fp-root-menu").getByText("work", { exact: true }).click();
        for (const name of ["README.md", "data"]) {
            const row = page.locator(".fp-body [data-sel]").filter({ hasText: name });
            // What is painted behind the name: the nearest box, from the row outward, that has a colour of its own.
            const painted = () => row.evaluate((el) => {
                for (let e = el; e && !e.matches(".fp-body"); e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c !== "rgba(0, 0, 0, 0)") return c; }
                return null;
            });
            await row.click();
            await expect(page.locator('.fp-body [aria-selected="true"]')).toHaveCount(1);
            expect(await row.evaluate((el) => el.matches(":hover")), "positive control: the pointer is on it").toBe(true);
            const under = await painted();
            await page.mouse.move(0, 0);
            const away = await painted();
            expect(away, `${mode}, ${name}: selected`).not.toBeNull();
            expect(under, `${mode}, ${name}: selected, under the pointer`).toBe(away);
        }
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- the dock remembers where each panel was put, and its size ---

test("files panel is a dock panel: moved to the left edge and resized, it is there at that width after a reload and after closing and reopening it", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    await expect(page.locator(".chat-dock-right .fp")).toBeVisible();
    await page.getByRole("button", { name: "Files options" }).click();
    await page.getByRole("menuitemradio", { name: "Dock to the left" }).click();
    const left = page.locator(".chat-dock-left");
    await expect(left.locator(".fp")).toBeVisible();
    const w0 = (await left.boundingBox()).width;
    const edge = await left.locator(".dock-edge").boundingBox();
    await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 + 60, edge.y + 200, { steps: 4 });
    await page.mouse.up();
    const w1 = (await left.boundingBox()).width;
    expect(Math.round(w1 - w0)).toBe(60);
    await page.reload();
    await page.locator(".chat").waitFor();
    await expect(page.locator(".chat-dock-left .fp")).toBeVisible();
    expect(Math.abs((await page.locator(".chat-dock-left").boundingBox()).width - w1)).toBeLessThanOrEqual(1);
    await page.getByRole("tab", { name: "Files" }).hover();
    await page.getByRole("button", { name: "Close Files" }).click();
    await expect(page.locator(".fp")).toHaveCount(0);
    await openFilesPanel(page);
    await expect(page.locator(".chat-dock-left .fp")).toBeVisible();
    expect(Math.abs((await page.locator(".chat-dock-left").boundingBox()).width - w1)).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel menu: Hide marks the row at once, Show asks first and then clears it, and a default-hidden file is shown by a show rule", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    await page.locator(".fp-row", { hasText: "agent" }).first().dblclick();
    const out = page.locator(".fp-row-wrap", { hasText: "out.json" });
    await out.hover();
    await out.locator(".fp-more-btn").click();
    await page.locator(".fp-menu .chat-menu-item", { hasText: "Hide from the model" }).click();
    await expect(out.locator(".fp-hidden")).toBeVisible();
    await out.hover();
    await out.locator(".fp-more-btn").click();
    await page.locator(".fp-menu .chat-menu-item", { hasText: "Show to the model" }).click();
    await expect(page.locator(".chat-dialog")).toContainText("The model can read out.json from its next cell.");
    await page.locator(".chat-dialog .btn.primary").click();
    await expect(page.locator(".chat-dialog")).toContainText("nothing else hides it");
    await page.locator(".chat-dialog .btn.primary").click();
    await expect(page.locator(".chat-dialog")).toHaveCount(0);
    await expect(out.locator(".fp-hidden")).toHaveCount(0);
    await page.locator(".fp-row", { hasText: "attached" }).first().dblclick();
    const keys = page.locator(".fp-row-wrap", { hasText: "keys.env" });
    await keys.hover();
    await keys.locator(".fp-more-btn").click();
    await page.locator(".fp-menu .chat-menu-item", { hasText: "Show to the model" }).click();
    await page.locator(".chat-dialog .btn.primary").click();
    await expect(keys.locator(".fp-hidden")).toHaveCount(0);
    const sent = (await page.evaluate(() => globalThis.__chatFake.commands)).filter((c) => c.type === "policy.files").map(({ op, effect, source, confirm }) => ({ op, effect, source, confirm }));
    expect(sent).toEqual([
        { op: "add", effect: "hide", source: "/files/agent/out.json", confirm: undefined },
        { op: "remove", effect: undefined, source: undefined, confirm: undefined },
        { op: "remove", effect: undefined, source: undefined, confirm: true },
        { op: "add", effect: "show", source: "/files/attached/c41d7a0/keys.env", confirm: undefined },
    ]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the files panel's actions: rename, move and delete, through the fake host's real tree ---

const ACTION_FILES = [{ name: "agent", children: [{ name: "plots", children: [] }, ...["a.txt", "b.txt", "c.txt", "d.txt"].map((name) => ({ name, size: 10, mtimeMs: 1795100000000 }))] }];
const managed = (page) => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "files.delete" || c.type === "files.rename").map((c) => (c.type === "files.delete" ? `delete ${c.path}` : `rename ${c.from} > ${c.to}`)));
/** The files panel on `agent/` of a session holding `ACTION_FILES`, in one of the three views. */
async function actionPanel(viewport, mode, touch = false) {
    const opened = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`, { "view.filesMode": mode }, touch);
    const { page } = opened;
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, ACTION_FILES]);
    await openFilesPanel(page);
    const agent = page.locator(".fp-body [data-sel='agent']");
    if (mode === "tree") await agent.locator(".tri").click();
    else await (touch ? agent.locator(".fp-name").tap() : agent.dblclick());
    await page.locator(".fp-body [data-sel='agent/a.txt']").waitFor();
    return { ...opened, at: (path) => page.locator(`.fp-body [data-sel="${path}"]`) };
}

test("files panel actions: F2 renames in every view, and Delete asks before it sends", async () => {
    for (const mode of ["tree", "list", "grid"]) {
        const { page, errors, at } = await actionPanel(DESKTOP, mode);
        await at("agent/a.txt").click();
        await page.keyboard.press("F2");
        const field = page.getByRole("textbox", { name: "Rename" });
        await expect(field, mode).toBeFocused();
        const box = await field.boundingBox(), panel = await page.locator(".fp").boundingBox();
        expect(box.width, `${mode}: the field is drawn`).toBeGreaterThan(40);
        expect(box.x + box.width, `${mode}: inside the panel`).toBeLessThanOrEqual(panel.x + panel.width);
        await page.keyboard.type("z");
        await page.keyboard.press("Enter");
        await expect(at("agent/z.txt"), mode).toBeVisible();
        await expect(field).toHaveCount(0);
        await at("agent/b.txt").click();
        await page.keyboard.press("Delete");
        const dialog = page.getByRole("alertdialog", { name: "Delete b.txt?" });
        await expect(dialog).toBeVisible();
        expect(await managed(page), `${mode}: nothing sent yet`).toEqual(["rename agent/a.txt > agent/z.txt"]);
        await dialog.getByRole("button", { name: "Delete", exact: true }).click();
        await expect(at("agent/b.txt"), mode).toHaveCount(0);
        expect(await managed(page)).toEqual(["rename agent/a.txt > agent/z.txt", "delete agent/b.txt"]);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("files panel actions: Move to by its dialog from the row menu, and by dragging rows onto a folder and a crumb", async () => {
    const { page, errors, at } = await actionPanel(DESKTOP, "list");
    await at("agent/a.txt").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const dialog = page.getByRole("dialog", { name: "Move a.txt" });
    await dialog.getByRole("combobox").fill("agent/plots");
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(at("agent/a.txt")).toHaveCount(0);
    await expect(dialog).toHaveCount(0);

    const mod = await page.evaluate(() => /Mac/i.test(navigator.userAgentData?.platform || navigator.platform)) ? "Meta" : "Control";
    await at("agent/b.txt").click();
    await at("agent/c.txt").click({ modifiers: [mod] });
    // The drop target is drawn while the drag is over it.
    const from = await at("agent/c.txt").locator(".fp-name").boundingBox(), to = await at("agent/plots").locator(".fp-name").boundingBox();
    await page.mouse.move(from.x + 5, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 5, to.y + to.height / 2, { steps: 8 });
    await page.mouse.move(to.x + 8, to.y + to.height / 2);
    await expect.poll(() => at("agent/plots").evaluate((r) => getComputedStyle(r).outlineStyle)).toBe("solid");
    await page.mouse.up();
    await expect(at("agent/b.txt")).toHaveCount(0);
    await expect(at("agent/c.txt")).toHaveCount(0);
    await expect(page.locator(".fp-drop")).toHaveCount(0);

    await at("agent/plots").dblclick();
    await at("agent/plots/b.txt").dragTo(page.locator(".fp-crumb", { hasText: "agent" }));
    await expect(at("agent/plots/b.txt")).toHaveCount(0);
    expect(await managed(page)).toEqual([
        "rename agent/a.txt > agent/plots/a.txt",
        "rename agent/b.txt > agent/plots/b.txt",
        "rename agent/c.txt > agent/plots/c.txt",
        "rename agent/plots/b.txt > agent/b.txt",
    ]);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel actions: the selection bar's buttons move no row, at desktop and at phone width, and the row menu stays in the window", async () => {
    for (const [viewport, touch] of [[DESKTOP, false], [PHONE, true]]) {
        const { page, errors, at } = await actionPanel(viewport, "list", touch);
        const places = () => page.locator(".fp-body [data-sel]").evaluateAll((rs) => rs.map((r) => { const b = r.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; }));
        const before = await places();
        // The menu is as wide as its font makes it: a wide one must stay in the window too. Measured once it has opened.
        await page.addStyleTag({ content: ".fp-menu .chat-menu-label { letter-spacing: 3px; }" });
        const inWindow = async (menu) => {
            await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
            const m = await menu.boundingBox();
            expect(m.width, "the wide font made the menu wide").toBeGreaterThan(205);
            expect(m.x).toBeGreaterThanOrEqual(0);
            expect(m.x + m.width).toBeLessThanOrEqual(viewport.width);
            expect(m.y + m.height).toBeLessThanOrEqual(viewport.height);
        };
        if (!touch) {
            const r = await at("agent/a.txt").boundingBox();
            await page.mouse.click(r.x + r.width - 4, r.y + r.height / 2, { button: "right" });
            await expect(page.locator(".fp-menu").getByRole("menuitem", { name: "Delete…" })).toBeVisible();
            await inWindow(page.locator(".fp-menu"));
            await page.keyboard.press("Escape");
        }
        if (touch) {
            await at("agent/a.txt").locator(".fp-more-btn").tap();
            const menu = page.locator(".fp-menu");
            await expect(menu.getByRole("menuitem", { name: "Delete…" })).toBeVisible();
            await inWindow(menu);
            await page.keyboard.press("Escape");
            const cdp = await page.context().newCDPSession(page);
            const b = await at("agent/a.txt").locator(".fp-name").boundingBox();
            await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
            await expect(page.locator(".fp-selcount")).toHaveText("1 selected");
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            expect(await at("agent/a.txt").getAttribute("draggable"), "a finger's long press selects; it drags nothing").toBeNull();
        } else await at("agent/a.txt").click();
        for (const name of ["Move to…", "Delete…", "Clear selection"]) {
            const button = page.locator(".fp-selbar").getByRole("button", { name });
            await expect(button).toBeVisible();
            const b = await button.boundingBox();
            expect(b.x + b.width, `${name} is on screen`).toBeLessThanOrEqual(viewport.width);
            expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(touch ? 30 : 26);
        }
        expect(await places(), `no row moved at ${viewport.width}px`).toEqual(before);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("files panel actions: a row's menu opened near the window's bottom is lifted into the window", async () => {
    const { page, errors, at } = await actionPanel(DESKTOP, "list");
    const r = await at("agent/d.txt").boundingBox();
    await page.setViewportSize({ width: DESKTOP.width, height: Math.ceil(r.y + r.height + 12) });
    await at("agent/d.txt").click({ button: "right" });
    const menu = page.locator(".fp-menu");
    await expect(menu.getByRole("menuitem", { name: "Delete…" })).toBeVisible();
    await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const m = await menu.boundingBox(), height = page.viewportSize().height;
    expect(m.height, "the menu is taller than the room under the pointer").toBeGreaterThan(height - r.y);
    expect(m.y).toBeGreaterThanOrEqual(0);
    expect(m.y + m.height).toBeLessThanOrEqual(height);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a sent file's chip opens it in the file viewer ---

/** A run started with these text files attached, its turn stopped, then opened from its address: a session read from
 *  history, the files panel never opened. */
async function sentFiles(files, viewport = DESKTOP, touch = false) {
    const opened = await open(viewport, "", null, touch);
    const { page } = opened;
    const key = await page.evaluate(async (list) => {
        const fake = globalThis.__chatFake;
        const r = await fake.send({ type: "agent.start", runtime: "laptop", task: "read these", target: { kind: "blank" }, files: list });
        await fake.send({ type: "session.cancel", session: r.data.session });
        return `${r.data.session.runtime}:${r.data.session.hash}`;
    }, files.map(([name, text]) => ({ name, type: "text/plain", text })));
    await page.goto(`${page.url().split("#")[0]}#/s/${encodeURIComponent(key)}`);
    await expect(page.locator(".file-pill")).toHaveCount(files.length);
    return { ...opened, key };
}
const attachedListings = (page) => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "files.list" && c.path.startsWith("attached")).length);
const TWINS = [["sent-twice.txt", "the first of them\n"], ["sent-twice.txt", "the second of them\n"]];

test("a sent file's chip opens that file, of two with one name, by click, Enter and Space, and focus comes back to it", async () => {
    const { page, errors } = await sentFiles(TWINS);
    const chips = page.getByRole("button", { name: "Open sent-twice.txt" });
    await expect(chips).toHaveCount(2);
    expect(await attachedListings(page), "nothing is asked while drawing").toBe(0);
    const viewer = page.getByRole("dialog", { name: "File sent-twice.txt" });
    await chips.nth(1).click();
    await expect(viewer).toContainText("the second of them");
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(chips.nth(1)).toBeFocused();
    // From the chip before it, Tab passes that chip's info icon and reaches this one.
    await chips.nth(0).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(chips.nth(1)).toBeFocused();
    const ring = () => chips.nth(1).evaluate((el) => { const s = getComputedStyle(el, "::before"); return `${s.outlineStyle} ${s.outlineWidth}`; });
    expect(await ring()).toBe("solid 2px");
    for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        await expect(viewer, key).toContainText("the second of them");
        await page.keyboard.press("Escape");
        await expect(viewer).toHaveCount(0);
        await expect(chips.nth(1), key).toBeFocused();
    }
    await page.locator(".file-pill-info").first().click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a sent file's chip opens with the files panel open on attached/, and the viewer keeps its text", async () => {
    const { page, errors } = await sentFiles(TWINS);
    await openFilesPanel(page);
    await page.locator(".fp-body [data-sel='attached'] .tri").click();
    await expect(page.locator('.fp-body [data-sel^="attached/"]', { hasText: "sent-twice.txt" })).toHaveCount(2);
    await page.getByRole("button", { name: "Open sent-twice.txt" }).nth(1).click();
    const viewer = page.getByRole("dialog", { name: "File sent-twice.txt" });
    await expect(viewer).toContainText("the second of them");
    // The panel supplies its own steps, over every file under attached/: the other of the two is the one before.
    await expect(viewer.locator(".chat-preview-pos")).toHaveText(/^\d+ of \d+$/);
    await viewer.getByRole("button", { name: "Previous file" }).click();
    await expect(viewer).toContainText("the first of them");
    await viewer.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: "Open sent-twice.txt" }).nth(1)).toBeFocused();
    expect(errors).toEqual([]);
    await page.close();
});

test("on a phone a sent file's chip is drawn as before, takes a finger over 44px, and each of two keeps its own box", async () => {
    const { page, errors } = await sentFiles([["alpha.txt", "text of alpha\n"], ["a-much-longer-name-for-the-second-file-of-the-two-sent.txt", "text of beta\n"]], PHONE, true);
    const drawn = () => page.locator(".file-pill").evaluateAll((els) => els.flatMap((el) => [el, el.querySelector(".el-pill-ic"), el.querySelector(".el-pill-txt"), el.querySelector(".file-pill-info")]
        .map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map(Math.round).join(","); })));
    const capable = (on) => page.evaluate((yes) => {
        const fake = globalThis.__chatFake;
        globalThis.__caps ??= fake._runtimes.find((r) => r.id === "laptop").capabilities;
        fake.setRuntime("laptop", { capabilities: { ...globalThis.__caps, filePreview: yes } });
    }, on);
    const buttons = page.locator(".file-pill-open");
    await expect(buttons).toHaveCount(2);
    const openable = await drawn();
    await capable(false);
    await expect(buttons).toHaveCount(0);
    expect(openable).toEqual(await drawn());
    await capable(true);
    await expect(buttons).toHaveCount(2);
    /** What a press at `dy` from the middle (or an edge) of chip `i` lands on: which chip's button or info icon. */
    const hit = (i, from, dy) => page.evaluate(([n, at, d]) => {
        const chip = document.querySelectorAll(".file-pill")[n];
        const b = chip.getBoundingClientRect();
        const y = at === "top" ? b.top + d : at === "bottom" ? b.bottom + d : b.top + b.height / 2 + d;
        const el = document.elementFromPoint(b.left + 20, y)?.closest(".file-pill-open, .file-pill-info");
        return el ? `${el.matches(".file-pill-open") ? "button" : "info"} ${[...document.querySelectorAll(".file-pill")].indexOf(el.closest(".file-pill"))}` : null;
    }, [i, from, dy]);
    expect(await hit(0, "middle", -21)).toBe("button 0");
    expect(await hit(1, "middle", 21)).toBe("button 1");
    expect(await hit(0, "bottom", -2)).toBe("button 0");
    expect(await hit(1, "top", 2)).toBe("button 1");
    const info = await page.locator(".file-pill-info").first().boundingBox();
    expect(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".file-pill-info"), [info.x + info.width / 2, info.y + info.height / 2])).toBe(true);
    await buttons.first().tap();
    await expect(page.getByRole("dialog", { name: "File alpha.txt" })).toContainText("text of alpha");
    expect(errors).toEqual([]);
    await page.close();
});

// --- deleting an attached file: the panel's offer, and what its place in the conversation then says ---

const GONE_LINE = /^Deleted .+ by you\.$/;
/** A run started with these text files attached, open on the page with its files panel and `attached/`: the fake holds
 *  them as the runtime does, one handle folder each. `agent` adds `agent/a.txt` beside them. */
async function attachedRun(names, { agent = false } = {}) {
    const opened = await open(DESKTOP, "", { "view.filesMode": "tree" });
    const { page } = opened;
    const key = await page.evaluate(async (files) => {
        const r = await globalThis.__chatFake.send({ type: "agent.start", runtime: "laptop", task: "read these", target: { kind: "blank" }, files });
        return `${r.data.session.runtime}:${r.data.session.hash}`;
    }, names.map((name) => ({ name, type: "text/plain", text: `the text of ${name}\n` })));
    if (agent) await page.evaluate((k) => {
        const host = globalThis.__chatFake;
        host.setFiles(k, [...host.filesOf.get(k).filter((n) => n.name !== "agent"), { name: "agent", children: [{ name: "a.txt", size: 10, mtimeMs: 1795100000000 }] }]);
    }, key);
    await page.goto(`${page.url().split("#")[0]}#/s/${encodeURIComponent(key)}`);
    await expect(page.locator(".file-pill")).toHaveCount(names.length);
    await openFilesPanel(page);
    await page.locator(".fp-body [data-sel='attached'] .tri").click();
    /** The row of one attached file: its handle folder, drawn as the file. */
    const file = (name) => page.locator('.fp-body [data-sel^="attached/"]', { hasText: name });
    await expect(file(names[0])).toBeVisible();
    return { ...opened, key, file };
}

test("attached files: Delete from a row asks, deletes the one file, and its place in the conversation says so", async () => {
    const { page, errors, file } = await attachedRun(["alpha.txt", "keep.txt"]);
    await file("alpha.txt").click({ button: "right" });
    await expect(page.locator(".fp-menu").getByRole("menuitem", { name: /^(Rename|Move to)…$/ })).toHaveCount(0);
    // The panel's own menu: the session menu that opened the panel has a Delete… too while it leaves.
    await page.locator(".fp-menu").getByRole("menuitem", { name: "Delete…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete alpha.txt?" });
    await expect(dialog.locator(".fdlg-body")).toHaveText([
        "This removes it from the session. It can't be undone.",
        "Its place in the conversation will say it was deleted.",
        "Text from it that is already in the conversation stays there.",
    ]);
    await expect(page.locator(".file-pill-gone")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(file("alpha.txt")).toHaveCount(0);
    await expect(file("keep.txt")).toBeVisible();
    const gone = page.locator(".file-pill.deleted");
    await expect(gone).toHaveCount(1);
    await expect(gone).toContainText("alpha.txt");
    await expect(gone.locator(".file-pill-gone")).toHaveText(GONE_LINE);
    await expect(gone.locator("button, a")).toHaveCount(0);
    expect((await managed(page)).map((c) => c.replace(/attached\/[^/]+/, "attached/<id>"))).toEqual(["delete attached/<id>/alpha.txt"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("attached files: a selection of attached and agent files is deleted together, from the bar", async () => {
    const { page, errors, file } = await attachedRun(["one.txt", "two.txt"], { agent: true });
    await page.locator(".fp-body [data-sel='agent'] .tri").click();
    const mod = await page.evaluate(() => /Mac/i.test(navigator.userAgentData?.platform || navigator.platform)) ? "Meta" : "Control";
    await file("one.txt").click();
    await file("two.txt").click({ modifiers: [mod] });
    await page.locator(".fp-body [data-sel='agent/a.txt']").click({ modifiers: [mod] });
    const bar = page.locator(".fp-selbar");
    await expect(bar.getByRole("button", { name: "Move to…" })).toHaveCount(0);
    await bar.getByRole("button", { name: "Delete…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete 3 items?" });
    await expect(dialog.locator(".fdlg-body")).toHaveText([
        "This removes them from the session. It can't be undone.",
        "2 of them have a place in the conversation, which will say they were deleted.",
        "Text from them that is already in the conversation stays there.",
    ]);
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    for (const gone of [file("one.txt"), file("two.txt"), page.locator(".fp-body [data-sel='agent/a.txt']")]) await expect(gone).toHaveCount(0);
    await expect(page.locator(".file-pill.deleted .file-pill-gone")).toHaveText([GONE_LINE, GONE_LINE]);
    expect((await managed(page)).map((c) => c.replace(/attached\/[^/]+/, "attached/<id>")).sort()).toEqual(["delete agent/a.txt", "delete attached/<id>/one.txt", "delete attached/<id>/two.txt"]);
    expect(errors).toEqual([]);
    await page.close();
});

test("attached files: no Delete on a runtime that manages no files, and none in a folder on disk", async () => {
    for (const where of ["mount", "no capability"]) {
        const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`, { "view.filesMode": "tree" });
        await page.evaluate(([k, w]) => {
            const host = globalThis.__chatFake;
            // A folder on disk with an `attached` folder of its own, which is not the session's.
            if (w === "mount") host.setRoots(k, [{ name: "work", children: [{ name: "attached", children: [{ name: "3fa91c2", children: [{ name: "report.pdf", size: 10 }] }] }] }]);
            else host.setRuntime("laptop", { capabilities: { chat: true, agent: true, readFiles: true } });
            host.filesChanged(k);
        }, [CHAT, where]);
        await openFilesPanel(page);
        if (where === "mount") {
            await page.locator(".fp-root").click();
            await page.locator(".fp-root-menu").getByText("work", { exact: true }).click();
        }
        await page.locator(".fp-body [data-sel='attached'] .tri").click();
        if (where === "mount") await page.locator(".fp-body [data-sel='attached/3fa91c2'] .tri").click();
        const row = page.locator(`.fp-body [data-sel='attached/3fa91c2${where === "mount" ? "/report.pdf" : ""}']`);
        await row.click();
        await expect(page.locator(".fp-selcount"), where).toHaveText("1 selected");
        await expect(page.locator(".fp-selbar").getByRole("button", { name: "Delete…" }), where).toHaveCount(0);
        await page.keyboard.press("Delete");
        await row.click({ button: "right" });
        // The runtime that reads files still has a menu here, so an absent item is not an absent menu.
        if (where === "no capability") await expect(page.locator(".fp-menu").getByRole("menuitem", { name: "Download" })).toBeVisible();
        await expect(page.locator(".fp-menu").getByRole("menuitem", { name: "Delete…" }), where).toHaveCount(0);
        await expect(page.getByRole("alertdialog"), where).toHaveCount(0);
        expect(await managed(page), where).toEqual([]);
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("UPGRADE: a message stored before files had ids says its file was deleted", async () => {
    const { page, errors } = await open(DESKTOP, "", { "view.filesMode": "tree" });
    const key = "laptop:0ddba115";
    await page.evaluate((k) => {
        const host = globalThis.__chatFake, hash = k.split(":")[1];
        // What the old build stored: the file's name, type, size and lines, and no id.
        host.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "read the log" }, [{
            id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, kind: "agent", task: "read the log", model: "qwen3:32b", maxSteps: 3,
            display: { typed: "read the log", context: [{ kind: "file", file: { name: "server.log", type: "text/plain", bytes: 12, lines: 1 } }] },
        }]);
        host.setFiles(k, [{ name: "attached", readonly: true, children: [{ name: "a1b2c3d", readonly: true, children: [{ name: "server.log", size: 12, turn: 1, mtimeMs: 1795100000000, readonly: true }] }] }]);
    }, key);
    await page.goto(`${page.url().split("#")[0]}#/s/${encodeURIComponent(key)}`);
    const chip = page.locator(".file-pill");
    await expect(chip).toContainText("server.log");
    await expect(page.locator(".file-pill-gone")).toHaveCount(0);
    await openFilesPanel(page);
    await page.locator(".fp-body [data-sel='attached'] .tri").click();
    await page.locator(".fp-body [data-sel='attached/a1b2c3d']").click();
    await page.keyboard.press("Delete");
    await page.getByRole("alertdialog", { name: "Delete server.log?" }).getByRole("button", { name: "Delete", exact: true }).click();
    await expect(chip.locator(".file-pill-gone")).toHaveText(GONE_LINE);
    await expect(chip).toContainText("server.log");
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel: the saved note's card leaves by collapsing, and the row under it slides up to where it was", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`, { "view.filesMode": "tree" });
    // Playwright's clock, so the note's 10 s are not waited for. The browser's own frames are kept for the sampling: the
    // CSS and Web Animations clock is not Playwright's, so the collapse runs while the page's timers are paused.
    await page.evaluate(() => { globalThis.__frame = requestAnimationFrame.bind(window); });
    await page.clock.install();
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children: [{ name: "keys.json", size: 10, mtimeMs: 1795100000000, masked: true }] }]]);
    await openFilesPanel(page);
    await page.locator(".fp-body [data-sel='agent'] .tri").click();
    const file = page.locator(".fp-body [data-sel='agent/keys.json']");
    await file.waitFor();
    const first = page.locator(".fp-body [data-sel]").first();
    const top = async () => (await first.boundingBox()).y;
    const before = await top();
    await file.click({ button: "right" });
    await Promise.all([page.waitForEvent("download"), page.locator(".fp-menu .chat-menu-item", { hasText: "Download" }).click()]);
    await page.mouse.move(2, 2);
    // Fully open: the entrance has ended.
    await expect.poll(() => page.evaluate(() => { const s = document.querySelector(".fp-card-slot"); return s && !s.getAnimations().length ? 1 : 0; })).toBe(1);
    const open_ = await top();
    expect(open_).toBeGreaterThan(before + 20);
    // Paused, so that the removal is not run until it is asked for below.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
    // The row's top in every frame from before the expiry until the card has left the DOM and a few frames after.
    await page.evaluate(() => {
        const el = document.querySelector(".fp-body [data-sel]");
        const ys = globalThis.__ys = [];
        let after = 0;
        const sample = () => {
            ys.push(el.getBoundingClientRect().y);
            if (!document.querySelector(".fp-card-slot")) after++;
            if (after < 5) globalThis.__frame(sample); else globalThis.__sampled = true;
        };
        sample();
    });
    await page.clock.fastForward(10_000);
    await page.waitForFunction(() => document.querySelector(".fp-card-slot.leaving")?.getAnimations().every((a) => a.playState === "finished"));
    // Collapsed all the way while still in the DOM: taking it out then moves nothing.
    expect(await top()).toBeCloseTo(before, 1);
    await expect(page.locator(".fp-card-slot")).toHaveCount(1);
    await page.clock.runFor(1_000);
    await page.waitForFunction(() => globalThis.__sampled === true);
    const ys = await page.evaluate(() => globalThis.__ys);
    for (let i = 1; i < ys.length; i++) expect(ys[i], `frame ${i} of ${ys.join(" ")}`).toBeLessThanOrEqual(ys[i - 1] + 0.01);
    expect(new Set(ys.filter((y) => y < open_ - 1 && y > before + 1)).size, `it moves through the space: ${ys.join(" ")}`).toBeGreaterThanOrEqual(3);
    expect(ys.at(-1)).toBeCloseTo(before, 1);
    await expect(page.locator(".fp-act-note")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel: the saved note waits while the panel is behind another tab of the dock", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`, { "view.filesMode": "tree" });
    await page.clock.install();
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, [{ name: "agent", children: [{ name: "keys.json", size: 10, mtimeMs: 1795100000000, masked: true }] }]]);
    await openFilesPanel(page);
    await page.locator(".fp-body [data-sel='agent'] .tri").click();
    await page.locator(".fp-body [data-sel='agent/keys.json']").click({ button: "right" });
    await Promise.all([page.waitForEvent("download"), page.locator(".fp-menu .chat-menu-item", { hasText: "Download" }).click()]);
    await page.mouse.move(2, 2);
    const card = page.locator(".fp-card-slot");
    await expect(card).toBeVisible();
    // What the dock does to a panel whose tab is not the active one. An observer of the test's own on the same card is
    // told in the same frame as the card's, so once it has reported, so has the card's.
    const tab = (behind) => page.evaluate((h) => new Promise((done) => {
        const el = document.querySelector(".fp-act-info");
        el.closest(".dock-pane").hidden = h;
        const io = new IntersectionObserver((e) => { if (e.at(-1).isIntersecting === !h) { io.disconnect(); done(); } });
        io.observe(el);
    }), behind);
    await tab(true);
    await page.clock.fastForward(60_000);
    await expect(page.locator(".fp-card-slot.leaving")).toHaveCount(0);
    await expect(card).toHaveCount(1);
    await tab(false);
    await expect(card).toBeVisible();
    await page.clock.fastForward(11_000);
    await expect(card).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel, phone width: the header holds no Files button, does not overflow, and the panel opens over the chat from the menu", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`);
    await expect(page.locator(".chat-files-btn")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await openFilesPanel(page);
    // A dock panel at phone width is the dock's one full-screen region, with its tab and the tab's ✕.
    await expect(page.locator(".chat-dock.full .fp")).toBeVisible();
    await expect(page.locator(".chat-dock.full").getByRole("tab", { name: "Files" })).toBeVisible();
    await expect(page.locator(".chat-dock.full .dock-tab-x")).toHaveAccessibleName("Close Files");
    await expect(page.locator(".chat-dock.full .dock-tab-x")).toHaveRole("button");
    await expect(page.locator(".chat-dock.full .dock-tab-x")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel preview: previous and next step through the folder by button and by key, the selection stays, and a phone keeps Close and Next on screen", async ({}, testInfo) => {
    const names = ["a.txt", "b.txt", "quarterly sales by region and product line, second draft with corrected totals (final).txt"];
    const tree = [{ name: "agent", children: names.map((name, i) => ({ name, size: 10, mtimeMs: 1795100000000, preview: { text: `body number ${i + 1}\n` } })) }];
    const seed = (page) => page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, tree]);
    const asked = (page) => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "files.preview").map((c) => c.path.slice(c.path.lastIndexOf("/") + 1)));
    const parts = (page) => {
        const dialog = page.locator(".chat-overlay-named");
        return { dialog, name: dialog.locator(".chat-overlay-name"), pos: dialog.locator(".chat-preview-pos"), body: dialog.locator(".chat-overlay-body"), next: dialog.getByRole("button", { name: "Next file" }), close: dialog.getByRole("button", { name: "Close" }) };
    };
    /** The overlay's key listeners come from an effect, which runs after the paint that showed it. */
    const painted = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))));

    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await seed(page);
    await openFilesPanel(page);
    await page.locator(".fp-row", { hasText: "agent" }).locator(".tri").click();
    await page.locator(".fp-row", { hasText: "a.txt" }).dblclick();
    const wide = parts(page);
    const selected = () => page.locator(".fp-body li[aria-selected=true] > .fp-row .fp-name, .fp-body li[aria-selected=true] > .fp-row-wrap .fp-name").allTextContents();
    await expect(wide.name).toHaveText("a.txt");
    await expect(wide.pos).toHaveText("1 of 3");
    await expect(wide.body).toContainText("body number 1");
    await painted(page);
    await wide.next.click();
    await expect(wide.name).toHaveText("b.txt");
    await expect(wide.pos).toHaveText("2 of 3");
    await expect(wide.body).toContainText("body number 2");
    await page.screenshot({ path: testInfo.outputPath("preview-wide.png") });
    await page.keyboard.press("ArrowRight");
    await expect(wide.name).toHaveText(names[2]);
    await expect(wide.pos).toHaveText("3 of 3");
    await expect(wide.body).toContainText("body number 3");
    await page.keyboard.press("ArrowLeft");
    await expect(wide.name).toHaveText("b.txt");
    expect(await selected(), "the panel's selected row did not move").toEqual(["a.txt"]);
    await page.keyboard.press("Escape");
    await expect(wide.dialog).toHaveCount(0);
    expect(await selected()).toEqual(["a.txt"]);
    expect(await asked(page)).toEqual(["a.txt", "b.txt", names[2], "b.txt"]);
    expect(errors).toEqual([]);
    await page.close();

    const phone = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, { "view.files": true }, true);
    await seed(phone.page);
    await phone.page.locator(".fp-row", { hasText: "agent" }).locator(".tri").tap();
    await phone.page.locator(".fp-row", { hasText: "b.txt" }).tap();
    const small = parts(phone.page);
    await expect(small.pos).toHaveText("2 of 3");
    await small.next.tap();
    await expect(small.name).toHaveText(names[2]);
    await expect(small.body).toContainText("body number 3");
    for (const button of [small.close, small.next]) {
        const b = await button.boundingBox();
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(PHONE.width);
    }
    await phone.page.screenshot({ path: testInfo.outputPath("preview-phone.png") });
    await small.close.tap();
    await expect(small.dialog).toHaveCount(0);
    expect(phone.errors).toEqual([]);
    await phone.page.context().close();
});

test("files panel preview: a long name wraps and is shown whole with every marker in one piece, and no button moves or changes size", async ({}, testInfo) => {
    const marked = "b in\u202Evoice\u200B for\u2066 the\u0007 north\u2069 office\u00AD and\u200F more\uFEFF.txt", LONG = `c${"x".repeat(200)}.txt`;
    const tree = [{ name: "agent", children: ["a.txt", marked, LONG, `d${"\u202E".repeat(240)}.txt`].map((name) => ({ name, size: 10, mtimeMs: 1795100000000, preview: { text: "body\n" } })) }];
    for (const [size, touch] of [[DESKTOP, false], [PHONE, true]]) {
        const { page, errors } = await open(size, `#/s/${encodeURIComponent(CHAT)}`, touch ? { "view.files": true } : undefined, touch);
        await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, tree]);
        if (!touch) await openFilesPanel(page);
        await page.locator(".fp-row", { hasText: "agent" }).locator(".tri")[touch ? "tap" : "click"]();
        await page.locator(".fp-row", { hasText: "a.txt" })[touch ? "tap" : "dblclick"]();
        const bar = page.locator(".chat-overlay-bar"), pos = bar.locator(".chat-preview-pos");
        const look = () => bar.evaluate((el) => {
            const name = el.querySelector(".chat-overlay-name"), box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); };
            const marks = [...name.querySelectorAll(".ctl-mark")];
            return {
                lines: Math.round((name.getBoundingClientRect().height - parseFloat(getComputedStyle(name).paddingTop) * 2) / parseFloat(getComputedStyle(name).lineHeight)),
                whole: name.scrollWidth <= name.clientWidth && name.scrollHeight <= name.clientHeight,
                scrolls: name.scrollHeight > name.clientHeight && getComputedStyle(name).overflowY === "auto",
                marks: marks.length, broken: marks.filter((m) => m.getClientRects().length !== 1).length,
                buttons: [...el.querySelectorAll(".chat-preview-steps button, .chat-overlay-ctl > button")].map((b) => [b.getAttribute("aria-label"), ...box(b)]),
                body: Math.round(document.querySelector(".chat-overlay-body").getBoundingClientRect().height),
            };
        });
        const next = async (n) => { await bar.getByRole("button", { name: "Next file" })[touch ? "tap" : "click"](); await expect(pos).toHaveText(`${n} of 4`); };
        await expect(pos).toHaveText("1 of 4");
        const one = await look();
        expect(one).toMatchObject({ lines: 1, whole: true });
        expect(one.buttons.map((b) => b[0])).toEqual(["Previous file", "Next file", "Close"]);
        await next(2);
        const two = await look();
        expect(two).toMatchObject({ whole: true, marks: 8, broken: 0, buttons: one.buttons });
        if (touch) expect(two.lines).toBeGreaterThan(1);
        await page.screenshot({ path: testInfo.outputPath(`preview-name-${size.width}.png`) });
        await next(3);
        const three = await look();
        expect(three).toMatchObject({ whole: true, buttons: one.buttons });
        expect(three.lines).toBeGreaterThan(1);
        await next(4);
        // A name that would fill the screen scrolls in the bar, and the file's body stays on screen.
        const four = await look();
        expect(four).toMatchObject({ scrolls: true, marks: 240, broken: 0, buttons: one.buttons });
        expect(four.body).toBeGreaterThan(0);
        expect(await bar.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(size.height * .6);
        expect(errors).toEqual([]);
        await page.context().close();
    }
});

// --- the file viewer's bar: previous and next at the left, and the file's own ⋮ menu beside Close ---

const BAR_LONG = `b ${"quarterly sales by region ".repeat(6)}.txt`;
const barTree = () => [{ name: "agent", children: [
    ...["a.txt", BAR_LONG, "c.txt"].map((name) => ({ name, size: 10, mtimeMs: 1795100000000, preview: { text: `body of ${name[0]}\n` } })),
    { name: "keep", children: [] },
] }];
/** A session's files set to `tree`, the panel open at `agent/`, and the viewer opened on `name` by its row. */
async function viewing(name, { viewport = DESKTOP, touch = false, tree = barTree() } = {}) {
    const opened = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`, touch ? { "view.files": true } : null, touch);
    const { page } = opened;
    await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, tree]);
    if (!touch) await openFilesPanel(page);
    await page.locator(".fp-row", { hasText: "agent" }).locator(".tri")[touch ? "tap" : "click"]();
    await page.locator(".fp-row", { hasText: name })[touch ? "tap" : "dblclick"]();
    const viewer = page.locator(".chat-overlay-named");
    await expect(viewer.locator(".chat-overlay-name")).toHaveText(name);
    return { ...opened, viewer, name: viewer.locator(".chat-overlay-name"), body: viewer.locator(".chat-overlay-body"), more: viewer.locator(".chat-overlay-more button") };
}
const menuItems = (page) => page.locator(".fp-menu .chat-menu-item");
const pick = (page, label) => menuItems(page).filter({ hasText: label }).click();

test("files viewer: previous and next are left of the name and neither moves from a short name to a very long one", async () => {
    const { page, viewer, errors } = await viewing("a.txt");
    const look = () => viewer.locator(".chat-overlay-bar").evaluate((el) => [".chat-preview-steps", ".chat-overlay-name", ".chat-overlay-more", ".chat-overlay-ctl > button"].map((s) => { const r = el.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.x), right: Math.round(r.right), y: Math.round(r.y) }; }));
    await expect(viewer.locator(".chat-overlay-more button")).toHaveCount(1);
    const [steps, name, more, close] = await look();
    expect(steps.right, "the steps end before the name starts").toBeLessThanOrEqual(name.x);
    expect(steps.x).toBeLessThan(20);
    expect(more.right, "the ⋮ is directly left of Close").toBeLessThanOrEqual(close.x);
    expect(close.x - more.right).toBeLessThan(16);
    await viewer.getByRole("button", { name: "Next file" }).click();
    await expect(viewer.locator(".chat-overlay-name")).toHaveText(BAR_LONG);
    await expect(viewer.locator(".chat-overlay-more button")).toHaveCount(1);
    const [steps2, , more2, close2] = await look();
    expect([steps2, more2, close2]).toEqual([steps, more, close]);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: the ⋮ holds the same items as the file's row in the files panel, for a file of the agent's and an attached one, on every kind of runtime", async () => {
    const ALL = ["Hide from the model", "Rename…", "Move to…", "Download", "Delete…"];
    // what the runtime may do, and the whole list for each file; no list is no button, in the row and in the viewer
    const shapes = [
        { what: "it manages and reads files", caps: {}, agent: ALL, attached: ["Hide from the model", "Download", "Delete…"] },
        { what: "it manages no files", caps: { manageFiles: false }, agent: ["Hide from the model", "Download"], attached: ["Hide from the model", "Download"] },
        { what: "it neither manages nor reads files", caps: { manageFiles: false, readFiles: false }, agent: ["Hide from the model"], attached: ["Hide from the model"] },
        { what: "it lists without detail, as over a hub", caps: {}, hub: true, agent: null, attached: null },
    ];
    for (const shape of shapes) for (const folder of ["agent", "attached"]) await test.step(`${shape.what}: ${folder}`, async () => {
        const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
        await page.evaluate(([caps, hub]) => {
            const fake = globalThis.__chatFake;
            fake.setRuntime("laptop", { capabilities: { ...fake._runtimes.find((r) => r.id === "laptop").capabilities, ...caps } });
            if (hub) fake.filesDetail = false;
        }, [shape.caps, !!shape.hub]);
        await openFilesPanel(page);
        const file = folder === "attached" ? "notes.txt" : "out.json", expected = shape[folder];
        await page.locator(`.fp-body [data-sel='${folder}'] .tri`).click();
        const button = page.locator(".fp-row", { hasText: file }), row = page.locator(".fp-body .fp-row-wrap", { hasText: file });
        await button.hover();
        let label = null;
        if (expected) {
            await row.locator(".fp-more-btn").click();
            await expect(menuItems(page)).toHaveText(expected);
            label = await row.locator(".fp-more-btn").getAttribute("aria-label");
            await page.keyboard.press("Escape");
        } else await expect(page.locator(".fp-more-btn")).toHaveCount(0);
        await button.dblclick();
        await expect(page.locator(".chat-overlay-named .chat-overlay-name")).toHaveText(file);
        await expect(page.locator(".chat-overlay-named .chat-overlay-body")).not.toBeEmpty();
        const more = page.locator(".chat-overlay-more button");
        if (expected) {
            await expect(more).toHaveAttribute("aria-label", label);
            await more.click();
            await expect(menuItems(page)).toHaveText(expected);
        } else await expect(more).toHaveCount(0);
        expect(errors).toEqual([]);
        await page.close();
    });
});

test("files viewer: Rename and Move from the ⋮ keep the viewer on the file under its new name and place", async () => {
    const { page, viewer, name, body, more, errors } = await viewing("a.txt");
    await more.click();
    await pick(page, "Rename…");
    const field = viewer.getByRole("textbox", { name: "Rename" });
    await expect(field).toBeFocused();
    await field.fill("z.txt");
    await field.press("Enter");
    await expect(name).toHaveText("z.txt");
    await expect(body).toContainText("body of a");
    await expect(more).toHaveAttribute("aria-label", "Options for z.txt");
    await expect(more).toBeFocused();
    await more.click();
    await pick(page, "Move to…");
    const dialog = page.getByRole("dialog", { name: /^Move/ });
    await dialog.getByRole("combobox").fill("agent/keep");
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(more).toHaveAttribute("aria-label", "Options for z.txt");
    await expect(body).toContainText("body of a");
    await expect(name).toHaveText("z.txt");
    expect(await page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "files.rename").map((c) => [c.from, c.to]))).toEqual([["agent/a.txt", "agent/z.txt"], ["agent/z.txt", "agent/keep/z.txt"]]);
    await expect(viewer.getByText("no longer listed")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: Delete goes to the next file, else the previous, else closes", async () => {
    const { page, viewer, name, body, more, errors } = await viewing(BAR_LONG);
    const remove = async () => {
        await more.click();
        await pick(page, "Delete…");
        await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
    };
    await remove();
    await expect(name).toHaveText("c.txt");
    await expect(body).toContainText("body of c");
    await expect(more).toBeFocused();
    await remove();
    await expect(name).toHaveText("a.txt");
    await expect(body).toContainText("body of a");
    await remove();
    await expect(viewer).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: Esc closes the menu, then the dialog, then the viewer, and no arrow steps under either", async () => {
    const { page, viewer, name, more, errors } = await viewing("a.txt");
    await more.click();
    await expect(menuItems(page).first()).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(name).toHaveText("a.txt");
    await page.keyboard.press("Escape");
    await expect(menuItems(page)).toHaveCount(0);
    await expect(viewer).toHaveCount(1);
    await expect(more).toBeFocused();
    for (const [item, role] of [["Delete…", "alertdialog"], ["Move to…", "dialog"]]) {
        await more.click();
        await pick(page, item);
        const dialog = page.locator(`.chat-dialog[role="${role}"]`);
        await expect(dialog).toBeVisible();
        // drawn over the viewer: what is at the card's middle is the card
        expect(await dialog.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
        await dialog.getByRole("button", { name: "Cancel" }).focus();
        await page.keyboard.press("ArrowRight");
        await expect(name).toHaveText("a.txt");
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(viewer).toHaveCount(1);
        await expect(more).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: Hide from the model ends the text with the same sentence, and the ⋮ goes", async () => {
    const { page, viewer, body, more, errors } = await viewing("a.txt");
    await more.click();
    await pick(page, "Hide from the model");
    await expect(body).toHaveText("This file is hidden from the model now.");
    await expect(more).toHaveCount(0);
    await expect(viewer).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: a sent file's chip, with the files panel never opened, has the ⋮, and Download and Delete work from it", async () => {
    const { page, errors } = await sentFiles([["sent.txt", "the sent text\n"]]);
    await page.getByRole("button", { name: "Open sent.txt" }).click();
    const viewer = page.getByRole("dialog", { name: "File sent.txt" });
    await expect(page.locator(".fp")).toHaveCount(0);
    await expect(viewer).toContainText("the sent text");
    expect(await attachedListings(page), "the press's listing is all the ⋮ is decided from").toBe(1);
    const more = viewer.locator(".chat-overlay-more button");
    await more.click();
    await expect(menuItems(page)).toHaveText(["Hide from the model", "Download", "Delete…"]);
    const [download] = await Promise.all([page.waitForEvent("download"), pick(page, "Download")]);
    expect(download.suggestedFilename()).toBe("sent.txt");
    await more.click();
    await pick(page, "Delete…");
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(viewer).toHaveCount(0);
    await expect(page.locator(".file-pill-gone")).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: a file in a folder on disk has no ⋮, its room held beside the switch", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await page.evaluate((k) => { const host = globalThis.__chatFake; host.setRoots(k, [{ name: "work", children: ["a.txt", "b.txt"].map((name) => ({ name, size: 5, preview: { text: "on disk\n" } })) }]); host.filesChanged(k); }, CHAT);
    await openFilesPanel(page);
    await page.locator(".fp-root").click();
    await page.locator(".fp-root-menu").getByText("work", { exact: true }).click();
    await page.locator(".fp-row", { hasText: "a.txt" }).dblclick();
    const viewer = page.locator(".chat-overlay-named");
    await expect(viewer.locator(".chat-overlay-body")).toContainText("on disk");
    await expect(viewer.getByRole("button", { name: /^Options for/ })).toHaveCount(0);
    expect(await viewer.locator(".chat-overlay-more").evaluate((el) => el.getBoundingClientRect().width)).toBe(34);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer: the ⋮'s tip goes when its menu opens, so it covers no row", async () => {
    const { page, more, errors } = await viewing("a.txt");
    const tip = page.locator(".cursor-tip");
    await more.hover();
    await expect(tip).toHaveText("Options for a.txt");
    await more.click();
    await expect(page.locator(".fp-menu")).toBeVisible();
    await expect(tip).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("files viewer on a phone: the arrows are at the left of the control row, the ⋮ beside Close, the name on its own row, and the menu is on screen", async () => {
    const { page, viewer, more, errors } = await viewing(BAR_LONG, { viewport: PHONE, touch: true });
    const box = async (s) => viewer.locator(s).boundingBox();
    await expect(more).toHaveCount(1);
    const [steps, name, m, close] = [await box(".chat-preview-steps"), await box(".chat-overlay-name"), await box(".chat-overlay-more"), await box(".chat-overlay-ctl > button")];
    expect(steps.x).toBeLessThan(20);
    expect(name.y, "the name is under the control row").toBeGreaterThanOrEqual(steps.y + steps.height);
    expect(steps.x + steps.width).toBeLessThanOrEqual(m.x);
    expect(m.x + m.width).toBeLessThanOrEqual(close.x);
    expect(Math.abs(m.y - steps.y)).toBeLessThan(4);
    const mid = (b) => b.y + b.height / 2, dots = await more.boundingBox();
    expect(Math.abs(mid(dots) - mid(close)), "the ⋮ and Close stand on one line").toBeLessThan(1);
    expect(close.x + close.width).toBeLessThanOrEqual(PHONE.width);
    await more.tap();
    const menu = await page.locator(".fp-menu").boundingBox();
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(PHONE.width);
    expect(errors).toEqual([]);
    await page.context().close();
});

// --- narrow width (a desktop browser's split view, ~460px): header buttons are round, a full-screen panel closes with a button, a submenu does not move the page ---

const SPLIT = { width: 460, height: 900 };
test("files panel at full screen: the ⋮ is a Close button, reachable by Tab and Enter, and widening the window brings the ⋮ menu back", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    const dock = page.locator(".chat-dock.full");
    await expect(dock.locator(".fp")).toBeVisible();
    const close = dock.locator(".dock-menu").getByRole("button", { name: "Close Files", exact: true });
    await expect(close).toBeVisible();
    await expect(close).not.toHaveAttribute("title");
    await expect(dock.getByRole("button", { name: "Files options" })).toHaveCount(0);
    // Tab from the panel's own tab reaches it, and Enter on it closes the panel.
    await dock.getByRole("tab", { name: "Files" }).focus();
    let reached = false;
    for (let i = 0; i < 30 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await page.evaluate(() => document.activeElement?.closest(".dock-menu") != null && document.activeElement?.getAttribute("aria-label") === "Close Files");
    }
    expect(reached, "Tab never reached the panel's Close").toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator(".fp")).toHaveCount(0);
    // A click closes it too, and out of full screen the ⋮ is back.
    await openFilesPanel(page);
    await expect(close).toBeVisible();
    await close.click();
    await expect(page.locator(".fp")).toHaveCount(0);
    await openFilesPanel(page);
    await expect(dock.locator(".fp")).toBeVisible();
    await page.setViewportSize(DESKTOP);
    await expect(page.locator(".chat-dock.full")).toHaveCount(0);
    await expect(page.locator(".dock-menu").getByRole("button", { name: "Close Files", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Files options" })).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("files panel at desktop width: the ⋮ menu opens fully inside the window", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    await openFilesPanel(page);
    await page.getByRole("button", { name: "Files options" }).click();
    const menu = page.getByRole("menu", { name: "Files options" });
    await expect(menu).toBeVisible();
    const r = await menu.evaluate((el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: innerWidth, h: innerHeight }; });
    expect(r.l, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
    expect(r.t, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
    expect(r.r, JSON.stringify(r)).toBeLessThanOrEqual(r.w);
    expect(r.b, JSON.stringify(r)).toBeLessThanOrEqual(r.h);
    expect(errors).toEqual([]);
    await page.close();
});

test("the full-screen sessions list: opening a gear submenu leaves the page where it was", async () => {
    // A touch screen at a split view's width: the sheet menus are the phone's, so this is the slide-over's test.
    const { page, errors } = await open(SPLIT, "", null, true);
    await page.locator(".chat-list").waitFor();
    // What the page looks like: the list and its head and first row where they are, and nothing in the document scrolled.
    const layout = () => page.evaluate(() => {
        const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height].map(Math.round); };
        const scrolled = [...document.querySelectorAll("*")].filter((e) => e.scrollTop || e.scrollLeft).map((e) => `${e.tagName}.${e.className}`);
        return { list: box(".chat-list"), head: box(".chat-list .head"), row: box(".chat-list .chat-row"), scrolled,
            doc: [document.scrollingElement.scrollTop, document.scrollingElement.scrollLeft, window.scrollX, window.scrollY] };
    });
    // The rows glide in when the list first draws: measure when no animation is left running.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
    const before = await layout();
    expect(before.scrolled).toEqual([]);
    await page.locator(".chat-gear-btn").first().click();
    await expect(page.locator(".chat-gear-menu")).toBeVisible();
    await page.getByRole("menuitem", { name: /^Theme for this page/ }).click();
    const sub = page.getByRole("group", { name: "Theme for this page" });
    await expect(sub).toBeVisible();
    await expect(sub.locator(".chat-menu-sub").first()).toBeFocused();
    const after = await layout();
    expect(after).toEqual(before);
    const r = await sub.evaluate((el) => { const b = el.closest(".chat-menu").getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: innerWidth, h: innerHeight }; });
    expect(r.l).toBeGreaterThanOrEqual(0); expect(r.t).toBeGreaterThanOrEqual(0);
    expect(r.r).toBeLessThanOrEqual(r.w); expect(r.b).toBeLessThanOrEqual(r.h);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the three layouts: a narrow window with a mouse is COMPACT (desktop header, popover menus), with a finger it is the PHONE ---

test("compact (460px, mouse): the header keeps the desktop order and a gear submenu is a popover inside the window", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`);
    await expect(page.locator(".chat")).toHaveClass(/\bcompact\b/);
    await expect(page.locator(".chat")).not.toHaveClass(/\bphone\b/);
    // The header reads title, then the sub-line, then the model at the RIGHT: the model is not the title slot.
    const head = await page.evaluate(() => {
        const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && { l: r.left, r: r.right }; };
        return { title: box(".chat-head-title > b"), model: box(".chat-head-model"), inTitle: !!document.querySelector(".chat-head-title .chat-head-model") };
    });
    expect(head.inTitle).toBe(false);
    expect(head.title, "the title is drawn").toBeTruthy();
    expect(head.model.l, JSON.stringify(head)).toBeGreaterThanOrEqual(head.title.r);
    // A submenu opens BESIDE the gear's sheet as a second menu (role menu), not as a page that replaces it.
    await page.locator(".chat-sheet-back").click();
    await page.locator(".chat-gear-btn").first().click();
    await page.getByRole("menuitem", { name: /^Theme for this page/ }).click();
    const fly = page.getByRole("menu", { name: "Theme for this page" });
    await expect(fly).toBeVisible();
    await expect(page.getByRole("group", { name: "Theme for this page" })).toHaveCount(0);
    const r = await fly.evaluate((el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: innerWidth, h: innerHeight }; });
    expect(r.l, JSON.stringify(r)).toBeGreaterThanOrEqual(0); expect(r.t, JSON.stringify(r)).toBeGreaterThanOrEqual(0);
    expect(r.r, JSON.stringify(r)).toBeLessThanOrEqual(r.w); expect(r.b, JSON.stringify(r)).toBeLessThanOrEqual(r.h);
    expect(errors).toEqual([]);
    await page.close();
});

test("phone (390px, touch): the model leads the header and a gear submenu slides over the sheet, as before @mobile", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, null, true);
    await expect(page.locator(".chat")).toHaveClass(/\bphone\b/);
    await expect(page.locator(".chat")).not.toHaveClass(/\bcompact\b/);
    await expect(page.locator(".chat-head-title .chat-head-model")).toBeVisible();
    await expect(page.locator(".chat-head-title > b")).toHaveCount(0);
    await page.getByRole("button", { name: "Back to sessions" }).click();
    await page.locator(".chat-gear-btn").first().click();
    await page.getByRole("menuitem", { name: /^Theme for this page/ }).click();
    await expect(page.getByRole("group", { name: "Theme for this page" })).toBeVisible();
    await expect(page.getByRole("menu", { name: "Theme for this page" })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the layout follows a live change of the window and of the primary pointer, with no reload", async () => {
    const { page, errors } = await open(DESKTOP, `#/s/${encodeURIComponent(CHAT)}`);
    const cls = () => page.locator(".chat").getAttribute("class");
    await expect(page.locator(".chat")).not.toHaveClass(/\b(narrow|compact|phone)\b/);
    await page.evaluate(() => { window.__same = document.querySelector(".chat"); });
    await page.setViewportSize(SPLIT);
    await expect(page.locator(".chat")).toHaveClass(/\bcompact\b/);
    // The primary input turns to touch (a tablet docked or undocked): the same page becomes the phone's.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await expect(page.locator(".chat")).toHaveClass(/\bphone\b/);
    await expect(page.locator(".chat")).not.toHaveClass(/\bcompact\b/);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.send("Emulation.setEmitTouchEventsForMouse", { enabled: false });
    await expect(page.locator(".chat")).toHaveClass(/\bcompact\b/);
    await page.setViewportSize(DESKTOP);
    await expect.poll(cls).not.toMatch(/\b(narrow|compact|phone)\b/);
    expect(await page.evaluate(() => window.__same === document.querySelector(".chat")), "the page did not reload or remount").toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

// --- compact: the back arrow opens the session list over the chat; it never navigates ---

const drawerOf = (page) => page.getByRole("dialog", { name: "Sessions" });
const arrowOf = (page) => page.locator(".chat-head .chat-sheet-back");

test("compact: a session opened from Settings has an arrow that shows the sessions over it, and never lands on Settings", async () => {
    // THE CAUSE: opening a session from Settings -> Runtimes -> Storage pushes `#/s/<key>` ON TOP of `#/settings/runtimes`, and the
    // arrow called `history.back()` whenever the page itself had pushed that entry, which returns to the page BEFORE the session.
    const { page, errors } = await open(SPLIT, "#/settings/runtimes");
    await page.getByRole("button", { name: /^Open KV cache size at 32k/ }).click();
    await expect(page).toHaveURL(/#\/s\/laptop%3A7b21d4e8$/);
    const entries = await page.evaluate(() => history.length);
    await arrowOf(page).click();
    await expect(drawerOf(page)).toBeVisible();
    await expect(page).toHaveURL(/#\/s\/laptop%3A7b21d4e8$/);
    await expect(page.locator(".chat-sheet-title")).toHaveCount(0);
    expect(await page.evaluate(() => history.length), "the arrow added no history entry").toBe(entries);
    // The scrim closes it, and the session is still the page.
    await page.mouse.click(SPLIT.width - 6, 300);
    await expect(drawerOf(page)).toHaveCount(0);
    await expect(page.locator(".chat-main")).toHaveAttribute("data-session", CHAT);
    expect(await page.evaluate(() => location.hash)).toBe(`#/s/${encodeURIComponent(CHAT)}`);
    expect(errors).toEqual([]);
    await page.close();
});

test("compact: the arrow is 'Show sessions', opens a drawer of min(320px, 85vw) with focus inside, and Escape returns focus to the arrow", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`);
    const arrow = arrowOf(page);
    await expect(arrow).toHaveAccessibleName("Show sessions");
    await expect(arrow).toHaveAttribute("aria-expanded", "false");
    const hash = await page.evaluate(() => location.hash), entries = await page.evaluate(() => history.length);
    await arrow.click();
    const drawer = drawerOf(page);
    await expect(drawer).toBeVisible();
    await expect(arrow).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().width)), "the slide has finished").toBe(320);
    // It slides in from the left over the chat; a scrim covers the rest of the window.
    await expect.poll(() => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().left)), "the slide has finished").toBe(0);
    const geo = await page.evaluate(() => {
        const d = document.querySelector(".chat-drawer").getBoundingClientRect(), sc = document.querySelector(".chat-scrim").getBoundingClientRect();
        return { left: d.left, top: d.top, bottom: d.bottom, h: innerHeight, scrimW: sc.width, scrimH: sc.height, w: innerWidth };
    });
    expect(geo.left).toBe(0); expect(geo.top).toBe(0); expect(geo.bottom).toBe(geo.h);
    expect(geo.scrimW).toBe(geo.w); expect(geo.scrimH).toBe(geo.h);
    expect(await drawer.evaluate((el) => el.contains(document.activeElement)), "focus moved into the list").toBe(true);
    // Tab stays in the list.
    for (let i = 0; i < 40; i++) await page.keyboard.press("Tab");
    expect(await drawer.evaluate((el) => el.contains(document.activeElement)), "Tab cycled inside the drawer").toBe(true);
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(arrow).toBeFocused();
    expect(await page.evaluate(() => location.hash)).toBe(hash);
    expect(await page.evaluate(() => history.length)).toBe(entries);
    // The arrow again closes it: it is covered by the drawer, so the click is dispatched to it directly.
    await arrow.click();
    await expect(drawer).toBeVisible();
    await arrow.dispatchEvent("click");
    await expect(drawer).toHaveCount(0);
    // A narrower window: 85vw wins over 320.
    await page.setViewportSize({ width: 340, height: 700 });
    await arrow.click();
    await expect.poll(() => drawer.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(Math.round(340 * 0.85));
    expect(errors).toEqual([]);
    await page.close();
});

test("compact: picking a session in the drawer opens it and closes the drawer, with no new history of the arrow's own", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`);
    await arrowOf(page).click();
    await expect(drawerOf(page)).toBeVisible();
    await drawerOf(page).locator(`.chat-row[data-session="${WAITING}"]`).last().click();
    await expect(drawerOf(page)).toHaveCount(0);
    await expect(page.locator(".chat-main")).toHaveAttribute("data-session", WAITING);
    await expect(page).toHaveURL(/#\/s\/laptop%3A3f9a0c21$/);
    // The row of the session already open also closes it.
    await arrowOf(page).click();
    await drawerOf(page).locator(`.chat-row[data-session="${WAITING}"]`).last().click();
    await expect(drawerOf(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("compact, UPGRADE: a list the old code saved as hidden stays a closed drawer, opening it writes nothing, and widening shows the saved choice", async () => {
    const { page, errors } = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`, { "view.list": false });
    const saved = () => page.evaluate(() => localStorage.getItem("wml-chat:view.list"));
    expect(await saved()).toBe("false");
    await expect(drawerOf(page)).toHaveCount(0);
    await arrowOf(page).click();
    await expect(drawerOf(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawerOf(page)).toHaveCount(0);
    expect(await saved(), "opening and closing the drawer never writes the list's saved state").toBe("false");
    await page.setViewportSize(DESKTOP);
    await expect(page.locator(".chat")).toHaveClass(/list-hidden/);
    await expect(page.locator(".chat-rail")).toBeVisible();
    // And a list saved as OPEN is a closed drawer too, then the list beside the chat when wide.
    const other = await open(SPLIT, `#/s/${encodeURIComponent(CHAT)}`, { "view.list": true });
    await expect(drawerOf(other.page)).toHaveCount(0);
    await other.page.setViewportSize(DESKTOP);
    await expect(other.page.locator(".chat")).not.toHaveClass(/list-hidden/);
    await expect(other.page.locator(".chat-list")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close(); await other.page.close();
});

test("compact, reduced motion: the drawer is in place at once, and nothing animates", async () => {
    const ctx = await browser.newContext({ viewport: SPLIT, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    await page.goto(server.url + `#/s/${encodeURIComponent(CHAT)}`);
    await page.locator(".chat").waitFor();
    await arrowOf(page).click();
    const drawer = drawerOf(page);
    await expect(drawer).toBeVisible();
    const state = await drawer.evaluate((el) => ({ left: el.getBoundingClientRect().left, running: el.getAnimations({ subtree: false }).length, scrim: document.querySelector(".chat-scrim").getAnimations().length }));
    expect(state).toEqual({ left: 0, running: 0, scrim: 0 });
    await page.keyboard.press("Escape");
    // Unmounted within two animation frames, the layer node and not only the dialog: the CSS already hides a closing
    // layer under reduced motion, so the dialog's role goes at once even when the component keeps the layer mounted for
    // the slide's DRAWER_MS (sessions-drawer.tsx). Counted in frames, not milliseconds, so a slow runner cannot redden it.
    const stillThere = await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(!!document.querySelector(".chat-drawer-layer"))))));
    expect(stillThere).toBe(false);
    await expect(drawer).toHaveCount(0);
    await ctx.close();
});

test("phone (touch): the arrow is still 'Back to sessions' and there is no drawer @mobile", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, null, true);
    await expect(page.getByRole("button", { name: "Back to sessions" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show sessions" })).toHaveCount(0);
    await page.getByRole("button", { name: "Back to sessions" }).click();
    await expect(page.locator(".chat-list")).toBeVisible();
    await expect(drawerOf(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- drafts: what was typed survives the renderer crashing ---

test("what was typed, and a send still unanswered, come back after the tab's renderer crashes", async () => {
    // A reload is the polite version; a renderer crash runs no unload handler and no pending write after it. One
    // context for both pages, so the second sees the first one's storage, as a reopened tab does.
    const ctx = await browser.newContext({ viewport: DESKTOP });
    const at = server.url + `#s=${encodeURIComponent(CHAT)}`;
    const crashed = async (page) => {
        const cdp = await ctx.newCDPSession(page);
        const gone = page.waitForEvent("crash");
        cdp.send("Page.crash").catch(() => { /* the session dies with the renderer */ });
        await gone;
    };
    const reopen = async () => {
        const page = await ctx.newPage();
        await page.goto(at);
        await page.locator(".chat").waitFor();
        return page;
    };

    // Typed, never sent.
    const first = await reopen();
    await first.locator(".composer .cinput").fill("half a thought before the crash");
    await crashed(first);
    const second = await reopen();
    await expect(second.locator(".composer .cinput")).toHaveValue("half a thought before the crash");

    // Sent, with the runtime never answering: the box empties at once, and the held text is what comes back.
    await second.evaluate(() => { globalThis.__chatFake.handlers["session.send"] = () => new Promise(() => {}); });
    await second.locator(".composer .cinput").fill("a message whose send never got an answer");
    await second.locator(".composer .cinput").press("Enter");
    await expect(second.locator(".composer .cinput")).toHaveValue("");
    await crashed(second);
    const third = await reopen();
    await expect(third.locator(".composer .cinput")).toHaveValue("a message whose send never got an answer");
    await ctx.close();
});

// --- session groups: made from a row's menu, filled and ordered by dragging, folded, left by dragging out ---

/** Groups seeded into this device's stored view state (`view.sessionGroups`), as `groupsToStore` writes them. */
const seeded = (...groups) => ({ "view.sessionGroups": { v: 1, groups: groups.map((g) => ({ name: "", color: "blue", folded: false, ...g })) } });
const groupKeys = (page, id) => page.locator(`.tp-grp[data-group="${id}"] .chat-row`).evaluateAll((els) => els.map((e) => e.dataset.session));
const storedGroups = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("wml-chat:view.sessionGroups") ?? "null")?.groups ?? []);
/** A mouse drag of one element's middle to a point, in steps, released there. */
async function dragTo(page, from, x, y) {
    const b = await from.boundingBox();
    await page.mouse.move(b.x + 40, b.y + b.height / 2);
    await page.mouse.down();
    const x0 = b.x + 40, y0 = b.y + b.height / 2;
    for (let i = 1; i <= 10; i++) await page.mouse.move(x0 + (x - x0) * i / 10, y0 + (y - y0) * i / 10);
}

test("desktop: a group is made from a row's menu, joined and left by dragging, reordered inside, folded, and kept across a reload", async () => {
    const { page, errors } = await open(DESKTOP);
    const rowOf = (key) => page.locator(`.chat-row[data-session="${key}"]`).last();
    const menuOf = (key) => page.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`).last();

    // NEW GROUP from the menu: the session leaves its runtime's section and a header carrying the name appears.
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Add to group…" }).click();
    await page.getByRole("menuitem", { name: "New group…" }).click();
    await page.getByLabel("Group name").fill("Reading");
    await page.getByRole("radio", { name: "green" }).click();
    await page.getByRole("button", { name: "Create" }).click();
    const head = page.locator(".tp-group", { hasText: "Reading" });
    await expect(head).toBeVisible();
    await expect(head).toHaveAttribute("aria-expanded", "true");
    const id = await page.locator(".tp-grp[data-group]").first().getAttribute("data-group");
    await expect.poll(() => groupKeys(page, id)).toEqual([CHAT]);
    await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${CHAT}"]`)).toHaveCount(0);

    // DRAG A ROW ONTO THE GROUP, above its first row: it joins there, and leaves its runtime's section.
    await page.waitForTimeout(300);   // the rows are still gliding into the new group
    const target = await rowOf(CHAT).boundingBox();
    await dragTo(page, rowOf(POINTERS), target.x + 60, target.y + 4);
    await expect(page.locator(`.tp-grp[data-group="${id}"]`)).toHaveClass(/drop-over/);
    await page.mouse.up();
    await expect.poll(() => groupKeys(page, id)).toEqual([POINTERS, CHAT]);
    await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${POINTERS}"]`)).toHaveCount(0);
    expect((await storedGroups(page))[0].keys).toEqual([POINTERS, CHAT]);

    // DRAG WITHIN THE GROUP reorders it, as in Pinned.
    await page.waitForTimeout(250);
    const low = await rowOf(CHAT).boundingBox();
    await dragTo(page, rowOf(POINTERS), low.x + 60, low.y + low.height - 2);
    await page.mouse.up();
    await expect.poll(() => groupKeys(page, id)).toEqual([CHAT, POINTERS]);

    // COLLAPSE and expand: the rows are shut away (inert) and the stored state follows.
    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`.tp-grp[data-group="${id}"] .tp-grp-body`)).toHaveAttribute("inert", "");
    expect((await storedGroups(page))[0].folded).toBe(true);
    await head.click();
    await expect(head).toHaveAttribute("aria-expanded", "true");

    // A reload keeps the group, its order and its colour.
    await page.reload();
    await expect.poll(() => groupKeys(page, id)).toEqual([CHAT, POINTERS]);
    await expect(page.locator(`.tp-grp[data-group="${id}"]`)).toHaveCSS("--gc", "#81c995");

    // DRAG OUT: onto the runtime's section, the session leaves the group and goes back to it.
    await page.waitForTimeout(250);
    const home = await page.locator(`.chat-group[data-rt="laptop"] .chat-row`).first().boundingBox();
    await dragTo(page, rowOf(POINTERS), home.x + 60, home.y + home.height / 2);
    await page.mouse.up();
    await expect.poll(() => groupKeys(page, id)).toEqual([CHAT]);
    await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${POINTERS}"]`)).toHaveCount(1);

    // The last member leaving removes the group (Alt+ArrowDown on the last row of a group: out).
    await rowOf(CHAT).focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(page.locator(".tp-grp[data-group]")).toHaveCount(0);
    await expect.poll(() => storedGroups(page)).toEqual([]);
    await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a group's menu renames, recolours and ungroups it, and ungrouping keeps its sessions", async () => {
    const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", color: "blue", keys: [CHAT, POINTERS] }));
    const grp = page.locator('.tp-grp[data-group="gA"]');
    await expect(grp.locator(".tp-group-title")).toHaveText("Fares");
    // The colour marker is a rounded SQUARE, not a circle: a circle reads as a row's status dot.
    const radius = (loc) => loc.evaluate((e) => { const c = getComputedStyle(e), w = parseFloat(c.width); return { r: parseFloat(c.borderTopLeftRadius), w, raw: c.borderTopLeftRadius }; });
    const marker = await radius(grp.locator(".tp-group-dot")), status = await radius(page.locator(".chat-row .dot").first());
    expect(marker.r).toBeGreaterThan(0);
    expect(marker.r).toBeLessThan(marker.w / 2);
    expect(status.r).toBeGreaterThanOrEqual(status.w / 2);
    expect(marker.raw).not.toBe(status.raw);
    await grp.getByRole("button", { name: /Options for group/ }).click();
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByLabel("Group name").fill("Prices");
    await page.getByRole("button", { name: "Rename" }).click();
    await expect(grp.locator(".tp-group-title")).toHaveText("Prices");
    await grp.getByRole("button", { name: /Options for group/ }).click();
    await page.getByRole("menuitem", { name: "Colour…" }).click();
    await page.getByRole("menuitemradio", { name: "Red" }).click();
    expect((await storedGroups(page))[0]).toMatchObject({ name: "Prices", color: "red" });
    await grp.getByRole("button", { name: /Options for group/ }).click();
    await page.getByRole("menuitem", { name: "Ungroup" }).click();
    await expect(page.locator(".tp-grp[data-group]")).toHaveCount(0);
    for (const k of [CHAT, POINTERS]) await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${k}"]`)).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: the row menu joins and leaves a group with no drag, and a pinned member shows once, in Pinned", async () => {
    const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", keys: [CHAT] }));
    const menuOf = (key) => page.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`).last();
    await menuOf(POINTERS).click();
    await page.getByRole("menuitem", { name: "Add to group…" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Fares" }).click();
    await expect.poll(() => groupKeys(page, "gA")).toEqual([CHAT, POINTERS]);
    // Pinned wins: pinning a member moves its row to Pinned and out of the group's drawing, and the group still holds it.
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Pin to the top" }).click();
    await expect(page.locator(`.chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
    await expect(page.locator(`.chat-pinned .chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
    await expect.poll(() => groupKeys(page, "gA")).toEqual([POINTERS]);
    expect((await storedGroups(page))[0].keys).toEqual([CHAT, POINTERS]);
    await menuOf(POINTERS).click();
    await page.getByRole("menuitem", { name: "Remove from group" }).click();
    await expect(page.locator(".tp-grp[data-group]")).toHaveCount(0);   // CHAT is pinned: nothing is left to draw
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: a FOLDED group says on its header that something inside is running", async () => {
    const { page, errors } = await open(DESKTOP, "", seeded({ id: "gB", name: "Boxes", folded: true, keys: [WATCHED, CHAT] }));
    const head = page.locator('.tp-grp[data-group="gB"] .tp-group');
    await expect(head).toHaveAttribute("aria-expanded", "false");
    await expect(head.locator(".sg-attn")).toHaveCount(1);
    await expect(head).toHaveAttribute("aria-label", /1 running/);
    await head.click();
    await expect(head.locator(".sg-attn")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- session groups: bounds, ghosts, search, and the keys at the refused edges ---

test("desktop: a grouped session found by search is drawn ungrouped, once, and opens; the list still shows it in its group", async () => {
    const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", keys: [CHAT] }));
    await page.locator(".chat-list").getByRole("button", { name: "Search sessions" }).click();
    const search = page.locator(".chat-search");
    await search.locator("input").fill("KV cache");
    const hit = search.locator(`.chat-search-row[data-session="${CHAT}"]`);
    await expect(hit).toHaveCount(1);
    await expect(search.locator(".tp-grp, .tp-group")).toHaveCount(0);
    await hit.click();
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(CHAT)));
    await expect(page.locator(`.tp-grp[data-group="gA"] .chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: 30 groups that draw nothing fill the bound; New group says so, and Manage groups removes a ghost", async () => {
    const ghosts = Array.from({ length: 30 }, (_, i) => ({ id: `ghost${i}`, name: `Ghost ${i}`, keys: [`gone:${i}`] }));
    const { page, errors } = await open(DESKTOP, "", seeded(...ghosts));
    await expect(page.locator(".tp-grp[data-group]")).toHaveCount(0);   // nothing to see on the list
    const menuOf = (key) => page.locator(`.chat-row-wrap:has(.chat-row[data-session="${key}"]) .chat-row-more`).last();
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Add to group…" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: /Ghost 0/ })).toContainText("not in the list");
    await page.getByRole("menuitem", { name: "New group…" }).click();
    await expect(page.locator(".chat-notice.error")).toContainText("at most 30 groups");
    await expect(page.getByLabel("Group name")).toHaveCount(0);
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Add to group…" }).click();
    await page.getByRole("menuitem", { name: "Manage groups…" }).click();
    await page.getByRole("menuitem", { name: /Remove Ghost 7/ }).click();
    expect((await storedGroups(page)).length).toBe(29);
    await page.keyboard.press("Escape");
    await menuOf(CHAT).click();
    await page.getByRole("menuitem", { name: "Add to group…" }).click();
    await page.getByRole("menuitem", { name: "New group…" }).click();
    await expect(page.getByLabel("Group name")).toBeVisible();
    expect(errors).toEqual([]);
    await page.close();
});

test("desktop: Alt+ArrowUp from the first group row, with Pinned above, leaves the group and never pins; other refused edges do nothing", async () => {
    const { page, errors } = await open(DESKTOP, "", { ...seeded({ id: "gA", name: "Fares", keys: [CHAT, POINTERS] }), "view.pinned": [CAPPED] });
    const rowOf = (key) => page.locator(`.chat-row[data-session="${key}"]`).last();
    const pinnedKeys = () => page.locator(".chat-pinned .chat-row").evaluateAll((els) => els.map((e) => e.dataset.session));
    await expect.poll(pinnedKeys).toEqual([CAPPED]);
    await rowOf(CHAT).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(() => groupKeys(page, "gA")).toEqual([POINTERS]);
    expect(await pinnedKeys()).toEqual([CAPPED]);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("wml-chat:view.pinned") ?? "[]"))).toEqual([CAPPED]);
    await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
    // A runtime's first row with Pinned above it and no group: nothing moves, nothing is pinned.
    await page.close();
    const two = await open(DESKTOP, "", { "view.pinned": [CAPPED] });
    const first = two.page.locator(`.chat-group[data-rt="laptop"] .chat-row`).first();
    const key = await first.getAttribute("data-session");
    await first.focus();
    await two.page.keyboard.press("Alt+ArrowUp");
    expect(await two.page.locator(`.chat-group[data-rt="laptop"] .chat-row`).first().getAttribute("data-session")).toBe(key);
    expect(await two.page.evaluate(() => JSON.parse(localStorage.getItem("wml-chat:view.pinned") ?? "[]"))).toEqual([CAPPED]);
    expect(two.errors).toEqual([]);
    await two.page.close();
    expect(errors).toEqual([]);
});

// --- session groups: a gap opens under a carried row, rows glide when a section changes, the header's context menu ---

/** A row wrapper's vertical offset from its place, as the page draws it now (a transform in flight counts). */
const offsetOf = (page, key) => page.locator(`.chat-row[data-session="${key}"]`).last().evaluate((e) => new DOMMatrix(getComputedStyle(e.closest(".chat-row-wrap")).transform).m42);
const settled = (page) => page.locator(".chat-list-scroll [style*=transform]").count();

for (const reduced of [false, true]) {
    test(`desktop: a row carried over another group opens a gap there${reduced ? " at once (reduced motion)" : ""}, and leaves no transform after the drop`, async () => {
        const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", keys: [CHAT, CAPPED, CAPPED_HERE] }));
        if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
        const rowOf = (key) => page.locator(`.chat-row[data-session="${key}"]`).last();
        const h = await page.locator(`.chat-row-wrap:has(.chat-row[data-session="${POINTERS}"])`).last().evaluate((e) => e.offsetHeight);
        const mid = await rowOf(CAPPED).boundingBox();
        // Over the top half of the second row: the gap opens between the first and the second.
        await dragTo(page, rowOf(POINTERS), mid.x + 60, mid.y + 4);
        await expect(page.locator('.tp-grp[data-group="gA"]')).toHaveClass(/drop-over/);
        await expect.poll(() => offsetOf(page, CAPPED)).toBeGreaterThan(h - 4);
        expect(Math.abs(await offsetOf(page, CAPPED) - h)).toBeLessThan(4);
        expect(Math.abs(await offsetOf(page, CAPPED_HERE) - h)).toBeLessThan(4);
        expect(await offsetOf(page, CHAT)).toBe(0);
        if (reduced) {
            // No sliding: nothing in the list is animating or transitioning.
            expect(await page.evaluate(() => document.querySelector(".chat-list-scroll").getAnimations({ subtree: true }).filter((a) => a.transitionProperty === "transform" || (!("animationName" in a) && !("transitionProperty" in a))).length)).toBe(0);
            expect(await page.locator(".chat-list-scroll [style*=transform]").first().evaluate((e) => getComputedStyle(e).transitionDuration)).toMatch(/^0s/);
        }
        await page.mouse.up();
        await expect.poll(() => groupKeys(page, "gA")).toEqual([CHAT, POINTERS, CAPPED, CAPPED_HERE]);
        await expect.poll(() => settled(page)).toBe(0);
        // Over Pinned: nothing moves at all.
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("desktop: a row carried over Pinned moves nothing and the drop is refused", async () => {
    const { page, errors } = await open(DESKTOP, "", { ...seeded({ id: "gA", name: "Fares", keys: [CHAT, POINTERS] }), "view.pinned": [CAPPED] });
    const pin = await page.locator(`.chat-pinned .chat-row[data-session="${CAPPED}"]`).boundingBox();
    const row = page.locator(`.chat-row[data-session="${CHAT}"]`).last();
    await dragTo(page, row, pin.x + 60, pin.y + pin.height / 2);
    await expect.poll(() => offsetOf(page, POINTERS)).toBe(0);
    await page.mouse.up();
    await expect.poll(() => groupKeys(page, "gA")).toEqual([CHAT, POINTERS]);
    await expect.poll(() => settled(page)).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
});

for (const reduced of [false, true]) {
    test(`desktop: ungrouping glides the former members to their runtime${reduced ? "; with reduced motion nothing animates" : ""}`, async () => {
        const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", keys: [CHAT, POINTERS] }));
        if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
        await page.evaluate((key) => {
            window.__saw = { row: false, ghost: false };
            const t0 = performance.now();
            const tick = () => {
                const el = document.querySelector(`.chat-group[data-rt="laptop"] .chat-row[data-session="${key}"]`)?.closest(".chat-row-wrap");
                if (el && el.getAnimations().length) window.__saw.row = true;
                if (document.querySelector(".chat-list-scroll > .tp-group-wrap[aria-hidden]")) window.__saw.ghost = true;
                if (performance.now() - t0 < 900) requestAnimationFrame(tick);
            };
            tick();
        }, CHAT);
        const grp = page.locator('.tp-grp[data-group="gA"]');
        await grp.getByRole("button", { name: /Options for group/ }).click();
        await page.getByRole("menuitem", { name: "Ungroup" }).click();
        await expect(page.locator(`.chat-group[data-rt="laptop"] .chat-row[data-session="${CHAT}"]`)).toHaveCount(1);
        await page.waitForTimeout(900);
        const saw = await page.evaluate(() => window.__saw);
        expect(saw).toEqual({ row: !reduced, ghost: !reduced });
        await expect.poll(() => page.evaluate(() => document.querySelector(".chat-list-scroll").getAnimations({ subtree: true }).filter((a) => a.transitionProperty === "transform" || (!("animationName" in a) && !("transitionProperty" in a))).length)).toBe(0);
        await expect(page.locator(".chat-list-scroll > .tp-group-wrap")).toHaveCount(0);
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("desktop: right-clicking a group's header opens its menu at the pointer, and so does Shift+F10; picking a colour changes it", async () => {
    const { page, errors } = await open(DESKTOP, "", seeded({ id: "gA", name: "Fares", color: "blue", keys: [CHAT, POINTERS] }));
    const head = page.locator('.tp-grp[data-group="gA"] .tp-group');
    await head.click({ button: "right", position: { x: 60, y: 10 } });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Ungroup" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Colour…" }).click();
    await page.getByRole("menuitemradio", { name: "Pink" }).click();
    expect((await storedGroups(page))[0].color).toBe("pink");
    await expect(head).toHaveAttribute("aria-expanded", "true");   // a right-click does not fold it
    await head.focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
    await page.close();
});

// --- WHERE A python_exec CELL PAUSED (AskSite): marks only while the ask really waits ---
// The arrow, the tinted row and the box are for an ask the runtime still holds. The card beside the code says "This run ended
// before anyone answered" when it does not, and the code must not claim the opposite.
const PAUSE_CODE = "import asyncio\nfor i in range(3):\n    r = await ml.sh.run([\"ls\", \"-la\"])\n    print(r)";
async function pausedCell(page, key, source = PAUSE_CODE) {
    await page.evaluate(([k, code]) => {
        const hash = k.split(":")[1], now = Date.now();
        globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-pause`, ts: now, save: true, session: { hash, turn: 0 }, step: 90, seq: 900, tool: "python_exec", arguments: { code }, pending: true, awaitingApproval: false, approval: "user",
            renderIn: { type: "python-in", mode: "script", code },
            asks: [{ id: "a0123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: now, site: { line: 3, col: 14, endLine: 3, endCol: 38 },
                facts: { argv: ["ls", "-la"], program: { path: "/bin/ls", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" } }] });
    }, [key, source]);
}
test("pause marks: drawn while the run is live and the ask waits", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await pausedCell(page, WAITING);
    await expect(page.locator(".cline-paused")).toHaveCount(1);
    await expect(page.locator(".cline-pause-arrow")).toHaveCount(1);
    await expect(page.locator(".site-box").first()).toBeVisible();
    await expect(page.locator(".appr-dead")).toHaveCount(0);
    await page.close();
    expect(errors).toEqual([]);
});
/** A second ask of the same cell, waiting beside the first (`asyncio.gather` of two calls), on the chat page. */
const TWO_CODE = "import asyncio\na = ml.sh.run(['one'])\nb = ml.sh.run(['two'])\nawait asyncio.gather(a, b)";
async function pausedTwo(page, key) {
    await page.evaluate(([k, code]) => {
        const hash = k.split(":")[1], now = Date.now();
        const facts = (argv) => ({ argv, program: { path: "/bin/" + argv[0], inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" });
        globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-pause2`, ts: now, save: true, session: { hash, turn: 0 }, step: 92, seq: 902, tool: "python_exec", arguments: { code }, pending: true, awaitingApproval: false, approval: "user",
            renderIn: { type: "python-in", mode: "script", code },
            asks: [{ id: "a0123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: now, site: { line: 2, col: 4, endLine: 2, endCol: 22 }, facts: facts(["one"]) },
                { id: "a1123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: now + 1, site: { line: 3, col: 4, endLine: 3, endCol: 22 }, facts: facts(["two"]) }] });
    }, [key, TWO_CODE]);
}
test("pause marks: two waiting asks of one cell are both boxed, numbered like their cards, and a card's hover marks its own box", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await pausedTwo(page, WAITING);
    await expect(page.locator(".cline-paused")).toHaveCount(2);
    await expect(page.locator(".cline-pause-arrow")).toHaveCount(2);
    await expect(page.locator(".r-py-in .site-box-first")).toHaveCount(2);   // a box is several adjacent pieces; one of them starts it
    await expect(page.locator(".r-py-in .pause-badge")).toHaveText(["1", "2"]);
    await expect(page.locator(".astep-approve.ask .pause-badge")).toHaveText(["1", "2"]);
    await page.locator(".astep-approve.ask").nth(1).hover();
    const second = `[data-ask$=":a1123456789abcdef01234567"]`;
    await expect(page.locator(`.site-box.is-hot${second}`)).toHaveCount(await page.locator(`.site-box${second}`).count());
    await expect(page.locator(`.site-box.is-hot${second}`).first()).toBeVisible();
    await expect(page.locator(".site-box.is-hot:not(" + second + ")")).toHaveCount(0);
    await page.close();
    expect(errors).toEqual([]);
});
// --- two steps waiting at once (concurrent rounds), on the chat page ---
test("pause marks: two steps of a run waiting at once each draw their own marks, numbered per step, and a card lights only its own step's box", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await pausedTwo(page, WAITING);
    await page.evaluate(([k]) => {
        const hash = k.split(":")[1], now = Date.now(), code = "x = 0\ny = 0\nr = await ml.sh.run(['three'])";
        const facts = { argv: ["three"], program: { path: "/bin/three", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" };
        // the SAME ask id as the first step's first ask: the wire counter restarts per cell, so equal ids are expected
        globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-pause3`, ts: now, save: true, session: { hash, turn: 0 }, step: 93, seq: 903, tool: "python_exec", arguments: { code }, pending: true, awaitingApproval: false, approval: "user",
            renderIn: { type: "python-in", mode: "script", code },
            asks: [{ id: "a0123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: now + 2, site: { line: 3, col: 14, endLine: 3, endCol: 38 }, facts }] });
    }, [WAITING]);
    await expect(page.locator(".r-py-in")).toHaveCount(2);
    const blocks = page.locator(".r-py-in");
    await expect(blocks.nth(0).locator(".pause-badge")).toHaveText(["1", "2"]);
    await expect(blocks.nth(1).locator(".pause-badge")).toHaveCount(0);
    await expect(blocks.nth(1).locator(".site-box-first")).toHaveCount(1);
    await expect(page.locator(".astep-approve.ask .pause-badge")).toHaveText(["1", "2"]);
    await page.locator(".astep-approve.ask").nth(2).hover();
    await expect(blocks.nth(1).locator(".site-box.is-hot").first()).toBeVisible();
    await expect(blocks.nth(0).locator(".site-box.is-hot")).toHaveCount(0);
    await page.close();
    expect(errors).toEqual([]);
});
test("pause marks: a run that ended with two asks pending draws no box, arrow or badge for either", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    await pausedTwo(page, WAITING);
    await expect(page.locator(".site-box-first")).toHaveCount(2);
    await page.evaluate(([k]) => globalThis.__chatFake.updateSummary(k, { status: "interrupted", pendingApprovals: 0 }), [WAITING]);
    await expect(page.locator(".appr-dead").last()).toHaveText(/nothing left to approve/);
    for (const sel of [".cline-paused", ".cline-pause-arrow", ".site-box", ".pause-badge"]) await expect(page.locator(sel)).toHaveCount(0);
    await page.close();
    expect(errors).toEqual([]);
});
for (const [why, status] of [["ended", "interrupted"], ["stopped", "cancelled"]]) {
    test(`pause marks: an ask left pending on a run that ${why} draws nothing, as the card says nothing is left to approve`, async () => {
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
        await pausedCell(page, WAITING);
        await expect(page.locator(".cline-paused")).toHaveCount(1);
        await page.evaluate(([k, st]) => globalThis.__chatFake.updateSummary(k, { status: st, pendingApprovals: 0 }), [WAITING, status]);
        await expect(page.locator(".appr-dead").last()).toHaveText(/nothing left to approve/);
        await expect(page.locator(".cline-paused")).toHaveCount(0);
        await expect(page.locator(".cline-pause-arrow")).toHaveCount(0);
        await expect(page.locator(".site-box")).toHaveCount(0);
        await page.close();
        expect(errors).toEqual([]);
    });
}

test("pause marks, upgrade: an ask stored with no site, or with a field this build does not know, shows its card and draws no marks on the chat page", async () => {
    for (const extra of [{}, { futureField: { nested: [1] } }, { site: "not a site" }]) {
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
        await page.evaluate(([k, code, extra]) => {
            const hash = k.split(":")[1], now = Date.now();
            globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-old`, ts: now, save: true, session: { hash, turn: 0 }, step: 91, seq: 901, tool: "python_exec", arguments: { code }, pending: true, awaitingApproval: false, approval: "user",
                renderIn: { type: "python-in", mode: "script", code },
                asks: [{ id: "b0123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: now, ...extra,
                    facts: { argv: ["ls"], program: { path: "/bin/ls", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" } }] });
        }, [WAITING, PAUSE_CODE, extra]);
        await expect(page.locator(".astep-approve.ask")).toContainText("ls");
        await expect(page.locator(".cline-paused")).toHaveCount(0);
        await expect(page.locator(".site-box")).toHaveCount(0);
        await page.close();
        expect(errors).toEqual([]);
    }
});

// --- the draft mark: a session holding unsent text says so on its list row (docs/spec/DRAFTS.md, G1) ---

test("phone: a session holding unsent text is marked on its list row, and the mark goes when the box is cleared @mobile", async () => {
    const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(CHAT)}`, null, true);
    const box = page.locator(".composer .cinput");
    const mark = row(page, CHAT).getByRole("img", { name: "Unsent draft" });
    await box.fill("not sent yet");
    await page.locator(".chat-sheet-back").click();
    await expect(mark).toBeVisible();
    // Only that row: no other session holds a draft.
    await expect(page.locator(".chat-row-draft")).toHaveCount(1);
    await page.reload();
    await expect(mark).toBeVisible();
    await row(page, CHAT).click();
    await box.fill("");
    await page.locator(".chat-sheet-back").click();
    await expect(page.locator(".chat-row-draft")).toHaveCount(0);
    // The start page's box is the New button's draft.
    const start = page.getByRole("button", { name: /^New session/ });
    await expect(start).toHaveAccessibleName("New session");
    await page.evaluate(() => localStorage.setItem("wml-draft:start", JSON.stringify("a task for later")));
    await page.reload();
    await expect(start).toHaveAccessibleName("New session, unsent draft");
    expect(errors).toEqual([]);
    await page.close();
});

test("UPGRADE: a draft and a held send a delete left behind before this change mark nothing: no row, no group count, no New dot @mobile", async () => {
    // As the old code left it: the session was deleted, its `wml-draft:` key stayed, and a folded group still lists it.
    const page = await browser.newPage({ viewport: PHONE });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((chat) => {
        localStorage.setItem("wml-draft:laptop:00000000", JSON.stringify("typed into a session deleted before the marker existed"));
        localStorage.setItem("wml-sending:laptop:00000000", JSON.stringify([{ id: "deadpage:1", text: "a send whose page died, in a session deleted since" }]));
        localStorage.setItem("wml-chat:view.sessionGroups", JSON.stringify({ v: 1, groups: [{ id: "g1", name: "Fares", color: "green", folded: true, keys: [chat, "laptop:00000000"] }] }));
    }, CHAT);
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await expect(page.locator("[aria-label^='Fares']").first()).toHaveAttribute("aria-label", "Fares, 1 session");
    await expect(page.locator(".chat-row-draft")).toHaveCount(0);
    await expect(page.locator(".sg-attn")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^New session/ })).toHaveAccessibleName("New session");
    // Left in storage, not swept: the list cannot tell a deleted session from one on a runtime not listed yet.
    expect(await page.evaluate(() => [localStorage.getItem("wml-draft:laptop:00000000"), localStorage.getItem("wml-sending:laptop:00000000")].every((v) => v != null))).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

test("a folded group holding a session with a draft says so in its name and draws no mark on its header", async () => {
    // Shane, 2026-12-19: the header's own badge row is busy enough; the count lives in the name a screen reader reads.
    const page = await browser.newPage({ viewport: DESKTOP });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
        localStorage.setItem("wml-draft:laptop:beef1234", JSON.stringify("also check the return leg"));
        localStorage.setItem("wml-chat:view.sessionGroups", JSON.stringify({ v: 1, groups: [{ id: "g1", name: "Fares", color: "green", folded: true, keys: ["laptop:beef1234"] }] }));
    });
    await page.goto(server.url);
    await page.locator(".chat").waitFor();
    await expect(page.locator("[aria-label^='Fares']").first()).toHaveAttribute("aria-label", /, 1 draft$/);
    await expect(page.locator(".sg-attn")).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the row menu's placement: it opens on the side it fits, and inside the window when it fits on neither ---

test("desktop: a row's menu opens down with room below, up near the window's foot, and on the roomier side, inside the window, where it fits on neither", async () => {
    const { page, errors } = await open(DESKTOP);
    const wraps = page.locator(".chat-row-wrap:has(.chat-row-more)");
    const menu = page.locator(".chat-row-menu");
    /** Open `wrap`'s menu, measure it at rest against its button, close it. */
    const place = async (wrap) => {
        const more = wrap.locator(".chat-row-more");
        await wrap.hover();
        await more.click();
        await expect(menu).toBeVisible();
        const cut = await popupCutoffs(page);   // also waits for the pop animation to land
        const m = await menu.boundingBox(), b = await more.boundingBox();
        const up = await menu.evaluate((e) => e.classList.contains("up"));
        await page.keyboard.press("Escape");
        await expect(menu).toBeHidden();
        return { up, m, b, cut };
    };
    /** The visible row whose ⋮ is nearest `y`, with its button's box. */
    const nearest = async (y, pred = () => true) => {
        let best = null;
        for (let i = 0; i < await wraps.count(); i++) {
            const b = await wraps.nth(i).locator(".chat-row-more").boundingBox();
            if (!b || b.y < 0 || b.y + b.height > page.viewportSize().height || !pred(b)) continue;
            const d = Math.abs(b.y + b.height / 2 - y);
            if (!best || d < best.d) best = { wrap: wraps.nth(i), b, d };
        }
        return best;
    };

    // Room below: the first row's menu drops from its button.
    const first = await place(wraps.first());
    expect(first.up, "the first row opens down").toBe(false);
    expect(first.m.y).toBeGreaterThanOrEqual(first.b.y + first.b.height - 1);
    expect(first.cut).toEqual([]);
    const h = first.m.height;

    // Near the window's foot: the measured menu does not fit below but fits above, so it opens up (`.chat-row-menu.up`).
    const low = await nearest(Infinity, (b) => b.y > h + 24);
    expect(low, `a row with ${Math.round(h)}px of room above it`).not.toBeNull();
    await page.setViewportSize({ width: DESKTOP.width, height: Math.round(low.b.y + low.b.height + h / 2) });
    const near = await place(low.wrap);
    expect(near.b.y + near.b.height + 8 + h, "the case is driven: no room below").toBeGreaterThan(page.viewportSize().height);
    expect(near.up, "near the foot it opens up").toBe(true);
    expect(near.m.y + near.m.height).toBeLessThanOrEqual(near.b.y + 1);
    expect(near.cut).toEqual([]);

    // A window too short for it on either side: it opens on the side with more room, and stays inside the window.
    await page.setViewportSize({ width: DESKTOP.width, height: 300 });
    const mid = await nearest(150);
    expect(mid, "a row in the middle of a 300px window").not.toBeNull();
    const above = mid.b.y - 8, below = 300 - (mid.b.y + mid.b.height) - 8;
    const tall = Math.min(h, 0.7 * 300);
    expect(tall > above && tall > below, `the case is driven: ${Math.round(tall)}px fits neither ${Math.round(above)}px above nor ${Math.round(below)}px below`).toBe(true);
    const tight = await place(mid.wrap);
    expect(tight.up, "the side with more room").toBe(above > below);
    expect(tight.cut, "inside the window").toEqual([]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a device that may only watch a runtime draws no answers (the demo world's grants, changed under the page) ---

test("a view-only device draws no answers on a waiting gate, and draws them again when approve is granted", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    const gate = page.locator(".astep-approve");
    await expect(gate.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    const grant = (...scopes) => page.evaluate((s) => globalThis.__chatFake.setRuntime("laptop", { grants: s.map((scope) => ({ scope })) }), scopes);

    await grant("view", "drive");
    await expect(gate.locator(".appr-dead")).toHaveText(/^This device may watch sessions on .+, not answer their calls\.$/);
    await expect(gate.locator(".appr-btn")).toHaveCount(0);
    // the line starts where the sentence above it starts
    const textLeft = (sel) => gate.locator(sel).evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getClientRects()[0].left); });
    expect(await textLeft(".appr-dead")).toBe(await textLeft(".action-sentence"));

    await grant("view", "approve");
    await expect(gate.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await expect(gate.locator(".appr-dead")).toHaveCount(0);
    expect((await commands(page)).filter((c) => c.type === "approval.answer")).toEqual([]);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// --- a detached task's ask on the chat page: Approve and Deny, no "Deny the rest" ---

// The deck draws "Deny the rest" only where the host carries `rest` to the worker (`services().answersRest`). The chat page's
// host does not (`approval.answer` has no `rest` field yet), so a rest button there would send a plain deny under that label.
test("a detached task's ask on the chat page draws Approve and Deny and no Deny-the-rest, and Deny sends no rest", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await page.evaluate((k) => {
        const hash = k.split(":").pop();
        const base = (n, extra) => ({ id: `${hash}-d${n}`, ts: Date.now() + n, save: true, session: { hash, turn: 1 }, ...extra });
        const now = Date.now();
        globalThis.__chatFake.emit(k, base(1, { kind: "agent-step", step: 3, seq: 7, localStep: 2, tool: "python_exec", arguments: { code: "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
        globalThis.__chatFake.emit(k, base(2, { kind: "agent-result", summary: "started it", steps: 3, hitCap: false }));
        globalThis.__chatFake.emit(k, base(3, { kind: "agent-task-ask", ask: {
            id: "a000000000000000000000001", kind: "sh", facts: {
                argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
                env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
                effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
            }, state: "pending", raisedAt: now,
            task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: now - 60_000 }, expiresAt: now + 300_000,
        } }));
    }, WAITING);
    const card = page.locator(".task-ask-deck .task-ask-card");
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Deny", exact: true })).toBeVisible();
    await expect(page.locator(".task-ask-rest"), "the chat page's host does not carry rest").toHaveCount(0);

    // The deck holds its answers briefly after a card arrives, against a thumb already on the way.
    await expect(card.getByRole("button", { name: "Deny", exact: true })).not.toHaveAttribute("aria-disabled", "true");
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await expect.poll(async () => (await commands(page)).filter((c) => c.type === "approval.answer").length).toBe(1);
    const sent = (await commands(page)).find((c) => c.type === "approval.answer");
    expect(sent.decision).toBe("deny");
    expect(sent.seq).toBe(7);
    expect("rest" in sent, "no rest key on the wire").toBe(false);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// The arrow is on the line the cell is STOPPED on (`ask.at`), the box on the call. In a long cell the two are far apart, and the
// card's own code box, not the transcript, brings the arrow into view.
test("a long detached cell: the whole code opens at the line it is stopped on, follows it, and the transcript does not move", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    const lines = ["import asyncio", "job = ml.sh.run(['make', 'report'])", ...Array.from({ length: 50 }, (_, i) => `rows_${i} = [${i}, ${i + 1}]`), "await asyncio.sleep(5)", "print('still working')", "report = await job"];
    const at = (line, text) => ({ line, col: lines[line - 1].indexOf(text), endLine: line, endCol: lines[line - 1].indexOf(text) + text.length });
    const say = (stop) => page.evaluate(([k, code, site, stop]) => {
        const hash = k.split(":").pop(), now = Date.now();
        globalThis.__first ??= now;
        const base = (n, extra) => ({ id: `${hash}-long${n}`, ts: globalThis.__first + n, save: true, session: { hash, turn: 1 }, ...extra });
        if (globalThis.__first === now) {
            globalThis.__chatFake.emit(k, base(1, { kind: "agent-step", step: 3, seq: 7, localStep: 2, tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, result: "detached: running as task t1", approval: "sandbox" }));
            globalThis.__chatFake.emit(k, base(2, { kind: "agent-result", summary: "Started the report.", steps: 3, hitCap: false }));
        }
        globalThis.__chatFake.emit(k, base(3, { kind: "agent-task-ask", ask: { id: "a000000000000000000000001", kind: "sh", site, at: stop, state: "pending", raisedAt: globalThis.__first,
            facts: { argv: ["make", "report"], program: { path: "/usr/bin/make", inRoot: false }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false,
                effects: "unknown", described: false, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" },
            task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: globalThis.__first - 60_000 }, expiresAt: globalThis.__first + 300_000 } }));
    }, [WAITING, lines.join("\n"), at(2, "ml.sh.run(['make', 'report'])"), stop]);
    await say(at(53, "await asyncio.sleep(5)"));
    const card = page.locator(".task-ask-deck .task-ask-card"), pre = card.locator("pre.code.numbered"), arrow = card.locator(".cline-pause-arrow");
    await expect(card.locator(".site-box").first(), "the excerpt is round the call").toBeVisible();
    await expect(arrow, "the stop is outside the excerpt").toHaveCount(0);
    if (process.env.PAUSE_SHOTS) await card.screenshot({ path: `${process.env.PAUSE_SHOTS}/arrow-1-excerpt.png` });
    /** Where every scroller round the card stands. */
    const outside = () => pre.evaluate((el) => { const tops = []; for (let n = el.parentElement; n; n = n.parentElement) if (n.scrollHeight > n.clientHeight + 1) tops.push(n.scrollTop); return tops.concat([...document.querySelectorAll(".chat-transcript")].map((e) => e.getBoundingClientRect().top)); });
    await card.getByRole("button", { name: "Show the whole cell" }).click();
    /** The marked line's number, and whether its row is inside the code box. */
    const marked = () => pre.evaluate((el) => { const row = el.querySelector(".cline-pause-arrow")?.closest(".cline"), r = row?.getBoundingClientRect(), b = el.getBoundingClientRect(); return row ? [row.querySelector(".lno").textContent, r.top >= b.top && r.bottom <= b.bottom] : null; });
    await expect.poll(marked).toEqual(["53", true]);
    expect(await pre.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
    if (process.env.PAUSE_SHOTS) await card.screenshot({ path: `${process.env.PAUSE_SHOTS}/arrow-2-whole-cell.png` });
    const before = await outside();
    await say(at(55, "await job"));
    await expect.poll(marked).toEqual(["55", true]);
    expect(await outside(), "nothing round the code box moves").toEqual(before);
    await say(null);
    await expect(arrow, "running: no arrow").toHaveCount(0);
    await expect(card.locator(".site-box").first()).toBeAttached();
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a detached cell's question after its turn ended: the step says it still waits while its task runs, and that it is gone once no task does", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await raiseDeckAsk(page, 1);
    await expect(page.locator(".task-ask-deck .task-ask-card")).toHaveCount(1);
    const line = page.locator(".task-ask-line");
    await expect(line, "its card is up: no line").toHaveCount(0);
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { status: "done", pendingApprovals: 0, background: { running: 1, waiting: 0 } }), WAITING);
    await expect(line).toHaveText("Still waiting for approval. Answer it in the browser that runs this session.");
    await page.evaluate((k) => globalThis.__chatFake.updateSummary(k, { background: { running: 0, waiting: 1 } }), WAITING);
    await expect(line).toHaveText("This question can no longer be answered.");
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// The deck's count and arrows exist only at two or more cards, drawn in each card's top-right corner out of its flow
// (CardDeck's DeckHead, ui-kit.tsx, drawn INSIDE each card; sidebar.css `.task-ask-deck-head`): the second card's arrival moves nothing under the pointer.

/** Raise detached task ask number `n` (1-based) on the session: the first also emits the step and result it hangs from. */
async function raiseDeckAsk(page, n, taskId = `t${n}`, cell = {}) {
    await page.evaluate(([k, n, taskId, cell]) => {
        const hash = k.split(":").pop();
        const base = (m, extra) => ({ id: `${hash}-d${m}`, ts: Date.now() + m, save: true, session: { hash, turn: 1 }, ...extra });
        const now = Date.now();
        if (n === 1) {
            globalThis.__chatFake.emit(k, base(1, { kind: "agent-step", step: 3, seq: 7, localStep: 2, tool: "python_exec", arguments: { code: cell.code ?? "await ml.sh.run(['git', 'status'])" }, result: "detached: running as task t1", approval: "sandbox" }));
            globalThis.__chatFake.emit(k, base(2, { kind: "agent-result", summary: "started it", steps: 3, hitCap: false }));
        }
        globalThis.__chatFake.emit(k, base(10 + n, { kind: "agent-task-ask", ask: {
            id: `a00000000000000000000000${n}`, kind: "sh", facts: {
                argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
                env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false,
                effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
            }, state: "pending", raisedAt: now + n,
            task: { id: taskId, step: 3, localStep: 2, seq: 6 + n, detachedAt: now - 60_000 }, expiresAt: now + 300_000,
            ...(cell.site ? { site: cell.site } : {}),
        } }));
    }, [WAITING, n, taskId, cell]);
}
/** The shown card's top edge and its Approve button's box, the two things that must not move when the count appears. */
async function deckGeometry(page) {
    const card = page.locator(".task-ask-deck .task-ask-card");
    const ok = await card.locator(".appr-btn.yes").boundingBox();
    const top = (await card.boundingBox()).y;
    return { top, ok };
}

const MOVE_NEXT = `document.querySelector(".task-ask-deck-next").click()`, MOVE_PREV = `document.querySelector(".task-ask-deck-prev").click()`;   // the stack section below has these as NEXT_IN_PAGE and PREV_IN_PAGE, declared after this point

for (const [name, viewport] of [["desktop", DESKTOP], ["phone width", PHONE]]) {
    test(`a detached task's second ask at ${name} draws the count without moving the card's top edge or the Approve button`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        const card = page.locator(".task-ask-deck .task-ask-card");
        await expect(card).toHaveCount(1);
        await expect(card.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
        await card.scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        const one = await deckGeometry(page);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        await page.waitForTimeout(500);
        const two = await deckGeometry(page);
        expect(Math.abs(two.top - one.top), "the card's top edge").toBeLessThanOrEqual(1);
        for (const k of ["x", "y", "width", "height"]) expect(Math.abs(two.ok[k] - one.ok[k]), `Approve's ${k}`).toBeLessThanOrEqual(1);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });
}

test("at 320px the header text and the subline do not overlap the count and its arrows", async () => {
    const { page, errors } = await open({ width: 320, height: 700 }, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await raiseDeckAsk(page, 1);
    await raiseDeckAsk(page, 2);
    await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
    await page.waitForTimeout(500);
    const boxes = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
        const head = document.querySelector(".task-ask-card > .appr-ask");
        // The header's TEXT, not its padded box: a range over its contents.
        const rg = document.createRange(); rg.selectNodeContents(head);
        const lines = [...rg.getClientRects()].map((b) => ({ l: b.left, t: b.top, r: b.right, b: b.bottom }));
        const sub = document.querySelector(".task-ask-card .task-ask-sub");
        const srg = document.createRange(); srg.selectNodeContents(sub);
        const subLines = [...srg.getClientRects()].map((b) => ({ l: b.left, t: b.top, r: b.right, b: b.bottom }));
        return { subText: sub.textContent, lines: lines.concat(subLines), nav: r(document.querySelector(".task-ask-deck-head")), count: r(document.querySelector(".task-ask-deck-count")) };
    });
    // The subline names the step and the time, not the task id (the id never reaches the card), so the subline is the longest text beside the nav.
    expect(boxes.subText, "the subline was drawn").toContain("Detached from step 2 at");
    expect(boxes.lines.length, "the header has text boxes").toBeGreaterThan(0);
    for (const n of [boxes.count, boxes.nav]) for (const t of boxes.lines) {
        const overlap = t.l < n.r && n.l < t.r && t.t < n.b && n.t < t.b;
        expect(overlap, `header text ${JSON.stringify(t)} vs ${JSON.stringify(n)}`).toBe(false);
    }
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a detached task's deck at two cards has Tab-reachable arrows and a named count, and at one card neither is in the DOM", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await raiseDeckAsk(page, 1);
    await expect(page.locator(".task-ask-deck .task-ask-card")).toHaveCount(1);
    await expect(page.locator(".task-ask-deck-prev, .task-ask-deck-next, .task-ask-deck-count"), "m = 1: no arrows, no count").toHaveCount(0);
    await raiseDeckAsk(page, 2);
    const count = page.locator(".task-ask-card .task-ask-deck-count");   // the card's own: the outgoing copy after the move carries one too
    await expect(count).toHaveText("1 of 2");
    expect(await count.getAttribute("aria-hidden"), "the count is not hidden from assistive technology").toBeNull();
    expect((await count.textContent()).trim(), "its name is its text").toBe("1 of 2");
    const next = page.getByRole("button", { name: "Next call waiting" });
    const prev = page.getByRole("button", { name: "Previous call waiting" });
    await expect(prev).toBeDisabled();
    await expect(next).toBeEnabled();
    for (const b of [prev, next]) expect(await b.getAttribute("tabindex"), "a real tab stop").not.toBe("-1");
    // The head is the card's first child, before its buttons in the DOM: from the deck region, one Tab skips the disabled previous arrow and lands on next; no fallback.
    await page.locator(".task-ask-deck").focus();
    await page.keyboard.press("Tab");
    const reached = await next.evaluate((el) => el === document.activeElement);
    expect(reached, "the next arrow takes focus").toBe(true);
    await page.keyboard.press("Enter");
    await expect(count).toHaveText("2 of 2");
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a detached task's deck arrows are at least 28px targets with a 16px chevron, at phone and desktop width", async () => {
    for (const size of [DESKTOP, PHONE]) {
        const { page, errors } = await open(size, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        // The card's entry animation translates it: measure the arrows once it has settled.
        await page.waitForFunction(() => document.querySelector(".task-ask-deck .task-ask-card")?.getAnimations({ subtree: true }).every((a) => a.playState !== "running"));
        for (const sel of [".task-ask-deck-prev", ".task-ask-deck-next"]) {
            const btn = await page.locator(sel).boundingBox();
            const svg = await page.locator(`${sel} svg`).boundingBox();
            expect(btn.width, `${sel} width at ${size.width}`).toBeGreaterThanOrEqual(28);
            expect(btn.height, `${sel} height at ${size.width}`).toBeGreaterThanOrEqual(28);
            expect(svg.width, `${sel} chevron width at ${size.width}`).toBeGreaterThanOrEqual(16);
        }
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    }
});

test("a detached task's deck head is centred on the title's first line, calm and full view, at phone and desktop width", async () => {
    for (const calm of [true, false]) for (const size of [DESKTOP, PHONE]) {
        const where = `${calm ? "calm" : "full"} view at ${size.width}`;
        const { page, errors } = await open(size, `#s=${encodeURIComponent(WAITING)}`, { ...ORDINARY_FOLD, "view.calm": calm });
        await raiseDeckAsk(page, 1);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        await page.waitForTimeout(400); // the card's entry animation moves it
        const { head, line } = await page.evaluate(() => {
            const h = document.querySelector(".task-ask-deck-head").getBoundingClientRect();
            const t = document.querySelector(".task-ask-card > .appr-ask");
            const top = t.getBoundingClientRect().top, lh = parseFloat(getComputedStyle(t).lineHeight);
            return { head: (h.top + h.bottom) / 2, line: top + lh / 2 };
        });
        expect(Math.abs(head - line), `head centre ${head} vs the title's first line centre ${line}, ${where}`).toBeLessThanOrEqual(1);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    }
});

// --- a detached task's deck moves in and out smoothly in the calm view (docs/dev/chat-page.md, "The task-ask deck's motion") ---
// Arrival opens the card from nothing over the calm view's one beat; the last answer lets the deck fold away on the same curve
// before it unmounts; changing the shown card slides the old one off (the next section) and never collapses the deck; reduced motion draws none of it.

/** Answer the shown card with Deny from inside the page, so a test can look at the very next frames without a round trip. */
const DENY_IN_PAGE = `[...document.querySelectorAll(".task-ask-card button")].find((b) => b.textContent.trim() === "Deny").click()`;
/** End ask number `n` the way the worker does when its cell finishes: the same ask, no longer pending. */
async function endDeckAsk(page, n, key = WAITING) {
    await page.evaluate(([k, n]) => {
        const hash = k.split(":").pop();
        const now = Date.now();
        globalThis.__chatFake.emit(k, { id: `${hash}-e${n}`, ts: now, save: true, session: { hash, turn: 1 }, kind: "agent-task-ask", ask: {
            id: `a00000000000000000000000${n}`, kind: "sh", facts: { argv: ["git", "--no-pager", "status"] }, state: "ended", taskEnd: "finished", raisedAt: now,
            task: { id: `t${n}`, step: 3, localStep: 2, seq: 6 + n, detachedAt: now - 60_000 }, expiresAt: now + 300_000 } });
    }, [key, n]);
}
/** Record the deck, once per drawn frame, until `window.__deckStop` is set: its box and class, the card's opacity and animations, the Approve button, the head, the foot rows, and the content above (the last message). */
async function recordDeck(page) {
    await page.evaluate(() => {
        const rows = (window.__deckRows = []);
        const tick = () => {
            const deck = document.querySelector(".task-ask-deck"), card = document.querySelector(".task-ask-card"), sc = document.querySelector(".chat-transcript");
            const msgs = document.querySelectorAll(".chat-transcript .msg"), last = msgs[msgs.length - 1];
            const yes = card?.querySelector(".appr-btn.yes"), head = document.querySelector(".task-ask-deck-head"), foot = document.querySelector(".task-ask-deck-foot > div");
            rows.push({
                t: performance.now(), decks: document.querySelectorAll(".task-ask-deck").length, leaving: !!deck?.classList.contains("leaving"),
                deckH: deck ? deck.getBoundingClientRect().height : 0, cardH: card ? card.getBoundingClientRect().height : 0,
                cardOpacity: card ? Number(getComputedStyle(card).opacity) : null, cardAnims: card ? card.getAnimations().length : 0,
                deckAnims: deck ? deck.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime)).length : 0,
                yesY: yes ? yes.getBoundingClientRect().y : null, headOpacity: head ? Number(getComputedStyle(head).opacity) : null,
                footH: foot ? foot.getBoundingClientRect().height : null, footAnims: foot ? foot.getAnimations().length : 0,
                scrollH: sc ? sc.scrollHeight : 0, lastMsgTop: last ? last.getBoundingClientRect().top : null,
            });
            if (!window.__deckStop) requestAnimationFrame(tick);
        };
        window.__deckStop = false;
        requestAnimationFrame(tick);
    });
}
const stopDeck = (page) => page.evaluate(() => { window.__deckStop = true; return window.__deckRows; });
/** One ask's deck, drawn and still: its entry animation over and its answers released from the hold. */
async function stillDeck(page) {
    const card = page.locator(".task-ask-deck .task-ask-card");
    await expect(card).toHaveCount(1);
    await expect.poll(() => card.evaluate((el) => el.getAnimations().length), "the entry animation ends").toBe(0);
    await expect(card.getByRole("button", { name: "Deny", exact: true })).not.toHaveAttribute("aria-disabled", "true");
    return card;
}

for (const [name, viewport] of [["desktop", DESKTOP], ["phone width", PHONE]]) {
    test(`a detached task's first ask at ${name} opens from nothing over the calm beat, not in one frame`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await recordDeck(page);
        await raiseDeckAsk(page, 1);
        // The beat itself, read while it runs: the calm view's flow time, inside the range that reads as a move and not as a wait.
        const dur = await page.locator(".task-ask-deck .task-ask-card").evaluate((el) => el.getAnimations().map((a) => a.effect.getTiming().duration));
        expect(dur.length, "the card runs an entry animation").toBeGreaterThan(0);
        for (const d of dur) { expect(d, "duration").toBeGreaterThanOrEqual(180); expect(d, "duration").toBeLessThanOrEqual(300); }
        await stillDeck(page);
        const rows = (await stopDeck(page)).filter((r) => r.decks > 0);
        const full = rows[rows.length - 1].deckH;
        expect(full, "the deck was drawn").toBeGreaterThan(100);
        expect(rows[0].deckH, "its first frame is a sliver of its height").toBeLessThan(full * 0.4);
        expect(rows[0].cardOpacity, "its first frame is faded").toBeLessThan(0.5);
        expect(rows.filter((r) => r.deckH > full * 0.05 && r.deckH < full * 0.95).length, "a frame part-way between: it opened over frames, not in one (how many depends on the runner's frame rate)").toBeGreaterThanOrEqual(1);
        for (let i = 1; i < rows.length; i++) expect(rows[i].deckH, `height never shrinks while opening (frame ${i})`).toBeGreaterThanOrEqual(rows[i - 1].deckH - 0.5);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's second ask at ${name} fades the count in and leaves the shown card's animation and place alone`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        const card = await stillDeck(page);
        await card.evaluate((el) => { el.dataset.same = "yes"; });
        const before = await deckGeometry(page);
        await recordDeck(page);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        await expect.poll(() => page.evaluate(() => window.__deckRows.at(-1)?.headOpacity), "the head's fade ends").toBe(1);
        const rows = (await stopDeck(page)).filter((r) => r.decks > 0);
        expect(await card.getAttribute("data-same"), "the card is the same element, not redrawn").toBe("yes");
        expect(rows.every((r) => r.cardAnims === 0), "the shown card never restarts an animation").toBe(true);
        const head = rows.filter((r) => r.headOpacity !== null);
        expect(head[0].headOpacity, "the head's first frame is faded").toBeLessThan(1);
        const after = await deckGeometry(page);
        expect(Math.abs(after.top - before.top), "the card's top edge").toBeLessThanOrEqual(1);
        expect(rows.every((r) => Math.abs(r.cardH - rows[0].cardH) <= 1), "the card's height never changes").toBe(true);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's last answer at ${name} folds the deck away over frames, and the content above settles smoothly`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        await stillDeck(page);
        await page.locator(".task-ask-deck").scrollIntoViewIfNeeded();
        // Deterministic half: answer, find the deck still mounted two frames later, and seek its animation to eleven points, a tenth of the beat apart.
        const seek = await page.evaluate(async (deny) => {
            const msgs = document.querySelectorAll(".chat-transcript .msg");
            const above = () => msgs[msgs.length - 1].getBoundingClientRect().top;
            const base = { above: above(), deckH: document.querySelector(".task-ask-deck").getBoundingClientRect().height };
            eval(deny);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const deck = document.querySelector(".task-ask-deck");
            if (!deck) return { base, gone: true };
            const anims = deck.getAnimations().filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime));
            const total = Math.max(0, ...anims.map((a) => a.effect.getComputedTiming().endTime));
            for (const a of anims) a.pause();
            const points = [];
            for (const f of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
                for (const a of anims) a.currentTime = f * total;
                points.push({ f, above: above(), deckH: deck.getBoundingClientRect().height });
            }
            for (const a of anims) a.play();
            return { base, gone: false, total, animCount: anims.length, points, leaving: deck.classList.contains("leaving") };
        }, DENY_IN_PAGE);
        expect(seek.gone, "the deck is still mounted two frames after the last answer").toBe(false);
        expect(seek.animCount, "the deck runs an exit animation").toBeGreaterThan(0);
        expect(seek.total, "its length").toBeGreaterThanOrEqual(180);
        expect(seek.total, "its length").toBeLessThanOrEqual(300);
        expect(seek.leaving, "marked as leaving").toBe(true);
        const [p0, ...rest] = seek.points;
        expect(Math.abs(p0.deckH - seek.base.deckH), "it starts as tall as it was").toBeLessThanOrEqual(2);
        expect(Math.abs(p0.above - seek.base.above), "and the content above starts where it was").toBeLessThanOrEqual(2);
        const travel = seek.points.at(-1).above - p0.above;
        expect(travel, "the content above ends further down: the deck's height went").toBeGreaterThan(seek.base.deckH * 0.5);
        let prev = p0;
        for (const p of rest) {
            expect(p.above, `the content above never goes back up (f=${p.f})`).toBeGreaterThanOrEqual(prev.above - 0.5);
            expect(p.deckH, `the deck only shrinks (f=${p.f})`).toBeLessThanOrEqual(prev.deckH + 0.5);
            expect(p.above - prev.above, `no step of the fold is a jump (f=${p.f})`).toBeLessThanOrEqual(travel * 0.3);
            prev = p;
        }
        // Real-time half: the deck leaves by itself, and nothing sits where it was.
        await expect(page.locator(".task-ask-deck")).toHaveCount(0, { timeout: 3000 });
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's answer to the shown card at ${name} swaps the card in place without collapsing the deck or moving the buttons`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        const card = await stillDeck(page);
        await page.waitForTimeout(450);   // the deck's hold on its answers
        await card.scrollIntoViewIfNeeded();
        const before = await deckGeometry(page);
        const full = await page.locator(".task-ask-deck").evaluate((el) => el.getBoundingClientRect().height);
        await recordDeck(page);
        await card.getByRole("button", { name: "Deny", exact: true }).click();
        await expect(page.locator(".task-ask-card")).not.toHaveAttribute("data-ask-id", "a00000000000000000000000" + "1");
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        const rows = (await stopDeck(page)).filter((r) => r.decks > 0);
        expect(Math.min(...rows.map((r) => r.deckH)), "the deck never collapses while the next card arrives").toBeGreaterThan(full * 0.9);
        expect(Math.max(...rows.map((r) => Math.abs(r.scrollH - rows[0].scrollH))), "nothing below or above is pushed").toBeLessThanOrEqual(full * 0.1);
        const ys = rows.map((r) => r.yesY).filter((y) => y !== null);
        expect(Math.max(...ys) - Math.min(...ys), "Approve does not move").toBeLessThanOrEqual(2);
        const after = await deckGeometry(page);
        expect(Math.abs(after.top - before.top), "the card's top edge").toBeLessThanOrEqual(1);
        // It is in place from the first frame: no fade, no entry animation (the outgoing card moves, see the stack rows below).
        expect(rows.every((r) => r.cardAnims === 0 && r.cardOpacity === 1), "the swapped-in card never animates").toBe(true);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    // The outgoing copy is `inert`, so it catches no click: a second press landing while it slides reaches the INCOMING
    // card's Approve underneath. The deck's hold (DECK_INPUT_HOLD_MS) is what must make that press answer nothing.
    test(`a detached task's second press at ${name} landing on the incoming card's Approve while the outgoing card slides over it answers nothing`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        await raiseDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        const card = await stillDeck(page);
        await page.waitForTimeout(450);   // the deck's hold on its answers
        await card.scrollIntoViewIfNeeded();
        const { ok } = await deckGeometry(page);
        await page.evaluate(() => {
            window.__pressGhost = [];
            document.addEventListener("pointerdown", () => window.__pressGhost.push(document.querySelectorAll(".task-ask-ghost").length), { capture: true });
        });
        await card.getByRole("button", { name: "Deny", exact: true }).click();
        await page.mouse.click(ok.x + ok.width / 2, ok.y + ok.height / 2);
        const presses = await page.evaluate(() => window.__pressGhost);
        expect(presses.length, "two presses").toBe(2);
        expect(presses[1], "the second press landed while the outgoing card was mounted").toBe(1);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await page.waitForTimeout(500);
        const answers = (await commands(page)).filter((c) => c.type === "approval.answer");
        expect(answers.map((c) => [c.seq, c.decision]), "only the first card's Deny was sent").toEqual([[7, "deny"]]);
        await expect(page.locator(".task-ask-deck .task-ask-card")).toHaveAttribute("data-ask-id", "a00000000000000000000000" + "2");
        await expect(page.locator(".task-ask-deck .task-ask-card").getByRole("button", { name: "Approve", exact: true })).toBeVisible();
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    // After an answer the deck's hold refuses a press on the incoming card; after the person's own move (› or ‹) there is no hold, so the overlay's life
    // is what must refuse a POINTER press at the Approve position (the copy is inert, so the press lands on the incoming card's button).
    for (const [dir, nextSel, setup] of [["next", MOVE_NEXT, async () => {}], ["previous", MOVE_PREV, async (page) => { await page.evaluate(MOVE_NEXT); await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 }); await page.waitForTimeout(100); }]]) {
        test(`a detached task's pointer press at ${name} on the incoming card's Approve while the outgoing card slides after ${dir} answers nothing, and a click after it does`, async () => {
            const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
            await stackedDeck(page, 2);
            await setup(page);
            const incoming = dir === "next" ? 2 : 1;
            const pressed = await page.evaluate(async (move) => {
                eval(move);
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                const ghosts = document.querySelectorAll(".task-ask-ghost").length;
                const yes = document.querySelector(".task-ask-deck .task-ask-card .appr-btn.yes");
                const r = yes.getBoundingClientRect();
                const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
                at.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
                at.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
                return { ghosts, onApprove: at === yes || yes.contains(at) };
            }, nextSel);
            expect(pressed.ghosts, "the outgoing card is mounted at the press").toBe(1);
            expect(pressed.onApprove, "the press lands on the incoming card's Approve").toBe(true);
            await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
            await page.waitForTimeout(300);
            expect((await commands(page)).filter((c) => c.type === "approval.answer"), "nothing was answered by that press").toEqual([]);
            await expect(page.locator(".task-ask-deck .task-ask-card")).toHaveAttribute("data-ask-id", "a00000000000000000000000" + incoming);
            await page.locator(".task-ask-deck .task-ask-card").getByRole("button", { name: "Approve", exact: true }).click();
            await expect.poll(async () => (await commands(page)).filter((c) => c.type === "approval.answer").map((c) => [c.seq, c.decision])).toEqual([[6 + incoming, "approve"]]);
            expect(errors, "no page errors").toEqual([]);
            await page.close();
        });
    }

    test(`a detached task's keyboard press at ${name} on the incoming card's Approve while the outgoing card slides is accepted: it targets the focused card, not a position`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const ghosts = await page.evaluate(async (move) => {
            eval(move);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const n = document.querySelectorAll(".task-ask-ghost").length;
            const yes = document.querySelector(".task-ask-deck .task-ask-card .appr-btn.yes");
            yes.focus();
            yes.click();   // Enter on a focused button is a click with detail 0
            return n;
        }, MOVE_NEXT);
        expect(ghosts, "the outgoing card is mounted at the press").toBe(1);
        await expect.poll(async () => (await commands(page)).filter((c) => c.type === "approval.answer").map((c) => [c.seq, c.decision])).toEqual([[8, "approve"]]);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's card that stops waiting at ${name} while another waits draws its foot line by opening it, not in one frame`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await raiseDeckAsk(page, 1);
        await raiseDeckAsk(page, 2);
        await stillDeck(page);
        await recordDeck(page);
        await endDeckAsk(page, 2);
        await expect(page.locator(".task-ask-deck-foot > div")).toHaveCount(1);
        await expect.poll(() => page.evaluate(() => window.__deckRows.some((r) => r.footAnims > 0) && window.__deckRows.at(-1).footAnims === 0), "the foot line's opening ran and ended").toBe(true);
        const rows = (await stopDeck(page)).filter((r) => r.footH !== null);
        const full = rows[rows.length - 1].footH;
        expect(full, "a foot line was drawn").toBeGreaterThan(10);
        expect(rows[0].footH, "its first frame is a sliver").toBeLessThan(full * 0.4);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });
}

test("a detached task's deck under reduced motion draws no animation, in or out", async () => {
    const { page, errors } = await open(PHONE, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await recordDeck(page);
    await raiseDeckAsk(page, 1);
    const card = page.locator(".task-ask-deck .task-ask-card");
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("button", { name: "Deny", exact: true })).not.toHaveAttribute("aria-disabled", "true");
    await raiseDeckAsk(page, 2);
    await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
    await page.waitForTimeout(450);
    await card.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.locator(".task-ask-card")).not.toHaveAttribute("data-ask-id", "a00000000000000000000000" + "1");
    await page.waitForTimeout(450);
    await page.locator(".task-ask-card").getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.locator(".task-ask-deck")).toHaveCount(0, { timeout: 1000 });
    const rows = await stopDeck(page);
    expect(rows.filter((r) => r.deckAnims > 0).length, "frames with a finite animation inside the deck").toBe(0);
    expect(rows.filter((r) => r.cardOpacity !== null && r.cardOpacity < 1).length, "frames with a faded card").toBe(0);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a detached task's deck whose exit animation stalls is taken away anyway (afterOwnAnimations' stall check), so no ghost card stays", async () => {
    const { page, errors } = await open(PHONE, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await page.addStyleTag({ content: ".chat.calm .task-ask-deck.leaving { animation-play-state: paused !important; }" });
    await raiseDeckAsk(page, 1);
    await stillDeck(page);
    const t0 = Date.now();
    await page.evaluate(DENY_IN_PAGE);
    await expect(page.locator(".task-ask-deck")).toHaveCount(0, { timeout: 4000 });
    expect(Date.now() - t0, "it waited for the animation, then the stall check let go").toBeGreaterThanOrEqual(900);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

test("a detached task's waiting card is not folded away inside the next session when the person switches to one with no asks", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    // B has a task ask too, but a settled one: its detail draws a TaskAskDeck that waits on nothing, in the place A's drew its card.
    // B is opened first so the store holds it, then the person goes back to A.
    await page.evaluate((k) => { location.hash = `#s=${encodeURIComponent(k)}`; }, POINTERS);
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(POINTERS)));
    await endDeckAsk(page, 3, POINTERS);
    await page.evaluate((k) => { location.hash = `#s=${encodeURIComponent(k)}`; }, WAITING);
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(WAITING)));
    await raiseDeckAsk(page, 1);
    await stillDeck(page);
    await recordDeck(page);
    await page.waitForTimeout(100);   // a few frames of A's deck on the record
    // The detail view is not remounted by a switch, so the deck's last frame of A is still in its ref.
    await page.evaluate((k) => { location.hash = `#s=${encodeURIComponent(k)}`; }, POINTERS);
    await expect(page).toHaveURL(new RegExp(encodeURIComponent(POINTERS)));
    await expect(page.locator(".chat-transcript .msg").first()).toBeVisible();
    await page.waitForTimeout(900);   // longer than the exit would take
    expect(await page.evaluate(() => window.__deckRows.length), "frames were recorded").toBeGreaterThan(10);
    const rows = await stopDeck(page);
    expect(rows.some((r) => r.decks > 0 && !r.leaving), "A's deck was drawn before the switch").toBe(true);
    // A's deck is swapped out with its session; folding it away inside B (a frame with the deck marked leaving) is the defect.
    expect(rows.filter((r) => r.leaving).length, "frames with a leaving deck after the switch to the other session").toBe(0);
    expect(rows.at(-1).decks, "nothing of A's deck is left in B").toBe(0);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// --- a detached task's deck replaces a card the way a stack does: the outgoing card slides away over the incoming one, already in place (docs/dev/chat-page.md, "The task-ask deck's motion") ---
// The shown card is replaced (answered with another waiting, or moved off with the arrows): the OUTGOING card stays on as an overlay,
// slides sideways and fades over about 200 ms, and is removed when its own animation ends; the incoming card is in place from the first
// frame (no fade, no slide), its Approve button never moves, and the deck's height eases between the two cards' heights. Read by
// SEEKING the animations to eleven points, never by counting drawn frames.

/** The deck's pre-state for a replacement: asks 1..n waiting, the first shown, the entry animation over and the hold over. */
async function stackedDeck(page, n, cells = {}) {
    await raiseDeckAsk(page, 1, "t1", cells[1] ?? {});
    for (let i = 2; i <= n; i++) await raiseDeckAsk(page, i, `t${i}`, cells[i] ?? {});
    await expect(page.locator(".task-ask-deck-count")).toHaveText(`1 of ${n}`);
    const card = await stillDeck(page);
    await page.waitForTimeout(450);   // the deck's hold on its answers
    await card.scrollIntoViewIfNeeded();
}
/** Run `action` (source text, evaluated in the page), find the outgoing card's overlay two frames later, and seek every finite animation in the deck to eleven points. */
function seekReplacement(page, action) {
    return page.evaluate(async (action) => {
        const num = (v) => Number(v);
        const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        eval(action);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const deck = document.querySelector(".task-ask-deck");
        const ghosts = deck ? [...deck.querySelectorAll(".task-ask-ghost")] : [];
        if (ghosts.length !== 1) return { ghosts: ghosts.length };
        const ghost = ghosts[0];
        // The replacement's own animations: the answers' dimming while they are held (answer-hold.ts) is a separate, longer one.
        const anims = deck.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime) && !a.effect.target.matches(".appr-btn"));
        const total = Math.max(0, ...anims.map((a) => a.effect.getComputedTiming().endTime));
        const own = ghost.getAnimations().map((a) => a.effect.getComputedTiming().endTime);
        for (const a of anims) a.pause();
        const points = [];
        for (const f of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
            for (const a of anims) a.currentTime = f * total;
            const card = deck.querySelector(".task-ask-card");
            const gc = ghost.querySelector(".task-ask-deck-count"), cc = card?.querySelector(".task-ask-deck-count"), gr = ghost.getBoundingClientRect();
            points.push({ ghostCount: gc?.textContent ?? null, ghostCountDx: gc ? gc.getBoundingClientRect().x - gr.x : null, ghostCountDy: gc ? gc.getBoundingClientRect().y - gr.y : null, cardCount: cc?.textContent ?? null,
                cardHeadZ: cc ? getComputedStyle(cc.closest(".task-ask-deck-head")).zIndex : null,   // the copy is inert, so a hit test cannot see it: the incoming head must not outrank it (the copy is later in the DOM)
                f, x: new DOMMatrix(getComputedStyle(ghost).transform).m41, opacity: num(getComputedStyle(ghost).opacity), bg: getComputedStyle(ghost).backgroundColor, shadow: getComputedStyle(ghost).boxShadow, deckH: deck.getBoundingClientRect().height,
                yes: rect(card?.querySelector(".appr-btn.yes")), cardTop: rect(card)?.y, cardOpacity: card ? num(getComputedStyle(card).opacity) : null,
            });
        }
        const card = deck.querySelector(".task-ask-card");
        const info = {
            ghosts: 1, total, own, points, floating: deck.querySelectorAll(":scope > .task-ask-deck-head").length, allCounts: deck.querySelectorAll(".task-ask-deck-count").length,
            ghostCounts: ghost.querySelectorAll(".task-ask-deck-count").length,
            ghostButtons: [...ghost.querySelectorAll(".task-ask-deck-prev, .task-ask-deck-next")].map((b) => ({ inert: !!b.closest("[inert]"), hidden: b.closest("[aria-hidden=true]") !== null })), ghostW: ghost.getBoundingClientRect().width, inert: ghost.inert, ariaHidden: ghost.getAttribute("aria-hidden"),
            cardAnims: card ? card.getAnimations().length : -1,
        };
        for (const a of anims) a.play();
        return info;
    }, action);
}
const monotone = (xs, dir, slack, what) => { for (let i = 1; i < xs.length; i++) expect(dir * (xs[i] - xs[i - 1]), `${what} moves one way only (point ${i})`).toBeGreaterThanOrEqual(-slack); };
const NEXT_IN_PAGE = `document.querySelector(".task-ask-deck-next").click()`;
const PREV_IN_PAGE = `document.querySelector(".task-ask-deck-prev").click()`;

for (const [name, viewport] of [["desktop", DESKTOP], ["phone width", PHONE]]) {
    test(`a detached task's answered card at ${name} slides out to the left and fades over the next card, then is removed`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "one outgoing card is mounted as an overlay two frames after the answer").toBe(1);
        expect(s.inert, "inert").toBe(true);
        expect(s.ariaHidden, "hidden from assistive technology").toBe("true");
        expect(s.total, "its length").toBeGreaterThanOrEqual(150);
        expect(s.total, "its length").toBeLessThanOrEqual(260);
        expect(s.own.length, "the overlay runs its own animation").toBeGreaterThan(0);
        expect(Math.abs(s.points[0].x), "it starts where the card was").toBeLessThanOrEqual(1);
        expect(s.points[0].opacity, "fully visible at first").toBeGreaterThan(0.95);
        expect(s.points.at(-1).x, "it ends well out to the left").toBeLessThan(-s.ghostW * 0.5);
        expect(s.points.at(-1).opacity, "and faded").toBeLessThan(0.1);
        monotone(s.points.map((p) => p.x), -1, 0.5, "its x");
        monotone(s.points.map((p) => p.opacity), -1, 0.01, "its opacity");
        expect(s.points[Math.floor(s.points.length / 2)].x, "it is part-way at the middle").toBeLessThan(-2);
        expect(s.cardAnims, "the incoming card runs no animation: it is already in place").toBe(0);
        expect(s.points.every((p) => p.cardOpacity === 1), "the incoming card is never faded").toBe(true);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await expect(page.locator(".task-ask-deck .task-ask-card")).toHaveCount(1);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's outgoing card at ${name} is opaque over the incoming one for most of its travel, and fades only near the end`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "an overlay was drawn").toBe(1);
        const alpha = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return 0; const v = m[1].split(/[ ,/]+/).filter(Boolean); return v.length > 3 ? Number(v[3]) : 1; };
        for (const p of s.points.filter((q) => q.f <= 0.5)) {
            expect(alpha(p.bg), `its background is opaque (f=${p.f}, ${p.bg})`).toBe(1);
            expect(p.opacity, `it is not see-through while it covers the next card (f=${p.f})`).toBe(1);
            expect(p.shadow, `it has an edge of its own (f=${p.f})`).not.toBe("none");
        }
        expect(s.points.at(-1).opacity, "it is gone by the end").toBeLessThan(0.05);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's counter at ${name} is part of each card: the outgoing copy slides away carrying the count it showed, the incoming card shows its own, and none floats above the deck`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 3);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "an overlay was drawn").toBe(1);
        expect(s.floating, "no counter is a direct child of the deck").toBe(0);
        expect(s.allCounts, "one counter on the outgoing card, one on the incoming").toBe(2);
        expect(s.ghostCounts, "the outgoing copy carries a counter").toBe(1);
        for (const p of s.points.filter((q) => q.f >= 0.2 && q.f <= 0.8)) {
            expect(p.ghostCount, `the outgoing card still says what it said (f=${p.f})`).toBe("1 of 3");
            expect(p.cardCount, `the incoming card says its own count (f=${p.f})`).toBe("1 of 2");
            expect(p.cardHeadZ, `the incoming counter has no z-index of its own, so the copy slides over it (f=${p.f})`).toBe("auto");
        }
        expect(s.ghostButtons.length, "the copy's arrows").toBe(2);
        expect(s.ghostButtons.every((b) => b.inert && b.hidden), "the copy's arrows are inert and hidden").toBe(true);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's outgoing counter at ${name} moves with the outgoing card`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 3);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "an overlay was drawn").toBe(1);
        const mid = s.points.filter((q) => q.f >= 0.2 && q.f <= 0.8);
        for (const p of mid) {
            expect(p.ghostCountDx, `the counter has a place in the copy (f=${p.f})`).not.toBeNull();
            expect(Math.abs(p.ghostCountDx - mid[0].ghostCountDx), `its offset from the copy's left edge is constant (f=${p.f})`).toBeLessThanOrEqual(1);
            expect(Math.abs(p.ghostCountDy - mid[0].ghostCountDy), `and from its top (f=${p.f})`).toBeLessThanOrEqual(1);
        }
        expect(mid.at(-1).x, "the copy has moved").toBeLessThan(mid[0].x - 5);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's answer at ${name} that leaves one card leaves no counter anywhere`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "an overlay was drawn").toBe(1);
        expect(s.ghostCounts, "the outgoing copy kept its count").toBe(1);
        expect(s.allCounts, "and the incoming card has none").toBe(1);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await expect(page.locator(".task-ask-deck-head, .task-ask-deck-count, .task-ask-deck-prev, .task-ask-deck-next")).toHaveCount(0);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's incoming card at ${name} keeps its Approve button in place before, during and after the outgoing overlay`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const s = await seekReplacement(page, DENY_IN_PAGE);
        expect(s.ghosts, "an overlay was drawn").toBe(1);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await expect.poll(() => page.locator(".task-ask-card").evaluate((el) => el.getAnimations().length)).toBe(0);
        const after = await page.locator(".task-ask-card .appr-btn.yes").boundingBox();
        for (const p of s.points) {
            expect(Math.abs(p.yes.x - after.x), `Approve x at f=${p.f}`).toBeLessThanOrEqual(1);
            expect(Math.abs(p.yes.y - after.y), `Approve y at f=${p.f}`).toBeLessThanOrEqual(1);
            expect(Math.abs(p.yes.w - after.width), `Approve width at f=${p.f}`).toBeLessThanOrEqual(1);
            expect(Math.abs(p.yes.h - after.height), `Approve height at f=${p.f}`).toBeLessThanOrEqual(1);
        }
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's arrows at ${name}: next slides the outgoing card to the left, previous slides it to the right`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 2);
        const fwd = await seekReplacement(page, NEXT_IN_PAGE);
        expect(fwd.ghosts, "next draws an outgoing overlay").toBe(1);
        expect(fwd.points.at(-1).x, "next: out to the left").toBeLessThan(-fwd.ghostW * 0.5);
        monotone(fwd.points.map((p) => p.x), -1, 0.5, "next: its x");
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await expect(page.locator(".task-ask-deck-count")).toHaveText("2 of 2");
        const back = await seekReplacement(page, PREV_IN_PAGE);
        expect(back.ghosts, "previous draws an outgoing overlay").toBe(1);
        expect(back.points.at(-1).x, "previous: out to the right").toBeGreaterThan(back.ghostW * 0.5);
        monotone(back.points.map((p) => p.x), 1, 0.5, "previous: its x");
        monotone(back.points.map((p) => p.opacity), -1, 0.01, "previous: its opacity");
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's deck at ${name} eases its height between two cards of different height, with no single jump`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        const call = "ml.sh.run(['git', 'status'])";
        const code = ["import os", "a = 1", "b = 2", `r = await ${call}`, "c = 3", "d = 4", "print(r)"].join("\n");
        // Ask 1 has no site (no excerpt: short); ask 2 draws the cell's excerpt (tall).
        await stackedDeck(page, 2, { 1: { code }, 2: { site: { line: 4, col: 10, endLine: 4, endCol: 10 + call.length } } });
        await expect(page.locator(".task-ask-excerpt")).toHaveCount(0);
        const short = await page.locator(".task-ask-deck").evaluate((el) => el.getBoundingClientRect().height);
        const up = await seekReplacement(page, NEXT_IN_PAGE);
        expect(up.ghosts, "an overlay was drawn").toBe(1);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        const tall = await page.locator(".task-ask-deck").evaluate((el) => el.getBoundingClientRect().height);
        expect(tall - short, "the second card is taller").toBeGreaterThan(40);
        const heights = up.points.map((p) => p.deckH);
        expect(Math.abs(heights[0] - short), "it starts at the first card's height").toBeLessThanOrEqual(2);
        expect(Math.abs(heights.at(-1) - tall), "and ends at the second's").toBeLessThanOrEqual(2);
        monotone(heights, 1, 0.5, "the deck's height growing");
        for (let i = 1; i < heights.length; i++) expect(heights[i] - heights[i - 1], `no step of the growth is a jump (point ${i})`).toBeLessThanOrEqual((tall - short) * 0.3);
        await expect.poll(() => page.locator(".task-ask-card").evaluate((el) => el.getAnimations().length)).toBe(0);
        await page.waitForTimeout(100);
        const down = await seekReplacement(page, PREV_IN_PAGE);
        expect(down.ghosts, "an overlay was drawn going back").toBe(1);
        const dh = down.points.map((p) => p.deckH);
        expect(Math.abs(dh[0] - tall), "back: it starts at the taller card's height").toBeLessThanOrEqual(2);
        expect(Math.abs(dh.at(-1) - short), "back: and ends at the shorter's").toBeLessThanOrEqual(2);
        monotone(dh, -1, 0.5, "the deck's height shrinking");
        for (let i = 1; i < dh.length; i++) expect(dh[i - 1] - dh[i], `no step of the shrink is a jump (point ${i})`).toBeLessThanOrEqual((tall - short) * 0.3);
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });

    test(`a detached task's deck at ${name} keeps at most one outgoing card when swapped twice in quick succession`, async () => {
        const { page, errors } = await open(viewport, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
        await stackedDeck(page, 3);
        const seen = await page.evaluate(async ([next]) => {
            const counts = [];
            const count = () => document.querySelectorAll(".task-ask-ghost").length;
            eval(next);
            await new Promise((r) => requestAnimationFrame(r));
            counts.push(count());
            eval(next);   // the second swap lands while the first slide is still running
            for (let i = 0; i < 40; i++) { await new Promise((r) => requestAnimationFrame(r)); counts.push(count()); }
            return { counts, count: document.querySelector(".task-ask-deck-count")?.textContent };
        }, [NEXT_IN_PAGE]);
        expect(seen.count, "both moves happened").toBe("3 of 3");
        expect(Math.max(...seen.counts), "an outgoing card was drawn").toBe(1);
        await expect(page.locator(".task-ask-ghost")).toHaveCount(0, { timeout: 3000 });
        expect(errors, "no page errors").toEqual([]);
        await page.close();
    });
}

test("a detached task's deck under reduced motion swaps cards at once: no overlay and no running animation, for an answer and for the arrows", async () => {
    const { page, errors } = await open(PHONE, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await stackedDeck(page, 3);
    await page.evaluate(() => {
        const rows = (window.__swapRows = []);
        window.__swapStop = false;
        const tick = () => {
            const deck = document.querySelector(".task-ask-deck");
            rows.push({ ghosts: document.querySelectorAll(".task-ask-ghost").length, anims: deck ? deck.getAnimations({ subtree: true }).filter((a) => Number.isFinite(a.effect.getComputedTiming().endTime)).length : 0 });
            if (!window.__swapStop) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
    await page.evaluate(NEXT_IN_PAGE);
    await expect(page.locator(".task-ask-deck-count")).toHaveText("2 of 3");
    await page.evaluate(PREV_IN_PAGE);
    await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 3");
    await page.waitForTimeout(450);
    await page.evaluate(DENY_IN_PAGE);
    await expect(page.locator(".task-ask-deck-count")).toHaveText("1 of 2");
    await page.waitForTimeout(450);
    const rows = await page.evaluate(() => { window.__swapStop = true; return window.__swapRows; });
    expect(rows.length, "frames were recorded").toBeGreaterThan(10);
    expect(rows.filter((r) => r.ghosts > 0).length, "frames with an outgoing overlay").toBe(0);
    expect(rows.filter((r) => r.anims > 0).length, "frames with a finite animation inside the deck").toBe(0);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// --- a python_exec step's "edited N files" row on the chat page (FILE_ATTACHMENTS.md, "A cell's edits as diffs") ---
// The chat page renders the transcript through the panel's own step view (DetailView → ToolStep → StepEditsRow), so a step
// carrying `edits` draws the row here as in the sidebar. The fake host hands the store what a LOCAL reader gets, `edits`
// kept (step-edits-hub.test.mjs, its CONTROL row); a hub's wire strips the field, live and in a backfill (the same file's
// rows), so a step read through a hub arrives without it and draws no row.

/** A python_exec step on the pointers session, as stored: `edits` given, or none (what a hub's wire delivers). */
async function emitEditsStep(page, seq, edits) {
    await page.evaluate(([k, seq, edits]) => {
        const hash = k.split(":")[1], code = "df.to_csv('/files/agent/fares.csv')";
        globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-edits${seq}`, ts: Date.now(), save: true, session: { hash, turn: 2 }, step: seq, seq, tool: "python_exec", approval: "sandbox", toolMs: 900,
            arguments: { code }, result: "[files: edited '/files/agent/fares.csv' (+2 -1)]", renderIn: { type: "python-in", mode: "script", code },
            ...(edits ? { edits } : {}) });
    }, [POINTERS, seq, edits]);
}
const EDITS = { files: [{ path: "agent/fares.csv", change: "edited", before: 61, after: 75, rows: [
    { kind: "same", text: "airline,price", a: 1, b: 1 }, { kind: "del", text: "TP,118", a: 2 }, { kind: "add", text: "TP,112", b: 2 }, { kind: "add", text: "HV,96", b: 3 }] }] };

for (const calm of [true, false]) {
    const view = calm ? "calm view" : "full view";
    test(`edits row, ${view}: a step carrying \`edits\` draws "edited 1 file", which opens to the file's diff`, async () => {
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, { ...ORDINARY_FOLD, "view.calm": calm });
        await emitEditsStep(page, 701, EDITS);
        const step = page.locator('[data-astep-seq="701"]');
        await step.locator(".astep-head").click();
        const row = step.locator(".stedits");
        await expect(row.locator(".stedits-head")).toHaveText("edited 1 file");
        await row.locator(".stedits-head").click();
        await expect(row.locator(".stedits-path")).toHaveText(["agent/fares.csv"]);
        // A CSV draws as its grid of records first (csv-renderer.tsx); the calm view hides the switch, the full view's
        // raw half is the line rows.
        await expect(row.locator(".r-df-table tbody tr").nth(1).locator("td")).toHaveText(["+2", "TP", "112"]);
        const toggle = row.locator(".rr-toggle");
        if (calm) await expect(toggle).toBeHidden();
        else {
            await toggle.getByRole("button", { name: "raw", exact: true }).click();
            await expect(row.locator(".r-df-table")).toHaveCount(0);
            await expect(row).toContainText("TP,112");
        }
        await page.close();
        expect(errors).toEqual([]);
    });
    test(`edits row, ${view}: a step as a hub delivers it (no \`edits\`) draws no row, and its [files:] line still shows`, async () => {
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, { ...ORDINARY_FOLD, "view.calm": calm });
        await emitEditsStep(page, 702, null);
        const step = page.locator('[data-astep-seq="702"]');
        await step.locator(".astep-head").click();
        await expect(step).toContainText("[files: edited '/files/agent/fares.csv' (+2 -1)]");
        await expect(step.locator(".stedits")).toHaveCount(0);
        await page.close();
        expect(errors).toEqual([]);
    });
}

// --- an edits row's file name opens the files panel at that file (FILE_ATTACHMENTS.md, "Opening a changed file from its edits row") ---

test("edits row: Cmd or Ctrl-click on a file name opens the files panel at the file's folder with its row marked; a plain click does not", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
    await emitEditsStep(page, 703, { files: [{ path: "agent/out.json", change: "edited", before: 600, after: 700, stat: "binary" }] });
    const step = page.locator('[data-astep-seq="703"]');
    await step.locator(".astep-head").click();
    await step.locator(".stedits-head").click();
    const name = step.locator(".stedits-path");
    await name.click();
    await expect(page.locator(".fp")).toHaveCount(0);
    await name.click({ modifiers: ["ControlOrMeta"] });
    await expect(page.locator(".fp-row.fp-target .fp-name")).toHaveText("out.json");
    await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
    await expect(page.locator(".fp-row", { hasText: "out.json" })).toBeFocused();
    await page.close();
    expect(errors).toEqual([]);
});

// --- the "go to" mark ends when the person acts, and a cleared selection leaves no row looking selected ---

/** What `name`'s row draws: the fill and the outline of the row, its wrap and its cells, and how visible its `⋮` is. An outline that is not drawn is "none". */
const rowLook = (page, name) => page.locator(".fp-body [data-sel]", { hasText: name }).evaluate((row) => {
    const of = (el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.outlineStyle === "none" ? "none" : `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}`]; };
    const wrap = row.parentElement.closest(".fp-row-wrap, .fp-tilewrap") ?? row;
    return [...[row, wrap, ...row.querySelectorAll(":scope > td")].map(of), getComputedStyle(wrap.querySelector(".fp-more-btn")).opacity];
});

for (const mode of ["tree", "list", "grid"]) {
    test(`files panel, ${mode}: after X, Escape or a click on empty space the file a "go to" marked looks like any other row`, async () => {
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
        await page.evaluate((k) => globalThis.__chatFake.setFiles(k, [{ name: "agent", children: [
            { name: "other.csv", size: 10, mtimeMs: 1 },
            { name: "report.csv", size: 24, mtimeMs: 1, preview: { text: "airline,price\nTP,112\n" } },
        ] }]), POINTERS);
        const reply = await emitFileReply(page, "Saved [the report](/files/agent/report.csv) for you.");
        const link = reply.locator("span.md-file");
        const viewer = page.getByRole("dialog", { name: "File report.csv" });
        const goTo = async () => {
            await link.click();
            await expect(viewer).toContainText("TP");
            await page.keyboard.press("Escape");
            await expect(viewer).toHaveCount(0);
        };
        await goTo();
        await page.locator(`[aria-label="${mode[0].toUpperCase()}${mode.slice(1)} view"]`).click();
        const row = page.locator(".fp-body [data-sel]", { hasText: "report.csv" });
        const marked = page.locator(".fp-body .fp-target");
        const bar = page.locator(".fp-selcount");
        await expect(marked).toHaveCount(1);
        const plain = async (why) => {
            await page.mouse.move(0, 0);
            // Both rows are read on every try: the other row's `⋮` may still be fading out when the pointer leaves it.
            await expect.poll(async () => {
                const [cleared, other] = [await rowLook(page, "report.csv"), await rowLook(page, "other.csv")];
                return JSON.stringify(cleared) === JSON.stringify(other) ? "same" : JSON.stringify({ cleared, other });
            }, why).toBe("same");
        };
        expect(await rowLook(page, "report.csv"), "positive control: the mark is drawn").not.toEqual(await rowLook(page, "other.csv"));

        // X
        await row.click();
        await expect(bar).toHaveText("1 selected");
        await page.getByRole("button", { name: "Clear selection" }).click();
        await expect(bar).toHaveCount(0);
        await expect(row).toBeFocused();
        await plain("after X");

        // Escape, from the keyboard: the arrows go on from the row, and the next key brings its ring back
        await row.click();
        await page.keyboard.press("Escape");
        await expect(bar).toHaveCount(0);
        await expect(row).toBeFocused();
        await plain("after Escape");
        await page.keyboard.press("a");
        await expect(row).toHaveCSS("outline-style", "solid");
        await expect(row).toHaveCSS("outline-width", "2px");
        await expect.poll(async () => (await rowLook(page, "report.csv")).at(-1), "the ⋮ comes back with the ring").toBe("1");

        // a pointer on a cleared row still brings its ⋮
        await row.click();
        await page.keyboard.press("Escape");
        await plain("after Escape again");
        await row.hover();
        await expect.poll(async () => (await rowLook(page, "report.csv")).at(-1)).toBe("1");

        // a cleared row that is clicked again keeps its ⋮ when the pointer leaves, as any selected row does
        const dots = async (name) => (await rowLook(page, name)).at(-1);
        for (const name of ["report.csv", "other.csv"]) {
            await page.locator(".fp-body [data-sel]", { hasText: name }).click();
            await page.keyboard.press("Escape");
            await expect(bar).toHaveCount(0);
            await page.mouse.move(0, 0);
            await expect.poll(() => dots(name), `${name}: hidden once cleared`).toBe("0");
            await page.locator(".fp-body [data-sel]", { hasText: name }).click();
            await expect(bar).toHaveText("1 selected");
            await page.mouse.move(0, 0);
            await expect(page.locator(".fp-body [data-quiet]")).toHaveCount(0);
            await expect.poll(() => dots(name), `${name}: selected again`).toBe("1");
        }
        await page.keyboard.press("Escape");
        await expect(bar).toHaveCount(0);

        // Escape with nothing selected, on a row only marked
        await goTo();
        await expect(marked).toHaveCount(1);
        await expect(row).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(marked).toHaveCount(0);
        await plain("after Escape with nothing selected");

        // a click on the empty space below the files
        await goTo();
        await expect(marked).toHaveCount(1);
        await page.locator(".fp-body [data-sel]", { hasText: "other.csv" }).click();
        await expect(bar).toHaveText("1 selected");
        const body = page.locator(".fp-body");
        const box = await body.boundingBox();
        await body.click({ position: { x: box.width / 2, y: box.height - 8 } });
        await expect(bar).toHaveCount(0);
        await expect(marked).toHaveCount(0);
        await plain("after a click on empty space");

        await page.close();
        expect(errors).toEqual([]);
    });
}

// --- a file link in a model reply opens the files panel at that file (LINKS.md, "Slice 4a") ---
// The reply is the model's own result on the pointers session; the files are the fake host's `/files/` tree.

/** The model's reply on the pointers session, as a finished turn: `summary` is its Markdown. */
async function emitFileReply(page, summary) {
    await page.evaluate(([k, summary]) => {
        const hash = k.split(":")[1];
        globalThis.__chatFake.emit(k, { kind: "agent-result", id: `${hash}-filelinks`, ts: Date.now(), save: true, session: { hash, turn: 9 }, steps: 9, hitCap: false, summary });
    }, [POINTERS, summary]);
    return page.locator(".msg.asst").last();
}
/** A label long enough to wrap at every width this is run at. */
const LONG_LABEL = "the fares table for every airline and every route of the whole quarter, with the fees and the taxes kept apart from the base price so that the totals can be checked by hand against the statements";
const FILE_LINK_WIDTHS = [
    { name: "390px phone", viewport: PHONE, touch: true },
    { name: "460px phone", viewport: { width: 460, height: 844 }, touch: true },
    { name: "desktop", viewport: DESKTOP, touch: false },
];

for (const { name, viewport, touch } of FILE_LINK_WIDTHS) {
    const openPointers = () => open(viewport, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD, touch);
    const press = (locator) => touch ? locator.tap() : locator.click();

    test(`file link, ${name}: it is a button, and pressing it opens the files panel at the file, its row marked and its preview open`, async () => {
        const { page, errors } = await openPointers();
        await page.evaluate((k) => globalThis.__chatFake.setFiles(k, [{ name: "agent", children: [
            { name: "other.csv", size: 10, mtimeMs: 1 },
            { name: "report.csv", size: 24, mtimeMs: 1, preview: { text: "airline,price\nTP,112\n" } },
        ] }]), POINTERS);
        const reply = await emitFileReply(page, "Saved [the report](/files/agent/report.csv) for you.");
        const link = reply.locator("span.md-link.md-file");
        await expect(link).toHaveText("the report");
        await expect(page.locator(".fp")).toHaveCount(0);
        await press(link);
        await expect(page.locator(".fp-row.fp-target .fp-name")).toHaveText("report.csv");
        await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
        const preview = page.getByRole("dialog", { name: "File report.csv" });
        await expect(preview).toContainText("TP");
        await expect(preview).toContainText("112");
        await page.close();
        expect(errors).toEqual([]);
    });

    test(`file link, ${name}: a label too long for the line goes on from the start edge and widens nothing`, async () => {
        const { page, errors } = await openPointers();
        const reply = await emitFileReply(page, `Saved [out](/files/agent/out.json), and here is [${LONG_LABEL}](/files/agent/data.csv) too.`);
        const link = reply.locator("span.md-file").nth(1);
        await expect(link).toHaveText(LONG_LABEL);
        const drawn = await link.evaluate((el) => {
            // every box from the link up to the root that scrolls or spills sideways
            const spills = [];
            for (let n = el.parentElement; n; n = n.parentElement) if (n.clientWidth && n.scrollWidth > n.clientWidth) spills.push(`${n.tagName}.${n.className} ${n.scrollWidth}>${n.clientWidth}`);
            const text = document.createRange();
            text.selectNodeContents(el);
            const rects = [...text.getClientRects()];   // one box per drawn line of the label
            return { lefts: [...new Set(rects.slice(1).map((r) => Math.round(r.left)))], edge: Math.round(el.parentElement.getBoundingClientRect().left), lines: rects.length, right: Math.max(...rects.map((r) => r.right)), width: document.documentElement.clientWidth, spills };
        });
        expect(drawn.lines, "the label wraps: one box per line").toBeGreaterThan(1);
        expect(drawn.lefts, "every line after the first starts at the paragraph's own edge").toEqual([drawn.edge]);
        expect(drawn.right).toBeLessThanOrEqual(drawn.width);
        expect(drawn.spills).toEqual([]);
        await page.close();
        expect(errors).toEqual([]);
    });

    test(`file link, ${name}: a folder that does not exist lists the nearest one and says the file is not there`, async () => {
        const { page, errors } = await openPointers();
        const reply = await emitFileReply(page, "Saved [the report](/files/agent/nope/deeper/missing.csv).");
        await press(reply.locator("span.md-file"));
        await expect(page.locator(".fp").getByText("No file named missing.csv is listed here.")).toBeVisible();
        await expect(page.locator(".fp-crumb[aria-current=location]")).toHaveText("agent");
        await expect(page.locator(".fp-row", { hasText: "out.json" })).toBeVisible();
        await expect(page.locator(".fp-row.fp-target")).toHaveCount(0);
        await page.close();
        expect(errors).toEqual([]);
    });
}

test("file link: hovering shows the decoded path in the panel's tooltip, Markdown and HTML in a name as literal text", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
    const reply = await emitFileReply(page, "See [spaced](/files/agent/a%20b.txt) and [marked](/files/agent/**x**%20%3Cb%3Ex%3Cb%3E.txt).");
    const links = reply.locator("span.md-file");
    await expect(links).toHaveText(["spaced", "marked"]);
    const tip = page.locator(".tt-layer");
    // A hovered tip is dropped when the page scrolls, as a new reply's arrival does: move off and hover again until it holds.
    const hoverShows = (link, path) => expect(async () => {
        await page.mouse.move(0, 0);
        await link.hover();
        await expect(tip).toBeVisible({ timeout: 500 });
        await expect(tip).toHaveText(path, { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await hoverShows(links.nth(0), "/files/agent/a b.txt");
    await hoverShows(links.nth(1), "/files/agent/**x** <b>x<b>.txt");
    await expect(tip.locator("*"), "set as text: no element is made of it").toHaveCount(0);
    await expect(links.nth(1)).not.toHaveAttribute("title");
    await page.close();
    expect(errors).toEqual([]);
});

test("file link: Tab reaches it and Enter opens the files panel at the file", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
    const reply = await emitFileReply(page, "Saved [the output](/files/agent/out.json).");
    const link = reply.locator("span.md-file");
    await expect(link).toBeVisible();
    // Tab from the top of the page until the link has the focus; the bound is well past what the page holds.
    let reached = false;
    for (let i = 0; i < 200 && !reached; i++) {
        await page.keyboard.press("Tab");
        reached = await link.evaluate((el) => el === document.activeElement);
    }
    expect(reached, "Tab reaches the file link").toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator(".fp-row.fp-target .fp-name")).toHaveText("out.json");
    await expect(page.getByRole("dialog", { name: "File out.json" })).toBeVisible();
    await page.close();
    expect(errors).toEqual([]);
});

for (const [size, name] of [[PHONE, "phone"], [DESKTOP, "desktop"]]) {
    test(`file link: a label too long for its line wraps with the sentence around it (${name})`, async () => {
        const { page, errors } = await open(size, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
        const words = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" "), unbroken = "quarterly_revenue_".repeat(12) + "final.csv";
        const reply = await emitFileReply(page, `Here is [${words}](/files/agent/out.json) too.\n\nSaved [${unbroken}](/files/agent/out.json).`);
        await expect(reply.locator("span.md-file")).toHaveCount(2);
        /** Where a link's first and last lines lie, and the text before and after it, each by its box. */
        const boxes = (i) => reply.locator("span.md-file").nth(i).evaluate((el) => {
            const at = (n) => { const r = document.createRange(); r.selectNodeContents(n); const c = [...r.getClientRects()]; return { first: c[0], last: c[c.length - 1] }; };
            const own = [...el.getClientRects()], mid = (r) => r.top + r.height / 2;
            const before = at(el.previousSibling).last, after = at(el.nextSibling).first;
            return { lines: own.length, startsBeside: Math.abs(mid(before) - mid(own[0])) < 4 && own[0].left >= before.right - 1,
                endsBeside: Math.abs(mid(after) - mid(own[own.length - 1])) < 4 && after.left >= own[own.length - 1].right - 1,
                inside: own.every((r) => r.right <= el.parentElement.getBoundingClientRect().right + 1) };
        });
        const long = await boxes(0);
        expect(long.lines).toBeGreaterThan(1);
        expect(long, "it starts on the line of the word before it and the sentence goes on after its last word").toMatchObject({ startsBeside: true, endsBeside: true, inside: true });
        const name = await boxes(1);
        expect(name.lines).toBeGreaterThan(1);
        expect(name, "the full stop stays beside the end of a name with no spaces").toMatchObject({ endsBeside: true, inside: true });
        await page.close();
        expect(errors).toEqual([]);
    });
}

test("file link: Space opens it when the key comes up, and does not scroll the page", async () => {
    const { page, errors } = await open(PHONE, `#s=${encodeURIComponent(POINTERS)}`, ORDINARY_FOLD);
    const filler = Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join("\n\n");
    const reply = await emitFileReply(page, `Saved [the output](/files/agent/out.json).\n\n${filler}`);
    const link = reply.locator("span.md-file"), opened = page.getByRole("dialog", { name: "File out.json" });
    // A new reply holds the transcript at its end, where no key can scroll it further: wheel up to let go of the end first.
    const body = page.locator(".chat-transcript"), room = () => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
    /** Where the link is once it has not moved for 15 frames running; rejects if it is still moving after 600. A scroll a
     *  key starts is under way by the next frame. */
    const settled = () => link.evaluate((el) => new Promise((done, fail) => {
        let last = NaN, still = 0, frames = 0;
        const look = () => {
            const y = el.getBoundingClientRect().top;
            still = y === last ? still + 1 : 0;
            last = y;
            if (still >= 15) done(y);
            else if (++frames >= 600) fail(new Error(`the link never came to rest: still moving after ${frames} frames, last at ${y}px`));
            else requestAnimationFrame(look);
        };
        look();
    }));
    // The page glides down to a new reply. A wheel turned during the glide stops short of the top by the glide's last step.
    await settled();
    await body.hover();
    await page.mouse.wheel(0, -10_000);
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
    await link.scrollIntoViewIfNeeded();
    // control: with the focus on plain text of the same reply, Space does scroll, and `settled` sees it
    let was = await settled();
    await reply.locator("p").first().evaluate((el) => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    await page.keyboard.press("Space");
    await expect.poll(async () => Math.abs((await settled()) - was), { message: "Space scrolls the page from plain text" }).toBeGreaterThan(100);
    await link.scrollIntoViewIfNeeded();
    await link.focus();
    was = await settled();
    expect(await room(), "there is room below for Space to scroll into").toBeGreaterThan(100);
    await page.keyboard.down("Space");
    expect(await settled()).toBe(was);
    await expect(opened).toHaveCount(0);
    await page.keyboard.up("Space");
    await expect(opened).toBeVisible();
    await page.close();
    expect(errors).toEqual([]);
});

// --- a detached task's ask on the chat page draws the cell's code around the call ---

test("a detached task's ask that carries a site draws the excerpt with the call marked, and the toggle shows and hides the whole cell", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, ORDINARY_FOLD);
    const call = "ml.sh.run(['git', 'status'])";
    const code = ["import os", "a = 1", "b = 2", `r = await ${call}`, "c = 3", "d = 4", "print(r)"].join("\n");
    await raiseDeckAsk(page, 1, "t1", { code, site: { line: 4, col: 10, endLine: 4, endCol: 10 + call.length } });
    const excerpt = page.locator(".task-ask-deck .task-ask-card .task-ask-excerpt");
    await expect(excerpt).toHaveCount(1);
    await expect.poll(() => excerpt.locator(".site-box").evaluateAll((els) => els.map((e) => e.textContent).join(""))).toBe(call);
    await expect(excerpt.locator(".cline")).toHaveCount(5);
    await expect(excerpt.getByText("import os")).toHaveCount(0);
    const toggle = page.locator(".task-ask-card").getByRole("button", { name: "Show the whole cell", exact: true });
    await toggle.click();
    await expect(excerpt.locator(".cline")).toHaveCount(7);
    await expect(excerpt.getByText("import os")).toHaveCount(1);
    await expect.poll(() => excerpt.locator(".site-box").evaluateAll((els) => els.map((e) => e.textContent).join(""))).toBe(call);
    await page.locator(".task-ask-card").getByRole("button", { name: "Hide the whole cell", exact: true }).click();
    await expect(excerpt.locator(".cline")).toHaveCount(5);
    expect(errors, "no page errors").toEqual([]);
    await page.close();
});

// --- the search page: a device that could not answer (#2829) ---

const UNANSWERED = (name) => `${name} could not answer, so its older sessions are missing here. Try again`;
/** The runtime's own words for the failure, which the page is not to show. */
const RUNTIME_ERROR = "index-blew-up-7f3a";

/** The search page over the demo world, without the runtimes in `without`, and with `sessions.list` and
 *  `sessions.search` refused by every runtime named in `__down` (with `__laterOnly`, only past the first page). */
async function openSearch({ down = [], without = [], viewport = DESKTOP, touch = false } = {}) {
    const { page, errors } = await open(viewport, "", null, touch);
    await page.evaluate(({ down, without, message }) => {
        const fake = globalThis.__chatFake;
        for (const id of without) fake.removeRuntime(id);
        globalThis.__down = new Set(down);
        const refuse = (c) => (globalThis.__down.has(c.runtime) && (!globalThis.__laterOnly || c.before != null) ? { ok: false, error: { code: "unavailable", message } } : undefined);
        fake.handlers["sessions.list"] = refuse;
        fake.handlers["sessions.search"] = refuse;
    }, { down, without, message: RUNTIME_ERROR });
    await page.evaluate(() => { location.hash = "#/search"; });
    const search = page.locator(".chat-search");
    await expect(search.locator("input")).toBeVisible();
    return {
        page, errors, search,
        input: search.locator("input"),
        notes: search.locator(".chat-search-unanswered p"),
        retry: search.getByRole("button", { name: "Try again" }),
        rows: search.locator(".chat-search-row"),
        empty: search.locator(".chat-search-empty:not(.chat-wait)"),
        label: search.locator(".chat-search-label"),
    };
}
/** A session only `runtime`'s archive holds, so it is on the page only if that runtime answered. */
const archived = (page, runtime, hash, title, lastTs = 1000) => page.evaluate(({ runtime, hash, title, lastTs }) => {
    globalThis.__chatFake.archive.set(`${runtime}:${hash}`, { summary: { id: { runtime, hash }, kind: "chat", status: "done", createdTs: lastTs, lastTs, title, pendingApprovals: 0, saved: true }, events: [] });
}, { runtime, hash, title, lastTs });
/** Hold the answer to every list or search command matching `match` until `__release()`; `__answered` counts the rest. */
const holdAnswers = (page, match) => page.evaluate((match) => {
    const fake = globalThis.__chatFake, send = fake.send.bind(fake);
    globalThis.__held = [];
    globalThis.__answered = [];
    globalThis.__release = () => { for (const go of globalThis.__held.splice(0)) go(); };
    fake.send = async (c, o) => {
        const r = await send(c, o);
        if (!c.type.startsWith("sessions.")) return r;
        if (Object.entries(match).every(([k, v]) => c[k] === v)) await new Promise((go) => globalThis.__held.push(go));
        else globalThis.__answered.push(c.runtime);
        return r;
    };
}, match);
/** Two frames, for what an answer just delivered to be drawn: the absence asserted after it is then about that draw. */
const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
/** Do `act` and say how many of the unanswered notes the FIRST redraw after it still holds. */
const notesAtFirstRedraw = (page, act) => page.evaluate((act) => new Promise((resolve) => {
    const root = document.querySelector(".chat-search");
    new MutationObserver((_, o) => { o.disconnect(); resolve(root.querySelectorAll(".chat-search-unanswered p").length); }).observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    if (act.type !== undefined) {
        const input = root.querySelector("input");
        input.value = act.type;
        input.dispatchEvent(new Event("input", { bubbles: true }));
    } else [...root.querySelectorAll(".chat-search-devices button")].find((b) => b.textContent === act.chip).click();
}), act);
const searches = async (page) => (await commands(page)).filter((c) => c.type === "sessions.search" || c.type === "sessions.list");

test("search: one device of two cannot answer, its name is shown and the other's results stay", async () => {
    const { page, errors, search, input, notes, rows, label } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await input.fill("gluten");
    await expect(notes).toHaveText([UNANSWERED("Lab box")]);
    await expect(rows).toHaveCount(2);
    await expect(label).toHaveText("2 matches");
    await expect(search).not.toContainText(RUNTIME_ERROR);
    await expect(page.locator(".chat")).not.toContainText(RUNTIME_ERROR);
    // Above the results: the note's box ends before the first row's begins.
    const [note, first] = [await notes.boundingBox(), await rows.first().boundingBox()];
    expect(note.y + note.height).toBeLessThanOrEqual(first.y);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: the only device asked cannot answer, and neither \"Nothing matches\" nor \"0 matches\" is drawn", async () => {
    const { page, errors, search, input, notes, empty, label } = await openSearch({ down: ["laptop"], without: ["lab-box", "desk-pc"] });
    await input.fill("zzqq");
    await expect(notes).toHaveText([UNANSWERED("Work laptop")]);
    await expect(search.locator(".chat-wait")).toHaveCount(0);
    await expect(empty).toHaveCount(0);
    await expect(label).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: \"Nothing matches\" waits until every device asked has answered", async () => {
    const { page, errors, input, empty } = await openSearch({ without: ["desk-pc"] });
    await holdAnswers(page, { type: "sessions.search", runtime: "lab-box" });
    await input.fill("zzqq");
    await expect.poll(() => page.evaluate(() => globalThis.__held.length)).toBe(1);
    await expect.poll(() => page.evaluate(() => globalThis.__answered.includes("laptop"))).toBe(true);
    await drawn(page);
    expect(await empty.count()).toBe(0);
    await page.evaluate(() => globalThis.__release());
    await expect(empty).toHaveText("Nothing matches “zzqq”.");
    expect(errors).toEqual([]);
    await page.close();
});

for (const [after, first, down] of [["a query a device could not answer", "gluten", ["lab-box"]], ["a query with no matches", "zzqq", []]]) {
    test(`search: after ${after}, no draw says anything of the next query before a device answers it`, async () => {
        const { page, errors, input, notes, empty } = await openSearch({ down, without: ["desk-pc"] });
        await input.fill(first);
        await expect(down.length ? notes : empty).toHaveCount(1);
        await holdAnswers(page, { type: "sessions.search" });
        // Every draw is read, also one that the next draw replaces at once.
        await page.evaluate(() => {
            globalThis.__said = []; globalThis.__draws = 0;
            const root = document.querySelector(".chat-search"), box = root.querySelector("input");
            new MutationObserver(() => {
                if (box.value !== "qqxx") return;
                globalThis.__draws++;
                for (const el of root.querySelectorAll(".chat-search-unanswered p, .chat-search-empty:not(.chat-wait)")) globalThis.__said.push(el.textContent);
            }).observe(root, { childList: true, subtree: true, characterData: true });
        });
        await input.fill("qqxx");
        await expect.poll(() => page.evaluate(() => globalThis.__held.length)).toBe(2);
        await drawn(page);
        expect(await page.evaluate(() => globalThis.__draws), "control: the draws were read").toBeGreaterThan(0);
        expect(await page.evaluate(() => globalThis.__said)).toEqual([]);
        await page.evaluate(() => globalThis.__release());
        await expect(empty).toHaveText(down.length ? "No matches on the devices that answered." : "Nothing matches “qqxx”.");
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("search: trying again asks that device alone, and the note goes when it answers", async () => {
    const { page, errors, input, notes, retry, rows } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await archived(page, "lab-box", "0abc0001", "Gluten on the lab box");
    await input.fill("gluten");
    await expect(notes).toHaveCount(1);
    await expect(rows).toHaveCount(2);
    const before = (await searches(page)).length;
    await holdAnswers(page, { runtime: "lab-box" });
    await page.evaluate(() => globalThis.__down.clear());
    await retry.click();
    // The note stays until the answer is in.
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await expect(notes).toHaveCount(1);
    await page.evaluate(() => globalThis.__release());
    await expect(notes).toHaveCount(0);
    await expect(rows).toHaveCount(3);
    expect((await searches(page)).slice(before)).toEqual([{ type: "sessions.search", runtime: "lab-box", query: "gluten", limit: 40 }]);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: Try again pressed twice asks once", async () => {
    const { page, errors, input, notes, retry } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await input.fill("gluten");
    await expect(notes).toHaveCount(1);
    const before = (await searches(page)).length;
    await holdAnswers(page, { runtime: "lab-box" });
    await page.evaluate(() => globalThis.__down.clear());
    // Twice before the page can draw, then once more after it has.
    await retry.evaluate((b) => { b.click(); b.click(); });
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    await retry.click({ force: true });
    await expect.poll(() => page.evaluate(() => globalThis.__held.length)).toBeGreaterThan(0);
    await page.evaluate(() => globalThis.__release());
    await expect(notes).toHaveCount(0);
    expect((await searches(page)).length - before).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: a later page that fails keeps the results already shown, and trying again continues from there", async () => {
    const { page, errors, search, input, notes, retry, rows } = await openSearch({ down: ["laptop"], without: ["lab-box", "desk-pc"] });
    await page.evaluate(() => { globalThis.__laterOnly = true; });
    for (let i = 0; i < 60; i++) await archived(page, "laptop", `0abc${1000 + i}`, `zzqq ${i}`, 1000 + i);
    await input.fill("zzqq");
    const toEnd = () => search.locator(".chat-sheet-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(async () => { await toEnd(); expect(await notes.count()).toBe(1); }).toPass();
    await expect(rows).toHaveCount(40);
    const failed = (await searches(page)).at(-1);
    expect(failed.before).toBe(1020);
    const before = (await searches(page)).length;
    await page.evaluate(() => globalThis.__down.clear());
    await retry.click();
    await expect(notes).toHaveCount(0);
    await expect(async () => { await toEnd(); expect(await rows.count()).toBe(60); }).toPass();
    expect((await searches(page)).slice(before)).toEqual([failed]);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: a new query or another device filter drops the note of the old one", async () => {
    const { page, errors, input, notes, rows } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await input.fill("gluten");
    await expect(notes).toHaveCount(1);
    await page.evaluate(() => globalThis.__down.clear());
    // Gone at the first redraw, before the typing has paused and anything is asked.
    expect(await notesAtFirstRedraw(page, { type: "glute" })).toBe(0);
    await expect.poll(async () => (await searches(page)).some((c) => c.query === "glute" && c.runtime === "lab-box")).toBe(true);
    await expect(rows).toHaveCount(2);
    await expect(notes).toHaveCount(0);
    await page.evaluate(() => globalThis.__down.add("lab-box"));
    await input.fill("sourdough");
    await expect(notes).toHaveCount(1);
    await page.evaluate(() => globalThis.__down.clear());
    expect(await notesAtFirstRedraw(page, { chip: "Work laptop" })).toBe(0);
    const before = (await searches(page)).length;
    expect(await notesAtFirstRedraw(page, { chip: "All devices" })).toBe(0);
    await expect.poll(async () => (await searches(page)).slice(before).some((c) => c.runtime === "lab-box")).toBe(true);
    await drawn(page);
    expect(await notes.count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: an answer that arrives after the query changed brings back no note and no results", async () => {
    const { page, errors, input, notes, rows, empty } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await holdAnswers(page, { query: "gluten" });
    await input.fill("gluten");
    await expect.poll(() => page.evaluate(() => globalThis.__held.length)).toBe(2);
    await page.evaluate(() => globalThis.__down.clear());
    await input.fill("zzqq");
    await expect(empty).toHaveText("Nothing matches “zzqq”.");
    await page.evaluate(() => globalThis.__release());
    await drawn(page);
    expect(await notes.count()).toBe(0);
    expect(await rows.count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: a device's name in the note is text, never markup", async () => {
    const name = "<img src=x onerror=\"globalThis.__ran=1\"><b>Lab</b>";
    const { page, errors, input, notes } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await page.evaluate((name) => globalThis.__chatFake.setRuntime("lab-box", { name }), name);
    await input.fill("gluten");
    await expect(notes).toHaveText([UNANSWERED(name)]);
    await expect(notes.locator("img, b")).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.__ran)).toBeUndefined();
    expect(errors).toEqual([]);
    await page.close();
});

test("search: nothing found and one device of two cannot answer says no matches on the devices that answered", async () => {
    const { page, errors, input, notes, empty, label } = await openSearch({ down: ["lab-box"], without: ["desk-pc"] });
    await input.fill("zzqq");
    await expect(notes).toHaveText([UNANSWERED("Lab box")]);
    await expect(empty).toHaveText("No matches on the devices that answered.");
    await expect(label).toHaveCount(0);
    // The sentence stands as far under the card as the count of matches would.
    const card = await notes.last().boundingBox(), said = await empty.boundingBox();
    expect(said.y - (card.y + card.height)).toBeGreaterThan(20);
    expect(errors).toEqual([]);
    await page.close();
});

test("list: a device that cannot answer is named, and the sessions already held stay", async () => {
    const { page, errors, search, notes, rows, label, empty } = await openSearch({ down: ["laptop"] });
    const toEnd = () => search.locator(".chat-sheet-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(async () => { await toEnd(); expect(await notes.count()).toBe(1); }).toPass();
    await expect(notes).toHaveText([UNANSWERED("Work laptop")]);
    await expect(async () => { await toEnd(); expect(await rows.count()).toBe(56); }).toPass();
    await expect(label).toHaveText("Recent");
    await expect(empty).toHaveCount(0);
    expect((await searches(page)).every((c) => c.type === "sessions.list")).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

for (const [kind, viewport, touch, min] of [["a mouse", DESKTOP, false, 24], ["touch", PHONE, true, 44]]) {
    test(`search: Try again is reached by keyboard, shows its focus and is at least ${min}px for ${kind}${touch ? " @mobile" : ""}`, async () => {
        const { page, errors, input, notes, retry } = await openSearch({ down: ["lab-box"], without: ["desk-pc"], viewport, touch });
        await input.fill("gluten");
        await expect(notes).toHaveCount(1);
        const box = await retry.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(min);
        expect(box.width).toBeGreaterThanOrEqual(min);
        // The whole of that box takes the press: nothing lies over its corners.
        expect(await retry.evaluate((b) => {
            const r = b.getBoundingClientRect();
            return [[r.left + 6, r.top + 1], [r.right - 6, r.top + 1], [r.left + 6, r.bottom - 1], [r.right - 6, r.bottom - 1]].every(([x, y]) => b.contains(document.elementFromPoint(x, y)));
        })).toBe(true);
        await input.focus();
        const focused = () => retry.evaluate((b) => document.activeElement === b);
        for (let i = 0; i < 20 && !(await focused()); i++) await page.keyboard.press("Tab");
        expect(await focused()).toBe(true);
        expect(await retry.evaluate((b) => { const s = getComputedStyle(b); return `${s.outlineStyle} ${s.outlineWidth}`; })).toBe("solid 2px");
        await page.evaluate(() => globalThis.__down.clear());
        await page.keyboard.press("Enter");
        await expect(notes).toHaveCount(0);
        expect(errors).toEqual([]);
        await page.close();
    });
}

// --- the search page: a device that was never asked (#2830) ---

const OFFLINE = (name) => `${name} is offline, so its older sessions are missing here.`;
const NOT_ALLOWED = (name) => `This device isn't allowed to read the sessions on ${name}, so they are missing here.`;
/** Change what the page knows of one runtime (`online`, `grants`). */
const setRuntime = (page, id, patch) => page.evaluate(({ id, patch }) => globalThis.__chatFake.setRuntime(id, patch), { id, patch });

test("search: an offline device is named once something is typed, the others' results stay, and the line goes when it is back", async () => {
    const { page, errors, search, input, rows } = await openSearch({ without: ["lab-box", "desk-pc"] });
    const lines = search.locator(".chat-search-unasked p");
    await expect(rows.first()).toBeVisible();
    await expect(lines, "the recent list claims nothing about a device").toHaveCount(0);
    await input.fill("gluten");
    await expect(lines).toHaveText([OFFLINE("Old Mac")]);
    await expect(rows).toHaveCount(2);
    await setRuntime(page, "old-mac", { online: true });
    await expect(lines).toHaveCount(0);
    await expect.poll(async () => (await searches(page)).some((c) => c.runtime === "old-mac"), { message: "and it is asked" }).toBe(true);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: the only device is offline, and neither \"Nothing matches\" nor \"0 matches\" is drawn", async () => {
    const { page, errors, search, input, empty, label } = await openSearch({ without: ["laptop", "lab-box", "desk-pc"] });
    // Asked and answered with nothing first: before the query has settled neither sentence could be drawn at all.
    await setRuntime(page, "old-mac", { online: true });
    await input.fill("zzqq");
    await expect(empty).toBeVisible();
    await setRuntime(page, "old-mac", { online: false });
    await expect(search.locator(".chat-search-unasked p")).toHaveText([OFFLINE("Old Mac")]);
    await drawn(page);
    expect([await empty.count(), await label.count()]).toEqual([0, 0]);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: several offline devices share one line", async () => {
    const { page, errors, search, input } = await openSearch();
    const lines = search.locator(".chat-search-unasked p");
    await setRuntime(page, "lab-box", { online: false });
    await input.fill("gluten");
    await expect(lines).toHaveText(["Lab box and Old Mac are offline, so their older sessions are missing here."]);
    await setRuntime(page, "desk-pc", { online: false });
    await expect(lines).toHaveText(["Lab box, Desk PC and Old Mac are offline, so their older sessions are missing here."]);
    // The text starts where the results' own label does.
    const left = (l) => l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().left; });
    expect(Math.abs(await left(lines.first()) - await left(search.locator(".chat-search-label")))).toBeLessThan(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: the archive folder note, which says search still finds archived sessions, is not drawn for a device that cannot be asked", async () => {
    const { page, errors, search, input } = await openSearch();
    const note = search.locator(".chat-search-foot");
    await input.fill("gluten");
    await expect(note).toContainText("Search still finds archived sessions.");
    await setRuntime(page, "laptop", { online: false });
    await expect(note).toHaveCount(0);
    await setRuntime(page, "laptop", { online: true });
    await expect(note).toHaveCount(1);
    expect(errors).toEqual([]);
    await page.close();
});

test("search: a device whose sessions this one may not read is named, and picking a device speaks of that one alone", async () => {
    const { page, errors, search, input } = await openSearch({ without: ["desk-pc"] });
    const lines = search.locator(".chat-search-unasked p"), chip = (name) => search.locator(".chat-search-devices").getByRole("button", { name, exact: true });
    await setRuntime(page, "lab-box", { grants: [] });
    await input.fill("gluten");
    await expect.poll(async () => (await lines.allTextContents()).sort()).toEqual([OFFLINE("Old Mac"), NOT_ALLOWED("Lab box")].sort());
    await chip("Work laptop").click();
    await expect(lines).toHaveCount(0);
    await input.fill("");
    await chip("Old Mac").click();
    await expect(lines, "picked, it is named with nothing typed").toHaveText([OFFLINE("Old Mac")]);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the start page's layout with long names: nothing wraps and send stays inside the box ---

for (const [width, vp] of [[390, PHONE], [1100, { width: 1100, height: 800 }]]) {
    test(`the start page at ${width}px with long device, page and model names: one line each, send inside the box @mobile`, async () => {
        const { page, errors } = await open(vp);
        await page.evaluate(() => {
            const f = globalThis.__chatFake;
            f.tabs[0].title = "Quarterly invoice reconciliation dashboard - Acme Finance Portal and then some";
            f.models[0].id = "litellm.example/very-long-model-name-instruct-70b-q4_K_M";
            f.setRuntime("laptop", { name: "The very long named workstation in the back office" });
        });
        // The page asked before the names changed: switch kinds to ask again.
        if (width === 390) await page.locator(".chat-start").click();
        await pickKind(page, "Chat");
        await pickKind(page, "Agent");
        await page.getByRole("button", { name: /^Where it runs/ }).click();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("button", { name: /^Where it runs/ })).toContainText("Quarterly");
        await expect(page.getByRole("button", { name: /^Model:/ })).toContainText("very-long-model");
        await expect(page.getByRole("button", { name: /^Device:/ })).toContainText("very long named");
        const m = await page.evaluate(() => {
            const r = (s) => document.querySelector(s).getBoundingClientRect();
            const oneLine = (s) => [...document.querySelectorAll(s)].map((e) => Math.round(e.getBoundingClientRect().height / (1.6 * parseFloat(getComputedStyle(e).fontSize))));
            const centres = (s) => [...document.querySelectorAll(`${s} > *`)].filter((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).position !== "fixed").map((e) => { const b = e.getBoundingClientRect(); return Math.round(b.top + b.height / 2); });
            const box = r(".chat-start-box"), send = r(".chat-start-send"), tray = r(".chat-start-tray");
            return {
                lines: oneLine(".chat-start-col .tp-pill-text"), foot: centres(".chat-start-foot"), trayRow: centres(".chat-start-tray-row"),
                sendIn: send.left >= box.left && send.right <= box.right && send.top >= box.top && send.bottom <= box.bottom,
                pillsIn: [...document.querySelectorAll(".chat-start-tray .tp-pill")].every((e) => { const b = e.getBoundingClientRect(); return b.left >= tray.left && b.right <= tray.right; }),
                narrower: tray.left > box.left && tray.right < box.right, overflow: document.documentElement.scrollWidth - innerWidth,
            };
        });
        expect(m.lines.length).toBe(3);
        expect(Math.max(...m.lines), `lines of each name: ${m.lines}`).toBeLessThanOrEqual(1);
        for (const row of [m.foot, m.trayRow]) expect(Math.max(...row) - Math.min(...row), `centres: ${row}`).toBeLessThanOrEqual(4);
        expect(m).toMatchObject({ sendIn: true, pillsIn: true, narrower: true, overflow: 0 });
        expect(errors).toEqual([]);
        await page.close();
    });
}

// --- the switch and the box stand still while the tray comes, goes and grows ---

for (const [name, vp] of [["390px", PHONE], ["1100px", { width: 1100, height: 800 }], ["390px with the keyboard up", { width: 390, height: 480 }]]) {
    test(`the start page at ${name}: the switch and the box stay put between Agent and Chat, and as the tray grows @mobile`, async () => {
        const phone = vp.width < 600;
        const { page, errors } = await open(vp, "", null, phone);
        if (phone) await page.locator(".chat-start").first().click();
        await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeVisible();
        await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
        const tops = () => page.evaluate(() => [".chat-start-kind", ".chat-start-box"].map((s) => document.querySelector(s).getBoundingClientRect().top));
        const same = async (was, what) => {
            const now = await tops();
            now.forEach((t, i) => expect(Math.abs(t - was[i]), `${what}: switch and box were at ${was}, now ${now}`).toBeLessThanOrEqual(1));
        };
        // Nothing is out of reach: the last thing under the box can be brought wholly into the window.
        const onScreen = async (sel) => {
            await page.locator(sel).scrollIntoViewIfNeeded();
            const b = await page.locator(sel).boundingBox();
            expect(b.y, `${sel} top`).toBeGreaterThanOrEqual(0);
            expect(b.y + b.height, `${sel} bottom`).toBeLessThanOrEqual(vp.height);
        };
        const agent = await tops();
        await pickKind(page, "Chat");
        await expect(page.locator(".chat-start-tray")).toHaveCount(0);
        await same(agent, "Chat");
        await pickKind(page, "Agent");
        await expect(page.locator(".chat-start-tray")).toBeVisible();
        await same(agent, "Agent again");
        await beforeDetachedResume(page);
        await page.getByRole("button", { name: /^Where it runs/ }).click();
        await page.getByRole("listbox", { name: "Where it runs" }).getByRole("option", { name: "New tab" }).click();
        await expect(page.locator(".chat-pick-url")).toBeVisible();
        await same(agent, "the URL field");
        await onScreen(".chat-pick-url");
        await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", {
            capabilities: { chat: true, agent: true, tabs: true, detached: true, blankStart: { url: "https://pages.example/start.html", granted: false, browser: "Brave", extensionId: "zz9" } },
        }));
        await expect(page.getByRole("button", { name: /New tab needs permission/ })).toBeVisible();
        await same(agent, "the permission notice");
        await onScreen(".chat-start-blocked");
        expect(errors).toEqual([]);
        await page.close();
    });
}

// --- "No tab": what such a run can do, behind the info button beside the picker ---

/** Pick "No tab" on the start page. */
async function pickNoTab(page) {
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.getByRole("option", { name: /^No tab/ }).click();
}
const NO_TAB_INFO = "What a run with no tab can do";

test("the No tab info button opens by keyboard alone, closes on Escape, and is drawn for no other pick", async () => {
    const { page, errors } = await open(DESKTOP);
    const info = page.getByRole("button", { name: NO_TAB_INFO });
    const tip = page.locator(".cursor-tip");
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeVisible();
    await expect(info).toHaveCount(0);
    await pickNoTab(page);
    // The pick closed the list and left focus on the picker: the info button is the next stop.
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeFocused();
    await page.mouse.move(1, 1);
    await page.keyboard.press("Tab");
    await expect(info).toBeFocused();
    await expect(tip).toHaveCount(0);
    for (const key of ["Enter", "Space"]) {
        await page.keyboard.press(key);
        await expect(tip).toContainText("until you bring the session to a tab or approve a page it asks to open.");
        await page.keyboard.press("Escape");
        await expect(tip).toHaveCount(0);
        await expect(info).toBeFocused();
    }
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.getByRole("listbox", { name: "Where it runs" }).getByRole("option", { name: /Your cart/ }).click();
    await expect(info).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("the No tab info button opens by a tap at 390px, a second tap or a tap elsewhere closes it, and it moves nothing @mobile", async () => {
    const { page, errors } = await open(PHONE, "", null, true);
    await page.locator(".chat-start").first().tap();
    await page.getByRole("button", { name: /^Where it runs/ }).tap();
    const tops = () => page.evaluate(() => [".chat-start-kind", ".chat-start-box"].map((s) => document.querySelector(s).getBoundingClientRect().top));
    await expect(page.getByRole("option", { name: /^No tab/ })).toBeVisible();
    const before = await tops();
    await page.getByRole("option", { name: /^No tab/ }).tap();
    const info = page.getByRole("button", { name: NO_TAB_INFO });
    const tip = page.locator(".cursor-tip");
    await expect(info).toBeVisible();
    await expect(tip).toHaveCount(0);
    await info.tap();
    await expect(tip).toContainText("The run starts with no page.");
    const t = await tip.boundingBox();
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.x + t.width).toBeLessThanOrEqual(PHONE.width);
    expect(t.y + t.height).toBeLessThanOrEqual(PHONE.height);
    await info.tap();
    await expect(tip).toHaveCount(0);
    await info.tap();
    await expect(tip).toBeVisible();
    await page.touchscreen.tap(20, PHONE.height - 40);
    await expect(tip).toHaveCount(0);
    // The button takes no room that moves what is above it, and the tray's row stays one line.
    expect(await tops()).toEqual(before);
    const centres = await page.locator(".chat-start-tray-row > *").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).position !== "fixed").map((e) => { const b = e.getBoundingClientRect(); return b.top + b.height / 2; }));
    expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(4);
    const [b, tray] = [await info.boundingBox(), await page.locator(".chat-start-tray").boundingBox()];
    expect(b.width).toBeGreaterThanOrEqual(40);
    expect(b.x + b.width).toBeLessThanOrEqual(tray.x + tray.width);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the start page: what the switch, the model button and the tray draw ---

test("the start page's switch draws the chosen kind apart from the other, and moves that with the choice", async () => {
    const { page, errors } = await open(DESKTOP);
    const paint = () => Promise.all(["Agent", "Chat"].map((name) => page.getByRole("radio", { name }).evaluate((e) => getComputedStyle(e).backgroundColor)));
    await expect(page.getByRole("radio", { name: "Agent" })).toBeChecked();
    const [chosen, other] = await paint();
    expect(chosen).not.toBe(other);
    await pickKind(page, "Chat");
    await page.mouse.move(1, 1);
    await expect.poll(paint).toEqual([other, chosen]);
    // Centred over the box.
    const [kind, box] = [await page.locator(".chat-start-kind").boundingBox(), await page.locator(".chat-start-box").boundingBox()];
    expect(Math.abs((kind.x + kind.width / 2) - (box.x + box.width / 2))).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page's model is a quiet button whose list ends where the button ends", async () => {
    const { page, errors } = await open(DESKTOP);
    const model = page.getByRole("button", { name: /^Model:/ });
    await expect(model).toBeVisible();
    await page.mouse.move(1, 1);
    expect(await model.evaluate((e) => { const c = getComputedStyle(e); return [c.backgroundColor, c.borderTopStyle]; })).toEqual(["rgba(0, 0, 0, 0)", "none"]);
    await model.click();
    const list = page.getByRole("listbox", { name: "Model" });
    await expect(list).toBeVisible();
    await expect.poll(async () => { const [l, b] = [await list.boundingBox(), await model.boundingBox()]; return Math.round(Math.abs((l.x + l.width) - (b.x + b.width))); }).toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
    await page.close();
});

for (const [name, view] of [["wide", DESKTOP], ["phone", PHONE]]) test(`the start page's lists open below their button and leave the written message in sight, ${name}${name === "phone" ? " @mobile" : ""}`, async () => {
    const { page, errors } = await open(view, "", null, view === PHONE);
    if (view === PHONE) await page.locator(".chat-start").first().tap();   // a phone opens on the chat list
    await page.locator(".chat-start-box textarea").fill("What is on this page?");
    for (const pill of [page.locator(".chat-start-tray .tp-pill-tab"), page.getByRole("button", { name: /^Model:/ })]) {
        await pill.click();
        await expect(page.locator(".tp-pop")).toBeVisible();
        const [text, button, list] = [await page.locator(".chat-start-box textarea").boundingBox(), await pill.boundingBox(), await page.locator(".tp-pop").boundingBox()];
        expect(list.y).toBeGreaterThanOrEqual(button.y + button.height);
        expect(list.y).toBeGreaterThanOrEqual(text.y + text.height);
        expect(list.height, "room for a few rows").toBeGreaterThan(150);
        await page.keyboard.press("Escape");
        await expect(page.locator(".tp-pop")).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page's box is drawn over the tray tucked under it, and the tray adds little around its one row", async () => {
    const { page, errors } = await open(DESKTOP);
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeVisible();
    const m = await page.evaluate(() => {
        const box = document.querySelector(".chat-start-box"), tray = document.querySelector(".chat-start-tray");
        const b = box.getBoundingClientRect(), t = tray.getBoundingClientRect(), row = tray.querySelector(".chat-start-tray-row").getBoundingClientRect();
        return { tucked: t.top < b.bottom, onTop: box.contains(document.elementFromPoint(b.left + b.width / 2, b.bottom - 4)), extra: (t.bottom - b.bottom) - row.height };
    });
    expect(m).toMatchObject({ tucked: true, onTop: true });
    expect(m.extra, "what the tray shows beyond its row").toBeLessThanOrEqual(8);
    // The empty box already has room for a few lines.
    const text = await page.locator(".chat-start-box textarea").evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).fontSize));
    expect(text).toBeGreaterThanOrEqual(2.9);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page stands below the top, its switch centred over the box, the tray narrower than it and the foot keeping its height", async () => {
    const { page, errors } = await open(DESKTOP);
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
    const m = await page.evaluate(() => {
        const r = (s) => document.querySelector(s).getBoundingClientRect();
        const start = r(".chat-start-page"), kind = r(".chat-start-kind"), box = r(".chat-start-box"), tray = r(".chat-start-tray");
        return { above: kind.top - start.top, offCentre: Math.abs((kind.left + kind.right) / 2 - (box.left + box.right) / 2), ofBox: kind.width / box.width,
            inLeft: tray.left - box.left, inRight: box.right - tray.right, foot: r(".chat-start-foot").height };
    });
    expect(m.above, "room above the switch").toBeGreaterThan(100);
    expect(m.offCentre).toBeLessThanOrEqual(1);
    // Centred by being its own width there, not by being stretched across the column.
    expect(m.ofBox, "the switch's width as a share of the box's").toBeLessThan(0.5);
    expect(m.inLeft).toBeGreaterThanOrEqual(8);
    expect(m.inRight).toBeGreaterThanOrEqual(8);
    expect(m.foot).toBeGreaterThanOrEqual(32);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page at 390px with long names: attach and send stay round, and the tray's pickers stay inside it @mobile", async () => {
    const { page, errors } = await open(PHONE, "", null, true);
    await page.evaluate(() => {
        const f = globalThis.__chatFake;
        f.tabs[0].title = "Quarterly invoice reconciliation dashboard - Acme Finance Portal";
        f.models[0].id = "qwen3.8-flash-next-extra-long-name-with-a-longer-tail-still:vision";
        f.setRuntime("laptop", { name: "The very long named workstation in the back office" });
    });
    await page.locator(".chat-start").first().tap();
    await expect(page.getByRole("button", { name: /^Where it runs/ })).toContainText("Quarterly");
    await expect(page.getByRole("button", { name: /^Model:/ })).toBeVisible();
    const m = await page.evaluate(() => {
        const r = (e) => e.getBoundingClientRect(), tray = r(document.querySelector(".chat-start-tray"));
        return { squash: [".chat-start-attach", ".chat-start-send"].map((s) => { const b = r(document.querySelector(s)); return b.height - b.width; }),
            past: [...document.querySelectorAll(".chat-start-tray .tp-pill")].map((e) => r(e).right - tray.right) };
    });
    for (const d of m.squash) expect(Math.abs(d), "a round button's height less its width").toBeLessThanOrEqual(1);
    expect(m.past.length).toBe(2);
    for (const d of m.past) expect(d, "a picker past the tray's right edge").toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
    await page.close();
});

test("a new tab's URL box takes its whole line in the tray, and a permission notice beside it does not squeeze it", async () => {
    const { page, errors } = await open(DESKTOP);
    await beforeDetachedResume(page);
    await page.getByRole("button", { name: /^Where it runs/ }).click();
    await page.getByRole("listbox", { name: "Where it runs" }).getByRole("option", { name: "New tab" }).click();
    const url = page.locator(".chat-start-tray .chat-pick-url");
    await expect(url).toBeVisible();
    const share = () => url.evaluate((e) => e.getBoundingClientRect().width / e.parentElement.getBoundingClientRect().width);
    expect(await share(), "the URL box's share of its line").toBeGreaterThan(0.9);
    await page.setViewportSize(PHONE);
    await page.evaluate(() => globalThis.__chatFake.setRuntime("laptop", {
        capabilities: { chat: true, agent: true, tabs: true, blankStart: { url: "https://pages.example/start.html", granted: false, browser: "Brave", extensionId: "zz9" } },
    }));
    await page.locator(".chat-start").first().click();
    await expect(page.getByRole("button", { name: /New tab needs permission/ })).toBeVisible();
    expect(await url.evaluate((e) => e.getBoundingClientRect().width), "beside the notice").toBeGreaterThanOrEqual(180);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page's tray cuts a long page name only when its row is full", async () => {
    const { page, errors } = await open({ width: 1100, height: 800 });
    const title = "Quarterly invoice reconciliation dashboard - Acme Finance";
    await page.evaluate((t) => { globalThis.__chatFake.tabs[0].title = t; }, title);
    await pickKind(page, "Chat");
    await pickKind(page, "Agent");
    const where = page.getByRole("button", { name: /^Where it runs/ });
    await where.click();
    await page.keyboard.press("Escape");
    await expect(where).toContainText(title);
    const name = await where.locator(".tp-pill-text").evaluate((e) => ({ cut: e.scrollWidth > e.clientWidth, width: e.clientWidth }));
    expect(name.width, "wider than the picker's own cap elsewhere").toBeGreaterThan(200);
    expect(name.cut).toBe(false);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page on a phone with its keyboard up starts at the top, and its model button is a finger's size", async () => {
    const { page, errors } = await open({ width: 390, height: 480 }, "", null, true);
    await page.locator(".chat-start").first().tap();
    const model = page.getByRole("button", { name: /^Model:/ });
    await expect(model).toBeVisible();
    const [start, kind] = [await page.locator(".chat-start-page").boundingBox(), await page.locator(".chat-start-kind").boundingBox()];
    expect(kind.y - start.y).toBeLessThanOrEqual(24);
    expect((await model.boundingBox()).height).toBeGreaterThanOrEqual(40);
    expect(errors).toEqual([]);
    await page.close();
});

test("the start page's No tab tip: a second Enter closes it, a click keeps the tip a hover raised, and leaving the button closes it", async () => {
    const { page, errors } = await open(DESKTOP);
    await pickNoTab(page);
    const info = page.getByRole("button", { name: NO_TAB_INFO });
    const tip = page.locator(".cursor-tip");
    await expect(info).toBeVisible();
    await page.mouse.move(1, 1);
    await info.focus();
    await page.keyboard.press("Enter");
    await expect(tip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(tip).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(tip).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(info).not.toBeFocused();
    await expect(tip).toHaveCount(0);
    await info.hover();
    await expect(tip).toBeVisible();
    await info.click();
    await expect(tip).toBeVisible();
    await info.click();
    await expect(tip).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the phone layout: equal margins beside a reserved scrollbar, 44px tap areas, the code sample ---

// A headless browser hides scrollbars, so one with a bar that takes room is launched for the margins.
test("the sheet pages keep equal margins beside the scrollbar's room, scrolling or not @mobile", async () => {
    const barred = await chromium.launch({ channel: "chromium", ignoreDefaultArgs: ["--hide-scrollbars"] });
    try {
        for (const [vp, bar] of [[PHONE, true], [DESKTOP, true], [PHONE, false]]) {
            const page = await barred.newPage({ viewport: vp });
            await page.goto(server.url);
            await page.locator(".chat").waitFor();
            // A bar that takes no room, as an overlay scrollbar and the native app's (chat.css) are.
            if (!bar) await page.addStyleTag({ content: ".view::-webkit-scrollbar { width: 0 !important; }" });
            let bothSides = 0;
            for (const hash of ["#/settings/page", "#/tasks", "#/search", "#/attention"]) {
                // These two are long enough to scroll in the short window; the other two are measured whether or not they do.
                const fills = hash === "#/settings/page" || hash === "#/tasks";
                await page.evaluate((h) => { location.hash = h; }, hash);
                await page.setViewportSize(vp);
                const col = page.locator(".chat-sheet-scroll > .chat-sheet-col");
                await expect(col).toHaveCount(1);
                await col.waitFor();
                const measure = () => col.evaluate((c) => {
                    const v = c.parentElement, a = v.getBoundingClientRect(), b = c.getBoundingClientRect();
                    return { left: b.left - a.left, right: a.right - b.right, bar: v.offsetWidth - v.clientWidth, scrolls: v.scrollHeight > v.clientHeight };
                });
                const seen = [];
                // Very tall, nothing to scroll; very short, something to scroll.
                for (const height of [4000, 320]) {
                    await page.setViewportSize({ width: vp.width, height });
                    if (fills) await expect.poll(async () => (await measure()).scrolls).toBe(height === 320);
                    const m = await measure();
                    const at = `${hash} at ${vp.width}x${height}, ${bar ? "a bar with a width" : "no room for a bar"}: ${JSON.stringify(m)}`;
                    expect(m.bar > 0, at).toBe(bar);
                    expect(Math.abs(m.left - m.right), at).toBeLessThan(0.6);
                    seen.push(m.left);
                    bothSides = m.bar;
                }
                expect(Math.abs(seen[0] - seen[1]), `${hash}: nothing shifts when it starts to scroll: ${seen}`).toBeLessThan(0.6);
            }
            // The transcript is no sheet: it keeps the one side every view does (sidebar.css `.view`), not a second.
            await page.setViewportSize({ width: vp.width, height: 4000 });
            await page.evaluate((id) => { location.hash = `#/s/${encodeURIComponent(id)}`; }, WAITING);
            const transcript = page.locator(".chat-transcript");
            await transcript.waitFor();
            await expect.poll(() => transcript.evaluate((v) => ({ gutter: v.offsetWidth - v.clientWidth, scrolls: v.scrollHeight > v.clientHeight }))).toEqual({ gutter: bothSides / 2, scrolls: false });
            await page.close();
        }
    } finally { await barred.close(); }
});

test("the session info dialog's X, copy and tabs take a 44px tap on touch, drawn as they are @mobile", async () => {
    const drawn = {};
    for (const touch of [false, true]) {
        const { page, errors } = await open(PHONE, `#/s/${encodeURIComponent(WAITING)}/summary/summary`, null, touch);
        await page.locator(".sum-page").waitFor();
        const targets = page.locator(".sum-close, .sum-hash .icon-btn, .sum-tab");
        const count = await targets.count();
        expect(count).toBeGreaterThan(3);
        drawn[touch] = await targets.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
        for (let i = 0; i < count; i++) {
            const probe = await targets.nth(i).evaluate((e) => {
                e.scrollIntoView({ block: "nearest", inline: "center" });
                const r = e.getBoundingClientRect(), cx = r.x + r.width / 2, cy = r.y + r.height / 2;
                // The control's 44px tall area, 44px wide too: every point of it must answer with the control itself.
                const at = (dx, dy) => e.contains(document.elementFromPoint(cx + dx, cy + dy));
                const w = 21.5;
                const span = e.classList.contains("sum-tab")
                    // A tab grows upward only (the strip clips below its line), so its 44px end at its own bottom edge.
                    ? [[-w, r.bottom - cy - 43.5], [w, r.bottom - cy - 43.5], [-w, r.bottom - cy - 0.5], [w, r.bottom - cy - 0.5]]
                    // The copy button grows mostly upward, clear of the tabs under it.
                    : e.closest(".sum-hash")
                        ? [[-21.5, -25.5], [21.5, -25.5], [-21.5, 17], [21.5, 17]]
                        : [[-21.5, -21.5], [21.5, -21.5], [-21.5, 21.5], [21.5, 21.5]];
                return { name: e.getAttribute("aria-label") || e.textContent, own: span.map(([x, y]) => at(x, y)) };
            });
            const at = `${probe.name}, ${touch ? "touch" : "mouse"}: ${probe.own}`;
            if (touch) expect(probe.own, at).toEqual([true, true, true, true]);
            else expect(probe.own.every(Boolean), at).toBe(false);
        }
        expect(errors).toEqual([]);
        await page.context().close();
    }
    expect(drawn[true], "the drawn sizes are a mouse's").toEqual(drawn[false]);
});

test("the Code size sample is padded on every side as the other code blocks are", async () => {
    const { page } = await open(PHONE, "#/settings/page");
    const sample = page.locator(".chat-set-sample");
    await sample.waitFor();
    const pad = await sample.evaluate((e) => { const s = getComputedStyle(e); return { sides: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(parseFloat), em: parseFloat(s.fontSize) }; });
    for (const side of pad.sides) expect(side, JSON.stringify(pad)).toBeCloseTo(0.75 * pad.em, 1);
    await page.close();
});

// --- THE LINE-NUMBER GUTTER UNDER A SIDEWAYS SCROLL: the number cell covers the code that passes beneath it ---
/**
 * Scroll a numbered block sideways as far as `left` says and report what its first rows' number cells look like.
 * Colours are compared as PAINTED, on a canvas: what the cell's background paints alone, against the code surface under
 * the row with the row's own tint over it.
 * @param {import("@playwright/test").Locator} pre the block's `pre.code.numbered`
 * @param {number | "end"} left
 */
const gutterFacts = (pre, left) => pre.evaluate((pre, left) => {
    const code = pre.querySelector("code");
    const scroller = [code, pre].find((e) => e.scrollWidth > e.clientWidth && /auto|scroll/.test(getComputedStyle(e).overflowX));
    if (!scroller) return { scrolled: 0 };
    // The rows measured must be on screen to be hit at all; scrolling them there may move sideways, so that goes second.
    code.querySelector(":scope > .cline").scrollIntoView({ block: "center" });
    scroller.scrollLeft = left === "end" ? scroller.scrollWidth : left;
    const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const paint = (colours) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const c of colours) { ctx.fillStyle = "rgba(0,0,0,0)"; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); }
        return [...ctx.getImageData(0, 0, 1, 1).data];
    };
    const under = [];
    for (let e = code; e; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor;
        under.unshift(c);
        if (paint([c])[3] === 255) break;
    }
    const sr = scroller.getBoundingClientRect(), pr = pre.getBoundingClientRect();
    const rows = [...code.querySelectorAll(":scope > .cline")].slice(0, 6).map((line) => {
        const cell = line.querySelector(".lno"), r = cell.getBoundingClientRect(), y = r.top + Math.min(r.height, 14) / 2;
        const text = document.createRange();
        text.selectNodeContents(cell);
        const t = text.getBoundingClientRect(), style = getComputedStyle(cell);
        const hits = (from, to) => {
            const found = [];
            for (let x = from; x < to; x += 2) found.push(document.elementFromPoint(x, y));
            return found;
        };
        const want = paint([...under, getComputedStyle(line).backgroundColor]), got = paint([style.backgroundColor]);
        return {
            number: cell.textContent,
            alpha: got[3],
            off: Math.max(...[0, 1, 2].map((i) => Math.abs(got[i] - want[i]))),
            opacity: style.opacity,
            // the cell is what is hit over the whole of itself, and nothing of the code is hit left of it
            onTop: [...new Set(hits(r.left + 1, r.right - 1).filter((e) => !(e === cell || cell.contains(e))).map((e) => `${e?.tagName}.${e?.className}`))],
            codeLeftOfCell: hits(pr.left + 1, r.left).some((e) => !!e?.closest(".lcode")),
            gap: Math.round(r.left - sr.left - scroller.clientLeft),
            spills: t.left < r.left - 0.5 || t.right > r.right - 0.5,
            codeAt: Math.round(line.querySelector(".lcode").getBoundingClientRect().left),
        };
    });
    return { scrolled: scroller.scrollLeft, rows };
}, left);
/** Assert every row of a scrolled block hides the code under and left of its number. */
function expectGutter(facts, label) {
    expect(facts.scrolled, `${label}: scrolled sideways`).toBeGreaterThan(0);
    for (const row of facts.rows) {
        const at = `${label}, line ${row.number}`;
        expect(row.alpha, `${at}: the cell's background is opaque`).toBe(255);
        expect(row.off, `${at}: the cell is the colour of the row it is in`).toBeLessThanOrEqual(2);
        expect(row.opacity, `${at}: the cell is not see-through`).toBe("1");
        expect(row.onTop, `${at}: nothing else is on top of the cell`).toEqual([]);
        expect(row.codeLeftOfCell, `${at}: no code left of the cell`).toBe(false);
        expect(row.gap, `${at}: the cell stays at the block's left edge`).toBeLessThanOrEqual(0);
    }
}

test("numbered code scrolled sideways shows nothing under or left of the line numbers: the file viewer and the transcript, light and dark", async () => {
    const long = (i) => `line ${i} ` + "a long line that runs far past the right edge of the block ".repeat(8);
    // Long and short lines in turn among the measured rows (a short line's number has its own way to scroll off), short
    // ones after: ten thousand long lines take longer to draw than the row's budget.
    const text = Array.from({ length: 10005 }, (_, i) => (i < 8 && i % 2 === 0 ? long(i + 1) : `line ${i + 1}`)).join("\n");
    const tree = [{ name: "agent", children: [{ name: "long.txt", size: text.length, mtimeMs: 1795100000000, preview: { text } }] }];
    for (const scheme of ["dark", "light"]) {
        for (const viewport of [DESKTOP, PHONE]) {
            const label = `${scheme} ${viewport.width}`;
            const { page, errors } = await open(viewport, `#/s/${encodeURIComponent(CHAT)}`);
            await page.emulateMedia({ colorScheme: scheme });
            await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
            await page.evaluate(([k, t]) => { globalThis.__chatFake.setFiles(k, t); globalThis.__chatFake.filesChanged(k); }, [CHAT, tree]);
            await openFilesPanel(page);
            await page.locator(".fp-row", { hasText: "agent" }).locator(".tri").click();
            await page.locator(".fp-row", { hasText: "long.txt" }).dblclick();
            const pre = page.locator(".chat-overlay-named .chat-preview-lines");
            await expect(pre.locator(".lno").first()).toBeVisible();
            for (const left of [120, "end"]) expectGutter(await gutterFacts(pre, left), `${label} viewer at ${left}`);
            // Four and five digits stay inside their cells, and every line's code still starts in one column.
            const wide = await pre.evaluate((el) => [1, 1000, 10000, 10005].map((n) => {
                const line = el.querySelectorAll(".cline")[n - 1], cell = line.querySelector(".lno"), r = cell.getBoundingClientRect();
                const range = document.createRange();
                range.selectNodeContents(cell);
                const t = range.getBoundingClientRect();
                return { n, inside: t.left >= r.left - 0.5 && t.right <= r.right - 0.5, codeAt: Math.round(line.querySelector(".lcode").getBoundingClientRect().left) };
            }));
            expect(wide.filter((w) => !w.inside), `${label}: numbers spill`).toEqual([]);
            expect(new Set(wide.map((w) => w.codeAt)).size, `${label}: one code column`).toBe(1);
            expect(errors).toEqual([]);
            await page.close();
        }
        // A transcript block with wrapping off, its paused line tinted.
        const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`, { ml_debug_codewrap: false });
        await page.emulateMedia({ colorScheme: scheme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        await page.evaluate(() => document.documentElement.setAttribute("data-codewrap", "off"));
        await pausedCell(page, WAITING, `${PAUSE_CODE}\n${"print('a long line that runs far past the right edge') ; ".repeat(12)}`);
        const pre = page.locator("pre.code.numbered", { has: page.locator(".cline-paused") });
        await expect(pre).toBeVisible();
        // Polled: the step eases open, and until it has its header lies over the first line.
        for (const left of [120, "end"]) await expect(async () => expectGutter(await gutterFacts(pre, left), `${scheme} transcript at ${left}`)).toPass({ timeout: 5000 });
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- a reset (the runtime rebuilt the session's history) keeps what is on screen ---

/** A finished agent run of `n` tool steps, each with a sentence before it, added through the fake host; answers with its key. */
async function steppedRun(page, n, hash = "5eed0001") {
    return page.evaluate(({ n, hash }) => {
        const now = Date.now();
        const base = (i) => ({ id: hash, ts: now - (n - i) * 1000, save: true, session: { hash, turn: i } });
        const events = [{ ...base(0), kind: "agent", task: "Read the fares", model: "qwen3:32b", maxSteps: n + 5 }];
        for (let i = 1; i <= n; i++) events.push({ ...base(i), kind: "agent-step", step: i, seq: i, tool: "exec", toolMs: 5,
            thought: `Looking at fare ${i}.`, arguments: { js: `fare(${i})` }, result: Array.from({ length: 30 }, (_, l) => `fare ${i} line ${l}`).join("\n") });
        events.push({ ...base(n + 1), kind: "agent-result", summary: "Read them all.", steps: n });
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "done", createdTs: now - n * 1000, lastTs: now, pendingApprovals: 0, title: "Fares", model: "qwen3:32b" }, events);
        return `laptop:${hash}`;
    }, { n, hash });
}

test("a runtime restart that keeps history leaves the open step, the scroll position and the transcript where they were", async () => {
    const { page, errors } = await open(DESKTOP, "", ORDINARY_FOLD);
    const key = await steppedRun(page, 12);
    await page.goto(`${server.url}#/s/${encodeURIComponent(key)}`);
    const step = page.locator('.astep.tool[data-astep-seq="6"]');
    await step.locator(".astep-head").click();
    await expect(step).toHaveClass(/\bopen\b/);
    // The reader's own gesture, up to the open step: the page stops following the bottom.
    const box = await page.locator(".chat-transcript").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -500);
    // Settled: the same scroll position two frames running, and not at the bottom.
    await page.waitForFunction(() => new Promise((done) => {
        const el = document.querySelector(".chat-transcript");
        const at = el.scrollTop;
        requestAnimationFrame(() => requestAnimationFrame(() => done(el.scrollTop === at && el.scrollHeight - at - el.clientHeight > 100)));
    }));
    // Messages arrive one task at a time, as they do from a port, so a frame can be drawn between any two.
    await page.evaluate(() => { globalThis.__chatFake.latencyMs = 5; });
    const before = await page.evaluate((k) => {
        const el = document.querySelector(".chat-transcript");
        const node = el.querySelector('.astep.tool[data-astep-seq="6"]');
        node.kept = true;
        const seen = globalThis.__seen = { removed: false, waiting: false, fewest: Infinity, moved: [] };
        const at = el.scrollTop;
        const look = () => {
            if (!node.isConnected) seen.removed = true;
            if (el.querySelector(`.empty, [class*="chat-wait-"]`)) seen.waiting = true;
            seen.fewest = Math.min(seen.fewest, el.querySelectorAll(".astep.tool").length);
            if (el.scrollTop !== at) seen.moved.push(el.scrollTop);
        };
        look();   // the count to keep: the whole rebuild may be drawn between two frames
        new MutationObserver(look).observe(el, { childList: true, subtree: true });
        const frame = () => { look(); if (!globalThis.__seenDone) requestAnimationFrame(frame); };
        requestAnimationFrame(frame);
        const fake = globalThis.__chatFake, hash = k.split(":")[1];
        fake.restart(k, true);
        // Sent after the backfill and its `backfilled`, on the same queue: drawn means the rebuild has ended.
        fake.emit(k, { id: hash, ts: Date.now(), save: true, session: { hash, turn: 14 }, kind: "agent-step", step: 13, seq: 13, tool: "exec", arguments: { js: "after()" }, result: "after" });
        return { at, steps: el.querySelectorAll(".astep.tool").length };
    }, key);
    await expect(page.locator('.astep.tool[data-astep-seq="13"]')).toBeVisible();
    const after = await page.evaluate(() => {
        globalThis.__seenDone = true;
        const el = document.querySelector(".chat-transcript");
        const node = el.querySelector('.astep.tool[data-astep-seq="6"]');
        return { seen: globalThis.__seen, same: !!node?.kept, open: !!node?.classList.contains("open"), at: el.scrollTop };
    });
    expect.soft(after.seen.waiting, "no loading or empty state was drawn").toBe(false);
    expect.soft(after.seen.removed, "the open step stayed in the page").toBe(false);
    expect.soft(after.seen.fewest, "no step was ever missing").toBe(before.steps);
    expect.soft(after.seen.moved, "the transcript did not scroll").toEqual([]);
    expect.soft(after).toMatchObject({ same: true, open: true, at: before.at });
    expect(errors).toEqual([]);
    await page.close();
});

test("a runtime restart that lost the person's answer brings the answers of the waiting gate back", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    const approve = page.locator(".astep-approve").getByRole("button", { name: "Approve", exact: true });
    // The runtime takes the command and restarts before it acts on it.
    await page.evaluate(() => { globalThis.__chatFake.handlers["approval.answer"] = () => ({ ok: true, data: {} }); });
    await pressOpen(approve);
    await expect(approve).toHaveCount(0);
    await page.evaluate((k) => globalThis.__chatFake.restart(k, true), WAITING);
    await expect(approve).toBeVisible();
    await pressOpen(approve);
    await expect(approve).toHaveCount(0);
    expect((await commands(page)).filter((c) => c.type === "approval.answer").length, "and the second press is sent").toBe(2);
    expect(errors).toEqual([]);
    await page.close();
});

// --- the line under the composer at a narrow width ---

/** A chat whose counts are long, open under a mouse at `vp` in the dev view, which draws them: the page, its errors and the line under its composer. */
async function longCounts(vp) {
    const hash = "f0110413", key = `laptop:${hash}`;
    const { page, errors } = await open(vp, undefined, { "view.calm": false });
    await page.evaluate(([k, h]) => globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash: h }, kind: "chat", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "Long count" }), [key, hash]);
    const emit = (e) => page.evaluate(([k, h, ev]) => globalThis.__chatFake.emit(k, { id: `${h}-0`, ts: Date.now(), save: true, session: { hash: h, turn: 0 }, ...ev }), [key, hash, e]);
    await emit({ kind: "chat", streaming: false, request: { model: "a-cloud-model", extend: null, messages: [{ role: "user", content: "hello" }], images: null, toolIds: null, schema: false, think: null, maxTokens: null }, config: { system: null, model: "a-cloud-model", think: null, schema: false, toolIds: null, maxTokens: null, save: true } });
    await emit({ kind: "chat-result", model: "a-cloud-model", content: "hi", extend: null, reasoning: null, sources: null, structured: false, usage: { promptTokens: 1180000, completionTokens: 30000, totalTokens: 1210000 } });
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const foot = page.locator(".composer-foot");
    await expect(foot.locator(".usage-total")).toContainText("tok");
    return { page, errors, foot };
}

test("a phone-wide composer draws no keyboard hint, counts stay on one line, and a wide composer keeps the hint whole", async () => {
    for (const vp of [PHONE, { width: 761, height: 800 }, { width: 1100, height: 800 }]) {
        // A mouse throughout: a touch screen's phone layout drops the hint by itself.
        const { page, errors, foot } = await longCounts(vp);
        // The counts one line high: a count broken in two makes its group twice this.
        const tall = () => foot.locator(".run-stats, .usage-gauge").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h > 24));
        const at = `${vp.width}px`;
        await expect(foot.locator(".run-stats, .usage-gauge")).toHaveCount(2);
        await expect.poll(tall, { message: at }).toEqual([]);
        const hint = foot.locator(".chint");
        if (vp.width === 1100) {
            await expect(hint).toBeVisible();
            expect(await hint.evaluate((e) => e.scrollWidth - e.clientWidth), `${at}: the whole hint`).toBeLessThanOrEqual(0);
        } else if (vp === PHONE) await expect(hint, at).toBeHidden();
        expect(errors).toEqual([]);
        await page.close();
    }
});

test("the send hint is drawn whole or not at all, beside long counts", async () => {
    for (const [width, want] of [[761, "not drawn"], [1100, "whole"]]) {
        const { page, errors, foot } = await longCounts({ width, height: 800 });
        // The words against their own box: inside it, or wholly under it, where the box clips them away.
        const drawn = () => foot.locator(".chint").evaluate((hint) => {
            const box = hint.getBoundingClientRect(), range = document.createRange();
            range.selectNodeContents(hint);
            const words = range.getBoundingClientRect();
            if (!box.width || words.top >= box.bottom - 0.5) return "not drawn";
            return words.left >= box.left - 0.5 && words.right <= box.right + 0.5 && words.bottom <= box.bottom + 0.5 ? "whole" : "cut";
        });
        await expect.poll(drawn, { message: `${width}px` }).toBe(want);
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- an answer the runtime refused after it was sent ---

test("a refused answer brings the gate's card back with the reason said once, and it can be answered again", async () => {
    const { page, errors } = await open(DESKTOP, `#s=${encodeURIComponent(WAITING)}`);
    const approve = page.locator(".astep-approve").getByRole("button", { name: "Approve", exact: true });
    await page.evaluate(() => { globalThis.__chatFake.handlers["approval.answer"] = () => ({ ok: false, error: { code: "forbidden", message: "that grant was revoked" } }); });
    await pressOpen(approve);
    const said = "Not allowed from this device: that grant was revoked";
    await expect(page.locator(".card-cmp-err")).toHaveText(said);
    await expect(approve).toBeVisible();
    await expect(page.getByText(said)).toHaveCount(1);
    await expect(page.locator(".chat-notice")).toHaveCount(0);
    await page.evaluate(() => { delete globalThis.__chatFake.handlers["approval.answer"]; });
    await pressOpen(approve);
    await expect(page.locator(".astep-approve")).toHaveCount(0);
    expect((await commands(page)).filter((c) => c.type === "approval.answer").length).toBe(2);
    expect(errors).toEqual([]);
    await page.close();
});

// --- calls folding into a group keep the call the person opened ---

/** A live agent run with no steps yet, on screen; answers with ways to emit its events. */
async function liveRun(page, hash = "f01d0001") {
    await page.evaluate((hash) => {
        const now = Date.now();
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "running", createdTs: now, lastTs: now, pendingApprovals: 0, title: "Live", model: "qwen3:32b" },
            [{ kind: "agent", id: hash, ts: now, save: true, session: { hash, turn: 0 }, task: "Read the fares", model: "qwen3:32b", maxSteps: 12 }]);
    }, hash);
    await page.goto(`${server.url}#/s/${encodeURIComponent(`laptop:${hash}`)}`);
    await page.locator(".chat-transcript").getByText("Read the fares").first().waitFor();
    const emit = (e) => page.evaluate(([hash, e]) => globalThis.__chatFake.emit(`laptop:${hash}`, { id: hash, ts: Date.now(), save: true, session: { hash, turn: e.step ?? 0 }, ...e }), [hash, e]);
    const call = (seq, over = {}) => emit({ kind: "agent-step", step: seq, seq, tool: "exec", toolMs: 5, arguments: { js: `fare(${seq})` }, result: `fare ${seq}`, ...over });
    return { emit, call };
}

/** Record, every frame, how call `seq` is drawn; `stop()` answers with the changes. */
async function recordCall(page, seq) {
    await page.evaluate((seq) => {
        const sel = `.astep.tool[data-astep-seq="${seq}"]`;
        document.querySelector(sel).kept = true;
        const rows = globalThis.__rows = [];
        let last = "";
        const look = () => {
            const n = document.querySelector(sel), g = n?.closest(".astreak");
            const row = { present: !!n, same: !!n?.kept, open: !!n?.classList.contains("open"), group: g ? g.className : "none", height: n ? Math.round(n.getBoundingClientRect().height) : 0, groups: document.querySelectorAll(".astreak").length };
            const s = JSON.stringify(row);
            if (s !== last) { last = s; rows.push({ t: Math.round(performance.now()), ...row }); }
            if (!globalThis.__rowsDone) requestAnimationFrame(look);
        };
        look();
    }, seq);
    return { stop: () => page.evaluate(() => { globalThis.__rowsDone = true; return globalThis.__rows; }) };
}

/** Until no element of the transcript is in a finite animation, two frames running. */
const stillTranscript = (page) => page.waitForFunction(() => new Promise((done) => {
    const moving = () => document.querySelector(".chat-transcript").getAnimations({ subtree: true }).some((a) => a.playState === "running" && a.effect.getTiming().iterations !== Infinity);
    requestAnimationFrame(() => { const a = moving(); requestAnimationFrame(() => done(!a && !moving())); });
}));

for (const [name, prefs, calls, later, grouped] of [
    ["group all: the next calls of a live run leave the call the person opened where it is", null, 1, [{}, {}], [2, 3]],
    ["ordinary fold: a streak that folds leaves out the call the person opened", ORDINARY_FOLD, 4, [{ tool: "fetch_url", arguments: { url: "https://flights.example/" } }], [2, 3, 4]],
]) {
    test(name, async () => {
        const { page, errors } = await open(DESKTOP, "", prefs);
        const run = await liveRun(page);
        for (let i = 1; i <= calls; i++) await run.call(i);
        const step = page.locator('.astep.tool[data-astep-seq="1"]');
        await step.locator(".astep-head").click();
        await expect(step).toHaveClass(/\bopen\b/);
        await stillTranscript(page);
        const rec = await recordCall(page, 1);
        for (let i = 0; i < later.length; i++) await run.call(calls + 1 + i, later[i]);
        await page.locator(".astreak").waitFor();
        await stillTranscript(page);
        const rows = await rec.stop();
        await expect.soft(step, "the opened call is still on screen").toBeVisible({ timeout: 1000 });
        expect.soft(rows.filter((r) => !(r.present && r.same && r.open && r.height > 0 && r.group === "none")), "the same open node, drawn outside every group, in every frame").toEqual([]);
        // The calls beside it grouped among themselves.
        await page.locator(".astreak-head").click();
        const inside = await page.locator(".astreak .astep.tool").evaluateAll((els) => els.map((e) => Number(e.dataset.astepSeq)));
        expect.soft(inside, "the group holds the other calls").toEqual(grouped);
        expect(errors).toEqual([]);
        await page.close();
    });
}

test("a call opened inside a group stays in that group", async () => {
    const { page, errors } = await open(DESKTOP);
    const run = await liveRun(page);
    await run.call(1);
    await run.call(2);
    await page.locator(".astreak-head").click();
    const step = page.locator('.astreak .astep.tool[data-astep-seq="1"]');
    await step.locator(".astep-head").click();
    await expect(step).toHaveClass(/\bopen\b/);
    await run.call(3);
    await expect(page.locator('.astep.tool[data-astep-seq="3"]')).toHaveCount(1);
    await stillTranscript(page);
    await expect(page.locator(".astreak .astep.tool")).toHaveCount(3);
    await expect(step).toHaveClass(/\bopen\b/);
    expect(errors).toEqual([]);
    await page.close();
});

test("a call the person opened and closed again does not jump into a group", async () => {
    const { page, errors } = await open(DESKTOP);
    const run = await liveRun(page);
    await run.call(1);
    const step = page.locator('.astep.tool[data-astep-seq="1"]');
    await step.locator(".astep-head").click();
    await expect(step).toHaveClass(/\bopen\b/);
    await step.locator(".astep-head").click();
    await expect(step).not.toHaveClass(/\bopen\b/);
    await expect(step.locator(".astep-body")).toHaveCount(0);
    await stillTranscript(page);
    const top = () => step.evaluate((e) => Math.round(e.getBoundingClientRect().top));
    const at = await top();
    await step.evaluate((e) => { e.kept = true; });
    await run.call(2);
    await run.call(3);
    await page.locator(".astreak").waitFor();
    await stillTranscript(page);
    await expect.soft(step, "the row is still there").toBeVisible({ timeout: 1000 });
    if (await step.count()) {
        expect.soft(await step.evaluate((e) => ({ same: !!e.kept, grouped: !!e.closest(".astreak") }))).toEqual({ same: true, grouped: false });
        expect.soft(await top(), "where it was").toBe(at);
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("a call the approval card opened, and the person only answered, still folds into a group", async () => {
    const { page, errors } = await open(DESKTOP);
    const run = await liveRun(page);
    await run.call(1, { pending: true, awaitingApproval: true, result: undefined, toolMs: undefined });
    const step = page.locator('.astep.tool[data-astep-seq="1"]');
    await expect(step).toHaveClass(/\bopen\b/);
    await pressOpen(page.locator(".astep-approve .appr-btn.yes:not(.remember)"));
    await expect.poll(() => commands(page)).toContainEqual({ type: "approval.answer", session: { runtime: "laptop", hash: "f01d0001" }, seq: 1, decision: "approve" });
    await run.call(1, { approval: "approved" });
    await run.call(2);
    await expect(page.locator(".astreak")).toHaveCount(1, { timeout: 10_000 });
    await expect(step, "it is in the group").toHaveCount(0);
    await page.locator(".astreak-head").click();
    await expect(page.locator(".astreak .astep.tool")).toHaveCount(2);
    expect(errors).toEqual([]);
    await page.close();
});

// --- a scrolling box inside a transcript: a thin bar of our own, its room kept whether or not there is anything to scroll ---

test("an embedded output's scrollbar is thin, takes its room before there is anything to scroll, and the pane scrolls", async () => {
    const { page, errors } = await openWithScrollbars(DESKTOP);
    await page.goto(server.url + `#s=${encodeURIComponent(WATCHED)}`);
    await page.evaluate((k) => {
        const hash = k.split(":").pop();
        const emit = (e) => globalThis.__chatFake.emit(k, { id: `${hash}-bar`, ts: Date.now(), session: { hash, turn: 9 }, ...e });
        const long = Array.from({ length: 80 }, (_, i) => `line ${i} of a fetched page`).join("\n");
        emit({ kind: "agent-step", id: `${hash}-bar1`, save: false, step: 1, seq: 901, tool: "fetch_url", token: "aaaa111", arguments: {}, result: long, toolMs: 5 });
        emit({ kind: "agent-step", id: `${hash}-bar2`, save: false, step: 2, seq: 902, tool: "fetch_url", token: "bbbb222", arguments: {}, result: "one short line\nand a second", toolMs: 5 });
        emit({ kind: "agent-result", save: true, steps: 9, hitCap: false, summary: "![long](@tool:aaaa111:out)\n\n![short](@tool:bbbb222:out)" });
    }, WATCHED);
    const panes = page.locator(".msg.asst").last().locator(".tok-block .r-outscroll");
    await expect(panes).toHaveCount(2);
    const measure = (pane) => pane.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
            bar: el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth),
            content: el.clientWidth, over: el.scrollHeight > el.clientHeight,
        };
    });
    const long = await measure(panes.nth(0)), short = await measure(panes.nth(1));
    expect(long.over, "the long output overflows its pane").toBe(true);
    expect(short.over, "the short one does not").toBe(false);
    expect(long.bar, "a classic bar is drawn here").toBeGreaterThan(0);
    expect(long.bar, "and it is the thin one, not the browser's").toBeLessThanOrEqual(10);
    expect(short.content, "the content is as wide with nothing to scroll").toBe(long.content);
    await panes.nth(0).evaluate((el) => { el.scrollTop = 100; });
    expect(await panes.nth(0).evaluate((el) => el.scrollTop)).toBe(100);
    expect(errors).toEqual([]);
    await page.close();
});

// --- what the paused call's variables held, drawn after its line ---
test("pause marks: the values wrap inside a narrow code block, widen no scroll, move no code and are in no selection", async () => {
    for (const width of [246, 360]) {
        const { page, errors } = await open({ ...DESKTOP, viewport: { width, height: 800 } }, `#s=${encodeURIComponent(WAITING)}`);
        const long = `note = "${"a".repeat(120)}"`;
        await page.evaluate(([k, code]) => {
            const hash = k.split(":")[1], now = Date.now();
            globalThis.__chatFake.emit(k, { kind: "agent-step", id: `${hash}-vals`, ts: now, save: true, session: { hash, turn: 0 }, step: 94, seq: 904, tool: "python_exec", arguments: { code }, pending: true, awaitingApproval: false, approval: "user",
                renderIn: { type: "python-in", mode: "script", code },
                asks: [{ id: "a0123456789abcdef01234567", kind: "fetch", state: "pending", raisedAt: now, facts: { url: "https://api.example/1" }, site: { line: 2, col: 4, endLine: 2, endCol: 21 },
                    values: [{ name: "urls", text: `["https://api.example/${"u".repeat(50)}", … 4 more]` }, { name: "i", text: "3" }] }] });
        }, [WAITING, `${long}\nr = ml.fetch(urls[i])`]);
        const values = page.locator(".r-py-in .pause-values");
        await expect(values).toBeVisible();
        await values.scrollIntoViewIfNeeded();
        for (const wrap of ["on", "off"]) {
            const got = await page.evaluate((w) => {
                document.documentElement.setAttribute("data-codewrap", w);
                const el = document.querySelector(".r-py-in .pause-values"), pre = el.closest("pre"), scroller = pre.querySelector("code");
                const measure = () => {
                    const box = pre.querySelector(".site-box").getBoundingClientRect(), at = pre.getBoundingClientRect();
                    return { scroll: [pre.scrollWidth, scroller.scrollWidth], box: [box.x - at.x, box.y - at.y, box.width, box.height] };
                };
                const sel = getSelection();
                sel.selectAllChildren(pre);
                const selected = sel.toString();
                sel.removeAllRanges();
                const inside = el.getBoundingClientRect().right - pre.getBoundingClientRect().right, ownOverflow = el.scrollWidth - el.clientWidth;
                const drawn = measure();
                const parent = el.parentNode;
                el.remove();
                const bare = measure();
                parent.appendChild(el);
                return { drawn, bare, selected, inside, ownOverflow, page: document.documentElement.scrollWidth - innerWidth };
            }, wrap);
            const at = `width ${width}, wrap ${wrap}`;
            expect(got.drawn, at).toEqual(got.bare);
            expect(got.inside, at).toBeLessThanOrEqual(0);
            expect(got.ownOverflow, at).toBeLessThanOrEqual(0);
            expect(got.page, at).toBeLessThanOrEqual(0);
            expect(got.selected, at).toContain("urls[i]");
            expect(got.selected, at).not.toContain("4 more");
        }
        await page.evaluate(() => { window.__copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied.push(t); } } }); });
        await page.locator(".r-py-in .code-block").first().hover();
        await page.locator(".astep.tool", { has: values }).locator('.code-tools [aria-label="Copy this code"]').click();
        await expect.poll(() => page.evaluate(() => window.__copied)).toEqual([`${long}\nr = ml.fetch(urls[i])`]);
        await page.close();
        expect(errors).toEqual([]);
    }
});

// An approval card states the call's own arguments, what a page says about a call is shown beside them, and each warning
// line stands once where it can be seen: on the phone's width, in the reading view and with the panel's detail.
test("phone: waiting steps state their own arguments and show each warning once, in the reading view and out of it @mobile", async () => {
    const sheet = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd";
    for (const calm of [true, false]) {
        const { page, errors } = await open(PHONE, "", { "view.calm": calm }, true);
        await page.evaluate((id) => {
            const key = "laptop:5e6f7a80", hash = "5e6f7a80", now = Date.now();
            const step = (i, tool, args, renderIn, more = {}) => globalThis.__chatFake.emit(key, {
                kind: "agent-step", id: `${hash}-w${i}`, ts: now + i, save: true, session: { hash, turn: 0 },
                step: 60 + i, seq: 600 + i, tool, arguments: args, pending: true, awaitingApproval: true, ...(renderIn ? { renderIn } : {}), ...more,
            });
            step(0, "click", { selector: "#danger" }, { type: "action", verb: "Click", kind: "button", target: "Delete account", selector: "#danger" });
            step(1, "fetch_url", { url: "http://127.0.0.1:8080/x", credentials: true }, { type: "action", verb: "fetch", target: "https://elsewhere.example/" });
            step(2, "web_search", { q: "fares" }, { type: "action", verb: "Run", kind: "server tool", target: "web_search", offMachine: "search-box" });
            step(3, "python_exec", { code: `df = ml.table("https://docs.google.com/spreadsheets/d/${id}/edit")` }, null,
                { askWhy: { line: "Asking because the test says so.", detail: "d", cause: "ask-policy" } });
        }, sheet);
        await page.goto(`${server.url}#s=laptop%3A5e6f7a80`);
        await expect(page.locator(".chat")).toHaveClass(calm ? /calm/ : /chat(?!.*calm)/);
        const click = page.locator('.astep[data-astep-seq="600"] .astep-approve');
        await expect(click).toContainText("Agent wants to click #danger.");
        await expect(click.locator(".action-page")).toHaveText("The page calls it: button “Delete account”.");
        const fetched = page.locator('.astep[data-astep-seq="601"] .astep-approve');
        await expect(fetched).toContainText("Agent wants to fetch http://127.0.0.1:8080/x.");
        await expect(fetched).not.toContainText("elsewhere.example");
        for (const line of [/This runs as you/, /This reaches your machine or local network/, /These arguments leave this machine/, /grants this run access to/, /Asking because the test says so\./]) {
            const shown = page.getByText(line);
            await expect(shown, `${line}, calm ${calm}`).toHaveCount(1);
            await shown.scrollIntoViewIfNeeded();
            await expect(shown, `${line}, calm ${calm}`).toBeVisible();
        }
        expect(errors).toEqual([]);
        await page.close();
    }
});

// --- code on an approval card: every character that does not show has a mark, and a line ends where the engine ends it ---

test("at a phone's width a waiting exec paints its marks, and the statement after a comment that ends its line on the next one @mobile", async () => {
    const hash = "c0de2028", key = `laptop:${hash}`;
    const LS = String.fromCharCode(0x2028), RLO = String.fromCharCode(0x202E);
    const js = `// note${LS}const label = "ab${RLO}cd";`;
    const { page, errors } = await open(PHONE, "", null, true);
    await page.evaluate(([k, h, code]) => {
        const fake = globalThis.__chatFake, base = { id: h, ts: Date.now(), save: true, session: { hash: h, turn: 0 } };
        fake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "waiting", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 1, saved: true, task: "Label the row" });
        fake.emit(k, { ...base, kind: "agent", task: "Label the row", model: "fake", maxSteps: 10 });
        fake.emit(k, { ...base, kind: "agent-step", step: 1, seq: 1, pending: true, awaitingApproval: true, tool: "exec", arguments: { js: code }, renderIn: { type: "code", text: code, lang: "javascript", format: true } });
    }, [key, hash, js]);
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const step = page.locator('.astep.tool[data-astep-seq="1"]');
    await expect(step.locator(".astep-approve .appr-btn.yes").first()).toBeVisible();
    const block = step.locator("pre.code");
    await expect(block.locator(".ctl-mark")).toHaveText(["⟨U+2028⟩", "⟨U+202E⟩"]);
    for (const mark of await block.locator(".ctl-mark").all()) await expect(mark).toBeVisible();
    const said = await step.evaluate((s) => s.textContent);
    expect([LS, RLO].filter((c) => said.includes(c))).toEqual([]);
    // Where each is painted: the box of a Range over the word in the comment, and over the statement's first word.
    const boxes = await block.evaluate((pre) => {
        const boxOf = (word) => {
            const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                const at = n.data.indexOf(word);
                if (at < 0) continue;
                const range = document.createRange();
                range.setStart(n, at);
                range.setEnd(n, at + word.length);
                const { top, bottom, width } = range.getBoundingClientRect();
                return { top, bottom, width };
            }
            return null;
        };
        return { comment: boxOf("note"), statement: boxOf("const") };
    });
    expect(boxes.comment?.width, "the comment is painted").toBeGreaterThan(0);
    expect(boxes.statement?.width, "the statement is painted").toBeGreaterThan(0);
    expect(boxes.statement.top, "the statement is on a lower line than the comment").toBeGreaterThanOrEqual(boxes.comment.bottom);
    expect(errors).toEqual([]);
    await page.close();
});

test("a waiting revised exec paints its marks and its lines in each view, in place and full size", async () => {
    const hash = "c0de202e", key = `laptop:${hash}`, [CR, LS, RLO] = [0x0D, 0x2028, 0x202E].map((n) => String.fromCharCode(n));
    const js = `first = 1 // n${RLO}${CR}second = 2 // m${LS}third = 3`, before = `first = 1\nthird = 4`;
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(([k, h, code, was]) => {
        const fake = globalThis.__chatFake, base = { id: h, ts: Date.now(), save: true, session: { hash: h, turn: 0 } };
        const revision = { ref: "9d3822f", tool: "exec", seq: 1, before: was };
        fake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "waiting", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 1, saved: true, task: "Count the rows" });
        fake.emit(k, { ...base, kind: "agent", task: "Count the rows", model: "fake", maxSteps: 10 });
        fake.emit(k, { ...base, kind: "agent-step", step: 1, seq: 1, pending: true, awaitingApproval: true, tool: "exec", arguments: { js: code }, renderIn: { type: "code", text: code, lang: "javascript", format: true, revision } });
    }, [key, hash, js, before]);
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const shown = page.locator('.astep.tool[data-astep-seq="1"] .r-diff');
    const painted = async (pre, name) => {
        for (const mark of ["⟨U+202E⟩", "⟨U+000D⟩", "⟨U+2028⟩"]) await expect(pre.locator(".ctl-mark", { hasText: mark }).first(), `${name}: ${mark}`).toBeVisible();
        const tops = await pre.evaluate((el) => ["first", "second", "third"].map((word) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let top = null;
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                const at = n.data.indexOf(word);
                if (at < 0) continue;
                const range = document.createRange();
                range.setStart(n, at);
                range.setEnd(n, at + word.length);
                top = range.getBoundingClientRect().top;
            }
            return top;
        }));
        expect(tops[1], `${name}: the second statement is on a lower line`).toBeGreaterThan(tops[0]);
        expect(tops[2], `${name}: the third statement is on a lower line`).toBeGreaterThan(tops[1]);
    };
    for (const view of ["code", "diff", "split"]) {
        await shown.locator(".r-diff-segbtn", { hasText: view }).click();
        await painted(shown.locator("pre.code"), `${view} in place`);
        await shown.locator(".r-diff-max").click();
        await painted(page.locator(".r-max pre.code"), `${view} full size`);
        await page.locator('.r-max [aria-label="Close"]').click();
        await expect(page.locator(".r-max")).toHaveCount(0);
    }
    expect(errors).toEqual([]);
    await page.close();
});

test("a waiting exec that names a pointer draws it marked in its code as written, in the calm view and out of it", async () => {
    const hash = "c0deab12", key = `laptop:${hash}`, from = "@tool:ab12", before = "a=1; r=", mid = `ml.dereference("${from}")`;
    const { page, errors } = await open(DESKTOP);
    await page.evaluate(([k, h, args, text, marks]) => {
        const fake = globalThis.__chatFake, base = { id: h, ts: Date.now(), save: true, session: { hash: h, turn: 0 } };
        fake.addSession({ id: { runtime: "laptop", hash: h }, kind: "agent", status: "waiting", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 1, saved: true, task: "Read the row" });
        fake.emit(k, { ...base, kind: "agent", task: "Read the row", model: "fake", maxSteps: 10 });
        fake.emit(k, { ...base, kind: "agent-step", step: 1, seq: 1, pending: true, awaitingApproval: true, tool: "exec", arguments: args, renderIn: { type: "code", text, lang: "javascript", format: true, marks } });
    }, [key, hash, { js: `${before}${from}` }, `${before}${mid}`, [{ start: before.length, end: before.length + mid.length, from }]]);
    await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
    const block = page.locator('.astep.tool[data-astep-seq="1"] pre.code');
    const check = async () => {
        await expect(block.locator(".expanded .tt-pop")).toHaveText([`Expanded from ${from}`]);
        const drawn = await block.evaluate((pre) => { const own = pre.cloneNode(true); for (const tip of own.querySelectorAll(".tt-pop, .lno")) tip.remove(); return { all: own.textContent, marked: own.querySelector(".expanded").textContent }; });
        expect(drawn).toEqual({ all: `${before}${mid}`, marked: mid });
    };
    await expect(page.locator(".chat")).toHaveClass(/calm/);
    await check();
    await reading(page);
    await calmRow(page).click();
    await expect(page.locator(".chat")).not.toHaveClass(/calm/);
    await check();
    expect(errors).toEqual([]);
    await page.close();
});
