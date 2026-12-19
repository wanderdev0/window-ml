// task-ask-deck-rules.test.mjs — the deck's pure rules (src/task-ask-deck.ts): which task's card is in front and in what
// order the rest follow, when a press on a card's button may send, and the time left a card shows (docs/spec/ASYNC_CALLS.md,
// "The card"; slice 2b-B), and when the deck must next redraw on its own. The deck itself, its navigation and its DOM are tests/task-ask-deck.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
const { deckOrder, deckAccepts, deckTimeLeft, deckWake, deckOpen, deckDue, DECK_INPUT_HOLD_MS } = await import("../src/task-ask-deck.ts");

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

// --- when the deck next redraws on its own ---

// `deckWake` is read in the draw's effect. Whether the card's answers were drawn open is decided at the DRAW's clock
// (`drawnAt`), by the same `deckOpen` the card draws with, never at the effect's: a card drawn open whose expiresAt passed
// before the effect ran must redraw at once (main's run 50493888038: the first card has no hold, the effect saw
// `due <= now`, armed nothing, and the expired card kept its buttons for good), and a card drawn closed wakes for nothing.

test("deckOpen: a card with no expiresAt is open; one is open before its expiresAt and closed from it", () => {
    assert.equal(deckOpen(undefined, T0), true);
    assert.equal(deckOpen(T0 + 1, T0), true);
    assert.equal(deckOpen(T0, T0), false, "at expiresAt exactly");
    assert.equal(deckOpen(T0 - 1, T0), false);
});

test("deckDue: a finite expiresAt is the card's due; anything else is none", () => {
    assert.equal(deckDue(T0), T0);
    for (const bad of [undefined, null, "soon", NaN, Infinity, -Infinity]) assert.equal(deckDue(bad), undefined, String(bad));
});

test("a card drawn open whose expiresAt has passed by the effect's clock wakes at once: 0 ms, held or not", () => {
    assert.equal(deckWake({ now: T0 + 5, drawnAt: T0 - 1, due: T0, held: false, changedAt: -Infinity }), 0);
    assert.equal(deckWake({ now: T0, drawnAt: T0 - 1, due: T0, held: false, changedAt: -Infinity }), 0, "at expiresAt exactly");
    assert.equal(deckWake({ now: T0 + 5, drawnAt: T0 - 1, due: T0, held: true, changedAt: T0 - 100 }), 0);
});

test("a card drawn closed whose expiresAt has passed wakes for nothing", () => {
    assert.equal(deckWake({ now: T0 + 5, drawnAt: T0 + 5, due: T0, held: false, changedAt: -Infinity }), undefined);
});

test("a card drawn closed while its hold runs wakes for nothing: the hold's end would redraw no answers", () => {
    assert.equal(deckWake({ now: T0 + 5, drawnAt: T0 + 5, due: T0, held: true, changedAt: T0 }), undefined);
    assert.equal(deckWake({ now: T0 + 9, drawnAt: T0 + 5, due: T0, held: true, changedAt: T0 }), undefined, "the effect a little after the draw");
});

test("no 0 ms loop: the wake after a card drawn open past its due redraws it closed, and that draw wakes for nothing", () => {
    const first = deckWake({ now: T0 + 5, drawnAt: T0 - 1, due: T0, held: false, changedAt: -Infinity });
    assert.equal(first, 0);
    // The redraw that wake causes reads its own clock, past due: the card is drawn with no answers.
    const second = deckWake({ now: T0 + 6, drawnAt: T0 + 6, due: T0, held: false, changedAt: -Infinity });
    assert.equal(second, undefined);
});

test("a card drawn open wakes strictly after its draw, so a redraw always moves the clock on", () => {
    for (const ms of [1, 2, 250, 999, 1000, 1001, 2500, 59_999, 60_000, 60_001, 125_000, 3_600_000]) {
        for (const held of [false, true]) {
            const w = deckWake({ now: T0, drawnAt: T0, due: T0 + ms, held, changedAt: held ? T0 - 100 : -Infinity });
            assert.ok(w > 0 && w <= ms, `due in ${ms} ms, held ${held}: woke in ${w}`);
        }
    }
});

test("progress: at or past the wake instant the wait is 0, and the redraw then gives a strictly later instant or none, down to due", () => {
    for (const [ms, held] of [[2500, false], [125_000, false], [2500, true], [120, true], [3_600_000, false]]) {
        const changedAt = held ? T0 - 100 : -Infinity;
        let drawnAt = T0;
        let steps = 0;
        for (;;) {
            const held1 = held && drawnAt - changedAt < DECK_INPUT_HOLD_MS;
            const w = deckWake({ now: drawnAt, drawnAt, due: T0 + ms, held: held1, changedAt });
            if (w === undefined) break;
            assert.ok(w > 0, `due in ${ms}: a redraw at ${drawnAt - T0} woke in ${w}`);
            const at = drawnAt + w;
            assert.equal(deckWake({ now: at, drawnAt, due: T0 + ms, held: held1, changedAt }), 0, "at the wake instant");
            assert.equal(deckWake({ now: at + 3, drawnAt, due: T0 + ms, held: held1, changedAt }), 0, "past it");
            drawnAt = at;
            assert.ok(++steps < 200, `due in ${ms}: no end after ${steps} redraws`);
        }
        assert.ok(drawnAt >= T0 + ms, `due in ${ms}: the redraws stopped at ${drawnAt - T0}, before due`);
    }
});

test("the hold alone: a held card with no expiresAt wakes at the hold's end", () => {
    assert.equal(deckWake({ now: T0 + 100, drawnAt: T0 + 100, due: undefined, held: true, changedAt: T0 }), DECK_INPUT_HOLD_MS - 100);
});

test("under a minute the card wakes at the next whole second of time left, or at expiresAt if sooner", () => {
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: T0 + 2500, held: false, changedAt: -Infinity }), 500);
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: T0 + 3000, held: false, changedAt: -Infinity }), 1000);
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: T0 + 250, held: false, changedAt: -Infinity }), 250);
});

test("the wake is measured from the draw: an effect that runs late waits only the rest", () => {
    assert.equal(deckWake({ now: T0 + 200, drawnAt: T0, due: T0 + 2500, held: false, changedAt: -Infinity }), 300);
    assert.equal(deckWake({ now: T0 + 700, drawnAt: T0, due: T0 + 2500, held: false, changedAt: -Infinity }), 0, "past the wake already");
});

test("from a minute up the card wakes at the next whole minute of time left", () => {
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: T0 + 125_000, held: false, changedAt: -Infinity }), 5000);
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: T0 + 120_000, held: false, changedAt: -Infinity }), 60_000);
});

test("held with an expiresAt: the sooner of the hold's end and the time left's next change", () => {
    assert.equal(deckWake({ now: T0 + 100, drawnAt: T0 + 100, due: T0 + 100 + 2500, held: true, changedAt: T0 }), 300);
    assert.equal(deckWake({ now: T0 + 100, drawnAt: T0 + 100, due: T0 + 100 + 120, held: true, changedAt: T0 }), 120);
});

test("no expiresAt and no hold: nothing to wake for", () => {
    assert.equal(deckWake({ now: T0, drawnAt: T0, due: undefined, held: false, changedAt: -Infinity }), undefined);
});
