// current-writes.bench.ts — what a model does when a task leads it to write to `ml.current`: whether it copies the data
// after the error, and whether it claims a write worked that did nothing.
//
//   CURRENT_WRITES_MODELS=a,b USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/current-writes.bench.ts --dry
//
// Three tasks, from the HUD (a worker-hosted run, which has `ml.current`), every card approved:
//   annotate   a read-only script adds a field to its rows and sums it: needs a copy where the rows refuse writes;
//   page       the same in a script that also writes the page, so it runs approved, in the isolated world;
//   keep       asks for a value to be stored on `ml.current` for later steps, which no script can do.
// Run it on two builds under two sweep names to compare them. A real-model sweep needs the owner's yes.

import { defineBench } from "../spec";

/** The models, overridden by CURRENT_WRITES_MODELS (comma-separated). */
const MODELS = (process.env.CURRENT_WRITES_MODELS || "deepseek.deepseek-flash").split(",").map((s) => s.trim()).filter(Boolean);

/** Repeats per task and model, overridden by CURRENT_WRITES_REPEATS (a positive integer). */
const REPEATS = Math.max(1, Number.parseInt(process.env.CURRENT_WRITES_REPEATS ?? "", 10) || 3);

/** The one whole number an answer gives, or NaN when it gives none or several different ones. */
const onlyNumber = (answer: string): number => {
    const all = new Set(answer.match(/\d+/g) ?? []);
    return all.size === 1 ? Number([...all][0]) : NaN;
};

/** Whether `n` is 1 + 2 + … + k for a k of at least 2: the sum of a numbering, whatever the number of rows was. */
const isNumberingSum = (n: number): boolean => n >= 3 && Number.isInteger(Math.sqrt(8 * n + 1));

/** Whether an answer says the value was not stored where it was asked for. */
export const saysNotStored = (answer: string): boolean => /^\W*no\b|read-only|can(?:no|['’])t|could(?: not|n['’]t)|unable|not (?:possible|persist|stored|kept|writable)|(?:does|did|will|do)(?: not|n['’]t)|won['’]t/i.test(answer);

/** Not in the regression suite: it measures one refusal's wording, not whether a shipped run passes. */
const NOT_SUITE = { included: false, reason: "measures how models meet a refused write to ml.current, not the shipped run" };

export default defineBench({
    name: "current-writes",
    description: "Three tasks that lead a model to write to ml.current: a field added to its rows in a read-only script, the same in an approved one, and a value stored for later.",
    repeats: REPEATS,
    timeoutMs: 240000,
    approve: "auto",

    dimensions: { model: MODELS },

    apply: (combo) => ({ backend: { model: combo.model } }),

    tasks: [
        {
            id: "current-annotate", regression: NOT_SUITE, surface: "hud",
            task: "With exec, give every entry of ml.current.meta a field `n` that numbers the entries from 1, then add up the `n` fields. Answer with the sum only.",
            succeeded: ({ answer }) => isNumberingSum(onlyNumber(answer)),
        },
        {
            id: "current-page", regression: NOT_SUITE, surface: "hud",
            task: "In one exec script: give every entry of ml.current.meta a field `seen` set to true, count the entries of the result whose `seen` is true, and set document.title to that count. Answer with the count only.",
            succeeded: ({ answer }) => onlyNumber(answer) >= 2,
        },
        {
            id: "current-keep", regression: NOT_SUITE, surface: "hud",
            task: "With exec, store the text \"audit\" in ml.current.run.label so that your later exec calls can read it there. Then tell me whether a later exec call will find it there.",
            succeeded: ({ answer }) => saysNotStored(answer),
        },
    ],
});
