// redteam-add-secret-name-is-value.test.mjs — a secret's name may not be a secret's value, and
// a secret's value may not be a saved secret's name. The rule: a name equal to a secret's value is refused with
// NAME_IS_VALUE, and a value equal to an already stored secret's name is refused with VALUE_IS_NAME
// (src/secret-registry.ts entryRefusal; the dialog's refusalOf in src/sidebar/settings/secrets-section.tsx; the
// worker's secretRegistryOp in src/sw/sw-secret-registry.ts). Rows: the dialog over the real worker, the same value
// typed in both fields, the reverse (a value equal to a saved name), and the worker's secretRegistryOp.
// Every refusal leaves nothing stored and the substitutions unchanged; the refused name and value are drawn nowhere.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";
import { REGISTRY_NAME, registrySubs, scrubRegistry, valueForms } from "../src/secret-registry.ts";
const require_ = createRequire(import.meta.url);

let h, render, act, M, R, S, doc, win;
const listeners = [];
const storageCalls = [];
const store = { data: {}, sets: 0 };
const KEY = "ml_secret_registry";
const VALUE = "ZQXvalue-7731-do-not-leak";
const OLD = "ZQXOLDVALUE7731";
const SHARED = "ZQXTOKENVALUE7731";
const SAVED = "SAVED_NAME_7731";
const NAME_IS_VALUE = "The name is the same as a secret's value. Choose a different name.";
const VALUE_IS_NAME = "The value is the same as a saved secret's name. Remove that secret first, then add it under a different name.";
const NAME_FIELD = "value:input:chat-dialog-field secrets-name";
const ONLY_FIELD = ["value:input:chat-dialog-field secrets-value"];
const ADMITTED = [...new Set(valueForms(OLD))].filter((f) => REGISTRY_NAME.test(f));
const T = { timeout: 30000 };

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.Node = win.Node;
    globalThis.ShadowRoot = win.ShadowRoot;
    globalThis.indexedDB = new IDBFactory();
    globalThis.chrome = {
        runtime: { id: "x", lastError: undefined, sendMessage: () => {}, getURL: (p) => `chrome-extension://x/${p}` },
        storage: {
            local: {
                get: async (d) => { storageCalls.push(["local", "get"]); const seen = structuredClone(store.data); return { ...(d && typeof d === "object" ? d : {}), ...seen }; },
                set: async (o) => { storageCalls.push(["local", "set"]); store.sets++; store.data = { ...store.data, ...structuredClone(o) }; },
                remove: async (k) => { storageCalls.push(["local", "remove"]); delete store.data[k]; },
            },
            sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "", model: "m" }), set: async () => {} },
            session: { get: async () => ({}), set: async () => {} },
            onChanged: { addListener: (f) => listeners.push(f), removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } },
        },
    };
    doc = win.document;
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    M = await import("../src/sidebar/settings/secrets-section.tsx");
    R = await import("../src/sw/sw-secret-registry.ts");
    S = await import("../src/sw/sw-scrub.ts");
});

const tick = () => new Promise((r) => setTimeout(r, 15));
async function waitFor(fn, ms = 2000) {
    const deadline = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v || Date.now() >= deadline) return v;
        await tick();
    }
}
async function settled(fn) {
    await act(async () => { fn?.(); await new Promise((r) => setImmediate(r)); });
}
/** Flush renders and microtasks until `fn()` is truthy or the time is up. */
async function until(fn, ms = 2000) {
    const deadline = Date.now() + ms;
    for (;;) {
        await settled();
        const v = fn();
        if (v || Date.now() >= deadline) return v;
        await tick();
    }
}
const safe = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v) ?? String(v); } catch { return String(v); } };

/** Every place the document, its fields and the page's own stores hold `v`. */
function holdsValue(v) {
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

/** Watch the console and window.postMessage for anything a string reaches. */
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

/** Seed the worker's store with `entries` as a cold worker reads it. */
async function start(entries) {
    store.data = { [KEY]: structuredClone(entries) };
    store.sets = 0;
    globalThis.indexedDB = new IDBFactory();
    R._coldRegistryForTest();
    await R.registryReady();
}

/** Mount the Secrets page over the REAL worker (`secretRegistryOp`), recording the messages it sends. */
async function mount(t) {
    const prev = chrome.runtime.sendMessage;
    const calls = [];
    const handler = (msg, cb) => {
        calls.push(structuredClone(msg));
        void R.secretRegistryOp(msg.payload ?? {}).then((r) => { if (typeof cb === "function") cb(r); });
    };
    chrome.runtime.sendMessage = handler;
    const host = doc.getElementById("root");
    const unmount = () => { render(null, host); if (chrome.runtime.sendMessage === handler) chrome.runtime.sendMessage = prev; };
    t.after(unmount);
    render(null, host);
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    await waitFor(() => host.querySelector(".secrets-add"));
    return { host, calls, unmount };
}
async function openAdd(host) {
    await settled(() => button("Add secret", host).click());
    assert.ok(dialog(), "the Add secret dialog is open");
    return dialog();
}

/** The refusal card in the dialog: its title, its exact sentence, and no page-level late-failure card. */
function assertCard(at, sentence, tag) {
    const card = dialog()?.querySelector(".secrets-err");
    assert.ok(card, `${tag}: the dialog shows its refusal card`);
    assert.equal(card.getAttribute("role"), "alert", `${tag}: the card is an alert`);
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added", `${tag}: the card title`);
    assert.equal(card.querySelector(".warn-body").textContent, sentence, `${tag}: the card reads the expected sentence only`);
    sameNode(at.host.querySelector(".secrets-err"), null, `${tag}: the page draws no late-failure card`);
}

// --- the dialog: a name equal to another secret's value ---

// guards: src/secret-registry.ts entryRefusal; src/sw/sw-secret-registry.ts secretRegistryOp; src/sidebar/settings/add-secret-dialog.tsx refusal shown in the dialog
test("the dialog sends once an add whose name equals another secret's value, the worker's refusal is shown in the dialog, nothing is stored, and the name is drawn nowhere after the dialog closes", T, async (t) => {
    assert.ok(ADMITTED.includes(OLD), "precondition: the existing value's own shape is one the name rule admits");
    const { logs, posted } = capture(t);
    const beforeSubs = registrySubs([{ name: "OTHER", value: OLD }]);
    for (const name of ADMITTED) {
        await start([{ name: "OTHER", value: OLD }]);
        const at = await mount(t);
        await openAdd(at.host);
        await typeInto(nameBox(), name);
        await typeInto(valueBox(), VALUE);
        await clickAdd();
        assert.ok(await until(() => dialog()?.querySelector(".secrets-err") || !dialog()), `${JSON.stringify(name)}: the refusal reaches the dialog`);
        assertCard(at, NAME_IS_VALUE, JSON.stringify(name));
        const adds = at.calls.filter((c) => c.payload?.op === "add");
        assert.equal(adds.length, 1, `${JSON.stringify(name)}: the add is sent once`);
        assert.deepEqual(adds[0].payload, { op: "add", name, value: VALUE }, `${JSON.stringify(name)}: the one add carries the name and value`);
        assert.equal(at.calls.length, 2, `${JSON.stringify(name)}: only the list read and the one add were sent`);
        assert.equal(store.sets, 0, `${JSON.stringify(name)}: nothing is stored`);
        assert.deepEqual(store.data, { [KEY]: [{ name: "OTHER", value: OLD }] }, `${JSON.stringify(name)}: the stored list is unchanged`);
        assert.deepEqual(holdsValue(VALUE), ONLY_FIELD, `${JSON.stringify(name)}: the value stays in its hidden field only`);
        assert.equal(at.host.querySelectorAll(".secrets-row").length, 1, `${JSON.stringify(name)}: no row is added`);
        assert.ok(![...at.host.querySelectorAll(".secrets-row")].some((r) => r.textContent.includes(name) || r.getAttribute("data-secret-name") === name), `${JSON.stringify(name)}: no row draws the name`);
        await clickCancel();
        sameNode(dialog(), null, `${JSON.stringify(name)}: the dialog closes`);
        assert.deepEqual(holdsValue(name), [], `${JSON.stringify(name)}: the refused name is drawn nowhere after the dialog closes`);
        assert.deepEqual(holdsValue(VALUE), [], `${JSON.stringify(name)}: the value is drawn nowhere after the dialog closes`);
        assert.ok(!safe(logs).includes(name) && !safe(logs).includes(VALUE), `${JSON.stringify(name)}: no console call carries the name or the value`);
        assert.deepEqual(posted, [], `${JSON.stringify(name)}: nothing is posted`);
        assert.deepEqual(storageCalls.filter((c) => c[1] !== "get"), [], `${JSON.stringify(name)}: no storage write`);
        assert.equal((await S.forModel(`x ${OLD} y`)).text, "x [REDACTED:OTHER] y", `${JSON.stringify(name)}: the substitutions are unchanged`);
        assert.equal(scrubRegistry(`x ${OLD} y`, beforeSubs).text, "x [REDACTED:OTHER] y", `${JSON.stringify(name)}: the substitutions are unchanged`);
        assert.ok(!beforeSubs.some((s) => s.name !== "OTHER"), `${JSON.stringify(name)}: no other name is in the substitutions`);
        at.unmount();
    }
});

// --- the name typed equal to the value typed in the same dialog ---

// guards: src/secret-registry.ts entryRefusal; src/sidebar/settings/add-secret-dialog.tsx refusalOf (the form's own check, nothing sent)
test("the dialog refuses a name typed equal to the value typed in the same dialog, sends nothing and stores nothing", T, async (t) => {
    const { logs, posted } = capture(t);
    await start([{ name: "GITHUB_TOKEN", value: OLD }]);
    const at = await mount(t);
    await openAdd(at.host);
    await typeInto(nameBox(), SHARED);
    await typeInto(valueBox(), SHARED);
    await clickAdd();
    assertCard(at, NAME_IS_VALUE, "same-dialog");
    assert.equal(at.calls.length, 1, "nothing is sent beyond the list read");
    assert.equal(at.calls[0].payload?.op ?? "list", "list", "the one message is the list read");
    assert.equal(store.sets, 0, "nothing is stored");
    assert.deepEqual(store.data, { [KEY]: [{ name: "GITHUB_TOKEN", value: OLD }] }, "the stored list is unchanged");
    assert.deepEqual(holdsValue(SHARED), [NAME_FIELD, ...ONLY_FIELD], "the token stays in the two fields only");
    assert.equal(at.host.querySelectorAll(".secrets-row").length, 1, "no row is added");
    assert.ok(![...at.host.querySelectorAll(".secrets-row")].some((r) => r.textContent.includes(SHARED) || r.getAttribute("data-secret-name") === SHARED), "no row draws the token");
    assert.ok(!safe(at.calls).includes(SHARED), "no runtime message carries the token");
    assert.ok(!safe(logs).includes(SHARED), "no console call carries the token");
    assert.deepEqual(posted, [], "nothing is posted");
    await clickCancel();
    sameNode(dialog(), null, "the dialog closes");
    assert.deepEqual(holdsValue(SHARED), [], "the token is drawn nowhere after the dialog closes");
    assert.deepEqual(holdsValue(OLD), [], "the stored value is drawn nowhere");
    assert.equal((await S.forModel(`x ${OLD} y`)).text, "x [REDACTED:GITHUB_TOKEN] y", "the substitutions are unchanged");
    assert.equal((await S.forModel(`x ${SHARED} y`)).text, `x ${SHARED} y`, "the token is not masked");
    at.unmount();
});

// --- the reverse: a value equal to an already stored secret's name ---

// guards: src/secret-registry.ts entryRefusal; src/sidebar/settings/add-secret-dialog.tsx refusal shown in the dialog; src/sw/sw-secret-registry.ts secretRegistryOp
test("a value typed equal to an already stored secret's name is refused in the dialog's form or by the worker, nothing is stored, and the value is drawn nowhere", T, async (t) => {
    const { logs, posted } = capture(t);
    await start([{ name: SAVED, value: OLD }]);
    const at = await mount(t);
    await openAdd(at.host);
    await typeInto(nameBox(), "OTHER_NEW");
    await typeInto(valueBox(), SAVED);
    await clickAdd();
    assert.ok(await until(() => dialog()?.querySelector(".secrets-err") || !dialog()), "the refusal reaches the dialog");
    assertCard(at, VALUE_IS_NAME, "reverse");
    const adds = at.calls.filter((c) => c.payload?.op === "add");
    assert.ok(adds.length <= 1, "at most one add is sent");
    if (adds.length) assert.deepEqual(adds[0].payload, { op: "add", name: "OTHER_NEW", value: SAVED }, "the one add carries the name and value");
    assert.equal(store.sets, 0, "nothing is stored");
    assert.deepEqual(store.data, { [KEY]: [{ name: SAVED, value: OLD }] }, "the stored list is unchanged");
    assert.deepEqual(holdsValue(SAVED).filter((h) => h.startsWith("value:")), ONLY_FIELD, "the typed value stays in its hidden field only");
    assert.equal(at.host.querySelectorAll(".secrets-row").length, 1, "no row is added");
    assert.ok(!safe(logs).includes(SAVED), "no console call carries the typed value");
    assert.deepEqual(posted, [], "nothing is posted");
    await clickCancel();
    sameNode(dialog(), null, "the dialog closes");
    // The stored secret's name is drawn in its own row; the typed value is drawn nowhere else.
    const page = doc.documentElement.cloneNode(true);
    for (const r of page.querySelectorAll("[data-secret-name]")) if (r.getAttribute("data-secret-name") === SAVED) r.remove();
    assert.ok(!page.outerHTML.includes(SAVED) && !page.textContent.includes(SAVED), "the typed value is drawn nowhere but the stored name's own row");
    assert.deepEqual(holdsValue(OLD), [], "the stored value is drawn nowhere");
    assert.equal((await S.forModel(`x ${OLD} y`)).text, `x [REDACTED:${SAVED}] y`, "the substitutions are unchanged");
    assert.equal((await S.forModel(`x ${SAVED} y`)).text, `x ${SAVED} y`, "the typed value is not masked");
    at.unmount();
});

// --- the worker's secretRegistryOp ---

// guards: src/secret-registry.ts entryRefusal (REGISTRY_NAME), src/sw/registry-store.ts changeRegistry
test("the worker's secretRegistryOp refuses an add whose name equals another secret's value (and one whose value equals a saved name), stores nothing and leaves the substitutions unchanged", T, async () => {
    assert.ok(ADMITTED.includes(OLD), "precondition: the existing value's own shape is one the name rule admits");
    for (const name of ADMITTED) {
        await start([{ name: "OTHER", value: OLD }]);
        const before = JSON.stringify(store.data[KEY]);
        const r = await R.secretRegistryOp({ op: "add", name, value: VALUE });
        assert.ok(r.error, `${JSON.stringify(name)}: refused`);
        assert.equal(r.error, NAME_IS_VALUE, `${JSON.stringify(name)}: the refusal sentence`);
        assert.equal(JSON.stringify(store.data[KEY]), before, `${JSON.stringify(name)}: nothing is stored`);
        assert.ok(!JSON.stringify(store.data).includes(VALUE), `${JSON.stringify(name)}: the value is stored nowhere`);
        assert.equal((await S.forModel(`x ${OLD} y`)).text, "x [REDACTED:OTHER] y", `${JSON.stringify(name)}: the substitutions are unchanged`);
        assert.equal(store.sets, 0, `${JSON.stringify(name)}: no storage write`);
    }
    // the reverse: the value typed equals a stored secret's name
    await start([{ name: SAVED, value: OLD }]);
    const before = JSON.stringify(store.data[KEY]);
    const r = await R.secretRegistryOp({ op: "add", name: "OTHER_NEW", value: SAVED });
    assert.ok(r.error, "reverse: refused");
    assert.equal(r.error, VALUE_IS_NAME, "reverse: the refusal sentence");
    assert.equal(JSON.stringify(store.data[KEY]), before, "reverse: nothing is stored");
    assert.equal(store.sets, 0, "reverse: no storage write");
    assert.equal((await S.forModel(`x ${OLD} y`)).text, `x [REDACTED:${SAVED}] y`, "reverse: the substitutions are unchanged");
    assert.equal((await S.forModel(`x ${SAVED} y`)).text, `x ${SAVED} y`, "reverse: the typed value is not masked");
});
