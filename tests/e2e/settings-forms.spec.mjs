// SETTINGS, MEASURED: the site rows' layout and the policy and hiding-rule dialogs on the chat page, and the remove
// button's size in the panel's app.
// What opens a dialog and what it draws are tests/settings-policy-dialog.test.mjs; here is only what jsdom has no layout
// or input for.
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension } from "./harness.mjs";

/** A phone's pointer (coarse, no hover), which the page reads to draw its phone chrome. */
const TOUCH = ["--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1"];
const LONG_ORIGIN = "https://a-rather-long-subdomain.example-company.org";
const PAGE_RULE = `(c) => c.kind === "page" && c.origin === "https://quarterly-reporting-dashboard.internal-tools.example-company.org" && c.tool === "export_customer_invoices_as_spreadsheet" && c.descriptor === "9f2c4a7be1d05c3386ab17f4d9e60b52c8a1f3e7049d6bb2a5c8e14f7d30916a"`;

/** The extension with four sites (two plain, two that approve their own actions) and Settings → Permissions open. */
async function open(args, size) {
    const ext = await launchExtension({ args });
    await configureExtension(ext.sw, { chatUrl: "http://127.0.0.1:1/", apiKey: "", apiFormat: "openai", model: "m" });
    const page = await ext.context.newPage();
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`chrome-extension://${ext.extensionId}/chat.html`);
    await page.evaluate(async (long) => {
        const site = (edit) => chrome.runtime.sendMessage({ type: "SITE_ACCESS", payload: { edit } });
        await site({ op: "allow", origin: long, scope: "always" });
        await site({ op: "allow", origin: "https://example.com", scope: "session" });
        await site({ op: "selfApprove", origin: "https://self-one.example", on: true });
        await site({ op: "allow", origin: "https://self-two.example", scope: "always" });
        await site({ op: "selfApprove", origin: "https://self-two.example", on: true });
    }, LONG_ORIGIN);
    await page.goto(`chrome-extension://${ext.extensionId}/chat.html#/settings/extension`);
    await page.locator(".settings .set-search").waitFor();
    if (size.width > 760) await page.locator(".set-pills [role=tab]", { hasText: "Permissions" }).click();
    await expect(page.locator(".perm-row")).toHaveCount(4);
    return { ext, page };
}

/** Each row's boxes, as they are drawn. */
const measure = (page) => page.evaluate(() => {
    const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const add = document.querySelector(".site-add");
    return {
        overflow: document.scrollingElement.scrollWidth - innerWidth,
        input: box(add.querySelector("input")), allow: box(add.querySelector("button")),
        rows: [...document.querySelectorAll(".perm-row")].map((r) => {
            const host = r.querySelector(".perm-host");
            return {
                origin: r.dataset.origin, row: box(r), host: box(host), hostCut: host.scrollWidth - host.clientWidth, x: box(r.querySelector(".perm-x")),
                access: box(r.querySelector("select.perm-scope")), agents: box(r.querySelector("select.perm-agents-select")), locked: box(r.querySelector(".perm-locked")),
            };
        }),
    };
});
const row = (m, origin) => m.rows.find((r) => r.origin === origin);
const near = (a, b, what) => expect(Math.abs(a - b), `${what}: ${a} and ${b}`).toBeLessThanOrEqual(1);
const allowMatchesField = (m) => {
    near(m.allow.height, m.input.height, "Allow is as tall as the field");
    near(m.allow.top, m.input.top, "Allow is level with the field");
};

// --- the site rows ---

test("phone: each site's address has its own line with the revoke at its end, and Access and Agents are equal dropdowns at the right", async () => {
    const { ext, page } = await open(TOUCH, { width: 390, height: 844 });
    try {
        const m = await measure(page);
        expect(m.overflow).toBeLessThanOrEqual(0);
        const long = row(m, LONG_ORIGIN), plain = row(m, "https://example.com");
        for (const r of m.rows) {
            expect(r.hostCut, `${r.origin} is cut`).toBeLessThanOrEqual(0);
            near((r.x.top + r.x.bottom) / 2, r.host.top + 22, `${r.origin}: the revoke is level with the address's first line`);
            expect(r.x.left).toBeGreaterThanOrEqual(r.host.right - 1);
            expect(r.x.height).toBeGreaterThanOrEqual(43.5);
        }
        for (const r of [long, plain]) {
            expect(r.access.top, "Access is under the address").toBeGreaterThanOrEqual(r.host.bottom - 1);
            expect(r.agents.top, "Agents is under Access").toBeGreaterThanOrEqual(r.access.bottom);
            expect(r.access.height).toBeGreaterThanOrEqual(43.5);
        }
        for (const [name, box] of [["agents", long.agents], ["the other row's access", plain.access], ["the other row's agents", plain.agents]]) {
            near(box.width, long.access.width, `width of ${name}`);
            near(box.right, long.access.right, `right edge of ${name}`);
        }
        const both = row(m, "https://self-one.example"), one = row(m, "https://self-two.example");
        expect([both.access, both.agents]).toEqual([null, null]);
        expect(one.agents).toBeNull();
        expect(one.locked.top, "the sentence is under the Access row").toBeGreaterThanOrEqual(one.access.bottom);
    } finally { await ext.close(); }
});

test("wide: a site is one line with columns shared between rows, and a locked sentence runs across both dropdowns' columns", async () => {
    const { ext, page } = await open([], { width: 1100, height: 860 });
    try {
        const m = await measure(page);
        expect(m.overflow).toBeLessThanOrEqual(0);
        allowMatchesField(m);
        const long = row(m, LONG_ORIGIN), plain = row(m, "https://example.com"), both = row(m, "https://self-one.example"), one = row(m, "https://self-two.example");
        for (const r of [long, plain]) {
            near(r.access.top, r.agents.top, `${r.origin}: one line`);
            expect(r.access.left).toBeGreaterThanOrEqual(r.host.right - 1);
            expect(r.x.left).toBeGreaterThanOrEqual(r.agents.right);
        }
        near(plain.access.left, long.access.left, "the Access column");
        near(plain.agents.left, long.agents.left, "the Agents column");
        near(one.access.left, long.access.left, "the Access column, on a row with Agents locked");
        for (const r of m.rows) near(r.x.right, long.x.right, "the revoke column");
        for (const r of [both, one]) {
            expect(r.locked.right, `${r.origin}: the sentence runs to the revoke`).toBeGreaterThanOrEqual(long.agents.right - 1);
            expect(r.x.left - r.locked.right).toBeLessThanOrEqual(24);
        }
        expect(both.row.height, "the sentence did not wrap narrow").toBeLessThanOrEqual(70);
        expect(one.locked.top).toBeGreaterThanOrEqual(one.access.bottom - 1);
    } finally { await ext.close(); }
});

// A face changes how wide the words are, and these pages are drawn in the system's own: the row is measured again with
// the labels spread wider than any face draws them.
test("wide: with wider words the dropdowns stay inside their columns, where the locked sentence ends", async () => {
    const { ext, page } = await open([], { width: 1100, height: 860 });
    try {
        for (const spread of ["0px", "1.5px", "3px"]) {
            await page.addStyleTag({ content: `.perm-ctl > span { letter-spacing: ${spread} !important; }` });
            const m = await measure(page);
            const long = row(m, LONG_ORIGIN), both = row(m, "https://self-one.example"), one = row(m, "https://self-two.example");
            for (const r of [both, one]) expect(r.locked.right, `${r.origin}, ${spread}: the sentence runs to the revoke`).toBeGreaterThanOrEqual(long.agents.right - 1);
            expect(long.access.right, `${spread}: Access ends before Agents`).toBeLessThan(long.agents.left);
            expect(long.agents.right, `${spread}: Agents ends before the revoke`).toBeLessThanOrEqual(long.x.left);
        }
    } finally { await ext.close(); }
});

// --- the filter and its Allow button ---

/** The hint the filter field draws, the face it is drawn in, its room against its width, and where Allow is. */
const filterRow = (page) => page.evaluate(() => {
    const input = document.querySelector(".site-add input"), allow = document.querySelector(".site-add button");
    const own = getComputedStyle(input), held = getComputedStyle(input, "::placeholder");
    const pen = document.createElement("canvas").getContext("2d");
    pen.font = `${held.fontWeight} ${held.fontSize} ${held.fontFamily}`;
    const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, right: r.right, height: r.height }; };
    return {
        hint: input.placeholder, face: `${held.fontFamily} ${held.fontSize}`,
        text: pen.measureText(input.placeholder).width, room: input.clientWidth - parseFloat(own.paddingLeft) - parseFloat(own.paddingRight),
        input: box(input), allow: box(allow),
    };
});
const FULL_HINT = "Filter sites, or type one to allow (example.com)…";
const SHORT_HINT = "Filter or add a site…";

test("the site filter's hint is drawn whole in its own face: short under 560px of row, Allow below; the full sentence on one line when wide", async () => {
    const { ext, page } = await open(TOUCH, { width: 1100, height: 860 });
    try {
        const field = page.locator(".site-add input");
        const wide = await filterRow(page);
        expect(wide.hint).toBe(FULL_HINT);
        expect(wide.text).toBeLessThanOrEqual(wide.room);
        near(wide.allow.top, wide.input.top, "Allow is level with the field when wide");
        near(wide.allow.height, wide.input.height, "Allow is as tall as the field");
        await expect(field).toHaveAccessibleName(FULL_HINT);
        for (const width of [390, 360, 320]) {
            await page.setViewportSize({ width, height: 844 });
            await field.waitFor();
            await expect(field, `the hint at ${width}`).toHaveAttribute("placeholder", SHORT_HINT);
            await expect(field).toHaveAccessibleName(FULL_HINT);
            const m = await filterRow(page);
            expect(m.face, `the hint's face at ${width}`).toBe(wide.face);
            expect(m.text, `the hint fits at ${width}: ${m.text} in ${m.room}`).toBeLessThanOrEqual(m.room);
            expect(m.allow.top, `Allow starts below the field at ${width}`).toBeGreaterThanOrEqual(m.input.bottom);
            near(m.allow.right, m.input.right, `Allow is at the field's right edge at ${width}`);
            expect(m.allow.height).toBeGreaterThanOrEqual(43.5);
        }
    } finally { await ext.close(); }
});

// --- the room around a locked row's sentence, and the other forms of Settings ---

/** From the foot of the "Access" select to the top of the sentence under it, as drawn. */
const lockedGap = (page) => page.evaluate(() => {
    const row = document.querySelector('.perm-row[data-origin="https://self-two.example"]');
    const sentence = row.querySelector(".perm-locked"), text = document.createRange();
    text.selectNodeContents(sentence);
    return text.getClientRects()[0].top - row.querySelector("select.perm-scope").getBoundingClientRect().bottom;
});

test("a site that keeps its Access dropdown has about 12px between it and the sentence under it", async () => {
    for (const [args, size] of [[TOUCH, { width: 390, height: 844 }], [[], { width: 1100, height: 860 }]]) {
        const { ext, page } = await open(args, size);
        try {
            const gap = await lockedGap(page);
            expect(gap, `at ${size.width}`).toBeGreaterThanOrEqual(11);
            expect(gap, `at ${size.width}`).toBeLessThanOrEqual(13);
        } finally { await ext.close(); }
    }
});

test("the manifest and secret add forms stand their fields in a column with a gap between them", async () => {
    for (const [args, size] of [[TOUCH, { width: 390, height: 844 }], [[], { width: 1100, height: 860 }]]) {
        const { ext, page } = await open(args, size);
        try {
            if (size.width > 760) await page.locator(".set-pills [role=tab]", { hasText: "Advanced" }).click();
            const shown = async (found) => {
                await found.waitFor({ state: "attached" });
                if (!await found.isVisible()) await page.locator("details.set-section", { has: found }).locator("summary").first().click();
            };
            const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
            const manifest = page.locator(".man-add");
            await shown(manifest);
            const boxes = await manifest.evaluate((f) => [...f.children].map((c) => { const r = c.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; }).filter((r) => r.height > 0));
            expect(boxes.length, ".man-add").toBeGreaterThanOrEqual(4);
            for (let i = 1; i < boxes.length; i++) expect(boxes[i].top - boxes[i - 1].bottom, `.man-add at ${size.width}: between field ${i - 1} and field ${i}`).toBeGreaterThanOrEqual(5);

            // The secret form is in the dialog its button opens.
            const opener = page.locator(".secrets-add");
            await shown(opener);
            await opener.click();
            const card = page.locator(".chat-dialog");
            const parts = [];
            for (const part of [card.locator("label", { hasText: "Name" }), card.getByLabel("Name"), card.locator("label", { hasText: "Value" }), card.getByLabel("Value"), card.getByRole("button", { name: "Add", exact: true })]) {
                await expect(part).toBeVisible();
                parts.push(await part.evaluate(box));
            }
            const [nameLabel, name, valueLabel, value, add] = parts;
            for (const [what, from, to, least] of [["the name label and its field", nameLabel, name, 5], ["the name field and the value label", name, valueLabel, 16], ["the value label and its field", valueLabel, value, 5], ["the value field and Add", value, add, 16]]) {
                expect(to.top - from.bottom, `the secret dialog at ${size.width}: between ${what}`).toBeGreaterThanOrEqual(least);
            }
            near(name.left, value.left, "the two fields start at the same edge");
            near(name.right, value.right, "the two fields end at the same edge");
        } finally { await ext.close(); }
    }
});

// --- the dialogs ---

test("a short phone screen: the whole rule is drawn or scrolls, and Cancel and Add can be scrolled to", async () => {
    const { ext, page } = await open(TOUCH, { width: 390, height: 480 });
    try {
        await page.getByRole("button", { name: "Add policy" }).click();
        const card = page.locator(".chat-dialog");
        await card.getByLabel("Rule").fill(PAGE_RULE);
        const rule = await card.getByLabel("Rule").evaluate((t) => ({ hidden: t.scrollHeight - t.clientHeight, scrolls: getComputedStyle(t).overflowY, wide: t.scrollWidth - t.clientWidth, cut: getComputedStyle(t).textOverflow }));
        expect(rule.wide, "no part of the rule is off to the side").toBeLessThanOrEqual(0);
        expect(rule.cut).not.toBe("ellipsis");
        if (rule.hidden > 1) expect(["auto", "scroll"]).toContain(rule.scrolls);
        const size = await card.evaluate((c) => ({ bottom: c.getBoundingClientRect().bottom, top: c.getBoundingClientRect().top, more: c.scrollHeight - c.clientHeight }));
        expect(size.top).toBeGreaterThanOrEqual(0);
        expect(size.bottom).toBeLessThanOrEqual(480);
        expect(size.more, "this dialog is taller than the screen").toBeGreaterThan(0);
        for (const name of ["Cancel", "Add"]) {
            const button = card.getByRole("button", { name, exact: true });
            await button.scrollIntoViewIfNeeded();
            expect(await button.evaluate((b) => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b && r.bottom <= innerHeight && r.height >= 43.5; }), name).toBe(true);
        }
    } finally { await ext.close(); }
});

test("real input: a held Enter and a press begun before the dialog drew add nothing, and Escape closes the dialog alone", async () => {
    const { ext, page } = await open([], { width: 1100, height: 860 });
    try {
        const stored = () => page.evaluate(async () => (await chrome.runtime.sendMessage({ type: "POLICIES", payload: {} })).data.global.length);
        const opener = page.getByRole("button", { name: "Add policy" });
        const card = page.locator(".chat-dialog");
        const add = card.getByRole("button", { name: "Add", exact: true });
        const focused = (locator) => locator.evaluate((e) => document.activeElement === e);
        // A label makes the plain form one the worker would store, so a stray press shows.
        const openLabelled = async () => { await card.getByLabel("Label").fill("measured"); };

        // Enter held on the button that opens the dialog: its repeats go to the card, then, with the focus moved to Add, to Add.
        await opener.focus();
        await page.keyboard.down("Enter");
        await expect(card).toBeVisible();
        expect(await focused(card)).toBe(true);
        await openLabelled();
        await card.focus();
        await page.keyboard.down("Enter");
        await add.focus();
        await page.keyboard.down("Enter");
        await page.keyboard.up("Enter");
        expect(await stored()).toBe(0);
        await expect(card).toBeVisible();

        // Escape closes the dialog and leaves Settings where it was.
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await expect(opener).toBeVisible();

        // Where Add will be, then the pointer goes down before the dialog is drawn and up on Add after.
        await opener.click();
        await expect(card).toBeVisible();
        const at = await add.boundingBox();
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
        await page.mouse.down();
        await opener.evaluate((b) => b.click());
        await expect(card).toBeVisible();
        await openLabelled();
        await page.mouse.up();
        expect(await stored()).toBe(0);

        // A press the person begins on Add does add, once.
        await add.click();
        await expect(card).toHaveCount(0);
        await expect.poll(stored).toBe(1);
    } finally { await ext.close(); }
});

// --- the self-approval warning ---

test("phone, 340px: the warning about sites that approve their own actions is drawn, and how a site is matched is folded under it", async () => {
    const { ext, page } = await open(TOUCH, { width: 340, height: 740 });
    try {
        const section = page.locator('[data-section="whitelist"]');
        const warning = section.locator(".set-note", { hasText: "A site here may answer its own approval prompts" });
        await warning.waitFor({ state: "attached" });
        if (!await warning.isVisible()) await section.locator("summary").first().click();
        await expect(warning).toBeVisible();
        const box = await warning.evaluate((e) => ({ height: e.getBoundingClientRect().height, cut: e.scrollHeight - e.clientHeight, wide: e.scrollWidth - e.clientWidth }));
        expect(box.height).toBeGreaterThan(40);
        expect(box.cut).toBeLessThanOrEqual(0);
        expect(box.wide).toBeLessThanOrEqual(0);
        const fold = section.getByRole("button", { name: "How a site is matched" });
        await expect(fold).toHaveAttribute("aria-expanded", "false");
        await expect.poll(() => section.locator(".disc-body").evaluate((e) => e.getBoundingClientRect().height)).toBe(0);
    } finally { await ext.close(); }
});

// --- a folded text is read by opening its fold ---

test("phone, 390px: each folded text of the settings is closed at first and is drawn whole once its fold is opened", async () => {
    const { ext, page } = await open(TOUCH, { width: 390, height: 844 });
    try {
        await page.evaluate(() => document.querySelectorAll("details.set-section").forEach((d) => { d.open = true; }));
        for (const [section, name, text] of [
            ["whitelist", "How a site is matched", "Each scheme and port is its own site."],
            ["manifests", "Details", "Without one, every call asks."],
            ["libraries", "Details", "it adds an import, never a permission"],
        ]) {
            const box = page.locator(`[data-section="${section}"]`), fold = box.getByRole("button", { name }), body = box.locator(".disc-body").first();
            await expect(fold, section).toHaveAttribute("aria-expanded", "false");
            await expect.poll(() => body.evaluate((e) => e.getBoundingClientRect().height), section).toBe(0);
            await fold.click();
            await expect(fold, section).toHaveAttribute("aria-expanded", "true");
            await expect(body, section).toContainText(text);
            await expect.poll(() => body.evaluate((e) => { const h = e.getBoundingClientRect().height; return h > 40 && e.scrollHeight - h < 1; }), section).toBe(true);
        }
    } finally { await ext.close(); }
});

// --- the visible labels of the add and filter fields ---

test("phone, 390px: each added label is nearer to its own field than to what is above it", async () => {
    const { ext, page } = await open(TOUCH, { width: 390, height: 844 });
    try {
        // The launch grants every site, which hides the fetch section's field, and the list's filter needs a long list.
        await page.addInitScript(() => { if (globalThis.chrome?.permissions) chrome.permissions.getAll = (done) => done({ origins: [] }); });
        await page.evaluate(async () => { for (let i = 1; i <= 7; i++) await chrome.runtime.sendMessage({ type: "SITE_ACCESS", payload: { edit: { op: "selfApprove", origin: `https://self-${i}.example`, on: true } } }); });
        await page.reload();
        await page.locator(".settings .set-search").waitFor();
        await page.evaluate(() => document.querySelectorAll("details.set-section").forEach((d) => { d.open = true; }));
        // The add form's JSON is a tree until Edit: its field, and so the field's label, are there in edit mode.
        await page.locator('[data-section="manifests"] .man-add').getByRole("button", { name: "Edit" }).click();
        for (const [section, count] of [["hostaccess", 1], ["whitelist", 2], ["manifests", 2]]) {
            const labels = page.locator(`[data-section="${section}"] label.perm-label`);
            await expect(labels, section).toHaveCount(count);
            const gaps = await labels.evaluateAll((all) => all.map((l) => {
                l.scrollIntoView({ block: "center" });
                const own = l.getBoundingClientRect(), field = l.control.getBoundingClientRect();
                const before = l.previousElementSibling || l.parentElement.previousElementSibling;
                return { label: l.textContent, below: field.top - own.bottom, above: own.top - before.getBoundingClientRect().bottom };
            }));
            for (const g of gaps) expect(g.below, `${g.label}: ${g.below} below, ${g.above} above`).toBeLessThan(g.above);
        }
    } finally { await ext.close(); }
});

// --- the remove button (.perm-x) under a finger, in the panel's and the overlay's app ---

const ORIGINS = ["https://a.co", "https://b.co", "https://a.test", "https://b.test", "https://c.test", "https://d.test", "https://alpha.example.com", "https://bravo.example.org", "https://charlie-reporting.example.net", "https://delta.example", "https://echo.example.com", "https://foxtrot-internal.example.org"];
/** Each list that has a remove button, by the selector of its buttons. */
const LISTS = {
    "allowed sites": ".perm-row .perm-x",
    "can see window.ml": ".perm-chip[data-visible] .perm-x",
    "denied": '.perm-chip .perm-x[aria-label^="Stop denying"]',
    "site access": '.perm-chip .perm-x[aria-label^="Revoke "][title]',
    "self-approving": '.perm-chip .perm-x[aria-label^="Remove "]',
    "policies": '.pol-row .perm-x[aria-label^="Remove policy"]',
    "hiding rules": '.pol-row .perm-x[aria-label^="Remove hiding"]',
    "manifests": ".man-row .perm-x",
    "libraries": ".lib-row .perm-x",
    "secrets": ".secrets-row .perm-x",
};
const CHIP_LISTS = ["can see window.ml", "denied", "site access", "self-approving"];

/** The extension with something in every such list, and the app's page (sidebar.html, or the chat page) open on Settings.
 *  Host grants, manifests and libraries cannot be made from here (a browser prompt, a process host, an approved card),
 *  so the page is answered for them. */
async function openLists(args, size, chat = false) {
    const ext = await launchExtension({ args });
    await configureExtension(ext.sw, { chatUrl: "http://127.0.0.1:1/", apiKey: "", apiFormat: "openai", model: "m" });
    const page = await ext.context.newPage();
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
    await page.goto(`chrome-extension://${ext.extensionId}/popup.html`);
    await page.evaluate(async (o) => {
        const send = (type, payload) => chrome.runtime.sendMessage({ type, payload });
        const site = (edit) => send("SITE_ACCESS", { edit });
        for (const origin of o.slice(0, 2)) await site({ op: "allow", origin, scope: "always" });
        for (const origin of o) {
            await site({ op: "visible", origin: origin.replace("://", "://see."), on: true });
            await site({ op: "deny", origin: origin.replace("://", "://no.") });
            await site({ op: "selfApprove", origin: origin.replace("://", "://own."), on: true });
        }
        for (const label of ["Block tracking pages", "Ask before the billing pages"]) await send("POLICIES", { op: "add", consumer: "fetch", effect: "deny", label, source: '(c) => c.kind === "page"' });
        for (const source of ["/files/agent/private", "/files/agent/example/*.log"]) await send("POLICIES", { op: "addFiles", effect: "hide", source });
        for (const name of ["EXAMPLE_TOKEN", "EXAMPLE_PASSWORD"]) await send("SECRET_REGISTRY", { op: "add", name, value: `${name}-not-a-real-value` });
    }, ORIGINS);
    await page.addInitScript((hosts) => {
        const manifest = (id, program) => ({ id, scope: "global", manifest: { program, version: { range: "*", args: [], pattern: "" }, command: { effects: ["read"], paths: "operands", flags: {} } }, origin: "person", created: 1760000000000, pin: { path: `/usr/bin/${program}`, fingerprint: "1:2:3:4", inRoot: false } });
        const library = (id, module) => ({ id, module, path: `/home/example/${module}.py`, root: "/home/example", sha256: "a".repeat(64), source: "SCALE = 2\n", names: [{ name: "SCALE", kind: "constant", signature: "" }], origin: "proposed", created: 1760000000000 });
        const answers = { MANIFESTS: { global: [manifest("m1", "mytool"), manifest("m2", "othertool")], workspace: [], shipped: ["cat"] }, LIBRARIES: { libraries: [library("l1", "stats_lib"), library("l2", "text_lib")] } };
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = (...a) => {
            const data = answers[a[0]?.type];
            if (!data) return send(...a);
            a[a.length - 1]({ data });
        };
        chrome.permissions.getAll = (cb) => cb({ origins: hosts.map((h) => `${h}/*`) });
    }, ORIGINS);
    await page.goto(`chrome-extension://${ext.extensionId}/${chat ? "chat.html#/settings/extension" : "sidebar.html"}`);
    if (!chat) await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator(".settings .set-search").waitFor();
    return { ext, page };
}

/** Bring every list's section into the document and open it, tab by tab, and run `each` on the tab while it is drawn. */
async function onEachTab(page, each) {
    const tabs = page.locator(".settings [role=tab]");
    const names = await tabs.count() ? ["Permissions", "Advanced"] : [null];
    for (const name of names) {
        if (name) await tabs.filter({ hasText: name }).click();
        if (name !== "Advanced") await expect(page.locator(".perm-row")).toHaveCount(ORIGINS.length + 2);
        if (name !== "Permissions") await expect(page.locator(".lib-row")).toHaveCount(2);
        await page.evaluate(() => { for (const d of document.querySelectorAll("details.set-section")) d.open = true; });
        await each(name);
    }
}

/** Every remove button drawn: its list, its box, the area that takes its press (the box, or the `::before` reaching past
 *  it), what that area runs into (another control or its press area, another chip), how many points across its 40px, around its
 *  middle press something else, and on a chip the chip's size, its line and the gap drawn between its text and the x. */
const measureRemoves = (page) => page.evaluate((lists) => {
    const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const area = (e) => {
        const r = e.getBoundingClientRect(), before = getComputedStyle(e, "::before");
        const out = (side) => (e.matches(".perm-x") && before.content !== "none" ? Math.max(0, -parseFloat(before[side]) || 0) : 0);
        return { left: r.left - out("left"), right: r.right + out("right"), top: r.top - out("top"), bottom: r.bottom + out("bottom") };
    };
    const inked = (e) => { const range = document.createRange(); range.selectNodeContents(e); return range.getBoundingClientRect(); };
    const others = [...document.querySelectorAll(".settings button, .settings input, .settings select, .settings textarea, .settings summary, .settings a, .perm-chip")]
        .filter((e) => e.getClientRects().length);
    const found = [];
    let sideways = 0;
    for (const [list, selector] of Object.entries(lists)) {
        for (const x of document.querySelectorAll(selector)) {
            if (!x.getClientRects().length) continue;
            x.scrollIntoView({ block: "center" });
            const r = x.getBoundingClientRect(), press = area(x), chip = x.closest(".perm-chip");
            const overlaps = others.filter((o) => o !== x && !o.contains(x) && hit(press, area(o)))
                .map((o) => o.getAttribute("aria-label") || `${o.tagName}.${o.className} ${o.textContent.slice(0, 30)}`);
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            // A row's button is round, so only a chip's area is asked for its corners. The points stop 1px inside the 40px: the
            // edge itself is where the next area starts.
            const points = [[0, 0], [-19, 0], [19, 0], [0, -19], [0, 19], ...(chip ? [[-19, -19], [19, -19], [-19, 19], [19, 19]] : [])];
            const missed = points.filter(([dx, dy]) => document.elementFromPoint(cx + dx, cy + dy) !== x).length;
            for (let e = x.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX)) sideways = Math.max(sideways, e.scrollWidth - e.clientWidth);
            found.push({
                list, name: x.getAttribute("aria-label"), width: r.width, height: r.height,
                areaWidth: press.right - press.left, areaHeight: press.bottom - press.top, overlaps, missed,
                chip: chip ? chip.getBoundingClientRect().height : null, chipWidth: chip ? chip.getBoundingClientRect().width : null,
                top: chip ? chip.offsetTop : null, gap: chip ? inked(x).left - inked(chip.querySelector(".perm-host")).right : null,
            });
        }
    }
    return { found, overflow: Math.max(sideways, document.scrollingElement.scrollWidth - innerWidth) };
}, LISTS);

/** The measurements of both tabs together. */
async function removes(page) {
    const found = [];
    await onEachTab(page, async () => {
        const m = await measureRemoves(page);
        expect(m.overflow).toBeLessThanOrEqual(0);
        found.push(...m.found);
    });
    return found;
}

for (const width of [390, 1100]) {
    test(`touch, ${width}px: every list's remove button takes a press over 40px and runs into nothing`, async () => {
        const { ext, page } = await openLists(TOUCH, { width, height: 844 });
        try {
            const found = await removes(page);
            expect([...new Set(found.map((f) => f.list))].sort()).toEqual(Object.keys(LISTS).sort());
            for (const f of found) {
                expect.soft(Math.min(f.areaWidth, f.areaHeight), `${f.name}: ${f.areaWidth} x ${f.areaHeight}`).toBeGreaterThanOrEqual(39.5);
                expect.soft(f.overlaps, `${f.name}: what its area covers`).toEqual([]);
                expect.soft(f.missed, `${f.name}: points of 40px that press something else`).toBe(0);
            }
            // The chips under test wrap, and at the wider size also stand side by side.
            for (const list of CHIP_LISTS) {
                const chips = found.filter((f) => f.list === list), lines = new Set(chips.map((f) => f.top)).size;
                expect(lines, `${list}: the chips wrap`).toBeGreaterThan(1);
                if (width === 1100) expect(lines, `${list}: some chips share a line`).toBeLessThan(chips.length);
                for (const f of chips) expect.soft(f.chip, `${list}: a chip's height`).toBeLessThanOrEqual(32.5);
            }
        } finally { await ext.close(); }
    });
}

test("touch, 390px: a chip is drawn about as wide as under a mouse, with its x close to the text", async () => {
    const chipsOf = async (args) => {
        const { ext, page } = await openLists(args, { width: 390, height: 844 });
        try { return (await removes(page)).filter((f) => CHIP_LISTS.includes(f.list)); } finally { await ext.close(); }
    };
    const mouse = await chipsOf([]), touch = await chipsOf(TOUCH);
    expect(touch.map((f) => f.name)).toEqual(mouse.map((f) => f.name));
    for (const [i, f] of touch.entries()) {
        expect.soft(f.chipWidth - mouse[i].chipWidth, `${f.name}: wider than under a mouse`).toBeLessThanOrEqual(6);
        expect.soft(f.gap, `${f.name}: between the text and the x`).toBeLessThanOrEqual(8.5);
    }
    // The same chips share each line as under a mouse, two short names among them.
    const lines = (found) => CHIP_LISTS.map((list) => {
        const chips = found.filter((f) => f.list === list);
        return chips.map((f, i) => i > 0 && f.top === chips[i - 1].top);
    });
    expect(lines(touch)).toEqual(lines(mouse));
    const short = ["Revoke a.co", "Revoke b.co"].map((name) => touch.find((f) => f.name === name));
    expect(short[1].top, "a.co and b.co stand side by side").toBe(short[0].top);
});

test("mouse: every list's remove button is 18 x 18", async () => {
    const { ext, page } = await openLists([], { width: 390, height: 844 });
    try {
        for (const f of await removes(page)) expect.soft([f.width, f.height], f.list).toEqual([18, 18]);
    } finally { await ext.close(); }
});

// The chat page sizes these buttons itself (chat.css), over the same stylesheet.
for (const [pointer, args, side] of [["touch", TOUCH, 44], ["mouse", [], 32]]) {
    test(`chat page, ${pointer}: the remove buttons are ${side}px and the chips keep their own padding`, async () => {
        const { ext, page } = await openLists(args, { width: 390, height: 844 }, true);
        try {
            const found = await removes(page);
            expect([...new Set(found.map((f) => f.list))].sort()).toEqual(Object.keys(LISTS).sort());
            for (const f of found) expect.soft([f.width, f.height], f.list).toEqual([side, side]);
            const chips = new Set();
            await onEachTab(page, async () => {
                for (const s of await page.evaluate(() => [...document.querySelectorAll(".perm-chip")].filter((c) => c.getClientRects().length).map((c) => getComputedStyle(c).padding))) chips.add(s);
            });
            expect([...chips]).toEqual(["3px 4px 3px 10px"]);
        } finally { await ext.close(); }
    });
}
