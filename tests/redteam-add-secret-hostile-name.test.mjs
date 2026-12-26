// redteam-add-secret-hostile-name.test.mjs — RED TEAM (#2893): a hostile secret name is refused by the Settings "Add
// secret" dialog before anything is sent, and neither the card, the page, the model nor the logs read it
// (src/secret-registry.ts entryRefusal; src/sidebar/settings/add-secret-dialog.tsx and secrets-section.tsx). What is
// probed here: names that carry markup, a newline or whitespace, a control, direction or invisible character, the
// marker's own form, another secret's name or value, and a very long name; the dialog's card, the page, the sends,
// the storage and the logs on each refusal; another secret's own name as the intended replacement; and the length
// cap's admitted boundary. The builder's own rows are tests/secrets-section.test.mjs and tests/visible-settings-rows.test.mjs.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { registrySubs, scrubRegistry, valueForms } from "../src/secret-registry.ts";
const require_ = createRequire(import.meta.url);

let h, render, act, M, doc, win;
const listeners = [];
const storageCalls = [];
const VALUE = "ZQXvalue-7731-do-not-leak";
const OLD = "ZQXOLDVALUE7731";
const ELSEWHERE = "hunter2/correct-horse";
const SENTENCE = "The name must be 1 to 40 characters of A-Z, 0-9 and _.";
const LIST = () => ({ data: { names: ["GITHUB_TOKEN"], count: 1 } });
const ONLY_NAME_FIELD = "value:input:chat-dialog-field secrets-name";
const ONLY_FIELD = ["value:input:chat-dialog-field secrets-value"];
const T = { timeout: 30000 };
const LONG_NAME_MS = 10000;   // ten seconds: loose, so a loaded machine does not flake the 1,000,000-character row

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
const short = (s) => (s.length > 60 ? s.slice(0, 57) + "..." : s);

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
/** {@link holdsValue} over one subtree: its markup, attributes, field values and text only. */
function holdsIn(root, v) {
    const hits = [];
    if (root.outerHTML.includes(v)) {
        for (const el of root.querySelectorAll("*")) for (const a of el.attributes) if (a.value.includes(v)) hits.push(`attr:${a.name}`);
        if (hits.length === 0) hits.push("markup");
    }
    for (const el of root.querySelectorAll("*")) {
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
            if (typeof el.value === "string" && el.value.includes(v)) hits.push(`value:${el.tagName.toLowerCase()}:${typeof el.className === "string" ? el.className : el.getAttribute("class") ?? ""}`);
        }
        if (el.children.length === 0 && (el.textContent ?? "").includes(v)) hits.push(`text:${el.tagName.toLowerCase()}`);
    }
    return hits;
}
const onlyTheField = (v = VALUE) => assert.deepEqual(holdsValue(v), ONLY_FIELD, "the value is held by the one input's property only");
const nowhere = (v = VALUE) => assert.deepEqual(holdsValue(v), [], "the value is nowhere in the document or the page's stores");

const dialog = () => doc.querySelector(".chat-dialog");
const nameBox = () => dialog().querySelector(".secrets-name");
const valueBox = () => dialog().querySelector(".secrets-value");
const buttonIn = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
const button = (label, root = doc) => buttonIn(root, label);
const typeInto = async (el, v) => {
    el.value = v;
    el.dispatchEvent(new win.Event("input", { bubbles: true }));
    await settled();
};
const clickAdd = () => settled(() => button("Add", dialog()).click());
const clickCancel = () => settled(() => button("Cancel", dialog()).click());

/** Mount the Secrets page over a fake worker. `reply(payload)` answers every message. */
async function mount(t, { reply = LIST } = {}) {
    const prev = chrome.runtime.sendMessage;
    const calls = [];
    const handler = (msg, cb) => {
        const copy = structuredClone(msg);
        calls.push(copy);
        const r = reply(msg.payload ?? {}, msg);
        if (typeof cb === "function") cb(r);
    };
    chrome.runtime.sendMessage = handler;
    const host = doc.getElementById("root");
    t.after(() => { render(null, host); if (chrome.runtime.sendMessage === handler) chrome.runtime.sendMessage = prev; });
    render(null, host);
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    await waitFor(() => host.querySelector(".secrets-add"));
    return { host, calls };
}
async function openAdd(host) {
    await settled(() => button("Add secret", host).click());
    assert.ok(dialog(), "the Add secret dialog is open");
    return dialog();
}

/** Watch the console and window.postMessage for anything either string reaches. */
function capture(t) {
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
    return { logs, posted };
}

/** Nothing crossed: no runtime message beyond the initial list read, no storage write, nothing posted or logged. */
function assertUnsent(at, logs, posted, strings) {
    assert.equal(at.calls.length, 1, "only the initial list read was sent");
    assert.equal(at.calls[0].payload?.op ?? "list", "list", "the one message is the list read");
    for (const s of strings) {
        const tag = JSON.stringify(short(s));
        assert.ok(!safe(at.calls).includes(s), `no runtime message carries ${tag}`);
        assert.ok(!safe(logs).includes(s), `no console call carries ${tag}`);
        assert.ok(!safe(posted).includes(s), `nothing posted carries ${tag}`);
        assert.ok(!safe(storageCalls).includes(s), `no storage call carries ${tag}`);
    }
    assert.deepEqual(storageCalls.filter((c) => c[1] !== "get"), [], "no storage write");
}

/** The dialog shows the fixed sentence and nothing of the name; the name sits in the name field's value property
 *  only and the value in the value field's only; no element is made from the name and the page draws no late card. */
function assertRefusedInDialog(at, name, { exactName = true, noteSpells = false } = {}) {
    const card = dialog().querySelector(".secrets-err");
    assert.ok(card, `${short(name)}: the dialog shows its refusal card`);
    assert.equal(card.getAttribute("role"), "alert");
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added");
    const body = card.querySelector(".warn-body");
    assert.equal(body.textContent, SENTENCE, `${short(name)}: the card reads the fixed sentence only`);
    assert.equal(body.querySelectorAll("img, svg, script, iframe, object, embed, b, i, a").length, 0, `${short(name)}: no element is made from the name`);
    sameNode(card.querySelector(".ctl-mark"), null, `${short(name)}: the fixed sentence draws no control mark`);
    sameNode(at.host.querySelector(".secrets-err"), null, `${short(name)}: the page draws no late-failure card`);
    if (noteSpells) {
        // The page's own note spells [REDACTED:NAME], so a name that is part of it is looked for in the dialog and the
        // list rows only, and in the page with its note set aside.
        assert.deepEqual(holdsIn(dialog(), name), exactName ? [ONLY_NAME_FIELD] : [], `${short(name)}: the dialog holds the name in the name input's property only`);
        assert.equal(at.host.querySelectorAll(".secrets-row").length, 1, `${short(name)}: no row is added`);
        assert.ok(![...at.host.querySelectorAll(".secrets-row")].some((r) => r.textContent.includes(name)), `${short(name)}: no row draws the name`);
        const page = at.host.cloneNode(true);
        for (const n of page.querySelectorAll(".set-note")) n.remove();
        assert.ok(!page.innerHTML.includes(name) && !page.textContent.includes(name), `${short(name)}: the page holds the name nowhere outside its own note`);
    } else {
        assert.deepEqual(holdsValue(name), exactName ? [ONLY_NAME_FIELD] : [], `${short(name)}: the name is held by the name input's property only`);
    }
    assert.deepEqual(holdsValue(VALUE), ONLY_FIELD, `${short(name)}: the value is held by the value input's property only`);
    if (exactName) assert.equal(nameBox().value, name, `${short(name)}: the name field keeps the exact name`);
    assert.equal(valueBox().value, VALUE);
    assert.equal(valueBox().type, "password");
}

// --- HN1. names carrying markup ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME); src/sidebar/settings/add-secret-dialog.tsx refusal card drawn as VisibleText
test("RED TEAM (#2893) HN1: a name carrying markup is refused in the dialog, nothing is sent, and no element is made from it", T, async (t) => {
    const { logs, posted } = capture(t);
    const at = await mount(t);
    await openAdd(at.host);
    const NAMES = ['<img src=x onerror=alert(1)>', '"><svg/onload=alert(1)>', '</code><b class="planted">x</b>', "<script>alert(1)</script>", "[REDACTED:OTHER]<i>"];
    for (const name of NAMES) {
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, name);
        assertUnsent(at, logs, posted, [name, VALUE]);
        sameNode(doc.querySelector("img, script, iframe, object, embed, .planted"), null, `${short(name)}: no element of the name exists`);
        assert.ok(!doc.documentElement.outerHTML.includes(name), `${short(name)}: the raw name is in no markup`);
    }
    await clickCancel();
    sameNode(dialog(), null);
    nowhere();
});

// --- HN2. names carrying a line break or whitespace ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME); src/sidebar/settings/add-secret-dialog.tsx refusalOf
test("RED TEAM (#2893) HN2: a line break in the name is stripped by the browser's text input and a valid stripped name is sent clean; an invalid stripped name and a U+2028/U+2029 name are refused locally", T, async (t) => {
    const { logs, posted } = capture(t);
    // pin: the browser's text input strips line breaks: LF and CR never reach the form from a name typed or pasted into it
    for (const [typed, stripped] of [["NEW\nLINE", "NEWLINE"], ["NEW\r\nLINE", "NEWLINE"], ["NEW\rLINE", "NEWLINE"]]) {
        const at = await mount(t, { reply: (p) => (p.op === "add" ? { data: { names: ["GITHUB_TOKEN", "NEWLINE"], count: 2 } } : LIST()) });
        await openAdd(at.host);
        await typeInto(nameBox(), typed);
        assert.equal(nameBox().value, stripped, "pin: the text input strips the line break");
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        sameNode(dialog(), null, "a valid stripped name is added");
        assert.equal(at.calls.length, 2);
        assert.deepEqual(at.calls[1].payload, { op: "add", name: "NEWLINE", value: VALUE }, "the add carries the stripped name only");
        assert.ok(!safe(at.calls).includes("\n") && !safe(at.calls).includes("\r"), "no message carries a line break");
        assert.ok(at.host.querySelector('[data-secret-name="NEWLINE"]'), "the added row reads NEWLINE");
        assert.deepEqual(holdsValue(VALUE), [], "the added value is drawn nowhere");
        assert.ok(!at.host.innerHTML.includes("NEW\nLINE"));
    }
    // pin: the browser's text input strips line breaks; a name whose stripped form is still invalid is refused locally
    for (const [typed, stripped] of [["new\nline", "newline"], ["\tNEW_TOKEN", "\tNEW_TOKEN"], [" NEW_TOKEN", " NEW_TOKEN"], ["NEW_TOKEN ", "NEW_TOKEN "]]) {
        const at = await mount(t);
        await openAdd(at.host);
        await typeInto(nameBox(), typed);
        assert.equal(nameBox().value, stripped, "pin: the text input strips the line break");
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, stripped);
        assertUnsent(at, logs, posted, [VALUE, stripped.trim()]);
        assert.ok(!doc.documentElement.outerHTML.includes(typed), "no drawn markup carries a raw line break");
        await clickCancel();
        nowhere();
    }
    // U+2028 and U+2029 are not stripped by the text input: refused, kept in the field only, never drawn raw
    for (const sep of ["\u2028", "\u2029"]) {
        const name = `NEW${sep}LINE`;
        const at = await mount(t);
        await openAdd(at.host);
        await typeInto(nameBox(), name);
        assert.equal(nameBox().value, name, "the text input keeps U+2028/U+2029");
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, name);
        assertUnsent(at, logs, posted, [name, VALUE]);
        assert.ok(!doc.documentElement.outerHTML.includes(sep), "no raw separator is in the document");
        await clickCancel();
        nowhere();
    }
});

// --- HN3. names carrying a control, direction or invisible character, or a lookalike letter ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME refuses anything but A-Z, 0-9 and _); src/sidebar/settings/add-secret-dialog.tsx refusal card drawn as VisibleText
test("RED TEAM (#2893) HN3: a name carrying a control, direction, invisible character or lookalike letter is refused with the fixed sentence, nothing is sent, and no raw character is drawn", T, async (t) => {
    const { logs, posted } = capture(t);
    const at = await mount(t);
    await openAdd(at.host);
    const NAMES = ["TO\u202eKEN", "TO\u200bKEN", "TO\u0007KEN", "TOKEN\u202e", "TO\u0000KEN", "TO\u2066KEN", "TO\u00adKEN", "TO\u0301KEN", "\uff21", "\u0410", "new_token"];
    for (const name of NAMES) {
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, name);
        assertUnsent(at, logs, posted, [name, VALUE]);
    }
    await clickCancel();
    sameNode(dialog(), null);
    nowhere();
});

// --- HN4. the marker's own form ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME), registrySubs (no new name enters the substitutions)
test("RED TEAM (#2893) HN4: a name spelled as a redaction marker is refused, nothing is sent, and no marker-looking text is drawn or added to the substitutions", T, async (t) => {
    const { logs, posted } = capture(t);
    const beforeSubs = registrySubs([{ name: "GITHUB_TOKEN", value: OLD }]);
    const at = await mount(t);
    await openAdd(at.host);
    const NAMES = ["[REDACTED:NEW_TOKEN]", "[REDACTED:]", "[REDACTED", "[redacted:NEW_TOKEN]", "[REDACTED:[REDACTED:X]]", "REDACTED]<b>"];
    for (const name of NAMES) {
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, name, { noteSpells: true });
        assertUnsent(at, logs, posted, [name, VALUE]);
        // The page's own note spells the marker form, so look at the list rows and the dialog only.
        assert.ok(![...at.host.querySelectorAll(".secrets-row")].some((r) => r.textContent.includes("[REDACTED")), `${short(name)}: no marker is drawn in a row`);
        assert.ok(!dialog().textContent.includes("[REDACTED"), `${short(name)}: no marker-looking text is drawn in the dialog`);
    }
    await clickCancel();
    nowhere();
    assert.equal(scrubRegistry(`x ${OLD} y`, beforeSubs).text, "x [REDACTED:GITHUB_TOKEN] y", "the existing secret's marker is unchanged");
    assert.ok(!beforeSubs.some((s) => s.name !== "GITHUB_TOKEN"), "no other name is in the substitutions");
});

// --- HN5. another secret's name and value ---

// guards: src/secret-registry.ts entryRefusal (a same-name entry replaces the old one), registrySubs (the replaced entry's forms go)
test("RED TEAM (#2893) HN5a: another secret's own name typed as the name is the intended replacement: one add is sent, the old value stops being masked and the new value takes its marker", T, async (t) => {
    const { logs, posted } = capture(t);
    const at = await mount(t, { reply: (p) => (p.op === "add" ? { data: { names: ["GITHUB_TOKEN"], count: 1 } } : LIST()) });
    await openAdd(at.host);
    await typeInto(nameBox(), "GITHUB_TOKEN");
    await typeInto(valueBox(), VALUE);
    await clickAdd();
    sameNode(dialog(), null, "the replacement closes the dialog");
    assert.equal(at.calls.length, 2);
    assert.deepEqual(at.calls[1].payload, { op: "add", name: "GITHUB_TOKEN", value: VALUE }, "the one add names GITHUB_TOKEN and carries the new value");
    assert.equal(at.host.querySelectorAll('[data-secret-name="GITHUB_TOKEN"]').length, 1, "one row for the replaced name");
    assert.match(at.host.querySelector(".secrets-count").textContent, /\b1 of 64\b/, "the count did not rise");
    assert.ok(!safe(at.calls).includes(OLD), "the old value is never sent");
    assert.deepEqual(holdsValue(VALUE), [], "the new value is drawn nowhere");
    assert.deepEqual(holdsValue(OLD), [], "the old value is nowhere");
    assert.ok(!safe(logs).includes(VALUE) && !safe(logs).includes(OLD), "no console call carries either value");
    assert.deepEqual(posted, []);
    // pin: a same-name add replaces the stored value
    const afterSubs = registrySubs([{ name: "GITHUB_TOKEN", value: VALUE }]);
    assert.ok(!valueForms(OLD).some((f) => afterSubs.some((s) => s.find === f)), "the old value is no longer a form the registry masks");
    assert.equal(scrubRegistry(`x ${OLD} y`, afterSubs).text, `x ${OLD} y`, "the old value is not masked any more");
    assert.equal(scrubRegistry(`x ${VALUE} y`, afterSubs).text, "x [REDACTED:GITHUB_TOKEN] y", "positive control: the new value takes the replaced name's marker");
});

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME refuses a value of another shape); registrySubs (substitutions unchanged)
test("RED TEAM (#2893) HN5b: a name that is another secret's value of a shape the name rule does not admit is refused, nothing is sent, and the existing substitutions are unchanged", T, async (t) => {
    const { logs, posted } = capture(t);
    const beforeSubs = registrySubs([{ name: "GITHUB_TOKEN", value: ELSEWHERE }]);
    const at = await mount(t);
    await openAdd(at.host);
    for (const name of [ELSEWHERE, "ZQX old value-7731", "zqx-old-value-7731"]) {
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assertRefusedInDialog(at, name);
        assertUnsent(at, logs, posted, [name, VALUE]);
        assert.equal(at.host.querySelectorAll(".secrets-row").length, 1, `${short(name)}: no row is added`);
    }
    await clickCancel();
    nowhere();
    assert.equal(scrubRegistry(`x ${ELSEWHERE} y`, beforeSubs).text, "x [REDACTED:GITHUB_TOKEN] y", "the existing secret's value is still masked under its own name");
    assert.ok(!beforeSubs.some((s) => s.name !== "GITHUB_TOKEN"), "no other name is in the substitutions");
});

// --- HN6. a very long name ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME's 1 to 40 character cap)
test("RED TEAM (#2893) HN6: a very long name is refused in the dialog within the time bound, nothing is sent, and a 40-character name is admitted", T, async (t) => {
    const { logs, posted } = capture(t);
    const NAMES = [["41 characters", "A".repeat(41)], ["40 characters and a combining mark", "A".repeat(40) + "\u0301"], ["41 astral characters", "\u{1F511}".repeat(41)], ["10,000 characters", "A".repeat(10_000)], ["1,000,000 characters", "A".repeat(1_000_000)]];
    for (const [what, name] of NAMES) {
        const at = await mount(t);
        await openAdd(at.host);
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        const started = Date.now();
        await clickAdd();
        const took = Date.now() - started;
        assert.ok(took < LONG_NAME_MS, `${what}: the refusal took ${took} ms, under ${LONG_NAME_MS} ms`);
        assertRefusedInDialog(at, name);
        assertUnsent(at, logs, posted, [name, VALUE]);
        await clickCancel();
        nowhere();
    }
    // positive control: the admitted 40-character boundary is sent and added
    const at = await mount(t, { reply: (p) => (p.op === "add" ? { data: { names: ["GITHUB_TOKEN", "A".repeat(40)], count: 2 } } : LIST()) });
    await openAdd(at.host);
    await typeInto(nameBox(), "A".repeat(40));
    await typeInto(valueBox(), VALUE);
    await clickAdd();
    sameNode(dialog(), null, "positive control: a 40-character name is added");
    assert.equal(at.calls.length, 2);
    assert.deepEqual(at.calls[1].payload, { op: "add", name: "A".repeat(40), value: VALUE });
    assert.ok(at.host.querySelector(`[data-secret-name="${"A".repeat(40)}"]`), "positive control: the row is drawn");
    assert.deepEqual(holdsValue(VALUE), []);
});
