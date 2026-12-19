// task-ask-deck-rules.test.mjs — the deck's pure rules (src/task-ask-deck.ts): which task's card is in front and in what
// order the rest follow, when a press on a card's button may send, and the time left a card shows (docs/spec/ASYNC_CALLS.md,
// "The card"; slice 2b-B). The deck itself, its navigation and its DOM are tests/task-ask-deck.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
const { deckOrder, deckAccepts, deckTimeLeft, DECK_INPUT_HOLD_MS } = await import("../src/task-ask-deck.ts");

const T0 = 1_766_137_200_000;
let n = 0;
/** A waiting task ask of task `t`, raised at `raised`, expiring at `exp`; ids sort in creation order. */
const ask = (t, raised, exp, over = {}) => ({
    id: `a${String(n++).padStart(2, "0")}23456789abcdef0123456`.slice(0, 25), kind: "sh", facts: {}, state: "pending",
    raisedAt: raised, expiresAt: exp, task: { id: t, step: 3, localStep: 2, seq: 7, detachedAt: T0 }, ...over,
});
const tasksOf = (order) => order.map((a) => a.task.id);

// --- which card is in front, and the order behind it ---

test("no waiting ask is an empty deck", () => {
    assert.deepEqual(deckOrder([], undefined), []);
});

test("with no front yet (a new deck, or a panel reloaded), the front is the least time left; the rest follow in raise order", () => {
    const a = ask("t1", T0, T0 + 300_000), b = ask("t2", T0 + 1000, T0 + 120_000), c = ask("t3", T0 + 2000, T0 + 200_000);
    assert.deepEqual(tasksOf(deckOrder([a, b, c], undefined)), ["t2", "t1", "t3"]);
});

test("a tie in time left goes to the one raised first, then to the lower id", () => {
    const a = ask("t1", T0 + 5, T0 + 300_000), b = ask("t2", T0, T0 + 300_000);
    assert.deepEqual(tasksOf(deckOrder([a, b], undefined)), ["t2", "t1"]);
    const c = ask("t3", T0, T0 + 300_000), d = ask("t4", T0, T0 + 300_000);
    assert.deepEqual(tasksOf(deckOrder([d, c], undefined)), ["t3", "t4"], "same raise time: by id");
});

test("the front stays the front while it still waits: an arrival with less time left goes to the BACK", () => {
    const a = ask("t1", T0, T0 + 300_000), b = ask("t2", T0 + 1000, T0 + 290_000);
    const late = ask("t3", T0 + 2000, T0 + 10_000);
    assert.deepEqual(tasksOf(deckOrder([a, b, late], "t1")), ["t1", "t2", "t3"]);
});

test("when the front leaves, the new front is the least time left among the rest, and the others keep raise order", () => {
    const b = ask("t2", T0 + 1000, T0 + 290_000), c = ask("t3", T0 + 2000, T0 + 10_000), d = ask("t4", T0 + 3000, T0 + 200_000);
    assert.deepEqual(tasksOf(deckOrder([b, c, d], "t1")), ["t3", "t2", "t4"]);
});

test("one card per task: a task's later ask waits behind its first and takes the same card when the first settles", () => {
    const first = ask("t1", T0, T0 + 300_000), queued = ask("t1", T0 + 500, T0 + 400_000), other = ask("t2", T0 + 1000, T0 + 100_000);
    const order = deckOrder([first, queued, other], "t1");
    assert.deepEqual(order.map((a) => a.id), [first.id, other.id], "the queued ask is not a card of its own");
    assert.deepEqual(deckOrder([queued, other], "t1").map((a) => a.id), [queued.id, other.id], "it takes the front card's place: the front is the TASK");
});

test("asks that no longer wait are not cards, and an ask with no usable expiresAt sorts after every one that has one", () => {
    const settled = ask("t1", T0, T0 + 10_000, { state: "allowed" });
    const refused = ask("t2", T0, T0 + 10_000, { state: "denied", refused: "rest" });
    const noExp = ask("t3", T0, "soon"), timed = ask("t4", T0 + 9000, T0 + 500_000);
    assert.deepEqual(tasksOf(deckOrder([settled, refused, noExp, timed], undefined)), ["t4", "t3"]);
});

test("the order is a function of its inputs alone: the same events and front give the same deck, whatever order they arrive in", () => {
    const a = ask("t1", T0, T0 + 300_000), b = ask("t2", T0 + 1000, T0 + 120_000), c = ask("t3", T0 + 2000, T0 + 200_000);
    const want = tasksOf(deckOrder([a, b, c], "t3"));
    assert.deepEqual(want, ["t3", "t1", "t2"]);
    assert.deepEqual(tasksOf(deckOrder([c, a, b], "t3")), want);
    assert.deepEqual(tasksOf(deckOrder([b, c, a], "t3")), want);
});

// --- when a press may send ---

test("the hold is one constant: 400 ms", () => {
    assert.equal(DECK_INPUT_HOLD_MS, 400);
});

test("after a front change the person did not make, a click inside the hold sends nothing and a click at its end sends", () => {
    const front = { askId: "aX", changedAt: T0, byPerson: false };
    assert.equal(deckAccepts({ askId: "aX", at: T0 + DECK_INPUT_HOLD_MS - 1 }, front), false);
    assert.equal(deckAccepts({ askId: "aX", at: T0 + DECK_INPUT_HOLD_MS }, front), true);
});

test("a front change the person made (next, previous, a key, a swipe) starts no hold", () => {
    assert.equal(deckAccepts({ askId: "aX", at: T0 + 1 }, { askId: "aX", changedAt: T0, byPerson: true }), true);
});

test("a press that began on another ask's card sends nothing, hold or no hold", () => {
    const front = { askId: "aY", changedAt: T0, byPerson: true };
    assert.equal(deckAccepts({ askId: "aX", at: T0 + 10_000 }, front), false);
    assert.equal(deckAccepts({ askId: undefined, at: T0 + 10_000 }, front), false, "a click with no pointerdown on a card");
});

test("the person presses next, and in the same frame the card they landed on is replaced: the click sends nothing", () => {
    // they pressed down on aY's Approve after moving to it; before the click, aY expired and aZ took the front
    const front = { askId: "aZ", changedAt: T0 + 5, byPerson: false };
    assert.equal(deckAccepts({ askId: "aY", at: T0 + 6 }, front), false);
});

// --- the time left a card shows ---

test("time left reads minutes, rounded up, from a minute up; seconds, rounded up, under it", () => {
    assert.equal(deckTimeLeft(T0 + 300_000, T0), "5 min left");
    assert.equal(deckTimeLeft(T0 + 240_001, T0), "5 min left");
    assert.equal(deckTimeLeft(T0 + 60_000, T0), "1 min left");
    assert.equal(deckTimeLeft(T0 + 59_999, T0), "60 s left");
    assert.equal(deckTimeLeft(T0 + 1, T0), "1 s left");
});

test("time left is never negative and never '0 s left': at or past expiresAt it is null, and the card has no buttons then", () => {
    assert.equal(deckTimeLeft(T0, T0), null);
    assert.equal(deckTimeLeft(T0 - 5000, T0), null);
    for (let ms = -2000; ms <= 2000; ms += 7) {
        const t = deckTimeLeft(T0 + ms, T0);
        if (t !== null) assert.doesNotMatch(t, /^(-|0 )/, `at ${ms} ms`);
    }
});

test("a malformed expiresAt shows no time left", () => {
    for (const bad of [undefined, "soon", NaN, Infinity]) assert.equal(deckTimeLeft(bad, T0), null);
});
