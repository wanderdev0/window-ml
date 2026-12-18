// thrown-clip.test.mjs — the thrown-message clip that runs after the scrub (clipThrownAfterScrub, agent-loop.ts):
// the message bounded, never inside a marker, the advice and an appended line kept, the scrub's cuts moved with it.

import { test } from "node:test";
import assert from "node:assert";
import { toolThrewResult, clipThrownAfterScrub } from "../src/agent/agent-loop.ts";

const ADVICE = "). It did not complete; check its arguments, then call it again or try another way.";
const HEAD = 'Error: the "click" call failed inside the extension (';

// --- the clip after the scrub ---

test("clipped: a short message is left as toolThrewResult builds it, cuts too", () => {
    const t = toolThrewResult("click", new Error("boom"), false);
    assert.equal(t, toolThrewResult("click", new Error("boom")));
    assert.deepEqual(clipThrownAfterScrub(t, [[HEAD.length, "A"]]), { text: t, cuts: [[HEAD.length, "A"]] });
});

test("clipped: a long message keeps 300 characters, then the advice, then what the scrub appended", () => {
    const t = toolThrewResult("click", new Error("x".repeat(5000)), false) + "\n1 secret redacted (A)";
    const { text } = clipThrownAfterScrub(t, undefined);
    assert.equal(text, HEAD + "x".repeat(300) + ADVICE + "\n1 secret redacted (A)");
});

test("clipped: the clip never ends inside a marker; it ends before it, and that marker's cut is dropped", () => {
    // Every start of the marker across character 300, enumerated.
    const marker = "[REDACTED:API_KEY]";
    for (let at = 300 - marker.length; at <= 300; at++) {
        const msg = "y".repeat(at) + marker + "z".repeat(1000);
        const t = toolThrewResult("click", msg, false);
        const { text, cuts } = clipThrownAfterScrub(t, [[HEAD.length + at, "API_KEY"]]);
        const inner = text.slice(HEAD.length, text.lastIndexOf(ADVICE));
        assert.ok(inner.length <= 300, `at ${at}: ${inner.length}`);
        assert.ok(!/\[REDACTED:[A-Z_]*$/.test(inner), `at ${at}: a marker cut open: ${inner.slice(-20)}`);
        const whole = at + marker.length <= 300;
        assert.equal(inner.endsWith(marker), whole, `at ${at}`);
        assert.deepEqual(cuts, whole ? [[HEAD.length + at, "API_KEY"]] : [], `at ${at}`);
    }
});

test("clipped: a cut after the message moves back by what the clip removed", () => {
    const t = toolThrewResult("click", "w".repeat(1000), false) + "\n[REDACTED:B]";
    const after = t.lastIndexOf("[REDACTED:B]");
    const { text, cuts } = clipThrownAfterScrub(t, [[after, "B"]]);
    assert.deepEqual(cuts, [[after - 700, "B"]]);
    assert.equal(text.slice(cuts[0][0], cuts[0][0] + 12), "[REDACTED:B]");
});

test("clipped: a message that itself quotes the frame's middle and advice is still cut to 300, the real advice last", () => {
    const MID = " call failed inside the extension (";
    const msg = "a".repeat(50) + MID + "b".repeat(50) + ADVICE + "c".repeat(1000);
    const t = toolThrewResult("click", new Error(msg), false);
    const { text } = clipThrownAfterScrub(t, undefined);
    assert.equal(text, HEAD + msg.slice(0, 300) + ADVICE);
});

test("clipped: a text that is not a thrown result is left alone (the scrub's own failure sentence)", () => {
    const t = "Error: the tool failed (its message could not be checked).";
    assert.deepEqual(clipThrownAfterScrub(t, undefined), { text: t, cuts: undefined });
});
