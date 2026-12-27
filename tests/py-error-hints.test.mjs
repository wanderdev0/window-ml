// py-error-hints.test.mjs — which failed cell gets our sentence after Python's own error (src/python/py-error-hints.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEW_FSTRING_HINT, withErrorHint } from "../src/python/py-error-hints.ts";
import { withoutModelNotes } from "../src/sidebar/transcript/model-notes.ts";

const F = 'v = ml.view.compile(f"({ data }) => <Text>{data.name}</Text>", "@tool:a1")';
const NAME = "Traceback (most recent call last):\n  File \"<python_exec>\", line 1, in <module>\nNameError: name 'data' is not defined\n";
const SYNTAX = "  File \"<python_exec>\", line 1\n    x\nSyntaxError: f-string: expecting '=', or '!', or ':', or '}'\n";

// --- when the sentence is added ---

test("a NameError or SyntaxError in a cell that names ml.view.compile and holds an f-string gets the sentence once, after Python's unchanged text", () => {
    for (const e of [NAME, SYNTAX]) for (const src of [F, F.replace('f"', 'rf"'), F.replace('f"', 'F"'), 't = f"x"\nml.view.compile(t)']) {
        const out = withErrorHint(e, src);
        assert.equal(out, e.trimEnd() + VIEW_FSTRING_HINT);
        assert.equal(out.split(VIEW_FSTRING_HINT).length, 2);
    }
    assert.doesNotMatch(VIEW_FSTRING_HINT, / {2}/);
});

test("each condition missing leaves the error as it came", () => {
    for (const [why, e, src] of [
        ["no f-string", NAME, F.replace('f"', '"')], ["a name ending in f before a string", NAME, 'ml.view.compile(x)\nif"a": pass'],
        ["ml.view.compile not named", NAME, 'f"{data.name}"'], ["another error", NAME.replace("NameError", "KeyError"), F],
        ["a NameError only quoted by another error", "ValueError: NameError: x\n", F],
    ]) assert.equal(withErrorHint(e, src), e, why);
});

test("the sentence is part of the error, not a note to the model: withoutModelNotes leaves it", () => {
    const out = withErrorHint(NAME, F);
    assert.equal(withoutModelNotes(out), out);
});
