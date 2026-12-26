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

// --- an edit the worker refuses keeps its dialog ---

const edits = (u) => u.ofType("POLICIES").filter((m) => m.payload.op === "edit");
/** Settings → Permissions with the stored policy's edit dialog open and all of its changeable fields changed. */
async function editing(answer) {
    const u = await settings("Permissions", { answer: (m) => (m.type === "POLICIES" ? answer(m) : undefined) });
    (await u.button("Edit", ".pol-row")).click();
    await u.el(".chat-dialog");
    const what = control(u, "What it does");
    what.value = "deny";
    fire(what, new u.win.Event("change", { bubbles: true }));
    await u.type(control(u, "Label"), "typed label");
    await u.type(control(u, "Rule"), "(c) => c.host ===");
    return u;
}
const typed = (u) => ["What it does", "Applies to", "Label", "Rule"].map((label) => control(u, label).value);

test("a refused Save keeps the dialog with what was typed and says why above its buttons, and not at the top of the section", T, async () => {
    const u = await editing((m) => (m.payload.op === "edit" ? { error: "the rule does not parse" } : VIEW));
    button(dialog(u), "Save").click();
    await settled(u);
    assert.equal(dialog(u) !== null, true, "the dialog stays open");
    assert.deepEqual(typed(u), ["deny", "fetch", "typed label", "(c) => c.host ==="]);
    const card = dialog(u).querySelector(".warn-card");
    assert.equal(card?.querySelector(".warn-title").textContent, "Problem: this policy was not changed");
    assert.match(card.textContent, /the rule does not parse/);
    assert.equal(card.compareDocumentPosition(dialog(u).querySelector(".chat-dialog-actions")) & 4, 4, "the card stands above the buttons");
    assert.equal(u.$$(".set-err").length, 0, "the section says it too");
});

test("Save after a refusal saves and closes the dialog, and a press while the worker has not answered saves nothing more", T, async () => {
    const answers = [];
    const u = await editing((m) => (m.payload.op === "edit" ? new Promise((r) => { answers.push(r); }) : VIEW));
    button(dialog(u), "Save").click();
    button(dialog(u), "Save").click();
    await turns();
    assert.equal(edits(u).length, 1);
    answers[0]({ error: "not now" });
    await settled(u);
    button(dialog(u), "Save").click();
    await turns();
    assert.equal(edits(u).length, 2, "Save works again after a refusal");
    answers[1](VIEW);
    await settled(u);
    assert.equal(dialog(u) === null, true, "a save the worker takes closes the dialog");
});

test("a press begun elsewhere and a held key do not press Save, and Cancel after a refusal discards", T, async () => {
    const u = await editing((m) => (m.payload.op === "edit" ? { error: "no" } : VIEW));
    const save = button(dialog(u), "Save");
    mouse(u.win, save, "click", 1);
    const held = new u.win.KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
    fire(save, held);
    await turns();
    assert.equal(edits(u).length, 0);
    assert.equal(held.defaultPrevented, true);
    save.click();
    await settled(u);
    button(dialog(u), "Cancel").click();
    await settled(u);
    assert.equal(dialog(u) === null, true);
    (await u.button("Edit", ".pol-row")).click();
    await u.el(".chat-dialog");
    assert.deepEqual(typed(u), ["allow", "fetch", "mine", "(c) => false"], "the next Edit starts from what is stored");
    assert.equal(dialog(u).querySelector(".warn-card") === null, true, "with no old refusal");
});

test("a refused removal is still said at the top of the section", T, async () => {
    const u = await settings("Permissions", { answer: (m) => (m.type !== "POLICIES" ? undefined : m.payload.op === "remove" ? { error: "it is in use" } : VIEW) });
    (await u.el("button[aria-label='Remove policy mine']")).click();
    assert.equal((await u.el(".set-err")).textContent, "it is in use");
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

// --- what a closed dialog, a late answer and the lists leave behind ---

const POLICY2 = { ...POLICY, id: "p2", label: "other", source: "(c) => true" };
const HIDE = { id: "f1", scope: "global", consumer: "files", effect: "hide", source: "*.env", label: "envfiles", origin: "person", created: 1 };
const view = (global) => ({ data: { ...VIEW.data, global } });
/** Edit on the stored policy with this id. */
const editOf = async (u, id) => {
    button(await u.el(`.pol-row[data-policy-id="${id}"]`), "Edit").click();
    await u.el(".chat-dialog");
};

test("a card's draft is used once: cancelled, Settings left and opened again, no dialog is drawn", T, async () => {
    const u = await asking(RULE);
    await fromCard(u);
    button(dialog(u), "Cancel").click();
    await settled(u);
    (await u.el("button.nav")).click();
    await settled(u);
    assert.equal(u.$$("#root .pol-open").length, 0, "Settings is left");
    (await u.el("button[aria-label='Settings']")).click();
    await u.button("Add policy");
    await settled(u);
    assert.equal(dialog(u) === null, true);
});

for (const [said, answer] of [["taken", VIEW], ["refused", { error: "late refusal" }]]) {
    test(`an Add cancelled before its answer: the answer (${said}) leaves the next Add dialog open, with no error`, T, async () => {
        let answerAdd;
        const u = await plain((m) => (m.payload.op === "add" ? new Promise((r) => { answerAdd = r; }) : VIEW));
        button(dialog(u), "Add").click();
        button(dialog(u), "Cancel").click();
        await settled(u);
        (await u.button("Add policy")).click();
        await u.el(".chat-dialog");
        await u.type(control(u, "Label"), "second");
        answerAdd(answer);
        await settled(u);
        assert.equal(dialog(u) !== null, true, "the new dialog stays open");
        assert.equal(dialog(u).querySelector(".warn-card") === null, true, "and says nothing of the first");
        assert.equal(control(u, "Label").value, "second");
    });

    for (const [which, next] of [["another policy", "p2"], ["the same policy", "p1"]]) {
        test(`a Save cancelled before its answer: the answer (${said}) leaves the Edit dialog of ${which} open, with what was typed`, T, async () => {
            const stored = view([POLICY, POLICY2]);
            let answerEdit;
            const u = await settings("Permissions", { answer: (m) => (m.type !== "POLICIES" ? undefined : m.payload.op === "edit" ? new Promise((r) => { answerEdit = r; }) : stored) });
            await editOf(u, "p1");
            await u.type(control(u, "Label"), "first");
            button(dialog(u), "Save").click();
            button(dialog(u), "Cancel").click();
            await settled(u);
            await editOf(u, next);
            await u.type(control(u, "Label"), "second");
            answerEdit(answer === VIEW ? stored : answer);
            await settled(u);
            assert.equal(u.$$(".chat-dialog").length, 1, "one dialog, the new one");
            assert.equal(dialog(u).querySelector(".warn-card") === null, true, "which says nothing of the first");
            assert.equal(control(u, "Label").value, "second");
        });
    }
}

test("a global hiding rule is drawn once, under Hiding rules, and a policy once, above it", T, async () => {
    const u = await settings("Permissions", { answer: (m) => (m.type === "POLICIES" ? view([POLICY, HIDE]) : undefined) });
    await u.el('.pol-row[data-policy-id="f1"]');
    await settled(u);
    const heading = u.$(".pol-sub");
    for (const [id, after] of [["p1", false], ["f1", true]]) {
        const rows = u.$$(`.pol-row[data-policy-id="${id}"]`);
        assert.equal(rows.length, 1, `${id} is drawn once`);
        assert.equal(Boolean(heading.compareDocumentPosition(rows[0]) & 4), after, `${id}: which side of "Hiding rules"`);
    }
});

test("a site in the always list that approves its own actions keeps its Access select, with a sentence for Agents", T, async () => {
    const site = "https://self.example";
    const u = await settings("Permissions", { siteLists: { always: [site], session: [], denied: [], agents: {}, selfApprove: [site] }, answer: (m) => (m.type === "POLICIES" ? VIEW : undefined) });
    const row = await u.el(`.perm-row[data-origin="${site}"]`);
    assert.equal(row.querySelectorAll("select.perm-scope").length, 1);
    assert.equal(row.querySelectorAll("select.perm-agents-select").length, 0);
    assert.match(row.querySelector(".perm-locked-agents").textContent, /^Starts agents without asking/);
});

test("\"Applies to\" cannot be changed in an edit, and can in an add", T, async () => {
    const u = await plain();
    assert.equal(control(u, "Applies to").disabled, false);
    button(dialog(u), "Cancel").click();
    await settled(u);
    await editOf(u, "p1");
    assert.equal(control(u, "Applies to").disabled, true);
});
