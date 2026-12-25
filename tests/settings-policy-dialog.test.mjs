// settings-policy-dialog.test.mjs — what opens the "Add policy" dialog, what presses its Add, and what it draws.
//
// The worlds and the person's events are tests/trusted-window-ui-harness.mjs; the layout in a real browser is
// tests/e2e/settings-forms.spec.mjs.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { T, fire, keydown, mouse, turns, ui, nested, settled, settings } from "./trusted-window-ui-harness.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds } = require("./helpers");

after(closeSidebarWorlds);

const STARTER = '(c) => c.kind === "fetch" && c.host === "example.com"';
const POLICY = { id: "p1", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => false", label: "mine", origin: "person", created: 1 };
const VIEW = { data: { global: [POLICY], runs: [], builtin: { label: "built-in default", source: "(c) => false" }, broken: {} } };
const ORIGIN = "https://quarterly-reporting-dashboard.internal-tools.example-company.org";
const TOOL = '<img src=x onerror=alert(1)> export "all"';
const HASH = "9f2c4a7be1d05c3386ab17f4d9e60b52c8a1f3e7049d6bb2a5c8e14f7d30916a";
const RULE = { consumer: "page", origin: ORIGIN, tool: TOOL, descriptor: HASH };
const SOURCE = `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)} && c.tool === ${JSON.stringify(TOOL)} && c.descriptor === ${JSON.stringify(HASH)}`;
const pageAsk = (rule) => ({ kind: "page", facts: { origin: ORIGIN, tool: TOOL, builtinName: false, args: {}, secrets: [], rule } });

const dialog = (u) => u.$(".chat-dialog");
const control = (u, label) => [...dialog(u).querySelectorAll(".pol-field")].find((l) => l.querySelector("span").textContent === label).querySelector("select, input, textarea");
const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent === text);
const adds = (u) => u.ofType("POLICIES").filter((m) => m.payload.op === "add");

/** A world waiting on a page tool's ask, the worker answering `POLICIES` with `answer`. */
async function asking(rule, answer = () => VIEW) {
    const u = await nested({ card: false, ask: pageAsk(rule) });
    u.answer = (m) => (m.type === "POLICIES" ? answer(m) : undefined);
    return u;
}
/** Press the card's "Make a policy from this" and wait for the dialog. */
async function fromCard(u) {
    (await u.el(".page-ask-link")).click();
    await u.el(".chat-dialog");
}
/** Settings → Permissions with the plain add dialog open. */
async function plain(answer = () => VIEW) {
    const u = await settings("Permissions", { answer: (m) => (m.type === "POLICIES" ? answer(m) : undefined) });
    (await u.button("Add policy")).click();
    await u.el(".chat-dialog");
    return u;
}

// --- what opens it: the person's click, and nothing a page can send ---

test("only the person's click on a card's button opens the dialog from a page's ask: no window message or repeated ask opens it or refills it", T, async () => {
    const u = await asking(RULE);
    const say = async () => {
        for (const data of [{ type: "openAddress", newPolicy: RULE }, { __mlSidebarApp: "openAddress", route: { tab: "permissions", section: "policies", newPolicy: RULE } }, { newPolicy: RULE }]) {
            fire(u.win, new u.win.MessageEvent("message", { data }));
            await u.w.raw(data);
        }
        await u.w.dispatch({ kind: "agent-step", id: "n1", ts: Date.now(), save: true, session: { hash: "n1", turn: 0 }, step: 1, seq: 1, tool: "exec", arguments: { js: "x" }, pending: true,
            asks: [{ id: `a${"2".repeat(24)}`, state: "pending", raisedAt: 2000, ...pageAsk(RULE) }] });
        await settled(u);
    };
    await say();
    assert.equal(dialog(u) === null, true, "a message opened the dialog");
    await fromCard(u);
    assert.equal(control(u, "Rule").value, SOURCE);
    await u.type(control(u, "Label"), "typed by the person");
    await u.type(control(u, "Rule"), "(c) => false");
    await say();
    assert.equal(u.$$(".chat-dialog").length, 1);
    assert.equal(control(u, "Label").value, "typed by the person");
    assert.equal(control(u, "Rule").value, "(c) => false");
    assert.equal(adds(u).length, 0);
});

test("a window-ml: link to the Policies section, or to an address carrying a rule, opens no dialog", T, async () => {
    const u = await ui({ answer: (m) => (m.type === "POLICIES" ? VIEW : undefined) });
    const { parseAddress } = await import("../src/link-address.ts");
    const route = parseAddress("settings/extension/permissions/policies");
    assert.equal(route?.section, "policies");
    assert.equal(route.newPolicy, undefined);
    assert.equal(parseAddress(`settings/extension/permissions/policies?newPolicy=${encodeURIComponent(JSON.stringify(RULE))}`)?.newPolicy, undefined);
    assert.equal(dialog(u) === null, true);
});

// --- what presses Add: a press the person began on it ---

test("focus starts on the card, not on Add, and a press begun before the dialog drew, a double click's second press and a held key do not press Add", T, async () => {
    const u = await plain();
    const add = button(dialog(u), "Add");
    assert.equal(u.doc.activeElement === dialog(u), true, "the focus is on the card");
    mouse(u.win, add, "pointerup");
    mouse(u.win, add, "click", 1);
    await turns();
    assert.equal(adds(u).length, 0, "a press begun elsewhere added");
    mouse(u.win, add, "pointerdown", 2);
    mouse(u.win, add, "click", 2);
    await turns();
    assert.equal(adds(u).length, 0, "the second press of a double click added");
    const held = new u.win.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    fire(add, held);
    assert.equal(held.defaultPrevented, true, "a held Enter would click Add");
    assert.equal(keydown(u.win, add, "Enter").defaultPrevented, false, "a fresh Enter presses it");
    mouse(u.win, add, "pointerdown");
    mouse(u.win, add, "click", 1);
    await turns();
    assert.equal(adds(u).length, 1, "a press begun on Add adds");
});

test("a second press while the worker has not answered adds nothing more", T, async () => {
    let answerAdd;
    const u = await plain((m) => (m.payload.op === "add" ? new Promise((r) => { answerAdd = r; }) : VIEW));
    button(dialog(u), "Add").click();
    button(dialog(u), "Add").click();
    await turns();
    assert.equal(adds(u).length, 1);
    answerAdd(VIEW);
    await settled(u);
    assert.equal(dialog(u) === null, true);
});

// --- what it draws: the whole rule, and a page's strings as text ---

test("the whole rule is in the Rule box, and an origin, tool name and hash in a refusal are text", T, async () => {
    const said = `refused for ${ORIGIN} ${TOOL} ${HASH}`;
    const u = await asking(RULE, (m) => (m.payload.op === "add" ? { error: said } : VIEW));
    await fromCard(u);
    assert.equal(control(u, "Rule").value, SOURCE);
    assert.equal(control(u, "Rule").tagName, "TEXTAREA");
    assert.equal(dialog(u).querySelector("h2").textContent, "Add policy");
    await u.type(control(u, "Label"), "kept");
    button(dialog(u), "Add").click();
    const card = await u.el(".chat-dialog .warn-card");
    assert.equal(card.getAttribute("role"), "alert");
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this policy was not added");
    assert.equal(card.querySelector(".warn-body").textContent, said);
    assert.equal(dialog(u).querySelectorAll("img").length, 0, "the tool's name became markup");
    assert.equal(control(u, "Label").value, "kept");
    assert.equal(control(u, "Rule").value, SOURCE);
});

test("a refused hiding rule says so in its dialog, with the typed path kept", T, async () => {
    const u = await settings("Permissions", { answer: (m) => (m.type !== "POLICIES" ? undefined : m.payload.op === "addFiles" ? { error: "no such path" } : VIEW) });
    (await u.button("Add hiding rule")).click();
    await u.el(".chat-dialog");
    assert.equal(dialog(u).querySelector("h2").textContent, "Add hiding rule for every session");
    await u.type(control(u, "Path or pattern"), "/x/\n*.env");
    assert.equal(control(u, "Path or pattern").value, "/x/*.env", "a path holds one line");
    button(dialog(u), "Add").click();
    const card = await u.el(".chat-dialog .warn-card");
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this rule was not added");
    assert.equal(control(u, "Path or pattern").value, "/x/*.env");
});

// --- with no draft, the plain dialog ---

test("a card whose rule makes no source opens the plain dialog, which says nothing the page chose", T, async () => {
    const u = await asking({ ...RULE, descriptor: "not-a-hash" });
    await fromCard(u);
    assert.equal(control(u, "What it does").value, "allow");
    assert.equal(control(u, "Applies to").value, "fetch");
    assert.equal(control(u, "Label").value, "");
    assert.equal(control(u, "Rule").value, STARTER);
    for (const theirs of [ORIGIN, "export", "not-a-hash"]) assert.equal(dialog(u).textContent.includes(theirs), false, `the dialog says ${theirs}`);
});

test("after a card's draft is cancelled, Add policy opens the plain dialog", T, async () => {
    const u = await asking(RULE);
    await fromCard(u);
    button(dialog(u), "Cancel").click();
    await settled(u);
    assert.equal(dialog(u) === null, true);
    (await u.button("Add policy")).click();
    await u.el(".chat-dialog");
    assert.equal(control(u, "Rule").value, STARTER);
    assert.equal(adds(u).length, 0);
});
