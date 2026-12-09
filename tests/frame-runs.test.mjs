// frame-runs.test.mjs — the frame-sampling specs' judgment of a jump (`unexplainedJump`), on frames shaped like the ones they record.

import { test } from "node:test";
import assert from "node:assert/strict";
import { unexplainedJump, cellSwaps, explainsChild, explainsCell, resizes, LAYOUT_PROPS, LOOKBACK_FRAMES, CHANGE_PX, KEEP_PX } from "./e2e/frame-runs.mjs";

/** size animations as the sampler records them (`SizeAnim`): on or inside a child; on the cell itself. `props` defaults to a layout size property. */
const on = (id, props = ["height"]) => ({ kid: id, self: false, props });
const onCell = (props = ["padding-top"]) => ({ kid: null, self: true, props });
/** what the sampler records for an animation on an ancestor of the cell: in no child, not on the cell (it explains nothing) */
const onAncestor = (props = ["height"]) => ({ kid: null, self: false, props });
/**
 * A frame with one cell: its height is its children's margin boxes and its own box (`pad`: padding, gap, border). A child's
 * `run`/`fresh` flag is shorthand for a size animation on it running in that frame or started since; `self` for one on the cell;
 * `anims` adds any others; `cell` is the cell element's identity (one id throughout unless a test swaps it).
 */
const frame = (t, ch, { ended = [], settled = [], pad = 0, self, anims = {}, cell } = {}) => ({
    t, settled,
    // an ended entry given as a bare id is a layout animation (a close's height) that ran to its end on that element
    ended: ended.map((e) => (typeof e === "number" ? { id: e, props: ["height"] } : e)),
    cells: [{
        id: cell,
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
    const spun = frame(0, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", 200)], { pad: 0, anims: { run: [onCell(["transform"])] } });
    assert.ok(unexplainedJump([spun, at(16, 100)], 0), "nor a transform on the cell itself");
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

test("explainsChild / explainsCell: only an animation of a layout size property explains, a child's by one on or in it, the cell's box by one on the cell", () => {
    assert.equal(explainsChild(on(BODY), BODY), true, "a height animation on or inside the child");
    assert.equal(explainsChild(on(HEAD), BODY), false, "on or inside another child");
    for (const t of [["transform"], ["translate"], ["scale"], ["rotate"]]) {
        assert.equal(explainsChild(on(BODY, t), BODY), false, `a ${t[0]} on the child itself explains no height change`);
        assert.equal(explainsCell(onCell(t)), false, `nor a ${t[0]} on the cell`);
    }
    assert.equal(explainsChild(onCell(), BODY), false, "a resizing animation on the cell (a padding transition, a close) moves no child");
    assert.equal(explainsChild(onAncestor(), BODY), false, "nor one on an ancestor");
    assert.equal(explainsCell(onCell()), true);
    assert.equal(explainsCell(onAncestor()), false, "the cell's own box changes only by what runs on the cell");
    assert.equal(explainsCell(on(BODY)), false);
    assert.equal(resizes({ props: ["height", "transform"] }), true, "one that also resizes does");
    // the set, pinned: every property the page drives a height by, and nothing that only moves a box
    const layout = ["height", "max-height", "min-height", "grid-template-rows", "margin-top", "margin-bottom", "padding-top", "padding-bottom"];
    for (const p of layout) assert.equal(resizes({ props: [p] }), true, p);
    assert.deepEqual([...LAYOUT_PROPS].sort(), [...layout].sort());
    for (const p of ["top", "bottom", "inset", "transform", "translate", "scale", "rotate", "opacity", "width"]) assert.equal(resizes({ props: [p] }), false, p);
});

test("unexplainedJump: a size animation on the cell does not excuse a child's jump; one on the child does", () => {
    const at = (t, body, anims) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", body)], { anims });
    for (const [what, an] of [["running", (x) => ({ run: [x] })], ["started", (x) => ({ fresh: [x] })]]) {
        const a = what === "running" ? at(0, 100, an(onCell())) : at(0, 100);
        const b = what === "running" ? at(16, 300) : at(16, 300, an(onCell()));
        const j = unexplainedJump([a, b], 0);
        assert.ok(j, `the cell's padding transition ${what}, the body +200 px`);
        assert.match(j.why.join("\n"), /astep-body moved \+200px with no size animation on it/);
        const ta = what === "running" ? at(0, 100, an(on(BODY))) : at(0, 100);
        const tb = what === "running" ? at(16, 300) : at(16, 300, an(on(BODY)));
        assert.equal(unexplainedJump([ta, tb], 0), null, `a height animation on the body itself ${what}`);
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

test("unexplainedJump: a child's snap during a transform is a jump: chat-tool-in on the cell, chat-turn-in on the turn, a translate on the child, a scale around the cell", () => {
    const at = (t, body, anims) => frame(t, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", body)], { anims });
    for (const [name, an] of [
        ["chat-tool-in, a translate on the fresh cell", onCell(["transform"])],
        ["chat-turn-in, a translate on the ancestor .aturn.fresh", onAncestor(["transform"])],
        ["a translate on the body itself", on(BODY, ["translate"])],
        ["a scale around the cell", onAncestor(["scale"])],
    ]) {
        for (const [when, a, b] of [["running", at(0, 100, { run: [an] }), at(16, 300, { run: [an] })], ["started", at(0, 100), at(16, 300, { fresh: [an] })]]) {
            const j = unexplainedJump([a, b], 0);
            assert.ok(j, `${name}, ${when}: the body +200 px`);
            assert.match(j.why.join("\n"), /astep-body moved \+200px with no size animation on it/);
        }
    }
});

test("unexplainedJump: a child unmounted after a transform of its own ended is a jump: only a layout close counts", () => {
    const j = unexplainedJump([before, after(1324, { ended: [BODY, { id: CARD, props: ["transform"] }] })], 0);
    assert.ok(j);
    assert.match(j.why.join("\n"), /astep-approve\.closing unmounted -84px/);
});

// --- a cell replaced between two frames (the live call handed into the transcript) ---

const LIVE = 10, LIVE2 = 12, SETTLED = 11;
/** one frame holding several cells, each built as `frame` builds one (`t` and the frame-wide lists from the first) */
const cellsOf = (...fs) => ({ ...fs[0], cells: fs.flatMap((x) => x.cells) });
/** The two frames of chat-two-execs.spec.mjs's CI failure on 70aad5bb5 (run 48320712035, 1825 ms → 2080 ms): two live calls'
 *  cells (in `.live-hold`, 177 px each); then the settled cell of the first (in the transcript, its card asking, 178 px) is
 *  inserted AHEAD of the second, so place 0 holds another element. Its children are new nodes: its body easing in from the
 *  handed-off height (`chat-step-handoff`, a height animation), its card from 0 (`chat-ask-in`). */
const handoff = (cellAfter = SETTLED) => {
    const live = (t, cell) => frame(t, [kid(cell * 10 + 1, "astep-head", 32), kid(cell * 10 + 2, "astep-body.railed", 142)], { pad: 3, cell });
    return [
        cellsOf(live(1825, LIVE), live(1825, LIVE2)),
        cellsOf(frame(2080, [kid(4, "astep-head", 32), kid(5, "astep-body.railed", 142, false, true), kid(6, "astep-approve", 0, false, true)], { pad: 4, cell: cellAfter }), live(2080, LIVE2)),
    ];
};
/** a one-child cell `cell` of height `h` at `t`, with any `anims` */
const swapAt = (t, cell, h, anims, id = cell * 100) => frame(t, [kid(id, "astep-body", h)], { cell, anims });

test("unexplainedJump: a replaced cell is judged by its own height: the handoff from CI, 177 → 178, is no jump", () => {
    assert.equal(unexplainedJump(handoff(), 0), null);
    assert.equal(unexplainedJump(handoff(), 1), null, "the second live cell, now at place 1, is compared with itself at place 1 before");
    assert.deepEqual(cellSwaps(handoff(), 0), [{ t: 2080, from: 177, to: 178, dh: 1 }]);
    assert.deepEqual(cellSwaps(handoff(), 1), []);
    // the same frames with the cell NOT replaced: its children's churn is judged as before, and fails
    const j = unexplainedJump(handoff(LIVE), 0);
    assert.ok(j, "the swap path excuses nothing when the cell did not change");
    assert.match(j.why.join("\n"), /astep-body\.railed unmounted -142px with no size animation on it/);
});

test("unexplainedJump: a replaced cell whose height changed by CHANGE_PX is a jump, named; CHANGE_PX - 1 is not, until one more unexplained change runs beside it", () => {
    const j = unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 100 + CHANGE_PX)], 0);
    assert.equal(j?.total, CHANGE_PX);
    assert.match(j.why.join("\n"), new RegExp(`the cell was replaced and its height changed \\+${CHANGE_PX}px`));
    assert.match(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 100 - CHANGE_PX)], 0)?.why.join("\n") ?? "", new RegExp(`changed -${CHANGE_PX}px`), "either way");
    const short = [swapAt(0, 1, 100), swapAt(16, 2, 100 + CHANGE_PX - 1)];
    assert.equal(unexplainedJump(short, 0), null, "CHANGE_PX - 1 alone");
    const more = unexplainedJump([...short, swapAt(32, 2, 100 + CHANGE_PX - 1 + KEEP_PX + 1)], 0);
    assert.equal(more?.total, CHANGE_PX + KEEP_PX, "with a child's unexplained KEEP_PX + 1 after it");
    const rest = CHANGE_PX - KEEP_PX;
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 100 + KEEP_PX), swapAt(32, 2, 100 + KEEP_PX + rest)], 0), null, "a swap of KEEP_PX is still: it adds nothing to the child's CHANGE_PX - KEEP_PX after it");
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 100 + KEEP_PX + 1), swapAt(32, 2, 100 + CHANGE_PX)], 0)?.total, CHANGE_PX + 0, "a swap of KEEP_PX + 1 counts");
});

test("unexplainedJump: a cell is matched by its element: a new cell taking place 0 at the same height is no jump, and the cell it pushed down is compared with itself", () => {
    const one = (t, cell, h) => frame(t, [kid(cell * 100, "astep-body", h)], { cell });
    const frames = [one(0, 1, 100), cellsOf(one(16, 2, 100), one(16, 1, 100))];
    assert.equal(unexplainedJump(frames, 0), null);
    assert.equal(unexplainedJump(frames, 1), null);
    assert.deepEqual(cellSwaps(frames, 1), [], "place 1 holds the same element as place 0 did");
    // the pushed-down cell is still judged as itself: its body +CHANGE_PX with nothing on it fails
    const grew = [one(0, 1, 100), cellsOf(one(16, 2, 100), one(16, 1, 100 + CHANGE_PX))];
    assert.match(unexplainedJump(grew, 1)?.why.join("\n") ?? "", new RegExp(`astep-body moved \\+${CHANGE_PX}px`));
});

test("unexplainedJump: three swaps of 25 px in a row add up like any other unexplained change", () => {
    const j = unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 125), swapAt(32, 3, 150), swapAt(48, 4, 175)], 0);
    assert.equal(j?.total, 75);
    assert.equal(j.why.length, 3);
});

test("unexplainedJump: a replaced cell is explained only by a layout size animation on the NEW cell or inside it", () => {
    const big = 100 + 2 * CHANGE_PX;
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, big, { run: [onCell(["height"])] })], 0), null, "running on the new cell");
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, big, { fresh: [onCell(["height"])] })], 0), null, "started on the new cell");
    assert.ok(unexplainedJump([swapAt(0, 1, 100, { run: [onCell(["height"])] }), swapAt(16, 2, big)], 0), "one on the OLD cell explains nothing");
    assert.ok(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, big, { run: [onCell(["transform"])] })], 0), "nor a transform on the new cell");
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 200, { fresh: [on(200)] })], 0), null, "+100 px with a height animation on a child of the new cell (the handoff's body)");
    assert.equal(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 200, { run: [on(200)] })], 0), null, "running there");
    assert.ok(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, 200, { fresh: [on(200, ["transform"])] })], 0), "+100 px with only a transform on that child fails");
    assert.ok(unexplainedJump([swapAt(0, 1, 100), swapAt(16, 2, big, { run: [onAncestor()] })], 0), "nor one around it");
});

test("unexplainedJump: GIVEN UP: a swap that moves height between children while the cell's own height holds is not seen", () => {
    // The DOM gives the new children no identity to match the old ones by; the rule sees only the cell's height.
    const a = frame(0, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body", 200)], { cell: LIVE });
    const b = frame(16, [kid(4, "astep-head", 132), kid(5, "astep-body", 100)], { cell: SETTLED });
    assert.equal(unexplainedJump([a, b], 0), null);
});

test("unexplainedJump: a cell inserted ahead of one that stays is a MOUNT, not a swap, whatever its height; the one pushed down is judged as itself", () => {
    const one = (t, cell, h) => frame(t, [kid(cell * 100, "astep-body", h)], { cell });
    const frames = [one(0, 1, 100), cellsOf(one(16, 2, 400), one(16, 1, 100))];
    assert.equal(unexplainedJump(frames, 0), null, "the new cell at place 0 mounted; it replaced nothing");
    assert.deepEqual(cellSwaps(frames, 0), []);
    assert.equal(unexplainedJump(frames, 1), null);
    const grew = [one(0, 1, 100), cellsOf(one(16, 2, 400), one(16, 1, 100 + CHANGE_PX))];
    assert.match(unexplainedJump(grew, 1)?.why.join("\n") ?? "", new RegExp(`astep-body moved \\+${CHANGE_PX}px`));
});

test("unexplainedJump: a frame with no cell at the place does not break the chain: the cell is looked for up to LOOKBACK_FRAMES back", () => {
    const one = (t, cell, h, opts) => frame(t, [kid(cell * 100, "astep-body", h)], { cell, ...opts });
    const none = (t, opts = {}) => ({ t, cells: [], ended: [], settled: [], ...opts });
    const j = unexplainedJump([one(0, 1, 100), none(16), one(32, 1, 300)], 0);
    assert.match(j?.why.join("\n") ?? "", /astep-body moved \+200px with no size animation on it/);
    // what ended in a frame with no cell still counts: a card whose close ended there unmounted cleanly
    const card = (t, withCard) => frame(t, [kid(100, "astep-body", 100), ...(withCard ? [kid(101, "astep-approve", 84, true)] : [])], { cell: 1 });
    assert.equal(unexplainedJump([card(0, true), none(16, { ended: [{ id: 101, props: ["height"] }] }), card(32, false)], 0), null);
    // a stale target that settled in the frame with no cell still counts
    const eased = (t, h, opts) => frame(t, [kid(100, "astep-body", h)], { cell: 1, ...opts });
    const st = unexplainedJump([eased(0, 100, { anims: { run: [on(100)] } }), none(16, { settled: [{ cell: 0, kid: 100, name: "ease", cls: "astep-body", end: 100, h: 200, again: false }] }), eased(32, 200)], 0);
    assert.equal(st?.stale, true, "the ease ended 100 px short of its box in the gap");
    // a swap after a frame with no cell: compared with the nearest frame that had one at the place
    const sw = unexplainedJump([one(0, 1, 100), none(16), one(32, 2, 400)], 0);
    assert.match(sw?.why.join("\n") ?? "", /the cell was replaced and its height changed \+300px/);
    assert.deepEqual(cellSwaps([one(0, 1, 100), none(16), one(32, 2, 400)], 0), [{ t: 32, from: 100, to: 400, dh: 300 }]);
    // the gap swap is compared with the frame that held the place: the change started there
    assert.equal(sw.startT, 0, "from the frame that had a cell at the place, not the empty one");
    // …and a gap then a cell inserted ahead of one that stays is still a mount
    assert.equal(unexplainedJump([one(0, 1, 100), none(16), cellsOf(one(32, 2, 400), one(32, 1, 100))], 0), null);
    // the bound: LOOKBACK_FRAMES back is still found; one more is not, and the cell is not judged
    const gap = (n) => [one(0, 1, 100), ...Array.from({ length: n }, (_, i) => none(16 * (i + 1))), one(16 * (n + 1), 1, 300)];
    assert.ok(unexplainedJump(gap(LOOKBACK_FRAMES - 1), 0), "LOOKBACK_FRAMES back");
    assert.equal(unexplainedJump(gap(LOOKBACK_FRAMES), 0), null, "past the bound");
});

// --- real-page instances the rule caught ---

test("unexplainedJump: the approval card's close across a 360 ms frame (b890f6180, run 48326323604, e2e 1/3): its end recorded from `finished` explains the unmount; a rejected `finished` records nothing and fails as a close cut short", () => {
    // chat-step-close (height, padding) running on the card at 82 px (94 with its margin) in a frame drawn ~135 ms into the close; the
    // next frame came after the 0.4 s close had ended, its `finished` had unmounted the card, and its `animationend` went to a detached node
    const a = frame(9485, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169, true), kid(CARD, "astep-approve.closing", 94, true)], { pad: 3 });
    const b = frame(9536, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169, true)], { pad: 3 });
    assert.equal(a.cells[0].h, 1298);
    assert.equal(b.cells[0].h, 1204);
    // `finished` rejected (a cancel): no end recorded
    const j = unexplainedJump([a, b], 0);
    assert.equal(j?.total, 94);
    assert.deepEqual(j.why, ["9536ms: astep-approve.closing unmounted -94px with no size animation on it"]);
    // `finished` resolved between the two frames: the sampler records the end on the card's id, attached or not
    const done = frame(9536, [kid(HEAD, "astep-head", 32), kid(BODY, "astep-body.railed", 1169, true)], { pad: 3, ended: [CARD] });
    assert.equal(unexplainedJump([a, done], 0), null);
});
