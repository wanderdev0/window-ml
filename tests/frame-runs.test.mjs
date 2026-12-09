// frame-runs.test.mjs — the frame-sampling specs' judgment of a jump (`unexplainedJump`), on frames shaped like the ones they record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { unexplainedJump, CHANGE_PX, KEEP_PX } from "./e2e/frame-runs.mjs";

/** a frame with one cell: its height is its children's margin boxes and its own box (`pad`: padding, gap, border) */
const frame = (t, ch, { ended = [], settled = [], pad = 0, self } = {}) => ({ t, cells: [{ h: ch.reduce((s, c) => s + c.h, 0) + pad, ch, ...(self ? { self } : {}) }], ended, settled });
const kid = (id, cls, h, run = false, fresh = false) => ({ id, cls, h, run, fresh });
const HEAD = 1, BODY = 2, CARD = 3;

/** The two frames of chat-two-execs.spec.mjs's CI failure (run 48276295573, 8956 ms → 9011 ms): the step's body easing and the
 *  approval card closing (72 px and its 12 px margin); no frame for 300 ms before the first; in the second, the card gone and the
 *  body at its settled height. The cell's own box is 3 px in both. */
const before = frame(8956, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169, true), kid(CARD, "astep-approve.closing", 84, true)], { pad: 3 });
const after = (settledAt, { ended = [BODY, CARD], head = 32 } = {}) => frame(9011, [kid(HEAD, "astep-head", head), kid(BODY, "astep-body.railed", 1324)],
    { ended, settled: settledAt == null ? [] : [{ cell: 0, kid: BODY, name: "ease", cls: "astep-body.railed", end: settledAt, h: 1324, again: false }], pad: 3 });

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
    assert.equal(unexplainedJump([before, after(1324 - CHANGE_PX)], 0)?.total, CHANGE_PX, "and one exactly CHANGE_PX short is a jump");
});

test("unexplainedJump: a child that grows with no size animation on it is a jump", () => {
    const still = frame(8956, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169), kid(CARD, "astep-approve.closing", 84, true)], { pad: 3 });
    const j = unexplainedJump([still, after(null)], 0);
    assert.ok(j);
    assert.equal(j.stale, false);
    assert.match(j.why.join("\n"), /astep-body\.railed moved \+155px with no size animation on it/);
    // An animation that STARTED between the frames explains it, even one no frame saw running.
    const started = frame(9011, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1324, false, true)], { ended: [CARD], pad: 3 });
    assert.equal(unexplainedJump([still, started], 0), null);
});

test("unexplainedJump: a card unmounted before its own close ran to its end is a jump (a close cut short)", () => {
    const j = unexplainedJump([before, after(1324, { ended: [BODY] })], 0);
    assert.ok(j, "the card's close never ended");
    assert.match(j.why.join("\n"), /astep-approve\.closing unmounted -84px with no size animation on it/);
    assert.equal(j.total, 84, "the SIZE of the change: the card and its margin, though it went down");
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
        { ended: [CARD], settled: [{ cell: 0, kid: BODY, name: "ease", cls: "astep-body.railed", end: 1169, h: 1250, again: true }], pad: 3 });
    assert.equal(unexplainedJump([before, b], 0), null);
});

test("unexplainedJump: what no child carries (the cell's own padding, gap or a margin) counts, unless a size animation runs on the cell itself", () => {
    const at = (t, pad, self) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", 200)], { pad, self });
    const j = unexplainedJump([at(0, 0), at(16, 100)], 0);
    assert.ok(j, "the same children, the cell 100 px taller");
    assert.match(j.why.join("\n"), /the cell's own box \(padding, gap, border or a margin\) \+100px with no size animation on the cell/);
    assert.equal(unexplainedJump([at(0, 0, { run: true, fresh: false }), at(16, 100)], 0), null, "running on the cell in the frame before");
    assert.equal(unexplainedJump([at(0, 0), at(16, 100, { run: false, fresh: true })], 0), null, "started on the cell since");
    assert.equal(unexplainedJump([at(0, 0), at(16, KEEP_PX)], 0), null, "within KEEP_PX");
});

test("unexplainedJump: a turn starts the sum over even when the change that turned was explained", () => {
    // unexplained +50, explained -50, unexplained +20: 70 px if the turn kept the sum, nothing with it reset.
    const at = (t, h, run = false) => frame(t, [kid(BODY, "astep-body", h, run)]);
    assert.equal(unexplainedJump([at(0, 100), at(16, 150, true), at(32, 100), at(48, 120)], 0), null);
});

test("unexplainedJump: the edges of KEEP_PX and CHANGE_PX, each side", () => {
    const steps = (n, px) => Array.from({ length: n + 1 }, (_, i) => frame(i * 16, [kid(BODY, "astep-body", 100 + i * px)]));
    assert.equal(unexplainedJump(steps(40, KEEP_PX), 0), null, `forty unexplained steps of KEEP_PX (${KEEP_PX} px) each: each counts as still`);
    assert.equal(unexplainedJump(steps(40, KEEP_PX + 1), 0)?.total, CHANGE_PX, "steps of KEEP_PX + 1 add up, and the sum is a jump the moment it reaches CHANGE_PX");
    assert.equal(unexplainedJump(steps(1, CHANGE_PX - 1), 0), null, "one unexplained step of CHANGE_PX - 1");
    assert.equal(unexplainedJump(steps(1, CHANGE_PX), 0)?.total, CHANGE_PX, "one of CHANGE_PX");
    // An ease ending within KEEP_PX of its box is no stale target; one more pixel is, and it adds to what else moved unexplained.
    const rest = CHANGE_PX - KEEP_PX;
    assert.equal(unexplainedJump([before, after(1324 - KEEP_PX, { head: 32 + rest })], 0), null, `${rest} px of the head and an ease ${KEEP_PX} px short: the ease's ${KEEP_PX} px are not counted`);
    assert.equal(unexplainedJump([before, after(1324 - KEEP_PX - 1, { head: 32 + rest })], 0)?.total, CHANGE_PX + 1, `${rest} px of the head and an ease ${KEEP_PX + 1} px short`);
});
