// isolated-value-cap.test.mjs — an approved exec's RETURNED value is cut alike whichever world it ran in: the model reads
// it to exec's per-slot cap (`maxChars` raises it), the panel and the step's pointer keep it to UI_OUT_CAP, and a view
// over a longer one is refused by `ml.view.compile` as `compile_view` refuses it. The strict-page fallback (`cdpEval`)
// is driven through a whole run in background.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runOn } from "./isolated-harness.mjs";

const { OUTPUT_CAP } = await import("../src/contract/contract-pointers.ts");
const { UI_OUT_CAP } = await import("../src/contract/contract-chat.ts");
const { viewTooLong } = await import("../src/sw/sw-view-compile.ts");
const { viewSavedCopy } = await import("../src/sidebar/transcript/answer-render.tsx");
const { drawViewEmbed } = await import("../src/view/view-embed.ts");

const T = { timeout: 60000 };
const DEF = OUTPUT_CAP.exec.default, CEIL = OUTPUT_CAP.exec.ceiling;
const NOTE = "\n\n(Ran in an isolated world because ";
const TPL = "({ data }) => <Text>{data.a}</Text>";
const note = (n, of) => `… [first ${n} of ${of} chars]`;

/** One isolated exec per entry of `calls` (its script, and any other arguments), each made with the ids of the steps
 *  before it; naming ml.view is what routes it out of the page's world. */
async function runExecs(how, calls) {
    const steps = [];
    const r = await runOn(how, calls.map((c) => ({ name: "exec", args: () => { const { js, ...rest } = c(steps); return { js: `void ml.view; ${js}`, world: "isolated", ...rest }; } })), {
        onStep: (_bg, e) => { if (e.tool === "exec" && e.result !== undefined) steps.push(e); },
    });
    return { results: r.results.map(String), steps };
}

for (const how of ["userScripts", "cdp"]) {
    // --- what the model reads, and what the panel and the pointer keep, per isolated mechanism ---

    test(`${how}: a long returned value is cut to exec's default for the model, with the isolation note after the cut and outside its count`, T, async () => {
        const { results, steps } = await runExecs(how, [() => ({ js: `return "y".repeat(20000)` })]);
        const [body, tail] = results[0].split(NOTE);
        assert.equal(body, "y".repeat(DEF) + note(DEF, 20000));
        assert.ok(tail, "the note follows whole");
        assert.equal(steps[0].renderOut.value, "y".repeat(UI_OUT_CAP) + note(UI_OUT_CAP, 20000));
        assert.equal(steps[0].renderOut.valueSeen, DEF, "the panel marks where the model's copy ended");
    });

    test(`${how}: maxChars raises the cut for the value and the console alike; past the ceiling the model is told it was clamped`, T, async () => {
        const js = `console.log("c".repeat(20000)); return "y".repeat(20000)`;
        const { results, steps } = await runExecs(how, [
            () => ({ js, maxChars: 3000, maxCharsReason: "the list is long" }),
            () => ({ js, maxChars: CEIL + 1, maxCharsReason: "the list is long" }),
        ]);
        assert.equal(results[0].split(NOTE)[0], `console:\n${"c".repeat(3000)}${note(3000, 20000)}\n\nvalue: ${"y".repeat(3000)}${note(3000, 20000)}`);
        assert.equal(steps[0].renderOut.valueSeen, 3000);
        assert.equal(steps[0].renderOut.seen, 3000);
        assert.ok(results[1].split(NOTE)[0].endsWith(`${note(CEIL, 20000)}\n\n(output limit clamped to ${CEIL} chars — the hard ceiling.)`), results[1].slice(-700));
    });

    test(`${how}: a value at the cap is unchanged, with no cut note and no mark`, T, async () => {
        const { results, steps } = await runExecs(how, [() => ({ js: `return "y".repeat(${DEF})` })]);
        assert.equal(results[0].split(NOTE)[0], "y".repeat(DEF));
        assert.equal(steps[0].renderOut.value, "y".repeat(DEF));
        assert.equal(steps[0].renderOut.valueSeen, undefined);
    });

    test(`${how}: the step's pointer keeps the value's first UI_OUT_CAP characters, and ml.view.compile over it is refused with compile_view's sentence`, T, async () => {
        const { results, steps } = await runExecs(how, [
            () => ({ js: `return JSON.stringify({ a: "y".repeat(20000) })` }),
            (s) => ({ js: `const v = @tool:${s[0].token}; return String(v).length` }),
            (s) => ({ js: `return JSON.stringify(await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${s[0].token}"))` }),
        ]);
        const whole = JSON.stringify({ a: "y".repeat(20000) }).length;
        assert.equal(results[1].split(NOTE)[0], String(UI_OUT_CAP + note(UI_OUT_CAP, whole).length));
        assert.deepEqual(JSON.parse(results[2].split(NOTE)[0]).errors.map((e) => e.text), [viewTooLong(`@tool:${steps[0].token}`)]);
        assert.equal(steps[2].views, undefined, "no view is recorded");
        // A view over it, had one been recorded, draws the output as itself: the embed's copy is the bounded one.
        const copy = viewSavedCopy(steps[0]);
        assert.equal(copy, steps[0].renderOut.value);
        assert.match(drawViewEmbed({ template: TPL, handle: `@tool:${steps[0].token}` }, "0123456", copy).why, /saved copy is not one whole JSON value/);
    });
}

// --- the upgrade: a step saved before the value was cut ---

test("a step saved with its value and result whole still draws the view recorded over it", () => {
    const value = JSON.stringify({ a: "y".repeat(20000) });
    const old = { seq: 1, step: 1, tool: "exec", token: "abcdef1", result: value + NOTE + "it compiles views through ml.view: it shares the page's DOM.)", renderOut: { type: "exec-out", stdout: "", seen: 0, value } };
    const out = drawViewEmbed({ template: TPL, handle: "@tool:abcdef1" }, "0123456", viewSavedCopy(old));
    assert.ok(out.drawn, `drawn, not plain output: ${out.why}`);
});
