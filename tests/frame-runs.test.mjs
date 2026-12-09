// frame-runs.test.mjs — the frame-sampling specs' judgment of a jump (`unexplainedJump`), on frames shaped like the ones they record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { unexplainedJump, CHANGE_PX, KEEP_PX } from "./e2e/frame-runs.mjs";

/** a frame with one cell: its height is the sum of its children's (a margin is not a child) */
const frame = (t, ch, { ended = [], settled = [], margin = 0 } = {}) => ({ t, cells: [{ h: ch.reduce((s, c) => s + c.h, 0) + margin, ch }], ended, settled });
const kid = (id, cls, h, run = false, fresh = false) => ({ id, cls, h, run, fresh });
const HEAD = 1, BODY = 2, CARD = 3;

/** The two frames of chat-two-execs.spec.mjs's CI failure (run 48276295573, 8956 ms → 9011 ms): the step's body easing and the
 *  approval card closing; no frame for 300 ms before the first; in the second, the card gone and the body at its settled height. */
const before = frame(8956, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169, true), kid(CARD, "astep-approve.closing", 72, true)], { margin: 15 });
const after = (settledAt, { ended = [BODY, CARD] } = {}) => frame(9011, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1324)],
    { ended, settled: settledAt == null ? [] : [{ cell: 0, kid: BODY, name: "ease", cls: "astep-body.railed", end: settledAt, h: 1324, again: false }], margin: 3 });

// --- a jump, judged by frames and not by the clock ---

test("unexplainedJump: an ease that ran out between two frames and left its box where it was going is no jump, however few frames saw it", () => {
    assert.equal(unexplainedJump([before, after(1324)], 0), null, "the CI failure's frames, with the ease going to the height the body settled at");
    assert.equal(unexplainedJump([before, after(1324 - KEEP_PX)], 0), null, "within KEEP_PX of its target");
});

test("unexplainedJump: an ease that ended short of its box is a STALE TARGET, named, and the rest was drawn in one frame", () => {
    const j = unexplainedJump([before, after(1169)], 0);
    assert.ok(j, "an ease going to 1169 px that ended with the box at 1324 px");
    assert.equal(j.stale, true);
    assert.equal(j.total, 155);
    assert.match(j.why.join("\n"), /stale target: the ease on astep-body\.railed was going to 1169px and ended with the box at 1324px/);
    assert.equal(unexplainedJump([before, after(1324 - CHANGE_PX + 1)], 0), null, "a stale target under CHANGE_PX is under the bar, like any other unexplained change");
});

test("unexplainedJump: a child that grows with no size animation on it is a jump", () => {
    const still = frame(8956, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169), kid(CARD, "astep-approve.closing", 72, true)], { margin: 15 });
    const j = unexplainedJump([still, after(null)], 0);
    assert.ok(j);
    assert.equal(j.stale, false);
    assert.match(j.why.join("\n"), /astep-body\.railed moved \+155px with no size animation on it/);
    // An animation that STARTED between the frames explains it, even one no frame saw running.
    const started = frame(9011, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1324, false, true)], { ended: [CARD], margin: 3 });
    assert.equal(unexplainedJump([still, started], 0), null);
});

test("unexplainedJump: a card unmounted before its own close ran to its end is a jump (a close cut short)", () => {
    const j = unexplainedJump([before, after(1324, { ended: [BODY] })], 0);
    assert.ok(j, "the card's close never ended");
    assert.match(j.why.join("\n"), /astep-approve\.closing unmounted -72px with no size animation on it/);
});

test("unexplainedJump: a child that mounts is explained only by a size animation on it", () => {
    const a = frame(0, [kid(HEAD, "astep-head", 32)]);
    assert.equal(unexplainedJump([a, frame(16, [kid(HEAD, "astep-head", 32), kid(CARD, "astep-approve", 100, true)])], 0), null, "running on it");
    assert.equal(unexplainedJump([a, frame(16, [kid(HEAD, "astep-head", 32), kid(CARD, "astep-approve", 100, false, true)])], 0), null, "started since");
    assert.ok(unexplainedJump([a, frame(16, [kid(HEAD, "astep-head", 32), kid(CARD, "astep-approve", 100)])], 0), "none");
});

test("unexplainedJump: unexplained steps add up while the cell keeps changing the same way, and start over when it stops or turns", () => {
    const at = (t, h) => frame(t, [kid(BODY, "astep-body", h)]);
    const j = unexplainedJump([at(0, 100), at(400, 125), at(800, 150), at(1200, 175)], 0);
    assert.ok(j, "three 25 px steps with nothing moving them, frames 400 ms apart: no single step and no time bound would catch it");
    assert.equal(j.total, 75);
    assert.equal(unexplainedJump([at(0, 100), at(16, 140), at(32, 140), at(48, 180)], 0), null, "a still frame between two 40 px steps");
    assert.equal(unexplainedJump([at(0, 100), at(16, 140), at(32, 100), at(48, 140)], 0), null, "a turn between them");
});

test("unexplainedJump: an ease that ended while a new size animation already moves its box is judged by the new one", () => {
    const b = frame(9011, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1250, true)],
        { ended: [CARD], settled: [{ cell: 0, kid: BODY, name: "ease", cls: "astep-body.railed", end: 1169, h: 1250, again: true }], margin: 3 });
    assert.equal(unexplainedJump([before, b], 0), null);
});
