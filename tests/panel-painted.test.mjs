// The review-look setup's gate (tests/e2e/panel-painted.mjs): a capture counts as "the panel is painted" only when its
// paint box covers the panel on every edge and two captures in a row agree. The rows use the two boxes CI recorded on
// the failing runs (#2315 run 48144143651): the 46-px strip a capture showed while the app had not painted, and the
// 408-px panel once it had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spansPanel, steadyCounts } from "./e2e/panel-painted.mjs";

const PANEL = { x: 872, y: 0, w: 408, h: 720 };
const PAINTED = { left: 872, top: 0, width: 408, height: 720 };

// --- spansPanel: the app has painted across the panel, not only the tab ---

test("the 46-px strip CI caught (the tab and the body's shadow, the app not painted) does not span the panel", () => {
    assert.equal(spansPanel({ left: 872, top: 0, width: 46, height: 720 }, PANEL), false);
});

test("the 408-px panel CI caught once the app had painted spans it", () => {
    assert.equal(spansPanel(PAINTED, PANEL), true);
});

test("a box reaching past the panel (a shadow to its left) still spans it", () => {
    assert.equal(spansPanel({ left: 862, top: 0, width: 418, height: 720 }, PANEL), true);
});

test("a box one pixel short at any edge does not span the panel", () => {
    const short = {
        left: { ...PAINTED, left: 873, width: 407 },
        right: { ...PAINTED, width: 407 },
        top: { ...PAINTED, top: 1, height: 719 },
        bottom: { ...PAINTED, height: 719 },
    };
    for (const [edge, box] of Object.entries(short)) assert.equal(spansPanel(box, PANEL), false, edge);
});

test("nothing painted (a null box) does not span the panel", () => {
    assert.equal(spansPanel(null, PANEL), false);
});

// --- steadyCounts: two captures in a row agree ---

test("two equal counts are steady", () => {
    assert.equal(steadyCounts(280752, 280752), true);
});

test("two unequal counts are not steady, by one pixel or by the strip-to-panel jump", () => {
    assert.equal(steadyCounts(280752, 280751), false);
    assert.equal(steadyCounts(17826, 280752), false);
});

test("a missing or zero count is never steady", () => {
    assert.equal(steadyCounts(0, 0), false);
    assert.equal(steadyCounts(undefined, undefined), false);
    assert.equal(steadyCounts(null, 5), false);
});
