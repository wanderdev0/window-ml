// frame-runs.test.mjs — the frame-sampling specs' judgment of a jump (`unexplainedJump`), on frames shaped like the ones they record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { unexplainedJump, explainsChild, explainsCell, movesBoxes, CHANGE_PX, KEEP_PX } from "./e2e/frame-runs.mjs";

/** size animations as the sampler records them (`SizeAnim`): on or inside a child; on the cell itself; on an ancestor of the cell */
const on = (id, move = false) => ({ kid: id, self: false, around: false, move });
const onCell = (move = false) => ({ kid: null, self: true, around: true, move });
const onAncestor = (move = false) => ({ kid: null, self: false, around: true, move });
/**
 * A frame with one cell: its height is its children's margin boxes and its own box (`pad`: padding, gap, border). A child's
 * `run`/`fresh` flag is shorthand for a size animation on it running in that frame or started since; `self` for one on the cell;
 * `anims` adds any others.
 */
const frame = (t, ch, { ended = [], settled = [], pad = 0, self, anims = {} } = {}) => ({
    t, ended, settled,
    cells: [{
        h: ch.reduce((s, c) => s + c.h, 0) + pad,
        ch: ch.map(({ id, cls, h }) => ({ id, cls, h })),
        anims: {
            run: [...ch.filter((c) => c.run).map((c) => on(c.id)), ...(self?.run ? [onCell()] : []), ...(anims.run ?? [])],
            fresh: [...ch.filter((c) => c.fresh).map((c) => on(c.id)), ...(self?.fresh ? [onCell()] : []), ...(anims.fresh ?? [])],
        },
    }],
});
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
    const anc = frame(0, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", 200)], { pad: 0, anims: { run: [onAncestor()] } });
    assert.ok(unexplainedJump([anc, at(16, 100)], 0), "a size animation on an ancestor does not excuse the cell's own box");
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

test("explainsChild / explainsCell: a child is moved by what runs on or in it, or by a transform around it; the cell's box, by what runs on the cell", () => {
    assert.equal(explainsChild(on(BODY), BODY), true, "on or inside the child");
    assert.equal(explainsChild(on(HEAD), BODY), false, "on or inside another child");
    assert.equal(explainsChild(on(HEAD, true), BODY), false, "a scale on another child moves only that child");
    assert.equal(explainsChild(onCell(), BODY), false, "a resizing animation on the cell (a padding transition, a close) moves no child");
    assert.equal(explainsChild(onCell(true), BODY), true, "a transform on the cell moves every child's box");
    assert.equal(explainsChild(onAncestor(), BODY), false, "nor one on an ancestor");
    assert.equal(explainsChild(onAncestor(true), BODY), true, "a transform on an ancestor does");
    assert.equal(explainsCell(onCell()), true);
    assert.equal(explainsCell(onCell(true)), true);
    assert.equal(explainsCell(onAncestor(true)), false, "the cell's own box changes only by what runs on the cell");
    assert.equal(explainsCell(on(BODY)), false);
});

test("unexplainedJump: a size animation on the cell does not excuse a child's jump; a transform around the cell does", () => {
    const at = (t, body, anims) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", body)], { anims });
    for (const [what, an] of [["running", (x) => ({ run: [x] })], ["started", (x) => ({ fresh: [x] })]]) {
        const a = what === "running" ? at(0, 100, an(onCell())) : at(0, 100);
        const b = what === "running" ? at(16, 300) : at(16, 300, an(onCell()));
        const j = unexplainedJump([a, b], 0);
        assert.ok(j, `the cell's padding transition ${what}, the body +200 px`);
        assert.match(j.why.join("\n"), /astep-body moved \+200px with no size animation on it/);
        const ta = what === "running" ? at(0, 100, an(onAncestor(true))) : at(0, 100);
        const tb = what === "running" ? at(16, 300) : at(16, 300, an(onAncestor(true)));
        assert.equal(unexplainedJump([ta, tb], 0), null, `an ancestor's transform ${what}`);
    }
});

test("unexplainedJump: the cell's own box, at its edge, with its sign, and carried by every child", () => {
    // `rest` (the cell's change less its children's) of exactly KEEP_PX is still, beside CHANGE_PX - KEEP_PX of a child; one more is counted.
    const two = (t, body, pad) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", body)], { pad });
    assert.equal(unexplainedJump([two(0, 100, 0), two(16, 100 + CHANGE_PX - KEEP_PX, KEEP_PX)], 0), null, "rest of KEEP_PX");
    assert.equal(unexplainedJump([two(0, 100, 0), two(16, 100 + CHANGE_PX - KEEP_PX, KEEP_PX + 1)], 0)?.total, CHANGE_PX + 1, "rest of KEEP_PX + 1");
    // Its sign: a child +40 with the box +30 is 70; with the box -30, 10.
    assert.equal(unexplainedJump([two(0, 100, 30), two(16, 140, 60)], 0)?.total, 70, "+40 and +30");
    assert.equal(unexplainedJump([two(0, 100, 30), two(16, 140, 0)], 0), null, "+40 and -30");
    // Every child's change is subtracted, however small: two children moving KEEP_PX each, fifteen frames running, is still.
    const both = Array.from({ length: 16 }, (_, i) => frame(i * 16, [kid(HEAD, "astep-head", 32 + i * KEEP_PX), kid(BODY, "astep-body", 100 + i * KEEP_PX)]));
    assert.equal(unexplainedJump(both, 0), null);
});

test("unexplainedJump: a child's snap during a translate around the cell is a jump: chat-tool-in on the cell, chat-turn-in on the turn", () => {
    // The sampler reads `move` from the box's computed scale, rotate and matrix: a translate-only animation is recorded with move false.
    const at = (t, body, anims) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", body)], { anims });
    for (const [name, an] of [["chat-tool-in, a translate on the fresh cell", onCell(false)], ["chat-turn-in, a translate on the ancestor .aturn.fresh", onAncestor(false)]]) {
        const j = unexplainedJump([at(0, 100, { run: [an] }), at(16, 300, { run: [an] })], 0);
        assert.ok(j, `${name}: the body +200 px`);
        assert.match(j.why.join("\n"), /astep-body moved \+200px with no size animation on it/);
    }
    assert.equal(unexplainedJump([at(0, 100, { run: [onAncestor(true)] }), at(16, 300)], 0), null, "a scale around it in the same frames does explain it");
});

test("movesBoxes: a transform animation reshapes its box only by a computed scale, rotate or matrix whose scale part is not 1; a translate never does", () => {
    const T = ["transform"], none = { scale: "none", rotate: "none" };
    assert.equal(movesBoxes(T, { ...none, transform: "matrix(1, 0, 0, 1, 0, 6)" }), false, "chat-tool-in's translateY, as computed");
    assert.equal(movesBoxes(["translate"], { ...none, transform: "none" }), false, "an individual translate");
    assert.equal(movesBoxes(T, { ...none, transform: "matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 4, 8, 0, 1)" }), false, "a 3D translate");
    assert.equal(movesBoxes(T, { ...none, transform: "none" }), false);
    assert.equal(movesBoxes(T, { ...none, transform: "matrix(1, 0, 0, 1.2, 0, 0)" }), true, "scaleY");
    assert.equal(movesBoxes(T, { ...none, transform: "matrix(0.98, 0, 0, 0.98, 0, 6)" }), true, "a scale with a translate");
    assert.equal(movesBoxes(T, { ...none, transform: "matrix(1, 0, 0.2, 1, 0, 0)" }), true, "a skew");
    assert.equal(movesBoxes(T, { ...none, transform: "matrix3d(1, 0, 0, 0, 0, 0.9, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)" }), true, "a 3D scale");
    assert.equal(movesBoxes(["scale"], { scale: "1", rotate: "none", transform: "none" }), false, "an individual scale at 1");
    assert.equal(movesBoxes(["scale"], { scale: "1 1.05", rotate: "none", transform: "none" }), true, "an individual scale off 1");
    assert.equal(movesBoxes(T, { scale: "none", rotate: "0deg", transform: "none" }), false, "rotate 0");
    assert.equal(movesBoxes(T, { scale: "none", rotate: "z 10deg", transform: "none" }), true, "an individual rotate");
    assert.equal(movesBoxes(T, { ...none, transform: "scaleY(1.2)" }), false, "not a computed matrix: not shown to reshape, so it explains nothing");
    assert.equal(movesBoxes(["height", "transform"], { ...none, transform: "matrix(1, 0, 0, 1.2, 0, 0)" }), false, "an animation that also resizes is no mere transform");
    assert.equal(movesBoxes([], { ...none, transform: "matrix(1, 0, 0, 1.2, 0, 0)" }), false);
});
