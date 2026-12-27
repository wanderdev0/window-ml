// page-ask-guard.test.mjs — the page-tool ask card's answers refuse a press that began before the layout moved (src/sidebar/transcript/ask-card.tsx, page-ask-card.tsx): the view toggle and a show-all change the card's height, so a click that began on Approve or Deny before, or on the toggle itself, answers nothing. A fresh press and the keyboard still answer.
import { test, before, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
const { untilUnheld } = require_("./sidebar-helpers.js");

let h, render, AskList, P, services, installServices, doc, win, original;

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.ShadowRoot = dom.window.ShadowRoot;
    globalThis.NodeFilter = dom.window.NodeFilter;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    ({ AskList } = await import("../src/sidebar/transcript/ask-card.tsx"));
    P = await import("../src/sidebar/transcript/page-ask-card.tsx");
    ({ services, installServices } = await import("../src/sidebar/services.ts"));
    original = services();
});
after(() => { if (original) installServices(original); });

const aid = (n) => `a${String(n).padStart(24, "0")}`;
let runs = 0;
const ev = (type, init) => new win.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/** Polls a visible state (never a fixed time) until `fn` is truthy. */
async function until(fn, what) {
    for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await wait(); }
    assert.fail(`never saw: ${what}`);
}
const down = (el) => el.dispatchEvent(ev("pointerdown", { detail: 1 }));
const click = (el, detail = 1) => el.dispatchEvent(ev("click", { detail }));

const SMALL = { sku: "A-100", nested: { a: 1, b: [1, 2] } };
const askOf = (n, args) => ({ id: aid(n), kind: "page", state: "pending", raisedAt: 1000, facts: { origin: "https://shop.example", tool: "add_item", builtinName: false, args, secrets: [] } });

/** Draws one run's step with the asks, a host that records every answer, and calls `body({ root, answers, card })`. */
async function withCard(args, body, { asks } = {}) {
    const hash = `laptop:cccc${String(++runs).padStart(4, "0")}`;
    const answers = [];
    const before_ = services();
    installServices({ ...before_, answerApproval: (...a) => { answers.push(a); } });
    const root = doc.getElementById("root");
    const st = (list) => ({ step: 1, seq: 1, tool: "add_item", pending: true, asks: list });
    const draw = (list) => render(h(AskList, { st: st(list), hash, live: true }), root);
    try {
        render(null, root);
        const list = asks ?? [askOf(runs, args)];
        draw(list);
        const card = await until(() => root.querySelector(".astep-approve.ask"), "the card");
        await untilUnheld(root);
        await body({ root, answers, card, draw, list });
    } finally {
        render(null, root);
        installServices(before_);
    }
}
const approve = (card) => card.querySelector(".appr-btn.yes");
const deny = (card) => card.querySelector(".appr-btn.no:not(.appr-deny-more)");
const viewToggle = (card) => card.querySelector(".page-ask-view");
/** Opens the tree through the toggle and waits for it to draw. */
async function toTree(card) {
    click(viewToggle(card));
    await until(() => card.querySelector(".page-ask-args .jt-node"), "the tree");
}

// --- a press that began on the toggle, or before the layout moved, answers nothing ---

test("a press begun on the view toggle and released on Approve or Deny answers nothing", async () => {
    await withCard(SMALL, async ({ card, answers }) => {
        down(viewToggle(card));
        click(approve(card));
        down(viewToggle(card));
        click(deny(card));
        await wait(30);
        assert.deepEqual(answers, []);
    });
});

test("a press begun on Approve before the toggle moved the layout answers nothing; the same for Deny", async () => {
    for (const pick of [approve, deny]) {
        await withCard(SMALL, async ({ card, answers }) => {
            down(pick(card));
            await toTree(card);
            click(pick(card));
            await wait(30);
            assert.deepEqual(answers, [], `${pick === approve ? "Approve" : "Deny"} answered a press begun before the layout moved`);
        });
    }
});

test("a fresh press on Approve answers, and on Deny; one begun after the layout moved too", async () => {
    await withCard(SMALL, async ({ card, answers }) => {
        down(approve(card)); click(approve(card));
        await until(() => answers.length === 1, "Approve's answer");
        assert.equal(answers[0][2], true);
    });
    await withCard(SMALL, async ({ card, answers }) => {
        down(deny(card)); click(deny(card));
        await until(() => answers.length === 1, "Deny's answer");
        assert.equal(answers[0][2], false);
    });
    await withCard(SMALL, async ({ card, answers }) => {
        await toTree(card);
        down(approve(card)); click(approve(card));
        await until(() => answers.length === 1, "an answer after the toggle");
        assert.equal(answers[0][2], true);
    });
});

test("a press must end on the button it began on: begun on Deny, released on Approve, answers nothing, and a later click on Deny with no new press answers nothing either", async () => {
    await withCard(SMALL, async ({ card, answers }) => {
        down(deny(card)); click(approve(card));
        click(deny(card));
        // A fresh press on Approve is the first answer, so neither click above answered.
        down(approve(card)); click(approve(card));
        await until(() => answers.length >= 1, "the fresh press's answer");
        assert.equal(answers.length, 1);
        assert.equal(answers[0][2], true);
    });
});

// --- show-all moves the layout too ---

const CUT = { keys: Array.from({ length: 900 }, (_, i) => ({ i, name: `item ${i}` })) };
const LONG = { long: "z".repeat(600) };

test("the cut view's Show all arguments moves the layout like the toggle: a press begun before it, or on it, answers nothing", async () => {
    for (const pick of [approve, deny]) {
        await withCard(CUT, async ({ card, answers }) => {
            const summary = card.querySelector(".page-ask-args details summary");
            assert.ok(summary, "the cut view offers show all");
            down(pick(card));
            click(summary);
            await until(() => card.querySelector(".page-ask-args details").open, "the details open");
            click(pick(card));
            down(summary);
            click(pick(card));
            await wait(30);
            assert.deepEqual(answers, []);
        });
    }
});

test("a long string's show-all inside the tree moves the layout too", async () => {
    await withCard(LONG, async ({ card, answers }) => {
        await toTree(card);
        const more = await until(() => card.querySelector(".page-ask-args .jt-more"), "the string's show all");
        down(approve(card));
        click(more);
        await until(() => /show less/.test(card.querySelector(".page-ask-args .jt-more")?.textContent ?? ""), "the string opened");
        click(approve(card));
        await wait(30);
        assert.deepEqual(answers, []);
    });
});

// --- the keyboard ---

test("Enter or Space on a focused Approve or Deny still answers (a keyboard click has detail 0), even after the layout moved", async () => {
    for (const [pick, want] of [[approve, true], [deny, false]]) {
        await withCard(SMALL, async ({ card, answers }) => {
            await toTree(card);
            pick(card).focus();
            click(pick(card), 0);
            await until(() => answers.length === 1, "the keyboard answer");
            assert.equal(answers[0][2], want);
        });
    }
});

test("Enter or Space that toggles the tree, or opens show all, answers nothing, and focus stays on that control", async () => {
    await withCard(SMALL, async ({ card, answers }) => {
        viewToggle(card).focus();
        click(viewToggle(card), 0);
        await until(() => card.querySelector(".page-ask-args .jt-node"), "the tree");
        sameNodeLoose(doc.activeElement, viewToggle(card), "focus stays on the toggle, so a held key repeats on it and never on an answer");
        click(viewToggle(card), 0);
        click(viewToggle(card), 0);
        await wait(30);
        assert.deepEqual(answers, []);
    });
    await withCard(CUT, async ({ card, answers }) => {
        const summary = card.querySelector(".page-ask-args details summary");
        summary.focus();
        click(summary, 0);
        await until(() => card.querySelector(".page-ask-args details").open, "the details open");
        sameNodeLoose(doc.activeElement, summary);
        await wait(30);
        assert.deepEqual(answers, []);
    });
});

// --- the state ---

test("a second ask with a fresh id starts unmarked, and the entry of the first is gone once it settles", async () => {
    const asks = [askOf(900, SMALL), askOf(901, SMALL)];
    await withCard(null, async ({ root, card, answers, draw, list }) => {
        const cards = () => [...root.querySelectorAll(".astep-approve.ask")];
        assert.equal(cards().length, 2);
        const [first, second] = cards();
        down(approve(first));
        await toTree(first);
        assert.ok(P.pageAskPresses.has(aid(900)), "the first ask's mark is kept");
        assert.ok(!P.pageAskPresses.has(aid(901)), "the second starts with nothing");
        down(approve(second)); click(approve(second));
        await until(() => answers.length === 1, "the second ask answers");
        assert.equal(answers[0][5], aid(901));
        // The first settles: the worker's event turns it answered, and the card goes.
        draw([{ ...list[0], state: "allowed" }, list[1]]);
        await until(() => cards().length === 0, "both cards gone");
        assert.ok(!P.pageAskPresses.has(aid(900)), "the settled ask's entry is gone");
        assert.deepEqual([...P.pageAskPresses.keys()], [], "no entry of this test is left");
    }, { asks });
});
