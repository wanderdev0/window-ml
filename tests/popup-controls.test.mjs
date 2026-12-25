// popup-controls.test.mjs — what the toolbar popup's controls do that a row per setting does not reach: the segmented
// choices' arrow keys, the self-approval confirmation's focus and Escape, what a redraw keeps, the VRAM bar and one
// model's unload, the typed model and the tooltips. The popup is loaded as in popup.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { byId as el, chosen, click, loadedModel, loadedModel2, loadPopup, pickModel, presets, radio, siteShows, statusLine as status, tipOf } from "./helpers-popup-fixture.mjs";
import { sameNode } from "./same-node.mjs";

const ORIGIN = "https://site.example";
/** A SITE_ACCESS answer whose decision is `before`, then `after()` once that returns one. */
const siteAnswers = (before, after) => (pl) => ({ data: { lists: { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, origin: pl.origin, decision: after(pl) ?? before } });
/** The SITE_ACCESS payloads that carry an edit. */
const siteEdits = (p) => p.payloads("SITE_ACCESS").filter((pl) => pl.edit);
/** The VRAM block's use line and the names of the resident models. */
const vram = (p) => [p.doc.querySelector(".vr-use").textContent, ...[...p.doc.querySelectorAll(".vr-name")].map((n) => n.textContent)].join("\n");
/** A grant's switch. */
const grantSwitch = (p, name) => p.doc.querySelector(`input[data-grant="${name}"]`);
/** Wait long enough for the popup's fixed-delay work (the 500 ms VRAM poll runs at 5 ms with `fastTimers`). */
const settle = (p) => p.flush(12);

// --- segmented choices: the arrow keys ---

/** Press a key on the focused element. */
const press = async (p, key) => { p.doc.activeElement.dispatchEvent(new p.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); await p.flush(2); };

test("popup: a segmented choice is a radio group the arrows move along, focus with them, stopping at its ends", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    radio(p, "theme", "auto").focus();
    assert.deepEqual(["auto", "dark", "light"].map((v) => radio(p, "theme", v).tabIndex), [0, -1, -1], "Tab reaches the chosen one only");
    for (const [key, now] of [["ArrowRight", "dark"], ["ArrowDown", "light"], ["ArrowRight", "light"], ["ArrowLeft", "dark"], ["Home", "auto"], ["ArrowUp", "auto"], ["End", "light"]]) {
        await press(p, key);
        assert.equal(chosen(p, "theme"), now, key);
        assert.equal(p.doc.activeElement.dataset.v, now, `${key}: focus`);
    }
    assert.equal(p.syncStore.theme, "light");
});

test("popup: the arrows work the site's access choice and the four corners too", async () => {
    let decision = "unknown";
    const p = await loadPopup({ preset: presets.connected(), answers: { SITE_ACCESS: siteAnswers("unknown", (pl) => { if (pl.edit) decision = pl.edit.scope ?? "unknown"; return decision; }) } });
    radio(p, "access", "unknown").focus();
    await press(p, "ArrowLeft");
    assert.deepEqual(siteEdits(p), [], "Off stays Off: the arrows never wrap round to Always");
    await press(p, "ArrowRight");
    assert.deepEqual(siteEdits(p).map((e) => e.edit), [{ op: "allow", origin: ORIGIN, scope: "session" }]);
    radio(p, "cardCorner", "bottom-right").focus();
    await press(p, "ArrowLeft");
    assert.equal(p.syncStore.cardCorner, "bottom-left");
});

// --- the self-approval confirmation ---

/** A site asking to approve its own actions. */
const SELF = { origin: ORIGIN, domain: "site.example", kind: "selfApprove", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: true, reason: "my own tool" };

test("popup: the confirmation opens with Deny focused and Allow disabled, and Escape after a click on its text closes it with nothing sent", async () => {
    const p = await loadPopup({ accessRequests: () => ({ requests: [SELF] }) });
    await click(p, p.doc.querySelector(".req-buttons button"));
    const dialog = el(p, "selfApproveDialog");
    assert.equal(dialog.hidden, false);
    sameNode(p.doc.activeElement, el(p, "selfApproveDeny"));
    assert.equal(el(p, "selfApproveAllow").disabled, true);
    // A click on the text moves focus to the box, which has to be focusable for Escape to reach the popup at all.
    const box = dialog.querySelector(".md-box");
    assert.equal(box.getAttribute("tabindex"), "-1");
    box.focus();
    const escape = new p.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    box.dispatchEvent(escape);
    await p.flush(2);
    assert.equal(escape.defaultPrevented, true, "the browser does not close the popup on it");
    assert.equal(dialog.hidden, true);
    assert.equal(p.sent.some((m) => m.type === "ACCESS_REQUESTS" && m.payload?.decision), false, "neither a grant nor a denial");
    assert.equal(p.sent.some((m) => m.type === "SITE_ACCESS" && m.payload?.edit), false);
    assert.equal(p.doc.querySelectorAll(".req-row").length, 1, "still waiting");
    sameNode(p.doc.activeElement, p.doc.querySelector(".req-buttons button"), "focus returns to Review…");
});

// --- waiting: an answer, and what a redraw keeps ---

test("popup: Free all redraws the VRAM block only: a ticked Let it start agents too stays ticked", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: true, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ preset: presets.connected(), fastTimers: true, accessRequests: () => ({ requests: [request] }) });
    const box = () => p.doc.querySelector(".req-check input");
    await click(p, box());
    el(p, "unload").click();
    await settle(p);
    assert.equal(vram(p), "Nothing loaded");
    assert.equal(box().checked, true);
});

test("popup: an answered request leaves the list before the worker replies", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ answers: { ACCESS_REQUESTS: (pl) => (pl.decision ? { data: { requests: [] }, delay: 500 } : { data: { requests: [request] } }) } });
    await click(p, p.doc.querySelector(".req-buttons button"), 1);
    sameNode(p.doc.querySelector(".req-row"), null);
    assert.equal(el(p, "waiting").hidden, true);
});

test("popup: denying an allowed site takes Off, then Deny, and each edit reads the waiting requests again", async () => {
    let decision = "always";
    const p = await loadPopup({ answers: { SITE_ACCESS: siteAnswers("always", (pl) => { if (pl.edit) decision = pl.edit.op === "deny" ? "denied" : "unknown"; return decision; }) } });
    sameNode(el(p, "siteDeny"), null, "an allowed site has no Deny of its own");
    const reads = () => p.payloads("ACCESS_REQUESTS").length;
    const before = reads();
    await click(p, radio(p, "access", "unknown"), 5);
    await click(p, el(p, "siteDeny"), 5);
    assert.deepEqual(siteEdits(p).map((e) => e.edit.op), ["revoke", "deny"]);
    assert.equal(siteShows(p).pill, "Denied");
    assert.equal(reads(), before + 2);
});

// --- VRAM: the capacity bar, the spill, one model's unload ---

test("popup: with the box's capacity the use is named against it and a bar is split by model; with none there is no bar", async () => {
    const GIB = 1024 ** 3;
    const info = { compute: { system_compute: { total_memory: 64 * GIB }, supported_gpus: [{ gpu_id: "0", name: "A", runner: "cuda", total_memory: 24 * GIB, free_memory: GIB }, { gpu_id: "1", name: "B", runner: "cuda", total_memory: 24 * GIB, free_memory: GIB }] } };
    const p = await loadPopup({ preset: presets.connected({ loaded: [loadedModel(), loadedModel2()] }), answers: { OLLAMA_INFO: () => ({ data: info }) } });
    assert.equal(p.doc.querySelector(".vr-use").textContent, "14.50 GiB of 48.00 GiB");
    assert.deepEqual([...p.doc.querySelectorAll(".vr-bar span")].map((s) => Math.round(parseFloat(s.style.width))), [23, 7]);
    const q = await loadPopup({ preset: presets.connected(), answers: { OLLAMA_INFO: () => ({ data: null }) } });
    assert.equal(q.doc.querySelector(".vr-use").textContent, "11.00 GiB in use");
    sameNode(q.doc.querySelector(".vr-bar"), null);
});

test("popup: a model partly in system RAM says how much of it, and its Unload unloads that model alone", async () => {
    const offloaded = loadedModel({ sizeGB: 16, sizeBytes: 16 * 1024 ** 3 });
    let gone = false;
    const p = await loadPopup({ preset: presets.connected(), answers: {
        OLLAMA_PS: () => ({ data: gone ? [loadedModel2()] : [offloaded, loadedModel2()] }),
        OLLAMA_UNLOAD: () => { gone = true; return { data: ["qwen3:14b"] }; },
    } });
    const chip = p.doc.querySelector(".vr-chip.warn");
    assert.equal(chip.textContent, "31% CPU");
    assert.equal(await tipOf(p, chip), "5.00 GiB of it is in system RAM, so it runs slower");
    await click(p, p.doc.querySelector('[aria-label="Unload qwen3:14b"]'), 5);
    assert.deepEqual(p.payloads("OLLAMA_UNLOAD"), [{ model: "qwen3:14b" }]);
    assert.deepEqual(status(p), ["Unloaded: qwen3:14b", "ok"]);
    assert.equal(p.payloads("OLLAMA_PS").length, 2, "gone at the first read, so no polling for the other model");
});

// --- the model field and the tooltips ---

test("popup: a model the server does not list is taken as typed", async () => {
    const p = await loadPopup({ preset: presets.connected() });
    await pickModel(p, "gpt-5.1-preview");
    await click(p, el(p, "save"), 5);
    assert.equal(p.syncStore.model, "gpt-5.1-preview");
});

test("popup: every control that had a tooltip still has one, in the panel's", async () => {
    const request = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: Date.now(), state: "pending", asks: 1, allowed: false };
    const p = await loadPopup({ preset: presets.connected(), accessRequests: () => ({ requests: [request] }) });
    const button = (words) => [...p.doc.querySelectorAll(".req-buttons button")].find((b) => b.textContent === words);
    for (const [find, tip] of [
        [el(p, "openExtensions"), "This extension's page in the browser: pin it, turn it off, allow it in incognito"],
        [el(p, "openChat"), "All sessions and chats: read them, answer them, start new ones"],
        [el(p, "openConfig"), "Settings: connection, permissions, appearance"],
        [p.doc.querySelector(".secret-eye"), "Show or hide what is typed"],
        [el(p, "test"), "Saves, then sends a test prompt"],
        [el(p, "save"), "Save without testing"],
        [grantSwitch(p, "sheets").parentElement, "Grant host access to Google Sheets (docs.google.com)"],
        [grantSwitch(p, "incognito").parentElement, "Open the browser's extension settings to allow Incognito"],
        [el(p, "stopAllRuns"), "Abort all in-flight agent runs and clear their saved state"],
        [el(p, "unload"), "Evict all loaded models from VRAM"],
        [el(p, "refreshVram"), "Refresh VRAM usage"],
        [radio(p, "access", "session"), "Allowed until the browser restarts"],
        [el(p, "siteDeny"), "Refuse it, and stop it asking"],
        [button("Allow this session"), "Allowed until the browser restarts"],
        [button("Deny"), "Refuse it, and stop it asking. Undo in DevTools Settings → Permissions."],
    ]) assert.equal(await tipOf(p, find), tip);
    sameNode(p.doc.querySelector("[title]"), null, "no browser tooltips");
});
