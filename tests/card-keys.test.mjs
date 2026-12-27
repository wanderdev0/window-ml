// card-keys.test.mjs — what Enter and Space do on the corner card: they answer the control that has the focus.
//
// The BUILT card app (dist/sidebar-app.js) runs in jsdom, which does not click a focused button for a key as a browser
// does: a row here asks that the card posted no answer and left the key to the control. The browser's half is
// tests/e2e/card-keys.spec.mjs.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { T, until, STEP, GRANTS, gated, nested, approval, ui, mouse, keydown } from "./trusted-window-ui-harness.mjs";
import { sameNode } from "./same-node.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds } = require("./helpers");
const { actInCard, agentStart, agentStep, fire, untilUnheld } = require("./sidebar-helpers");
after(closeSidebarWorlds);

const RULE = { effect: "allow", title: "Run matching ml.sh calls without asking", under: [], rows: [{ label: "Program", value: "git", code: true }],
    also: { title: "This also covers", closed: "This also covers: writes a file (1)", effects: [{ label: "Writes a file", flags: ["--output"] }], lines: [] },
    matches: "Matches 1 of this run's 3 ml.sh calls.", label: { title: "The model calls this rule", text: "log" }, sentence: "argv[0] is git.", sentenceOpen: false };
const file = { name: "six", version: "1.17.0", filename: "six-1.17.0-py2.py3-none-any.whl", source: "lock", size: null, sha256: "c".repeat(64) };
const pkg = (verdict) => ({ tool: "python_install", arguments: { name: "six" }, renderIn: { type: "packages", ecosystem: "pypi", request: { name: "six" }, verdict } });

/** Every kind of card a waiting step draws. */
const KINDS = {
    "a step": () => gated({ card: true, step: STEP }),
    "a step that can be kept": () => gated({ card: true, step: GRANTS }),
    "a proposed policy": () => gated({ card: true, step: { tool: "propose_policy", arguments: { rules: [] }, renderIn: { type: "code", text: 'c.argv[0] === "git"', lang: "javascript", note: "", card: RULE } } }),
    "a files rule": () => gated({ card: true, step: { tool: "propose_files_rule", renderIn: { type: "files-rule", effect: "hide", title: "t", reason: "r", rule: "*.env", before: [], paths: [".env"], after: [], always: true } } }),
    "a setting": () => gated({ card: true, step: { tool: "change_setting", arguments: { key: "theme", value: "dark" }, renderIn: { type: "setting", key: "theme", name: "Theme", class: "guarded", from: "auto", to: "dark", synced: true } } }),
    "a package": () => gated({ card: true, step: pkg({ ok: true, files: [file], loaded: [], totalBytes: 0 }) }),
    "a refused package": () => gated({ card: true, step: pkg({ ok: false, reason: "not-on-index", at: "six" }) }),
    "a nested ask": () => nested({ card: true }),
};

/** Press a key at an element (or at the page with nothing focused), after the person has acted in the card, and say whether the card took it. */
async function pressAt(u, el, key, init = {}) {
    if (el !== u.doc.body) { el.focus(); sameNode(el.getRootNode().activeElement, el, "the control has the focus"); }
    await actInCard(u.win);
    const ev = fire(el, new u.win.KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...init }));
    await u.w.flush();
    return ev.defaultPrevented;
}
const nameOf = (b) => b.getAttribute("aria-label") || b.textContent.trim().slice(0, 40) || b.className;

// --- what a key needs before it answers ---

for (const [kind, answers] of [["a step that can be kept", [["Enter"], ["Escape"], ["k", { metaKey: true }]]], ["a nested ask", [["Enter"], ["Escape"]]]])
    for (const [key, init = {}] of answers) {
        const made = (u) => new u.win.KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...init });
        test(`${kind}: ${key} made by a script answers nothing after the person has acted, and the person's own does`, T, async () => {
            const u = await KINDS[kind]();
            await actInCard(u.win);
            for (const at of [u.doc.body, u.win]) at.dispatchEvent(made(u));
            await u.w.flush();
            assert.equal(approval(u), undefined);
            fire(u.doc.body, made(u));
            await until(() => approval(u), "the answer to the person's key");
        });
        if (key !== "Escape") test(`${kind}: the person's ${key} answers nothing before they have acted in the card, and does after`, T, async () => {
            const u = await KINDS[kind]();
            await until(() => u.$(".card-app .appr-btn"), "the card's buttons");
            await untilUnheld(u.doc);
            for (let i = 0; i < 2; i++) fire(u.doc.body, made(u));
            await u.w.flush();
            assert.equal(approval(u), undefined);
            await actInCard(u.win);
            fire(u.doc.body, made(u));
            await until(() => approval(u), "the answer after the act");
        });
    }

// --- an answer while the card's answers are held, and once they are open ---

/** The person's own run waiting on the card with its answers held: the clock stands still until `open`, so the hold cannot end first. */
async function heldCard(t) {
    const u = await ui({ card: true }), at = Date.now();
    const clocks = [...new Set([Date, u.win.Date])].map((d) => [d, d.now]);
    const go = () => { for (const [d, now] of clocks) d.now = now; };
    t.after(go);
    for (const [d] of clocks) d.now = () => at;
    await u.w.dispatch(agentStart("g1", "do it"));
    await u.w.dispatch({ kind: "agent-person", id: "g1", ts: at, save: false, session: { hash: "g1", turn: 0 } });
    await u.w.dispatch(agentStep("g1", 1, STEP));
    await until(() => u.$(".card-foot .appr-btn.yes"), "Approve");
    u.held = () => assert.deepEqual(u.$$(".card-foot .appr-btn").map((b) => b.classList.contains("hold")), [true, true, true], "Deny, its message and Approve are held");
    u.answers = () => u.toHost("approval").map((m) => [m.hash, m.seq, m.decision]);
    u.open = async () => { go(); await untilUnheld(u.doc); };
    u.held();
    return u;
}

test("Escape answers nothing while the answers are held, and refuses once when they are open", T, async (t) => {
    const u = await heldCard(t);
    await until(() => keydown(u.win, u.doc.body, "Escape").defaultPrevented, "the card to take the key");
    await u.w.flush();
    u.held();
    assert.deepEqual(u.answers(), []);
    await u.open();
    assert.deepEqual(u.answers(), [], "the approval still waits");
    for (let i = 0; i < 2; i++) { keydown(u.win, u.doc.body, "Escape"); await u.w.flush(); }
    assert.deepEqual(u.answers(), [["g1", 0, false]]);
});

test("a press on Approve or Deny of the card answers nothing while they are held, and once when they are open", T, async (t) => {
    const u = await heldCard(t);
    const press = async (kind) => {
        const b = u.$(`.card-foot .appr-btn.${kind}`);
        mouse(u.win, b, "pointerdown");
        mouse(u.win, b, "click");
        await u.w.flush();
    };
    for (const kind of ["yes", "no"]) {
        await press(kind);
        u.held();
        assert.deepEqual(u.answers(), [], `a press on .${kind} while held`);
    }
    await u.open();
    assert.deepEqual(u.answers(), []);
    await press("yes");
    assert.deepEqual(u.answers(), [["g1", 0, true]]);
});

test("the start of the worker's hold on the card starts the act over", T, async () => {
    const u = await gated({ card: true, step: STEP });
    await actInCard(u.win);
    for (const held of [true, false]) { await u.w.raw({ __mlCardInputHeld: held }); await u.w.flush(); }
    keydown(u.win, u.doc.body, "Enter");
    await u.w.flush();
    assert.equal(u.toHost("approval").length, 0, "Enter with no new act");
    await actInCard(u.win);
    keydown(u.win, u.doc.body, "Enter");
    await u.w.flush();
    assert.equal(u.toHost("approval").length, 1, "a new act, then Enter");
});

// --- whose the command shortcut is ---

const BAR = ".card-head .card-x[aria-label=Cancel]";   // the command bar, by its own way out

/** Press the command shortcut: whether the command bar is open afterwards, and whether the card asked for the focus for it. */
async function shortcut(u) {
    u.posted.length = 0;
    await u.w.raw({ __mlSidebarComposer: "key" });
    await u.w.flush();
    return { bar: !!u.$(BAR), card: u.posted.some((m) => m.__mlSidebarCardFocus === true) };
}

test("the command shortcut is the card's while an approval waits there that the person has not acted on", T, async () => {
    assert.deepEqual(await shortcut(await gated({ card: true, step: STEP })), { bar: false, card: true });
});

const BARS = {
    "after an act in the card": async () => {
        const u = await gated({ card: true, step: STEP });
        await actInCard(u.win);
        await u.w.flush();
        return u;
    },
    "with a run on the card and no approval waiting": async () => {
        const u = await ui({ card: true });
        await u.w.dispatch(agentStart("g1", "do it"));
        await u.w.dispatch(agentStep("g1", 1, { ...STEP, pending: false, awaitingApproval: false, approved: true, result: "ok" }));
        await until(() => u.$(".card-app"), "the card");
        return u;
    },
    "with the command bar open": async () => {
        const u = await gated({ card: true, step: STEP });
        await u.w.raw({ __mlSidebarComposer: "open" });
        await until(() => u.$(BAR), "the command bar");
        return u;
    },
};
for (const [when, world] of Object.entries(BARS)) test(`${when}, the command shortcut is the command bar's`, T, async () => {
    assert.deepEqual(await shortcut(await world()), { bar: true, card: false });
});

// --- Enter and Space with a control of the card focused ---

for (const [kind, world] of Object.entries(KINDS)) {
    test(`${kind}: Enter and Space on any button of the card are left to that button`, T, async () => {
        const u = await world();
        await until(() => u.$(".appr-btn.no"), "the card's buttons");
        const buttons = [...u.w.shadow.querySelectorAll("button")].filter((b) => !b.disabled);
        assert.ok(buttons.some((b) => /^(Deny|Dismiss)/.test(nameOf(b))), "the button that refuses is among them");
        for (const b of buttons) for (const key of ["Enter", " "]) {
            assert.equal(await pressAt(u, b, key), false, `${JSON.stringify(key)} on "${nameOf(b)}" is the button's own`);
            assert.equal(approval(u), undefined, `${JSON.stringify(key)} on "${nameOf(b)}" answered the card`);
        }
    });

    test(`${kind}: Enter in a text box of the card answers nothing`, T, async () => {
        const u = await world();
        await until(() => u.$(".appr-btn.no"), "the card's buttons");
        for (const [tag, attrs] of [["textarea", {}], ["input", { type: "text" }], ["div", { contenteditable: "true", tabindex: "0" }]]) {
            const box = u.doc.createElement(tag);
            for (const [k, v] of Object.entries(attrs)) box.setAttribute(k, v);
            u.$(".card-body").append(box);
            for (const key of ["Enter", " "]) {
                assert.equal(await pressAt(u, box, key), false, `the ${tag} keeps ${JSON.stringify(key)}`);
                assert.equal(approval(u), undefined, `${JSON.stringify(key)} in a ${tag} answered the card`);
            }
            box.remove();
        }
    });
}

test("a held Enter presses no button of the card again", T, async () => {
    const u = await KINDS["a step"]();
    const yes = await until(() => u.$(".card-foot .appr-btn.yes"), "Approve");
    assert.equal(await pressAt(u, yes, "Enter", { repeat: true }), true, "the repeat is not passed on to the button");
    assert.equal(approval(u), undefined);
});

// --- with nothing focused ---

for (const [kind, world] of Object.entries(KINDS)) {
    test(`${kind}: with nothing focused, Enter ${kind === "a refused package" ? "answers nothing" : "accepts"} and Space does nothing`, T, async () => {
        const u = await world();
        await until(() => u.$(".appr-btn.no"), "the card's buttons");
        await pressAt(u, u.doc.body, " ");
        assert.equal(approval(u), undefined, "Space is no answer");
        await pressAt(u, u.doc.body, "Enter");
        if (kind === "a refused package") assert.equal(approval(u), undefined);
        else assert.equal((await until(() => approval(u), "the answer")).decision, true);
    });
}

// --- a key held down from one card to the next ---

for (const [kind, world] of Object.entries(KINDS)) {
    if (kind === "a refused package") continue;   // Enter answers nothing there, held or not
    test(`${kind}: a held Enter does not accept, and a new press does`, T, async () => {
        const u = await world();
        await until(() => u.$(".appr-btn.no"), "the card's buttons");
        await pressAt(u, u.doc.body, "Enter", { repeat: true });
        assert.equal(approval(u), undefined, "a repeat is no answer");
        await pressAt(u, u.doc.body, "Enter");
        assert.equal((await until(() => approval(u), "the answer")).decision, true);
    });
}

test("a held ⌘K keeps nothing, and a new press does", T, async () => {
    const u = await KINDS["a step that can be kept"]();
    await until(() => u.$(".appr-btn.no"), "the card's buttons");
    await pressAt(u, u.doc.body, "k", { metaKey: true, repeat: true });
    assert.equal(approval(u), undefined, "a repeat is no answer");
    await pressAt(u, u.doc.body, "k", { metaKey: true });
    const a = await until(() => approval(u), "the answer");
    assert.equal(a.decision, true);
    assert.equal(a.persist, true);
});
