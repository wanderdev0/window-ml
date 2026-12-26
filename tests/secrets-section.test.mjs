// secrets-section.test.mjs — the Settings "Secrets" page (src/sidebar/settings/secrets-section.tsx): the registered names and
// the count, an add that is validated on the page, sent once and never echoed, and a remove by name. The worker's side of
// `SECRET_REGISTRY` is tests/secret-registry.test.mjs.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { keydown } from "./trusted-window-ui-harness.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require_ = createRequire(import.meta.url);

let h, render, M, doc, asked;
const sent = [];
let names = ["GITHUB_TOKEN", "DB_PASSWORD"];
let answer = (p) => {
    if (p.op === "add") names = [...names.filter((n) => n !== p.name), p.name];
    if (p.op === "remove") names = names.filter((n) => n !== p.name);
    return { data: { names: [...names], count: names.length } };
};
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.ShadowRoot = dom.window.ShadowRoot;   // a dialog asks what kind of root it was opened in
    globalThis.chrome = {
        runtime: { lastError: undefined, sendMessage: (msg, cb) => { sent.push(structuredClone(msg)); cb(answer(msg.payload)); } },
        storage: { onChanged: { addListener() {}, removeListener() {} } },
    };
    doc = dom.window.document;
    ({ h, render } = require_("preact"));
    M = await import("../src/sidebar/settings/secrets-section.tsx");
    ({ secretAsked: asked } = await import("../src/sidebar/settings/secret-asked.ts"));
});

const tick = () => new Promise((r) => setTimeout(r, 40));
async function waitFor(fn, ms = 2000) {
    const deadline = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v || Date.now() >= deadline) return v;
        await new Promise((r) => setTimeout(r, 25));
    }
}
async function show() {
    names = ["GITHUB_TOKEN", "DB_PASSWORD"];
    const host = doc.getElementById("root");
    render(null, host);
    sent.length = 0;
    render(h(M.SecretsSectionBody, {}), host);
    await waitFor(() => host.querySelector(".secrets-add"));
    return host;
}
const type = (el, value) => { el.value = value; el.dispatchEvent(new window.Event("input", { bubbles: true })); };
/** The open add dialog, which is drawn outside the section. */
const dlg = () => doc.querySelector(".chat-dialog");
/** Press "Add secret" on the page, and give the dialog back. */
async function openDialog(host) {
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Add secret").click();
    return waitFor(dlg);
}
const addBtn = () => [...dlg().querySelectorAll("button")].find((b) => b.textContent === "Add");
const VALUE = "s3cr3t-VALUE-xyz";
/** What the page listens to storage with, in the rows that change the stored list under it. */
const storageListeners = [];

// --- the list ---

test("the list shows each registered name and the count against the cap", async () => {
    const host = await show();
    assert.deepEqual([...host.querySelectorAll(".secrets-row")].map((r) => r.dataset.secretName), ["GITHUB_TOKEN", "DB_PASSWORD"]);
    assert.match(host.querySelector(".secrets-count").textContent, /2 of 64/);
    const v = (await openDialog(host)).querySelector(".secrets-value");
    assert.equal(v.type, "password");
    assert.equal(v.getAttribute("autocomplete"), "off");
});

test("the value box has the eye every secret field has: pressed, it shows what is typed; pressed again, it hides it", async () => {
    const host = await show();
    const v = (await openDialog(host)).querySelector(".secrets-value");
    const eye = v.parentElement.querySelector(".secret-eye");
    assert.ok(eye, "the value box sits in a SecretInput, with its eye");
    eye.click();
    await waitFor(() => v.type === "text");
    assert.equal(eye.getAttribute("aria-pressed"), "true");
    eye.click();
    await waitFor(() => v.type === "password");
});

// --- add ---

test("add sends name and value, then clears the value field, and the value is nowhere in the page", async () => {
    const host = await show();
    await openDialog(host);
    const field = dlg().querySelector(".secrets-value");
    type(dlg().querySelector(".secrets-name"), "NEW_KEY");
    type(field, VALUE);
    await tick();
    addBtn().click();
    await tick();
    assert.deepEqual(sent.at(-1).payload, { op: "add", name: "NEW_KEY", value: VALUE });
    assert.equal(field.value, "");
    assert.ok(host.querySelector('[data-secret-name="NEW_KEY"]'));
    assert.ok(!doc.body.textContent.includes(VALUE));
    assert.ok(!doc.body.innerHTML.includes(VALUE));
});

test("a worker refusal is shown in the dialog, and the value stays in its hidden field", async () => {
    const host = await show();
    const prev = answer;
    await openDialog(host);
    answer = () => ({ error: "no room" });
    type(dlg().querySelector(".secrets-name"), "NEW_KEY");
    type(dlg().querySelector(".secrets-value"), VALUE);
    await tick();
    addBtn().click();
    await tick();
    answer = prev;
    assert.match(dlg().querySelector(".secrets-err").textContent, /no room/);
    assert.equal(dlg().querySelector(".secrets-value").value, VALUE);
    assert.equal(dlg().querySelector(".secrets-value").type, "password");
    assert.ok(!doc.body.innerHTML.includes(VALUE));
});

test("an invalid name or a short value is refused on the page with its reason, nothing sent, value kept hidden", async () => {
    const host = await show();
    await openDialog(host);
    type(dlg().querySelector(".secrets-name"), "lower-case");
    type(dlg().querySelector(".secrets-value"), VALUE);
    await tick();
    addBtn().click();
    await tick();
    assert.equal(sent.length, 1, "only the initial read was sent");
    assert.match(dlg().querySelector(".secrets-err").textContent, /A-Z, 0-9 and _/);
    assert.equal(dlg().querySelector(".secrets-value").value, VALUE);
    assert.equal(dlg().querySelector(".secrets-value").type, "password");
    assert.equal(dlg().querySelector(".secrets-name").value, "lower-case", "the name is not rewritten");
    type(dlg().querySelector(".secrets-name"), "GOOD_NAME");
    type(dlg().querySelector(".secrets-value"), "short");
    await tick();
    addBtn().click();
    await tick();
    assert.equal(sent.length, 1);
    assert.match(dlg().querySelector(".secrets-err").textContent, /characters/);
    assert.ok(!doc.body.innerHTML.includes(VALUE));
});

test("a value the eye shows is hidden again, and kept, when the form refuses the name", async () => {
    const host = await show();
    const field = (await openDialog(host)).querySelector(".secrets-value");
    type(dlg().querySelector(".secrets-name"), "lower-case");
    type(field, VALUE);
    await tick();
    field.parentElement.querySelector(".secret-eye").click();
    assert.ok(await waitFor(() => field.type === "text"), "control: the eye showed it");
    addBtn().click();
    assert.ok(await waitFor(() => dlg().querySelector(".secrets-err")), "the form refused it");
    assert.equal(field.type, "password");
    assert.equal(field.value, VALUE);
    assert.equal(sent.length, 1, "only the initial read was sent");
});

test("a name holding a control, a direction or an invisible character is refused in the dialog, and nothing is sent", async () => {
    const host = await show();
    await openDialog(host);
    for (const bad of ["TO\u202eKEN", "TO\u200bKEN", "TO\u0007KEN", "TOKEN\u202e"]) {
        type(dlg().querySelector(".secrets-name"), bad);
        type(dlg().querySelector(".secrets-value"), VALUE);
        await tick();
        addBtn().click();
        await tick();
        assert.equal(sent.length, 1, `${JSON.stringify(bad)}: only the initial read was sent`);
        assert.match(dlg().querySelector(".secrets-err").textContent, /A-Z, 0-9 and _/);
    }
});

test("a value holding half of a character is refused on the page with its reason, nothing sent, value kept hidden", async () => {
    const host = await show();
    const before = sent.length;
    await openDialog(host);
    type(dlg().querySelector(".secrets-name"), "HALF");
    type(dlg().querySelector(".secrets-value"), "abcdefgh\ud83dijkl");
    await tick();
    addBtn().click();
    await tick();
    assert.equal(dlg().querySelector(".secrets-err .warn-body").textContent, "The value holds half of a character (part of a cut emoji, for example), so it was not saved. Paste the whole value again.");
    assert.equal(sent.length, before);
    assert.equal(dlg().querySelector(".secrets-value").value, "abcdefgh\ud83dijkl");
    assert.equal(dlg().querySelector(".secrets-value").type, "password");
});

// --- remove ---

test("remove sends the name", async () => {
    const host = await show();
    host.querySelector('[data-secret-name="GITHUB_TOKEN"] button').click();
    await tick();
    assert.deepEqual(sent.at(-1).payload, { op: "remove", name: "GITHUB_TOKEN" });
    sameNode(host.querySelector('[data-secret-name="GITHUB_TOKEN"]'), null);
});

// --- a stored list the worker cannot read: what is said, and the repairs ---

const HELD = "stored secrets cannot be read. Until you fix this, messages checked for secrets are refused and tool results are withheld.";
const WARNING = `Some ${HELD}`;
const WHOLE = "The stored list of secrets is in a form this version does not know. A newer version may have written it: update the extension to keep them, or remove them all and enter them again.";
const ASK = "Remove for good? They cannot be brought back.";
const mixed = (unnamed = 2) => ({ names: ["GITHUB_TOKEN", "DB_PASSWORD"], count: 3 + unnamed, unreadable: { names: ["STRIPE_KEY"], unnamed, whole: false } });
const wholeList = () => ({ names: [], count: 0, unreadable: { names: [], unnamed: 0, whole: true } });

/** Run `fn`, then every promise and render it caused: `act` flushes preact, `setImmediate` drains the microtasks. */
async function settled(fn) {
    const { act } = require_("preact/test-utils");
    await act(async () => { fn?.(); await new Promise((r) => setImmediate(r)); });
}
/** Mount the page with the worker answering `reply` to every message, until the test ends. */
async function showAnswering(t, reply) {
    const prev = answer;
    answer = reply;
    const host = doc.getElementById("root");
    t.after(() => { answer = prev; render(null, host); });
    render(null, host);
    sent.length = 0;
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    return host;
}
const showView = (t, view) => showAnswering(t, () => ({ data: structuredClone(view) }));
const button = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (root, label) => settled(() => button(root, label).click());
const ops = () => sent.map((m) => m.payload).filter((p) => p.op);

test("some unreadable: the warning, a row for each name with its two buttons, the nameless ones counted, the form kept", async (t) => {
    const host = await showView(t, mixed());
    assert.equal(host.querySelector(".secrets-unreadable .warn-body").textContent, WARNING);
    assert.equal(host.querySelector(".secrets-unreadable .warn-title").textContent, "Problem: some secrets cannot be read");
    sameNode(host.firstElementChild, host.querySelector(".secrets-unreadable"), "the warning is at the top");
    const row = host.querySelector('[data-secret-name="STRIPE_KEY"]');
    assert.equal(row.querySelector(".pol-label").textContent, "STRIPE_KEY");
    assert.equal(row.querySelector(".row-chips").textContent, "Cannot be read");
    assert.deepEqual([...row.querySelectorAll("button")].map((b) => b.textContent), ["Enter again", "Remove"]);
    assert.equal(host.querySelector(".secrets-unnamed .pol-label").textContent, "2 more have no readable name.");
    assert.ok(button(host, "Remove them"));
    assert.equal(host.querySelectorAll(".secrets-row").length, 3);
    assert.match(host.querySelector(".secrets-count").textContent, /5 of 64/);
    assert.ok(host.querySelector(".secrets-add"));
});

test("each reason a secret cannot be read has its own sentence, and Enter again is there only where a value can be saved", async (t) => {
    const lost = (why) => ({ names: [], count: 1, encrypted: true, unreadable: { names: ["STRIPE_KEY"], unnamed: 0, whole: false, why: [why] } });
    for (const [why, says, buttons] of [
        ["key-missing", "The encryption key is missing from this browser, so these values cannot be recovered. Enter each one again, or remove it.", ["Enter again", "Remove"]],
        ["damaged", "These values are damaged and cannot be recovered. Enter each one again, or remove it.", ["Enter again", "Remove"]],
        ["key-not-given", "The browser did not provide the encryption key. Restart the browser and check here again before you remove anything: the values may still be readable.", ["Remove"]],
    ]) {
        const host = await showView(t, lost(why));
        assert.deepEqual([...host.querySelectorAll(".secrets-why")].map((e) => e.textContent), [says]);
        assert.deepEqual([...host.querySelectorAll(".secrets-bad button")].map((b) => b.textContent), buttons, why);
    }
    const newer = await showView(t, { ...wholeList(), unreadable: { ...wholeList().unreadable, why: ["newer"] } });
    assert.equal(newer.querySelector(".secrets-whole .warn-body").textContent, "A newer version of the extension may have written these. Update the extension to keep them, or remove them all and enter them again.");
    sameNode(newer.querySelector(".secrets-why"), null);
});

test("the others of an older list are said to be not encrypted yet, only while one is stored in the clear", async (t) => {
    const NOT_YET = "Your other secrets are not encrypted yet. They will be once you enter again or remove each one that cannot be read.";
    assert.equal((await showView(t, { ...mixed(), plain: true })).querySelector(".secrets-why").textContent, NOT_YET);
    sameNode((await showView(t, mixed())).querySelector(".secrets-why"), null);
    const whole = await showView(t, { ...mixed(), plain: true, unreadable: { names: [], unnamed: 0, whole: true } });
    assert.ok(whole.querySelector(".secrets-unreadable"), "control: the card is drawn");
    assert.ok(!whole.textContent.includes("not encrypted yet"), "a list that cannot be read as a whole has no others");
});

test("the note says encrypted, and what that does not protect from, only when the stored list is", async (t) => {
    const note = async (view) => (await showView(t, view)).querySelector(".set-note").textContent;
    const plain = "The values are stored on this computer only, never synced or backed up.";
    assert.ok((await note({ names: ["A"], count: 1 })).endsWith(plain));
    assert.ok((await note({ names: [], count: 0 })).endsWith(plain));
    assert.ok((await note({ names: ["A"], count: 1, encrypted: true })).endsWith("The values are stored on this computer only, encrypted, never synced or backed up. A program that can read this browser's profile folder can still decrypt them."));
});

test("one nameless entry and nothing else: the singular, and no claim that nothing is registered", async (t) => {
    const host = await showView(t, { names: [], count: 1, unreadable: { names: [], unnamed: 1, whole: false } });
    assert.equal(host.querySelector(".secrets-unnamed .pol-label").textContent, "1 more has no readable name.");
    assert.ok(button(host, "Remove it"));
    assert.ok(!host.textContent.includes("No secret registered."));
});

test("the whole list unreadable: its text and Remove all, no form, no count, no 'No secret registered.'", async (t) => {
    const host = await showView(t, wholeList());
    assert.equal(host.querySelector(".secrets-unreadable .warn-body").textContent, `The ${HELD}`);
    assert.equal(host.querySelector(".secrets-unreadable .warn-title").textContent, "Problem: no secret can be read");
    assert.equal(host.querySelector(".secrets-whole .warn-body").textContent, WHOLE);
    assert.ok(button(host, "Remove all"));
    sameNode(host.querySelector(".secrets-add"), null);
    sameNode(host.querySelector(".secrets-count"), null);
    assert.ok(!host.textContent.includes("No secret registered."));
});

test("Enter again opens the dialog with the name, the value empty and focused, sending nothing", async (t) => {
    const host = await showView(t, mixed());
    await click(host, "Add secret");
    await settled(() => type(dlg().querySelector(".secrets-value"), VALUE));
    await click(dlg(), "Cancel");
    await click(host, "Enter again");
    assert.equal(dlg().querySelector(".secrets-name").value, "STRIPE_KEY");
    assert.equal(dlg().querySelector(".secrets-value").value, "");
    sameNode(doc.activeElement, dlg().querySelector(".secrets-value"));
    assert.deepEqual(ops(), []);
    await settled(() => type(dlg().querySelector(".secrets-value"), VALUE));
    await click(dlg(), "Add");
    assert.deepEqual(ops(), [{ op: "add", name: "STRIPE_KEY", value: VALUE }]);
});

test("Remove on an unreadable row sends that name at once", async (t) => {
    const host = await showView(t, mixed());
    await click(host.querySelector('[data-secret-name="STRIPE_KEY"]'), "Remove");
    assert.deepEqual(ops(), [{ op: "remove", name: "STRIPE_KEY" }]);
});

for (const [label, view, ask] of [
    ["Remove them", mixed(), ASK],
    ["Remove it", mixed(1), "Remove for good? It cannot be brought back."],
    ["Remove all", wholeList(), ASK],
]) {
    test(`${label} asks first: nothing is sent before the second click, and none after Cancel`, async (t) => {
        const host = await showView(t, view);
        await click(host, label);
        assert.equal(host.querySelector(".pol-confirm .warn-body").textContent, ask);
        sameNode(button(host, label), undefined);
        assert.deepEqual(ops(), []);
        await click(host, "Cancel");
        sameNode(host.querySelector(".pol-confirm"), null);
        assert.deepEqual(ops(), []);
        await click(host, label);
        await click(host.querySelector(".pol-confirm"), "Remove");
        assert.deepEqual(ops(), [{ op: "drop-unreadable" }]);
        sameNode(host.querySelector(".pol-confirm"), null);
    });
}

test("a newer answer closes the question: a yes to one list is not a yes to another", async (t) => {
    const listeners = [];
    const prev = chrome.storage.onChanged;
    chrome.storage.onChanged = { addListener: (f) => listeners.push(f), removeListener() {} };
    t.after(() => { chrome.storage.onChanged = prev; });
    let view = mixed();
    const host = await showAnswering(t, () => ({ data: structuredClone(view) }));
    await click(host, "Remove them");
    view = wholeList();
    await settled(() => listeners.forEach((f) => f({ ml_secret_registry: {} }, "local")));
    sameNode(host.querySelector(".pol-confirm"), null);
    assert.ok(button(host, "Remove all"));
    assert.deepEqual(ops(), []);
});

test("the form's own check takes an unreadable name as a replacement when the store is full, and refuses a new one", async (t) => {
    const names = Array.from({ length: 62 }, (_, i) => `N${i}`);
    const host = await showView(t, { names, count: 64, unreadable: { names: ["STRIPE_KEY"], unnamed: 1, whole: false } });
    await click(host, "Add secret");
    const fill = async (name) => {
        await settled(() => { type(dlg().querySelector(".secrets-name"), name); type(dlg().querySelector(".secrets-value"), VALUE); });
        await click(dlg(), "Add");
    };
    await fill("ONE_MORE");
    assert.match(dlg().querySelector(".secrets-err").textContent, /At most 64/);
    assert.deepEqual(ops(), []);
    await fill("STRIPE_KEY");
    assert.deepEqual(ops(), [{ op: "add", name: "STRIPE_KEY", value: VALUE }]);
});

test("Enter again clears a standing error", async (t) => {
    const host = await showAnswering(t, (p) => (p.op ? { error: "no room" } : { data: mixed() }));
    await click(host.querySelector('[data-secret-name="STRIPE_KEY"]'), "Remove");
    assert.match(host.querySelector(".secrets-err").textContent, /no room/, "control: an error stands");
    await click(host, "Enter again");
    sameNode(host.querySelector(".secrets-err"), null);
});

test("a refused add is told in the dialog, a refused remove above the list, each in a red card that is an alert", async (t) => {
    const host = await showAnswering(t, (p) => (p.op ? { error: "no room" } : { data: mixed() }));
    const card = () => { const all = doc.querySelectorAll(".secrets-err"); assert.equal(all.length, 1); return all[0]; };
    await click(host, "Add secret");
    await settled(() => { type(dlg().querySelector(".secrets-name"), "NEW_KEY"); type(dlg().querySelector(".secrets-value"), VALUE); });
    await click(dlg(), "Add");
    assert.ok(dlg().contains(card()), "the card is not in the dialog");
    assert.equal(card().querySelector(".warn-title").textContent, "Problem: this secret was not added");
    assert.equal(card().querySelector(".warn-body").textContent, "no room");
    assert.ok(card().matches('.warn-card-red[role="alert"]'));
    await click(dlg(), "Cancel");
    await click(host.querySelector('[data-secret-name="STRIPE_KEY"]'), "Remove");
    sameNode(card().parentElement, host, "the card is not at the top of the section");
    assert.equal(card().querySelector(".warn-title").textContent, "Problem: removing failed");
    assert.ok(card().matches('.warn-card-red[role="alert"]'));
});

test("the warning about an unreadable store is an alert", async (t) => {
    for (const view of [mixed(), wholeList()]) {
        const host = await showView(t, view);
        assert.equal(host.querySelector(".secrets-unreadable").getAttribute("role"), "alert");
    }
});

// --- a redaction pill's click, over a list that cannot all be read ---

/** A pill's click for `name`, landing on the section already drawn. */
const ask = (name) => settled(() => { asked.value = name; });

for (const [what, view, name] of [
    ["a name among the unreadable ones", mixed(0), "STRIPE_KEY"],
    ["a name when the whole list cannot be read", wholeList(), "OLD_TOKEN"],
    ["a name when some entries have no readable name", { names: ["GITHUB_TOKEN"], count: 2, unreadable: { names: [], unnamed: 1, whole: false } }, "OLD_TOKEN"],
]) {
    test(`no "gone" note for ${what}`, async (t) => {
        const host = await showView(t, view);
        await ask(name);
        assert.equal(asked.value, null, "control: the ask was read");
        sameNode(host.querySelector(".secrets-gone"), null);
    });
}

test("a later click on a present name clears an earlier \"gone\" note", async (t) => {
    const host = await showView(t, { names: ["GITHUB_TOKEN"], count: 1 });
    await ask("OLD_TOKEN");
    assert.ok(host.querySelector(".secrets-gone"), "control: the note stands");
    await ask("GITHUB_TOKEN");
    sameNode(host.querySelector(".secrets-gone"), null);
});

for (const [how, reply] of [["an error", () => ({ error: "boom" })], ["no answer", () => undefined]]) {
    test(`a first read that ends in ${how} says the stored secrets could not be read`, async (t) => {
        const host = await showAnswering(t, reply);
        assert.equal(host.children.length, 1);
        assert.ok(host.firstElementChild.matches('.warn-card-red[role="alert"]'));
        assert.equal(host.querySelector(".warn-title").textContent, "Problem: this page could not load");
        assert.equal(host.querySelector(".warn-body").textContent, "The stored secrets could not be read. Reload the extension.");
    });
}

test("a save the browser failed shows the fixed sentence, and the value typed is nowhere in the page", async (t) => {
    const { registryFailure } = await import("../src/sw/sw-secret-registry.ts");
    const host = await showAnswering(t, (p) => (p.op ? { error: registryFailure(p.op) } : { data: { names: ["GITHUB_TOKEN"], count: 1 } }));
    await click(host, "Add secret");
    await settled(() => { type(dlg().querySelector(".secrets-name"), "NEW_KEY"); type(dlg().querySelector(".secrets-value"), VALUE); });
    await click(dlg(), "Add");
    assert.deepEqual(ops(), [{ op: "add", name: "NEW_KEY", value: VALUE }], "control: the value was sent");
    assert.equal(dlg().querySelector(".secrets-err .warn-title").textContent, "Problem: this secret was not added");
    assert.equal(dlg().querySelector(".secrets-err .warn-body").textContent, "The browser could not save the change. Try again.");
    assert.ok(!doc.body.outerHTML.includes(VALUE));
    const holding = [...doc.querySelectorAll("input")].filter((i) => i.value.includes(VALUE));
    assert.deepEqual(holding.map((i) => [i.className, i.type]), [["chat-dialog-field secrets-value", "password"]]);
});

test("the name of an entry that cannot be read is drawn as text, in its row and in a refusal that says it", async (t) => {
    const evil = `<img src=x onerror=alert(1)><b class="planted">N</b>`;
    const refusal = `The value was not saved. First enter again or remove each secret that cannot be read: ${evil}.`;
    const host = await showAnswering(t, (p) => (p.op ? { error: refusal } : { data: { names: [], count: 1, unreadable: { names: [evil], unnamed: 0, whole: false } } }));
    await click(host, "Add secret");
    await settled(() => { type(dlg().querySelector(".secrets-name"), "NEW_KEY"); type(dlg().querySelector(".secrets-value"), VALUE); });
    await click(dlg(), "Add");
    assert.equal(host.querySelector(".secrets-bad .row-name").textContent, evil);
    assert.equal(dlg().querySelector(".secrets-err .warn-body").textContent, refusal);
    sameNode(doc.querySelector("img, .planted"), null);
});

test("an answer without `unreadable` draws with no warning and no repair", async (t) => {
    const host = await showView(t, { names: [], count: 0 });
    sameNode(host.querySelector(".secrets-unreadable"), null);
    sameNode(host.querySelector(".secrets-whole, .secrets-unnamed, .secrets-bad"), null);
    assert.ok(host.textContent.includes("No secret registered."));
    assert.match(host.querySelector(".secrets-count").textContent, /0 of 64/);
});

// --- the add dialog: closing, waiting, and an answer that comes late ---

const LIST = () => ({ data: { names: ["GITHUB_TOKEN"], count: 1 } });
/** The page with every add left waiting; `held[i]` answers the i-th one. */
async function showHolding(t) {
    const prev = chrome.runtime.sendMessage;
    const held = [];
    chrome.runtime.sendMessage = (msg, cb) => {
        sent.push(structuredClone(msg));
        if (msg.payload.op) held.push((res) => settled(() => cb(res)));
        else cb(LIST());
    };
    const host = doc.getElementById("root");
    t.after(() => { render(null, host); chrome.runtime.sendMessage = prev; });
    render(null, host);
    sent.length = 0;
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    return { host, held };
}
/** Open the dialog and type a name and a value into it. */
async function fillDialog(host, name = "NEW_KEY", value = VALUE) {
    await click(host, "Add secret");
    await settled(() => { type(dlg().querySelector(".secrets-name"), name); type(dlg().querySelector(".secrets-value"), value); });
    return dlg().querySelector(".secrets-value");
}
const eye = () => settled(() => dlg().querySelector(".secret-eye").click());
const escape = () => settled(() => { doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
const backdrop = () => settled(() => { doc.querySelector(".chat-dialog-back").dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });

for (const [how, close] of [
    ["Cancel", () => click(dlg(), "Cancel")],
    ["Escape", escape],
    ["the backdrop", backdrop],
    ["success", async ({ held }) => { await click(dlg(), "Add"); await held[0](LIST()); }],
    ["a refused add, then Cancel", async ({ held }) => { await click(dlg(), "Add"); await held[0]({ error: "no room" }); await click(dlg(), "Cancel"); }],
    ["Cancel while the add runs", async () => { await click(dlg(), "Add"); await click(dlg(), "Cancel"); }],
    ["Cancel while the value is shown", async () => { await eye(); await click(dlg(), "Cancel"); }],
    ["the page unmounting", ({ host }) => settled(() => render(null, host))],
    ["the whole list becoming unreadable", async () => {
        const listeners = storageListeners;
        chrome.runtime.sendMessage = (msg, cb) => cb({ data: wholeList() });
        await settled(() => listeners.forEach((f) => f({ ml_secret_registry: {} }, "local")));
    }],
]) {
    test(`closed by ${how}: the field is emptied and the dialog is gone, and a new one is empty and hidden`, async (t) => {
        const prevOnChanged = chrome.storage.onChanged;
        storageListeners.length = 0;
        chrome.storage.onChanged = { addListener: (f) => storageListeners.push(f), removeListener() {} };
        t.after(() => { chrome.storage.onChanged = prevOnChanged; });
        const at = await showHolding(t);
        const field = await fillDialog(at.host);
        await close(at);
        assert.equal(field.value, "");
        sameNode(dlg(), null);
        if (how === "the page unmounting" || how === "the whole list becoming unreadable") return;
        await click(at.host, "Add secret");
        assert.equal(dlg().querySelector(".secrets-name").value, "");
        assert.equal(dlg().querySelector(".secrets-value").value, "");
        assert.equal(dlg().querySelector(".secrets-value").type, "password");
    });
}

test("a dialog the unreadable list closed stays closed when the list can be read again, until Add secret is pressed", async (t) => {
    const prevOnChanged = chrome.storage.onChanged;
    storageListeners.length = 0;
    chrome.storage.onChanged = { addListener: (f) => storageListeners.push(f), removeListener() {} };
    t.after(() => { chrome.storage.onChanged = prevOnChanged; });
    const { host } = await showHolding(t);
    await fillDialog(host);
    const answers = async (res) => {
        chrome.runtime.sendMessage = (msg, cb) => cb(res);
        await settled(() => storageListeners.forEach((f) => f({ ml_secret_registry: {} }, "local")));
    };
    await answers({ data: wholeList() });
    sameNode(host.querySelector(".secrets-add"), null);
    sameNode(dlg(), null);
    await answers(LIST());
    assert.ok(host.querySelector(".secrets-add"), "control: the list is read again");
    sameNode(dlg(), null);
    await click(host, "Add secret");
    assert.ok(dlg());
});

test("while the add runs: a spinner, a shown value hidden again and kept, and no second send", async (t) => {
    const { host, held } = await showHolding(t);
    const field = await fillDialog(host);
    await eye();
    assert.equal(field.type, "text", "control: the eye showed it");
    await click(dlg(), "Add");
    assert.ok(dlg().querySelector(".cspin"));
    assert.equal(field.type, "password");
    assert.equal(field.value, VALUE);
    assert.equal(addBtn().disabled, true);
    await click(dlg(), "Add");
    await settled(() => keydown(window, field, "Enter"));
    assert.equal(ops().length, 1);
    assert.ok(!doc.documentElement.outerHTML.includes(VALUE));
    await held[0]({ error: "no room" });
    sameNode(dlg().querySelector(".cspin"), null);
    assert.equal(field.value, VALUE);
    assert.ok(!doc.documentElement.outerHTML.includes(VALUE));
});

test("Enter in either field adds; a scripted or held Enter does not", async (t) => {
    const { host, held } = await showHolding(t);
    const field = await fillDialog(host);
    await settled(() => { field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    await settled(() => keydown(window, field, "Enter", { repeat: true }));
    assert.deepEqual(ops(), []);
    await settled(() => keydown(window, dlg().querySelector(".secrets-name"), "Enter"));
    assert.deepEqual(ops(), [{ op: "add", name: "NEW_KEY", value: VALUE }]);
    await held[0]({ error: "no room" });
    await settled(() => keydown(window, field, "Enter"));
    assert.equal(ops().length, 2);
});

test("an add refused after the dialog closed is told on the page, with a title and the sentence", async (t) => {
    const { host, held } = await showHolding(t);
    await fillDialog(host);
    await click(dlg(), "Add");
    await click(dlg(), "Cancel");
    await held[0]({ error: "no room" });
    sameNode(dlg(), null);
    const card = host.querySelector(".secrets-err");
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added");
    assert.equal(card.querySelector(".warn-body").textContent, "no room");
    assert.ok(!doc.documentElement.outerHTML.includes(VALUE));
});

test("a name refused for being a secret's value, once the dialog is closed, is told without the name anywhere on the page", async (t) => {
    const { NAME_IS_VALUE } = await import("../src/secret-registry.ts");
    const { host, held } = await showHolding(t);
    const logged = [];
    for (const k of ["log", "warn", "error", "info", "debug"]) t.mock.method(console, k, (...a) => { logged.push(a.map(String).join(" ")); });
    await fillDialog(host, "STORED_VALUE_1");
    await click(dlg(), "Add");
    await click(dlg(), "Cancel");
    await held[0]({ error: NAME_IS_VALUE });
    const card = host.querySelector(".secrets-err");
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added");
    assert.equal(card.querySelector(".warn-body").textContent, "The name is the same as a secret's value. Choose a different name.");
    assert.ok(!doc.documentElement.outerHTML.includes("STORED_VALUE_1"), "no text, tip or label holds it");
    assert.deepEqual([...doc.querySelectorAll("input, textarea")].filter((i) => i.value.includes("STORED_VALUE_1")).length, 0);
    assert.ok(!logged.join("\n").includes("STORED_VALUE_1"));
});

/** Every sentence an add sent from the page can be refused with, from the code that raises it: `entryRefusal`, `changeRegistry`
 *  (src/sw/registry-store.ts), `registryFailure`, and null where the worker gave no answer. */
async function lateReasons() {
    const { entryRefusal, REGISTRY_MAX_ENTRIES } = await import("../src/secret-registry.ts");
    const { registryFailure } = await import("../src/sw/sw-secret-registry.ts");
    const full = Array.from({ length: REGISTRY_MAX_ENTRIES }, (_, i) => ({ name: `K_${i}`, value: "" }));
    const pairs = [[[], "", VALUE], [[], "SAME_TEXT_1", "SAME_TEXT_1"], [[{ name: "OTHER_KEY", value: "" }], "LATE_KEY", "OTHER_KEY"],
        [[], "LATE_KEY", "short"], [[], "LATE_KEY", `${VALUE}\ud83d`], [full, "LATE_KEY", VALUE]].map(([stored, name, value]) => entryRefusal(stored, { name, value }));
    assert.equal(new Set(pairs).size, 6, "one sentence for each check of entryRefusal");
    const source = readFileSync(new URL("../src/sw/registry-store.ts", import.meta.url), "utf8");
    const add = source.slice(source.indexOf("export async function changeRegistry"));
    const constants = ["KEY_NOT_GIVEN", "REMOVE_FIRST", "NOT_CHECKED"].map((k) => {
        assert.ok(add.includes(k), `changeRegistry still answers ${k}`);
        return source.match(new RegExp(`const ${k} = "([^"]+)"`))[1];
    });
    const written = [...add.matchAll(/error: "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(written.length >= 5, "changeRegistry's own sentences were found");
    assert.ok(!/error: [`']/.test(add), "a sentence of changeRegistry written any other way is not in this list");
    return [...pairs, ...constants, ...written, registryFailure("add"),
        "The value was not saved. First enter again or remove each secret that cannot be read: OTHER_KEY.",
        "The value was not saved. First enter again or remove OTHER_KEY, and remove each entry that has no name.", null];
}

test("a late refusal is drawn as its title and sentence, without the name, for every reason an add can be refused", async (t) => {
    for (const why of await lateReasons()) {
        const { host, held } = await showHolding(t);
        await fillDialog(host, "LATE_KEY");
        await click(dlg(), "Add");
        await click(dlg(), "Cancel");
        await held[0](why === null ? undefined : { error: why });
        const card = host.querySelector(".secrets-err");
        assert.equal(card.querySelector(".warn-title").textContent, "Problem: this secret was not added", why);
        assert.equal(card.querySelector(".warn-body").textContent, why ?? "The extension could not be reached.");
        // The text, and every attribute a name could be read from (aria-label, title, data-*).
        assert.ok(!card.outerHTML.includes("LATE_KEY"), `${why}: the card holds the name`);
        assert.ok(!doc.documentElement.outerHTML.includes("LATE_KEY"), `${why}: the page holds the name`);
    }
});

test("the page itself refuses a name typed as the value too, and a value that is a listed name, sending nothing", async (t) => {
    const { host } = await showHolding(t);
    for (const [name, value, why] of [
        ["SAME_TEXT_1", "SAME_TEXT_1", "The name is the same as a secret's value. Choose a different name."],
        ["NEW_KEY", "GITHUB_TOKEN", "The value is the same as a saved secret's name. Remove that secret first, then add it under a different name."],
    ]) {
        await fillDialog(host, name, value);
        await click(dlg(), "Add");
        assert.equal(dlg().querySelector(".secrets-err .warn-body").textContent, why);
        await click(dlg(), "Cancel");
    }
    assert.deepEqual(ops(), []);
});

for (const [how, reply] of [["refused", { error: "no room" }], ["successful", LIST()]]) {
    test(`a ${how} answer for a closed dialog changes nothing in one opened since`, async (t) => {
        const { host, held } = await showHolding(t);
        await fillDialog(host);
        await click(dlg(), "Add");
        await click(dlg(), "Cancel");
        const field = await fillDialog(host, "OTHER", "another-value-99");
        const newer = dlg();
        await held[0](reply);
        sameNode(dlg(), newer);
        assert.equal(newer.querySelector(".secrets-name").value, "OTHER");
        assert.equal(field.value, "another-value-99");
        sameNode(newer.querySelector(".secrets-err"), null);
        sameNode(newer.querySelector(".cspin"), null);
        assert.equal(addBtn().disabled, false);
    });
}

for (const [how, close] of [
    ["a successful Add", async ({ held }) => { await click(dlg(), "Add"); await held[0](LIST()); }],
    ["Cancel", () => click(dlg(), "Cancel")],
]) {
    test(`after ${how} no node in the document holds the typed value, and the value field opens empty`, async (t) => {
        const at = await showHolding(t);
        await fillDialog(at.host);
        await close(at);
        sameNode(dlg(), null);
        assert.ok(!doc.documentElement.outerHTML.includes(VALUE));
        assert.deepEqual([...doc.querySelectorAll("input, textarea")].filter((i) => i.value.includes(VALUE)).map((i) => i.className), []);
        await click(at.host, "Add secret");
        assert.equal(dlg().querySelector(".secrets-value").value, "");
    });
}

test("each field of the dialog is named by its label", async (t) => {
    const { host } = await showHolding(t);
    await click(host, "Add secret");
    const labelled = (field) => [...dlg().querySelector(field).labels].map((l) => l.textContent);
    assert.deepEqual(labelled(".secrets-name"), ["Name"]);
    assert.deepEqual(labelled(".secrets-value"), ["Value"]);
});

// --- the add dialog: where the focus goes when it closes ---

/** Press `btn`, then let the focus be put back, which waits a task. */
const afterFocus = async (fn) => { await settled(fn); await settled(() => new Promise((r) => setTimeout(r, 5))); await tick(); };

for (const [how, close] of [
    ["Cancel", () => button(dlg(), "Cancel").click()],
    ["Escape", () => { doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }],
    ["the backdrop", () => { doc.querySelector(".chat-dialog-back").dispatchEvent(new window.Event("pointerdown", { bubbles: true })); }],
]) {
    test(`closed by ${how}, the focus goes back to "Add secret"`, async (t) => {
        const { host } = await showHolding(t);
        await click(host, "Add secret");
        await afterFocus(() => close());
        sameNode(doc.activeElement, button(host, "Add secret"));
    });
}

test("closed after Enter again, the focus goes back to that row's button, and to \"Add secret\" when the row has gone", async (t) => {
    const prev = chrome.runtime.sendMessage;
    let saved = false;
    chrome.runtime.sendMessage = (msg, cb) => {
        if (msg.payload.op === "add") saved = true;
        cb({ data: saved ? { names: ["GITHUB_TOKEN", "DB_PASSWORD", "STRIPE_KEY"], count: 3 } : mixed(0) });
    };
    const host = doc.getElementById("root");
    t.after(() => { render(null, host); chrome.runtime.sendMessage = prev; });
    render(null, host);
    await settled(() => render(h(M.SecretsSectionBody, {}), host));
    await click(host, "Enter again");
    await afterFocus(() => button(dlg(), "Cancel").click());
    sameNode(doc.activeElement, button(host, "Enter again"));
    await click(host, "Enter again");
    await settled(() => type(dlg().querySelector(".secrets-value"), VALUE));
    await afterFocus(() => button(dlg(), "Add").click());
    sameNode(dlg(), null);
    sameNode(button(host, "Enter again"), undefined);
    sameNode(doc.activeElement, button(host, "Add secret"));
});

test("a focus the person has moved since is not taken back", async (t) => {
    const { host, held } = await showHolding(t);
    await fillDialog(host);
    await click(dlg(), "Add");
    const other = host.querySelector(".perm-x");
    other.focus();
    await held[0](LIST());
    await afterFocus();
    sameNode(dlg(), null);
    sameNode(doc.activeElement, other);
});

test("the section unmounting with the dialog open moves no focus", async (t) => {
    const { host } = await showHolding(t);
    await click(host, "Add secret");
    await afterFocus(() => render(null, host));
    sameNode(doc.activeElement, doc.body);
});
