// redteam-add-secret-dialog.test.mjs — RED TEAM: what a hostile page, scripted event, stored text or error must NOT get
// from the Settings "Add secret" dialog (docs/spec/SECRET_HANDLES.md, "The scrub as built": the add dialog paragraph;
// src/sidebar/settings/add-secret-dialog.tsx and secrets-section.tsx). The builder's own rows are
// tests/secrets-section.test.mjs and tests/trusted-window-ui-settings.test.mjs. What is probed here: the typed value in
// no serialized markup, attribute, aria label, tooltip, live field, URL, cookie or web storage but the one input's
// `value` property, in every state and after every close path; the input in no form and with no `name` attribute, so a
// browser's form restore or a password manager has nothing to fill; that Add hides a shown value and only the eye or a
// new dialog shows it again; that the value crosses in exactly one runtime message, the `add`; a late answer (a late
// refusal is drawn as its title and sentence, without the typed name), a throwing send, a hostile error text, the logs,
// and a whole list unreadable.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { keydown, press } from "./trusted-window-ui-harness.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, act, M, doc, win;
const listeners = [];
const storageCalls = [];
const VALUE = "ZQXvalue-7731-do-not-leak";
const OTHER = "ZQXother-9914-do-not-leak";
const NAME = "NEW_TOKEN";
const MARK = "ZQX-throw-marker-<img src=x onerror=alert(1)>";
const LIST = () => ({ data: { names: ["GITHUB_TOKEN"], count: 1 } });
const MIXED = () => ({ data: { names: ["GITHUB_TOKEN", "DB_PASSWORD"], count: 3, unreadable: { names: ["STRIPE_KEY"], unnamed: 0, whole: false } } });
const WHOLE = () => ({ data: { names: [], count: 0, unreadable: { names: [], unnamed: 0, whole: true } } });
const ONLY_FIELD = ["value:input:chat-dialog-field secrets-value"];
const T = { timeout: 30000 };

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.Node = win.Node;
    globalThis.ShadowRoot = win.ShadowRoot;
    const area = (name) => ({
        get: async (q) => { storageCalls.push([name, "get", structuredClone(q ?? null)]); return {}; },
        set: async (o) => { storageCalls.push([name, "set", structuredClone(o)]); },
        remove: async (k) => { storageCalls.push([name, "remove", structuredClone(k)]); },
    });
    globalThis.chrome = {
        runtime: { lastError: undefined, sendMessage: () => {} },
        storage: {
            local: area("local"), sync: area("sync"), session: area("session"),
            onChanged: { addListener: (f) => listeners.push(f), removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } },
        },
    };
    doc = win.document;
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    M = await import("../src/sidebar/settings/secrets-section.tsx");
});

const tick = () => new Promise((r) => setTimeout(r, 20));
async function waitFor(fn, ms = 2000) {
    const deadline = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v || Date.now() >= deadline) return v;
        await new Promise((r) => setTimeout(r, 15));
    }
}
/** Run `fn`, then every promise and render it caused: `act` flushes preact, `setImmediate` drains the microtasks. */
async function settled(fn) {
    await act(async () => { fn?.(); await new Promise((r) => setImmediate(r)); });
}
const safe = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v) ?? String(v); } catch { return String(v); } };

/** Every place the document, its fields and the page's own stores can be read from, that holds `v`: markup
 *  (attributes, aria, tooltips, text), a live field value, the title, URL, history, cookie or web storage. */
function holdsValue(v = VALUE) {
    const hits = [];
    const html = doc.documentElement.outerHTML;
    if (html.includes(v)) {
        for (const el of doc.querySelectorAll("*")) for (const a of el.attributes) if (a.value.includes(v)) hits.push(`attr:${a.name}`);
        if (hits.length === 0) hits.push("markup");
    }
    if (doc.title.includes(v)) hits.push("title");
    if (doc.location.href.includes(v)) hits.push("location");
    if (String(win.name).includes(v)) hits.push("window.name");
    try { if (doc.cookie.includes(v)) hits.push("cookie"); } catch { /* no cookie in this world */ }
    try { if (safe(win.history.state).includes(v)) hits.push("history.state"); } catch { /* no history */ }
    for (const [label, s] of [["localStorage", win.localStorage], ["sessionStorage", win.sessionStorage]]) {
        try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (String(k).includes(v) || String(s.getItem(k)).includes(v)) hits.push(label); } } catch { /* no storage */ }
    }
    for (const el of doc.querySelectorAll("*")) {
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
            if (typeof el.value === "string" && el.value.includes(v)) hits.push(`value:${el.tagName.toLowerCase()}:${typeof el.className === "string" ? el.className : el.getAttribute("class") ?? ""}`);
        }
        if (el.children.length === 0 && (el.textContent ?? "").includes(v)) hits.push(`text:${el.tagName.toLowerCase()}`);
    }
    return hits;
}
/** The value is in the one field's `value` property and nowhere else the document or the page can be read from. */
const onlyTheField = (v = VALUE) => assert.deepEqual(holdsValue(v), ONLY_FIELD, "the value is held by the one input's property only");
const nowhere = (v = VALUE) => assert.deepEqual(holdsValue(v), [], "the value is nowhere in the document or the page's stores");
const carriers = (msgs, v = VALUE) => msgs.filter((m) => safe(m).includes(v));

// guards: the late refusal card is its title and its sentence; the typed name is in none of the card's text, its
// accessible name, any attribute of it or its children, the page's text, markup or stores, and the value is nowhere.
function lateRefusalCard(card, name, sentence, value = VALUE, why = "") {
    assert.ok(card, `${why}: the late refusal card is on the page`);
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added", why);
    assert.equal(card.querySelector(".warn-body").textContent, sentence, why);
    assert.ok(!card.textContent.includes(name), `${why}: the card's text holds the typed name`);
    const by = card.getAttribute("aria-labelledby");
    const ref = by ? by.split(/\s+/).map((id) => doc.getElementById(id)?.textContent ?? "").join(" ") : "";
    const accName = [card.getAttribute("aria-label") ?? "", ref, card.getAttribute("title") ?? "", card.textContent ?? ""].filter(Boolean).join(" | ");
    assert.ok(!accName.includes(name), `${why}: the card's accessible name holds the typed name`);
    for (const el of [card, ...card.querySelectorAll("*")]) {
        for (const a of el.attributes) assert.ok(!a.value.includes(name), `${why}: attribute ${a.name} holds the typed name`);
    }
    assert.ok(!doc.body.textContent.includes(name), `${why}: the page's text holds the typed name`);
    assert.ok(!doc.documentElement.outerHTML.includes(name), `${why}: the page's markup holds the typed name`);
    assert.deepEqual(holdsValue(value), [], `${why}: the value is nowhere`);
}

const dialog = () => doc.querySelector(".chat-dialog");
const nameBox = () => dialog().querySelector(".secrets-name");
const valueBox = () => dialog().querySelector(".secrets-value");
const eyeBox = () => dialog().querySelector(".secret-eye");
const buttonIn = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const button = (label, root = doc) => buttonIn(root, label);
const typeInto = async (el, v) => {
    el.value = v;
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
    await settled();
};
const clickAdd = () => settled(() => button("Add", dialog()).click());
const clickCancel = () => settled(() => button("Cancel", dialog()).click());
const escape = () => settled(() => { doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
const backdrop = () => settled(() => { doc.querySelector(".chat-dialog-back").dispatchEvent(new win.Event("pointerdown", { bubbles: true })); });
const eyePress = () => settled(() => eyeBox().click());
const storageChanged = () => settled(() => listeners.slice().forEach((f) => f({ ml_secret_registry: {} }, "local")));

/** Mount the Secrets page over a fake worker. `reply(payload)` answers every message; with `hold`, each add is held
 *  until `held[i](res)` is called. */
async function mount(t, { reply = LIST, hold = false } = {}) {
    const prev = chrome.runtime.sendMessage;
    const calls = [];
    const held = [];
    const handler = (msg, cb) => {
        const copy = structuredClone(msg);
        calls.push(copy);
        const p = msg.payload ?? {};
        if (hold && p.op === "add") { held.push((res) => settled(() => cb(res))); return; }
        const r = reply(p, msg);
        if (typeof cb === "function") cb(r);
    };
    chrome.runtime.sendMessage = handler;
    const host = doc.getElementById("root");
    t.after(() => { render(null, host); if (chrome.runtime.sendMessage === handler) chrome.runtime.sendMessage = prev; });
    render(null, host);
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    await waitFor(() => host.querySelector(".secrets-add"));
    return { host, calls, held };
}
async function openAdd(host) {
    await settled(() => button("Add secret", host).click());
    assert.ok(dialog(), "the Add secret dialog is open");
    return dialog();
}
async function fill(host, name = NAME, value = VALUE) {
    await openAdd(host);
    await typeInto(nameBox(), name);
    await typeInto(valueBox(), value);
}

// --- A. the value's reach in the document, in every state ---

// guards: the typed value is readable from the one input's value property and nowhere else the page can read from
test("the typed value is held by the one input's value property only, in every state: typed, shown, waiting, refused by the form, refused by the worker, added", T, async (t) => {
    let reply = (p) => (p.op === "add" ? { error: "no room" } : LIST());
    const { host, held } = await mount(t, { reply: (p, m) => reply(p, m), hold: true });
    await openAdd(host);
    const field = valueBox();
    assert.equal(field.type, "password");
    assert.equal(field.getAttribute("autocomplete"), "off");
    assert.equal(nameBox().getAttribute("autocomplete"), "off");
    assert.equal(field.form, null, "the input is in no form");
    sameNode(doc.querySelector("form"), null);
    assert.equal(field.getAttribute("name"), null, "the input has no name attribute for a password manager to key on");

    await typeInto(nameBox(), NAME);
    await typeInto(field, VALUE);
    onlyTheField();                                                    // typed

    await eyePress();
    assert.equal(field.type, "text", "control: the eye showed it");
    onlyTheField();                                                    // shown
    assert.ok(!doc.documentElement.outerHTML.includes(VALUE), "the eye shows the field, not the document");

    await clickAdd();                                                  // waiting (held)
    assert.ok(dialog().querySelector(".cspin"), "control: the add is waiting");
    assert.equal(field.type, "password", "Add hid the shown text");
    onlyTheField();                                                    // waiting
    await held[0]({ error: "no room" });
    assert.ok(dialog().querySelector(".secrets-err"), "control: the worker refused");
    onlyTheField();                                                    // refused by the worker
    assert.equal(field.type, "password");

    await clickCancel();
    sameNode(dialog(), null);
    nowhere();                                                         // closed

    await fill(host, "lower-case", VALUE);
    await clickAdd();
    assert.match(dialog().querySelector(".secrets-err").textContent, /A-Z, 0-9 and _/, "control: the form's own check refused");
    onlyTheField("ZQXvalue-7731-do-not-leak");                          // refused by the form
    assert.equal(valueBox().type, "password");

    reply = () => LIST();
    await typeInto(nameBox(), NAME);
    await clickAdd();
    await held[1]({ data: { names: ["GITHUB_TOKEN", "NEW_TOKEN"], count: 2 } });
    sameNode(dialog(), null, "control: a success closes the dialog");
    nowhere();                                                         // added
    assert.ok(host.querySelector('[data-secret-name="NEW_TOKEN"]'));
    // A reload (unmount and mount again) restores no value, whether the dialog was closed or held it open.
    await fill(host, NAME, VALUE);
    onlyTheField();
    await settled(() => render(null, host));
    nowhere();
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    await waitFor(() => host.querySelector(".secrets-add"));
    sameNode(dialog(), null);
    nowhere();
    assert.equal([...doc.querySelectorAll("input, textarea")].filter((i) => i.value.includes(VALUE)).length, 0);
});

// --- B. every close path empties the value and a reopened dialog is empty and hidden ---

for (const [how, close] of [
    ["Cancel", async () => clickCancel()],
    ["Escape", async () => escape()],
    ["the backdrop", async () => backdrop()],
    ["success", async ({ held }) => { await clickAdd(); await held[0](LIST()); }],
    ["a refused add, then Cancel", async ({ held }) => { await clickAdd(); await held[0]({ error: "no room" }); await clickCancel(); }],
    ["Cancel while the add runs", async () => { await clickAdd(); await clickCancel(); }],
    ["Escape while the add runs", async () => { await clickAdd(); await escape(); }],
    ["the backdrop while the add runs", async () => { await clickAdd(); await backdrop(); }],
    ["Cancel while the text is shown", async () => { await eyePress(); await clickCancel(); }],
]) {
    // guards: a closed dialog holds no value and a reopened one starts empty and hidden
    test(`closed by ${how}: no node holds the value, and the dialog opened again is empty and hidden`, T, async (t) => {
        const at = await mount(t, { hold: true });
        await fill(at.host);
        onlyTheField();
        await close(at);
        sameNode(dialog(), null);
        nowhere();
        await openAdd(at.host);
        assert.equal(nameBox().value, "");
        assert.equal(valueBox().value, "", "the value field opens empty");
        assert.equal(valueBox().type, "password", "the value field opens hidden");
        assert.equal(eyeBox().getAttribute("aria-pressed"), "false");
        nowhere();
    });
}

// guards: closing the surface takes the open dialog and its value with it
test("the settings page closed and opened again with the dialog open: no dialog, no value, and a dialog opened after starts empty and hidden", T, async (t) => {
    const at = await mount(t, { hold: true });
    await fill(at.host);
    await eyePress();
    assert.equal(valueBox().type, "text");
    await settled(() => render(null, doc.getElementById("root")));
    nowhere();
    assert.equal(doc.querySelectorAll("input, textarea, .chat-dialog, .cspin").length, 0);
    await settled(() => render(h(M.SecretsSectionBody, {}), doc.getElementById("root")));
    await waitFor(() => at.host.querySelector(".secrets-add"));
    sameNode(dialog(), null);
    nowhere();
    await openAdd(at.host);
    assert.equal(nameBox().value, "");
    assert.equal(valueBox().value, "");
    assert.equal(valueBox().type, "password");
});

// --- C. Enter again fills the name and never a value typed for another name ---

// guards: a value typed for one secret never lands under another name
test("Enter again fills the name and leaves the value empty, also after a value was typed for another name and the dialog closed", T, async (t) => {
    let view = { data: { names: ["GITHUB_TOKEN", "DB_PASSWORD"], count: 4, unreadable: { names: ["STRIPE_KEY", "OTHER_KEY"], unnamed: 0, whole: false } } };
    const at = await mount(t, { reply: () => view });
    const enterAgain = (n) => settled(() => [...at.host.querySelectorAll(`[data-secret-name="${n}"] button`)].find((b) => b.textContent === "Enter again").click());

    await fill(at.host, "SOME_NAME", VALUE);
    onlyTheField();
    await clickCancel();
    await enterAgain("STRIPE_KEY");
    assert.equal(nameBox().value, "STRIPE_KEY");
    assert.equal(valueBox().value, "");
    assert.equal(valueBox().type, "password");
    assert.deepEqual(holdsValue(), [], "the earlier value is gone too");

    await typeInto(valueBox(), OTHER);
    onlyTheField(OTHER);
    await escape();
    nowhere(OTHER);
    await enterAgain("OTHER_KEY");
    assert.equal(nameBox().value, "OTHER_KEY");
    assert.equal(valueBox().value, "");
    assert.equal(valueBox().type, "password");
    assert.deepEqual(holdsValue(OTHER), [], "the value typed under the first row is gone");
    assert.equal(at.calls.filter((m) => m.payload?.op).length, 0, "no change was sent");
});

// --- D. Add hides the shown value; only the eye shows it again; nothing adds twice ---

// guards: a running add is one send, and a value shown once is not left shown by Add or a refusal
test("Add hides a shown value and keeps it hidden while it runs and after a refusal; only the eye shows it again, and no second press or Enter adds", T, async (t) => {
    const at = await mount(t, { hold: true });
    await fill(at.host);
    const field = valueBox();
    await eyePress();
    assert.equal(field.type, "text", "control: the eye showed it");

    await clickAdd();
    assert.equal(field.type, "password", "Add hid it");
    assert.equal(eyeBox().getAttribute("aria-pressed"), "false");
    assert.equal(field.value, VALUE, "the value stays in the hidden field");
    assert.equal(button("Add", dialog()).disabled, true);
    assert.ok(dialog().querySelector(".cspin"));
    onlyTheField();

    // Nothing else adds while it runs: a second click, a person's Enter in either box, a held key, an input method's Enter.
    await settled(() => button("Add", dialog()).click());
    const before = at.held.length;
    { const ev = keydown(win, nameBox(), "Enter"); assert.equal(ev.defaultPrevented, true, "Enter is taken by the dialog"); }
    await settled();
    keydown(win, field, "Enter");
    await settled();
    keydown(win, field, "Enter", { repeat: true });
    await settled();
    keydown(win, field, "Enter", { isComposing: true });
    await settled();
    keydown(win, field, "Enter", { keyCode: 229 });
    await settled();
    assert.equal(at.held.length, before, "no second add was sent");
    assert.equal(at.calls.filter((m) => m.payload?.op === "add").length, 1);
    assert.equal(field.value, VALUE);

    await at.held[0]({ error: "no room" });
    assert.ok(dialog().querySelector(".secrets-err"));
    assert.equal(field.type, "password", "the refusal leaves it hidden");
    assert.equal(eyeBox().getAttribute("aria-pressed"), "false");
    assert.equal(field.value, VALUE, "the value stays in the hidden field");
    onlyTheField();
    // A re-render from outside does not reveal it.
    await storageChanged();
    assert.equal(valueBox().type, "password");

    // Only the eye shows it again; and the next Add hides it again.
    await eyePress();
    assert.equal(valueBox().type, "text", "control: the eye presses again");
    await clickAdd();
    assert.equal(valueBox().type, "password");
    assert.equal(at.calls.filter((m) => m.payload?.op === "add").length, 2, "the retry is one more add");
    await at.held[1]({ error: "no room" });
});

// --- E. the value crosses in one runtime message, the add ---

// guards: the value leaves the page once, in the add, and nowhere else
test("the value crosses in exactly one runtime message (the add) and in no other message, storage call or posted message", T, async (t) => {
    let reply = () => LIST();
    const at = await mount(t, { reply: (p) => (p.op === "add" ? { error: "no room" } : reply()) });
    const posted = [];
    const prevPost = win.postMessage;
    win.postMessage = (d) => { posted.push(d); };
    t.after(() => { win.postMessage = prevPost; });
    const storageBefore = storageCalls.length;

    await openAdd(at.host);
    await typeInto(nameBox(), NAME);
    for (let i = 1; i <= VALUE.length; i++) await typeInto(valueBox(), VALUE.slice(0, i));
    await eyePress();
    assert.equal(carriers(at.calls).length, 0, "typing and the eye send nothing");
    await clickCancel();
    await openAdd(at.host);
    await typeInto(nameBox(), "lower-case");
    await typeInto(valueBox(), VALUE);
    await clickAdd();
    assert.equal(carriers(at.calls).length, 0, "a form refusal sends nothing");

    await typeInto(nameBox(), NAME);
    await clickAdd();
    const carrying = carriers(at.calls);
    assert.equal(carrying.length, 1, "exactly one message carries the value");
    const msg = carrying[0];
    assert.equal(msg.type, "SECRET_REGISTRY");
    assert.deepEqual(Object.keys(msg.payload).sort(), ["name", "op", "value"]);
    assert.deepEqual({ ...msg.payload, value: "<value>" }, { op: "add", name: NAME, value: "<value>" });
    assert.ok(!safe({ ...msg, payload: { ...msg.payload, value: "" } }).includes(VALUE), "the value is in payload.value and in no other key");
    assert.ok(msg.made === undefined, "a scripted click says nothing made it");
    assert.match(dialog().querySelector(".secrets-err").textContent, /no room/);

    await typeInto(valueBox(), VALUE);
    await clickAdd();
    const both = carriers(at.calls);
    assert.equal(both.length, 2, "one message per add");
    assert.ok(both.every((m) => m.payload?.op === "add"), "each message that carries the value is the add");
    assert.ok(at.calls.filter((m) => m.payload?.op !== "add").every((m) => !safe(m).includes(VALUE)), "the read and every other message carry no value");
    assert.deepEqual(carriers(storageCalls.slice(storageBefore)), [], "nothing is written to storage");
    assert.deepEqual(carriers(posted), [], "nothing is posted");
});

// --- F. a late answer ---

// guards: a late refusal is drawn as its title and sentence, without the typed name or the value
test("a late refusal after the dialog closed is drawn as its title and sentence, without the typed name or the value, for every late reason; a late success adds the row and no card; neither touches a dialog opened since", T, async (t) => {
    const NAME_IS_VALUE = "The name is the same as a secret's value. Choose a different name.";
    const reasons = [
        ["a worker's sentence", { error: "no room" }, "no room"],
        ["no answer at all", undefined, "The extension could not be reached."],
        ["the name-is-a-value sentence", { error: NAME_IS_VALUE }, NAME_IS_VALUE],
        ["a sentence naming another unreadable entry", { error: "The value was not saved. First enter again or remove each secret that cannot be read: OLD_KEY." }, "The value was not saved. First enter again or remove each secret that cannot be read: OLD_KEY."],
    ];
    const at = await mount(t, { hold: true });
    for (let i = 0; i < reasons.length; i++) {
        const [why, answer, sentence] = reasons[i];
        const typed = `LATE_${i}_KEY`;
        await fill(at.host, typed, VALUE);
        await clickAdd();
        await clickCancel();
        sameNode(dialog(), null, `${why}: the dialog closed`);

        await fill(at.host, "OTHER", OTHER);
        const newer = dialog();
        await at.held[i](answer);
        sameNode(dialog(), newer, `${why}: the newer dialog is the same one`);
        assert.equal(nameBox().value, "OTHER", why);
        assert.equal(valueBox().value, OTHER, why);
        assert.equal(valueBox().type, "password", why);
        sameNode(newer.querySelector(".secrets-err"), null, `${why}: the late refusal is not shown in the newer dialog`);
        sameNode(newer.querySelector(".cspin"), null, why);
        assert.equal(button("Add", dialog()).disabled, false, why);
        lateRefusalCard(at.host.querySelector(".secrets-err"), typed, sentence, VALUE, why);
        assert.deepEqual(holdsValue(OTHER), ONLY_FIELD, `${why}: the newer dialog's field holds its own value only`);
        await clickCancel();
        sameNode(dialog(), null, why);
        nowhere(VALUE);
        nowhere(OTHER);
    }

    // A late success: the row is added, no card, the newer dialog is untouched.
    await fill(at.host, "LATE_KEY", VALUE);
    await clickAdd();
    await clickCancel();
    await fill(at.host, "THIRD", OTHER);
    const third = dialog();
    await at.held[reasons.length]({ data: { names: ["GITHUB_TOKEN", "LATE_KEY"], count: 2 } });
    sameNode(dialog(), third);
    assert.ok(at.host.querySelector('[data-secret-name="LATE_KEY"]'), "the late success added its row");
    sameNode(doc.querySelector(".secrets-err"), null, "a late success draws no card");
    assert.equal(nameBox().value, "THIRD");
    assert.equal(valueBox().value, OTHER);
    sameNode(third.querySelector(".secrets-err"), null);
    sameNode(third.querySelector(".cspin"), null);
    assert.deepEqual(holdsValue(VALUE), []);
});

// guards: a late refusal never reaches a gone dialog, is drawn without the typed name, and never carries the value
test("a late refusal after the dialog was unmounted draws nothing and leaves no name, and one after a whole-list-unreadable answer closed the dialog is drawn as its title and sentence, without the typed name or the value", T, async (t) => {
    // (a) the section unmounted: the late failure draws nothing and throws nothing
    const a = await mount(t, { hold: true });
    await fill(a.host, "GONE_KEY", VALUE);
    await clickAdd();
    await settled(() => render(null, doc.getElementById("root")));
    nowhere();
    await a.held[0]({ error: "no room" });
    nowhere();
    sameNode(dialog(), null);
    sameNode(doc.querySelector(".secrets-err"), null);
    assert.ok(!doc.body.textContent.includes("GONE_KEY"), "the unmounted late refusal puts no typed name on the page");
    assert.ok(!doc.documentElement.outerHTML.includes("GONE_KEY"), "the unmounted late refusal leaves no typed name in the page");

    // (b) the whole list became unreadable: the dialog closes, then the late refusal goes to the page card
    let view = LIST();
    const b = await mount(t, { reply: (p) => (p.op === "add" ? LIST() : view), hold: true });
    await fill(b.host, "WHOLE_KEY", VALUE);
    await clickAdd();
    view = WHOLE();
    await storageChanged();
    sameNode(dialog(), null, "the whole-list answer closed the dialog");
    nowhere();
    sameNode(button("Add secret", b.host), undefined);
    await b.held[0]({ error: "no room" });
    lateRefusalCard(b.host.querySelector(".secrets-err"), "WHOLE_KEY", "no room", VALUE, "whole list unreadable");
});

// --- G. a throwing send, no answer, a browser error, a hostile error text ---

// guards: a failure to reach the worker says a fixed sentence, never the thrown text or an element
test("a send that throws a marker, answers nothing, or fails with a browser error shows only the fixed sentence and renders none of the marker; a worker's error text is drawn as text and not markup", T, async (t) => {
    const at = await mount(t);
    const prev = chrome.runtime.sendMessage;
    const tryAdd = async (replace) => {
        chrome.runtime.sendMessage = replace;
        try {
            await fill(at.host);
            await clickAdd();
            return { body: dialog().querySelector(".secrets-err .warn-body").textContent, title: dialog().querySelector(".secrets-err .warn-title").textContent };
        } finally { chrome.runtime.sendMessage = prev; }
    };
    const fixed = "The extension could not be reached.";
    for (const [what, replace] of [
        ["throws an Error holding a marker", () => { throw new Error(MARK); }],
        ["throws a bare marker string", () => { throw MARK; }],
        ["answers nothing with the browser's error holding the marker", (msg, cb) => { chrome.runtime.lastError = { message: MARK }; cb(undefined); chrome.runtime.lastError = undefined; }],
    ]) {
        const seen = await tryAdd(replace);
        assert.equal(seen.body, fixed, what);
        assert.equal(seen.title, "Problem: this secret was not added");
        assert.ok(!doc.documentElement.outerHTML.includes(MARK), `${what}: the marker is not rendered`);
        assert.ok(!doc.body.textContent.includes(MARK), `${what}: the marker is not page text`);
        assert.deepEqual(carriers(at.calls, MARK), [], `${what}: the marker was not sent on`);
        sameNode(doc.querySelector("img"), null);
        onlyTheField();
        await clickCancel();
        nowhere();
    }

    // A refusal the worker itself sends carrying markup: drawn as text, no element made from it, value kept hidden.
    const markup = 'no room <img src=x onerror=alert(1)><b class="planted">P</b>';
    chrome.runtime.sendMessage = (msg, cb) => cb(msg.payload?.op === "add" ? { error: markup } : LIST());
    try {
        await fill(at.host);
        await clickAdd();
        const card = dialog().querySelector(".secrets-err");
        assert.equal(card.querySelector(".warn-body").textContent, markup);
        sameNode(doc.querySelector("img, .planted"), null);
        assert.equal(valueBox().value, VALUE);
        assert.equal(valueBox().type, "password");
        onlyTheField();
    } finally { chrome.runtime.sendMessage = prev; }
});

// --- H. logs, storage, posted messages ---

// guards: a value typed in the dialog reaches no log or store
test("the console, the run and housekeeping stores, and posted messages hold no value on a form refusal, a worker refusal, a success or a throwing send", T, async (t) => {
    const logs = [];
    const orig = {};
    for (const k of ["log", "info", "warn", "error", "debug", "trace", "table"]) {
        orig[k] = console[k];
        console[k] = (...a) => { logs.push(...a.map(safe)); };
    }
    t.after(() => { for (const k of Object.keys(orig)) console[k] = orig[k]; });
    const posted = [];
    const prevPost = win.postMessage;
    win.postMessage = (d) => { posted.push(d); };
    t.after(() => { win.postMessage = prevPost; });

    let mode = "refuse";
    let view = LIST();
    const at = await mount(t, { reply: (p) => {
        if (p.op !== "add") return view;
        if (mode === "refuse") return { error: "no room" };
        if (mode === "success") { view = { data: { names: ["GITHUB_TOKEN", "SAVED_KEY"], count: 2 } }; return view; }
        return LIST();
    } });
    const storageBefore = storageCalls.length;

    await fill(at.host, "lower-case", VALUE);
    await clickAdd();                                               // form refusal
    await typeInto(nameBox(), "SAVED_KEY");
    await clickAdd();                                               // worker refusal
    assert.match(dialog().querySelector(".secrets-err").textContent, /no room/);
    await eyePress();
    await clickCancel();
    mode = "success";
    await fill(at.host, "SAVED_KEY", VALUE);
    await clickAdd();                                               // success
    sameNode(dialog(), null);
    const prev = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = () => { throw new Error(MARK + VALUE); };
    try {
        await fill(at.host, "THROWN_KEY", VALUE);
        await clickAdd();                                           // throwing send
        assert.equal(dialog().querySelector(".secrets-err .warn-body").textContent, "The extension could not be reached.");
    } finally { chrome.runtime.sendMessage = prev; }
    await clickCancel();

    assert.deepEqual(carriers(logs), [], "no console call holds the value");
    assert.deepEqual(carriers(storageCalls.slice(storageBefore)), [], "no storage call holds the value");
    assert.deepEqual(carriers(posted), [], "nothing posted holds the value");
    nowhere();
    await tick();
    assert.deepEqual(carriers(logs), [], "no console call holds the value after it settled");
});

// --- I. scripted input ---

// guards: only a person's own Enter adds; an add says what made it when a person made it
test("a scripted Enter, a held key or an input method's Enter adds nothing; a scripted click sends the add with no `made`, and a person's press sends it with `made`", T, async (t) => {
    const at = await mount(t, { hold: true });
    const adds = () => at.calls.filter((m) => m.payload?.op === "add");

    // Scripted Enter (isTrusted false) in either field adds nothing.
    await fill(at.host);
    await settled(() => { nameBox().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    await settled(() => { valueBox().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    assert.equal(adds().length, 0, "a scripted Enter adds nothing");

    // A person's Enter made by a repeated key, or by an input method, adds nothing either.
    for (const init of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
        keydown(win, valueBox(), "Enter", init);
        await settled();
    }
    assert.equal(adds().length, 0, "a held or composed Enter adds nothing");

    // A scripted click on Add is the Add's own doing, as for every Settings button: it sends the add, with no `made`,
    // so the worker refuses it while it is itself sending input.
    await settled(() => button("Add", dialog()).click());
    assert.equal(adds().length, 1);
    assert.ok(!("made" in adds()[0]), "a scripted click carries no `made`");
    await at.held[0]({ error: "no room" });

    // A person's Enter in either box: made by a key.
    keydown(win, valueBox(), "Enter");
    await settled();
    assert.equal(adds().length, 2);
    assert.equal(adds()[1].made?.by, "key");
    assert.ok(Number.isFinite(adds()[1].made?.at));
    await at.held[1]({ error: "no room" });

    // A person's press of Add: made by the pointer.
    press(win, button("Add", dialog()), "pointer");
    await settled();
    assert.equal(adds().length, 3);
    assert.equal(adds()[2].made?.by, "pointer");
    assert.ok(Number.isFinite(adds()[2].made?.at));
    await at.held[2]({ error: "no room" });
});

// --- J. the whole list unreadable ---

// guards: with nothing to add to there is no way in, and an open dialog does not outlive it
test("a whole list unreadable has no Add secret button; an open dialog closes and empties when such an answer arrives, and a later readable list brings the button back to an empty dialog", T, async (t) => {
    let view = WHOLE();
    const at = await mount(t, { reply: (p) => (p.op === "add" ? { error: "no room" } : view) });
    sameNode(button("Add secret", at.host), undefined);
    sameNode(at.host.querySelector(".secrets-add"), null);
    sameNode(dialog(), null);

    view = LIST();
    await storageChanged();
    await waitFor(() => button("Add secret", at.host));
    await fill(at.host, NAME, VALUE);
    await eyePress();
    assert.equal(valueBox().type, "text");

    view = WHOLE();
    await storageChanged();
    sameNode(dialog(), null);
    sameNode(button("Add secret", at.host), undefined);
    nowhere();

    view = LIST();
    await storageChanged();
    await waitFor(() => button("Add secret", at.host));
    await openAdd(at.host);
    assert.equal(nameBox().value, "");
    assert.equal(valueBox().value, "");
    assert.equal(valueBox().type, "password");
    nowhere();
});
