// task-ask-marks.test.mjs — the pause marks a detached cell's WAITING ask draws on the step that started the cell
// (`taskPauseSites`, task-ask-deck.tsx): when they show, how they are numbered from the deck's order, and what of the
// stored ask reaches the code block. The panel rows are in tests/task-ask-deck.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deckCards, deckOrder } from "../src/task-ask-deck.ts";
import { taskPauseSites } from "../src/sidebar/transcript/task-ask-deck.tsx";
import { pauseBadgeHtml, PauseBadge, PauseValues } from "../src/sidebar/code-block.tsx";
import { decidedSteps, askKey } from "../src/sidebar/ui-kit.tsx";

const NOW = 1_000_000;
const SITE = { line: 3, col: 14, endLine: 3, endCol: 38 };
const aid = (n) => `a${String(n).padStart(24, "0")}`;
/** Ask `n` of task `n`, raised in order of `n`, from the step at step 3, seq 7. */
const ask = (n, over = {}, task = {}) => ({ id: aid(n), kind: "sh", facts: {}, state: "pending", raisedAt: n, expiresAt: NOW + 100_000 + n, site: SITE, task: { id: `t${n}`, step: 3, localStep: 2, seq: 7, detachedAt: 0, ...task }, ...over });
const ST = { step: 3, seq: 7 };
const sites = (asks, { hash = "h", live = true, now = NOW, st = ST, ui } = {}) => taskPauseSites(asks, st, hash, live, now, ui).sites;
const numbers = (out) => out.map((s) => [s.ask.slice(-1), s.n, s.of]);

// --- when a mark shows ---

test("a waiting task ask marks its site on the step that started its cell, as a task badge, with no number alone", () => {
    assert.deepEqual(sites([ask(1)]), [{ ...SITE, ask: `task:h:${aid(1)}`, task: true }]);
});

test("no mark: a run not live (lost), past expiresAt, a settled or ended ask, an unknown state, a refused one", () => {
    assert.deepEqual(sites([ask(1)], { live: false }), []);
    assert.deepEqual(sites([ask(1, { expiresAt: NOW })]), []);
    for (const over of [{ state: "allowed" }, { state: "denied" }, { state: "timeout" }, { state: "ended", taskEnd: "finished" }, { state: "ended" }, { state: "zzz" }, { refused: "limit" }])
        assert.deepEqual(sites([ask(1, over)]), [], JSON.stringify(over));
});

test("an ask just answered here gives none, before the worker's event lands", () => {
    decidedSteps.add(askKey("h", 7, aid(1)));
    try { assert.deepEqual(sites([ask(1)]), []); }
    finally { decidedSteps.delete(askKey("h", 7, aid(1))); }
});

test("the marks say when the soonest of them expires, and nothing when none does", () => {
    assert.equal(taskPauseSites([ask(1), ask(2)], ST, "h", true, NOW).until, NOW + 100_001);
    assert.equal(taskPauseSites([ask(1, { expiresAt: undefined })], ST, "h", true, NOW).until, undefined);
    assert.equal(taskPauseSites([ask(1, { state: "allowed" })], ST, "h", true, NOW).until, undefined);
});

// --- numbered from the deck's order ---

const three = () => [ask(1, { expiresAt: NOW + 300_000 }), ask(2, { expiresAt: NOW + 100_000 }), ask(3, { expiresAt: NOW + 200_000 })];

test("three tasks are numbered in the deck's order: the least time left first, then raise order", () => {
    assert.deepEqual(numbers(sites(three())), [["1", 2, 3], ["2", 1, 3], ["3", 3, 3]]);
});

test("after the person moved the order stands, and after the shown card leaves it is the deck's new one", () => {
    const moved = { anchor: "t2", shown: "t3" };
    assert.deepEqual(numbers(sites(three(), { ui: moved })), [["1", 2, 3], ["2", 1, 3], ["3", 3, 3]]);
    const left = three().filter((a) => a.task.id !== "t3");
    assert.deepEqual(numbers(sites(left, { ui: moved })), [["1", 2, 2], ["2", 1, 2]]);
});

test("the front card the person's move anchored is numbered first, though another task has less time left", () => {
    assert.deepEqual(numbers(sites(three(), { ui: { anchor: "t1", shown: "t3" } })), [["1", 1, 3], ["2", 2, 3], ["3", 3, 3]]);
});

test("deckCards keeps the anchored front only while the shown card waits", () => {
    const ids = (cards) => cards.map((a) => a.task.id);
    assert.deepEqual(ids(deckCards(three(), {})), ["t2", "t1", "t3"]);
    assert.deepEqual(ids(deckCards(three(), { anchor: "t1", shown: "t3" })), ["t1", "t2", "t3"]);
    assert.deepEqual(ids(deckCards(three(), { anchor: "t1", shown: "gone" })), ids(deckOrder(three(), undefined)));
});

test("an expired card the deck still holds counts, so a badge agrees with the deck's counter", () => {
    assert.deepEqual(numbers(sites([ask(1), ask(2, { expiresAt: NOW })])), [["1", 2, 2]]);
});

test("a waiting ask with no card in the deck is marked with no number: external, no seq, queued behind its task's card", () => {
    const [a, b] = [ask(1), ask(2)];
    assert.deepEqual(numbers(sites([a, b, ask(3, { external: true })])), [["1", 1, 2], ["2", 2, 2], ["3", undefined, undefined]]);
    assert.deepEqual(numbers(sites([a, b, ask(3, {}, { seq: undefined })])), [["1", 1, 2], ["2", 2, 2], ["3", undefined, undefined]]);
    assert.deepEqual(numbers(sites([a, b, ask(3, {}, { id: "t1" })])), [["1", 1, 2], ["2", 2, 2], ["3", undefined, undefined]]);
});

test("cards from another step count in the number: the deck counts the whole run", () => {
    assert.deepEqual(numbers(sites([ask(1), ask(2, {}, { step: 5, seq: 9 })])), [["1", 1, 2]]);
});

// --- the step the ask came from ---

test("two turns with the same local step number are not confused, nor two calls of one round", () => {
    const later = ask(2, {}, { step: 9, seq: 21, localStep: 2 });
    assert.deepEqual(numbers(sites([ask(1), later])), [["1", 1, 2]]);
    assert.deepEqual(numbers(sites([ask(1), later], { st: { step: 9, seq: 21 } })), [["2", 2, 2]]);
    assert.deepEqual(numbers(sites([ask(1)], { st: { step: 3, seq: 8 } })), []);
});

test("an ask with no seq is matched by its step: it marks that step and no other", () => {
    assert.deepEqual(sites([ask(1, {}, { seq: undefined, step: 5 })]), []);
    assert.equal(sites([ask(1, {}, { seq: undefined, step: 3 })]).length, 1);
});

// --- stored data is untrusted ---

test("only the site's four numbers reach the mark, and a site that is not one draws nothing", () => {
    const [s] = sites([ask(1, { site: { ...SITE, n: 9, of: 9, ask: "x", task: false, factsAt: "above", values: [{ name: "a", text: "b" }] } })]);
    assert.deepEqual(s, { ...SITE, ask: `task:h:${aid(1)}`, task: true });
    for (const site of [undefined, null, "3", [1, 0, 1, 1], { ...SITE, line: "3" }, { ...SITE, col: -1 }, { ...SITE, line: 0 }, { ...SITE, endLine: 2 }])
        assert.deepEqual(sites([ask(1, { site })]), [], JSON.stringify(site));
    assert.equal("values" in sites([ask(1, { values: "<img>" })])[0], false);
    const [v] = sites([ask(1, { values: [{ name: "u", text: "1" }] })]);
    assert.deepEqual([v.values, v.factsAt], [[{ name: "u", text: "1" }], "below"]);
});

// --- the badge ---

test("a task badge says it is of an earlier cell and carries its own class; an attached one is as it was", () => {
    assert.equal(pauseBadgeHtml(1, 2, true), '<span class="pause-badge task" role="img" aria-label="Waiting call of an earlier cell 1 of 2">1</span>');
    assert.equal(pauseBadgeHtml(1, 2), '<span class="pause-badge" role="img" aria-label="Waiting call 1 of 2">1</span>');
});

test("the badge on a card and beside the values says the same: a detached cell's call is one of an earlier cell", () => {
    const { props } = PauseBadge({ n: 1, of: 2, task: true });
    assert.deepEqual([props.class, props["aria-label"]], ["pause-badge task", "Waiting call of an earlier cell 1 of 2"]);
    const calls = [{ values: [{ name: "a", text: "1" }], n: 1, of: 2, task: true }, { values: [{ name: "b", text: "2" }], n: 2, of: 2 }];
    const badges = [PauseValues({ calls }).props.children].flat(Infinity).filter((v) => v?.type === PauseBadge);
    assert.deepEqual(badges.map((b) => b.props.task), [true, undefined]);
});
