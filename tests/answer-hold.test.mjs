// answer-hold.test.mjs — when an approval card's answers take a press (src/sidebar/transcript/answer-hold.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

const { answerHold, HOLD_TOLERANCE_PX } = await import("../src/sidebar/transcript/answer-hold.ts");
const { DECK_INPUT_HOLD_MS } = await import("../src/task-ask-deck.ts");

const T0 = 1_000_000, FRAME = 16, YES = "yes", NO = "no";
/** Two buttons side by side at height `y`, in a view scrolled by `scrolled` over content `height` tall. */
const at = (y, { scrolled = 0, height = 2000, x = 100 } = {}) => ({ at: new Map([[NO, { x, y }], [YES, { x: x + 80, y }]]), scrolled, height });

/** A card drawn at T0 and seen standing still until `t`. */
function card({ own = false, y = 500, until = T0 } = {}) {
    const starts = [];
    let now = T0;
    const h = answerHold(T0, own, () => starts.push(now));
    /** One frame drawn at `t` with the card at `place`. */
    const see = (t, place) => { now = t; h.sample(place, t); };
    for (let t = T0; t <= until; t += FRAME) see(t, at(y));
    /** A pointer press on `button` at `t`, up `ms` later, with the card at `place`. */
    const press = (t, place, { button = YES, on = button, ms = 0 } = {}) => { h.down(on, t); return h.accepts(button, 1, place, t + ms); };
    return { h, starts, see, press };
}
const OPEN = T0 + DECK_INPUT_HOLD_MS;

// --- a card appears ---

test("a card's answers take no press until the hold is over, then they do", () => {
    const { press, h } = card();
    assert.equal(press(T0, at(500)), false);
    assert.equal(press(OPEN - 1, at(500)), false);
    assert.equal(press(OPEN, at(500)), true);
    assert.equal(h.left(T0 + 100), DECK_INPUT_HOLD_MS - 100);
    assert.equal(h.left(OPEN), 0);
});

test("a press that begins while the answers are held answers nothing, however late it ends", () => {
    const { press } = card({ until: OPEN + 200 });
    assert.equal(press(OPEN - 10, at(500), { ms: 200 }), false);
});

test("a keyboard press is held in time as well, and needs no pointer", () => {
    const { h } = card();
    assert.equal(h.accepts(YES, 0, at(500), OPEN - 1), false);
    assert.equal(h.accepts(YES, 0, at(500), OPEN), true);
});

test("a card the person moved to answers at once", () => {
    const { press } = card({ own: true });
    assert.equal(press(T0, at(500)), true);
});

test("what the person's own move still moves without a pause starts no hold; a later move does", () => {
    const { h, see, starts } = card({ own: true, y: 500 });
    see(T0 + 16, at(480)); see(T0 + 32, at(470)); see(T0 + 48, at(470));
    assert.equal(starts.length, 0);
    assert.equal(h.left(T0 + 48), 0);
    see(T0 + 64, at(400)); see(T0 + 80, at(400));
    assert.equal(starts.length, 1);
});

// --- a press answers only the button it began on ---

test("a click answers only the button its press began on", () => {
    const { press, h } = card({ until: OPEN });
    assert.equal(press(OPEN, at(500), { on: NO, button: YES }), false);
    assert.equal(h.accepts(YES, 1, at(500), OPEN), false);   // no press at all
    assert.equal(press(OPEN, at(500)), true);
    assert.equal(h.accepts(YES, 1, at(500), OPEN), false);   // one press, one answer
});

// --- the card is moved ---

test("a move starts the hold again", () => {
    const { see, press, starts } = card({ until: OPEN });
    const t = OPEN + 500;
    see(t, at(459)); see(t + FRAME, at(459));
    assert.deepEqual(starts, [t + FRAME]);
    assert.equal(press(t + DECK_INPUT_HOLD_MS - 1, at(459)), false);
    assert.equal(press(t + DECK_INPUT_HOLD_MS, at(459)), true);
});

test("a move not seen in a frame yet takes no press either", () => {
    const { press } = card({ until: OPEN });
    assert.equal(press(OPEN + 100, at(459)), false);
});

test("a move between the press and its click answers nothing", () => {
    const { h, see } = card({ until: OPEN });
    h.down(YES, OPEN + 100);
    see(OPEN + 116, at(459)); see(OPEN + 132, at(459));
    assert.equal(h.accepts(YES, 1, at(459), OPEN + 132 + DECK_INPUT_HOLD_MS), false);
});

test("a slow drift starts the hold once the card stands past the tolerance from where it was", () => {
    const { see, starts } = card({ until: OPEN });
    for (let i = 1; i <= 10; i++) see(OPEN + i * FRAME, at(500 - i * 0.3));
    assert.ok(starts.length >= 1);
});

test("a wobble within the tolerance is no move", () => {
    const { see, press, starts } = card({ until: OPEN });
    for (let i = 1; i <= 20; i++) see(OPEN + i * FRAME, at(500 + (i % 2 ? HOLD_TOLERANCE_PX : -HOLD_TOLERANCE_PX)));
    assert.equal(starts.length, 0);
    assert.equal(press(OPEN + 400, at(500)), true);
});

test("a card is measured from where it came to rest: a wobble there is no move, though its entrance ended a little off", () => {
    const { see, press, starts } = card({ y: 600 });
    see(T0 + 16, at(540)); see(T0 + 32, at(500.6));
    const rest = T0 + 48 + DECK_INPUT_HOLD_MS;
    for (let t = T0 + 48; t <= rest; t += FRAME) see(t, at(500));
    const had = starts.length;
    for (let i = 1; i <= 10; i++) see(rest + i * FRAME, at(499.5));
    assert.equal(starts.length, had);
    assert.equal(press(rest + 200, at(499.5)), true);
});

test("a press is measured from the same place: past the tolerance from where the card came to rest, it answers nothing", () => {
    const { see, press } = card({ y: 600 });
    see(T0 + 16, at(540)); see(T0 + 32, at(500.6));
    const rest = T0 + 48 + DECK_INPUT_HOLD_MS;
    for (let t = T0 + 48; t <= rest; t += FRAME) see(t, at(500));
    assert.equal(press(rest + 10, at(501.4)), false);   // 0.8 px from where the hold started, 1.4 px from where it ended
    assert.equal(press(rest + 20, at(500)), true);
});

test("a slow drift that began inside the hold still starts it again", () => {
    const { see, starts } = card();
    for (let i = 1; i <= 80; i++) see(T0 + i * FRAME, at(500 - i * 0.05));
    assert.ok(starts.length >= 1);
});

test("a move sideways and a button that is new to the card start the hold", () => {
    const side = card({ until: OPEN });
    side.see(OPEN + 16, at(500, { x: 110 })); side.see(OPEN + 32, at(500, { x: 110 }));
    assert.equal(side.starts.length, 1);
    const more = card({ until: OPEN });
    const p = at(500); p.at.set("keep", { x: 260, y: 500 });
    more.see(OPEN + 16, p); more.see(OPEN + 32, p);
    assert.equal(more.starts.length, 1);
});

test("the hold counts from when the card was first seen at its new place, however late the next frame is", () => {
    const starts = [], h = answerHold(T0, false, () => starts.push(1));
    const see = (y, t) => h.sample(at(y), t);
    see(500, T0 + 10);
    see(500, T0 + 1000);
    see(511, T0 + 2000);
    see(511, T0 + 2100);
    assert.equal(starts.length, 1);
    assert.equal(h.left(T0 + 2100), DECK_INPUT_HOLD_MS - 100, "counted from the first sight of it");
    see(522, T0 + 3000);
    see(522, T0 + 4000);
    assert.equal(starts.length, 2);
    assert.equal(h.left(T0 + 4000), 0, "it stood there for a second");
    h.down(YES, T0 + 4010);
    assert.equal(h.accepts(YES, 1, at(522), T0 + 4020), true);
});

test("a card seen at another place each time is held from the last one", () => {
    const h = answerHold(T0, false, () => {});
    h.sample(at(500), T0 + 10);
    h.sample(at(511), T0 + 2000);
    h.sample(at(522), T0 + 3000);
    assert.equal(h.left(T0 + 3000), DECK_INPUT_HOLD_MS);
});

test("a place seen for one frame only starts no hold", () => {
    const { see, starts } = card({ until: OPEN });
    see(OPEN + 16, at(541)); see(OPEN + 32, at(500)); see(OPEN + 48, at(500));
    assert.equal(starts.length, 0);
});

// --- the person scrolls ---

test("the person's own scroll starts no hold, for as long as it goes on", () => {
    const { h, see, press, starts } = card({ until: OPEN });
    h.gesture(OPEN + 10);
    for (let i = 1; i <= 60; i++) see(OPEN + 10 + i * FRAME, at(500 - i * 20, { scrolled: i * 20 }));
    assert.equal(starts.length, 0);
    assert.equal(press(OPEN + 10 + 61 * FRAME, at(500 - 1200, { scrolled: 1200 })), true);
});

test("a press in the frame after the person's own scroll answers", () => {
    const { h, press } = card({ until: OPEN });
    h.gesture(OPEN + 10);
    assert.equal(press(OPEN + 20, at(440, { scrolled: 60 })), true);
});

test("a scroll no gesture began starts the hold", () => {
    const { see, starts } = card({ until: OPEN });
    see(OPEN + 16, at(440, { scrolled: 60 })); see(OPEN + 32, at(440, { scrolled: 60 }));
    assert.equal(starts.length, 1);
});

test("a scroll after the content grew is not taken for the person's", () => {
    const { h, see, press, starts } = card({ until: OPEN });
    h.gesture(OPEN + 10);
    assert.equal(press(OPEN + 12, at(440, { scrolled: 60, height: 2060 })), false);
    see(OPEN + 16, at(440, { scrolled: 60, height: 2060 })); see(OPEN + 32, at(440, { scrolled: 60, height: 2060 }));
    assert.equal(starts.length, 1);
});

test("content that moves the card while the person scrolls starts the hold", () => {
    const { h, see, starts } = card({ until: OPEN });
    h.gesture(OPEN + 10);
    see(OPEN + 16, at(400, { scrolled: 60 })); see(OPEN + 32, at(400, { scrolled: 60 }));
    assert.equal(starts.length, 1);
});
