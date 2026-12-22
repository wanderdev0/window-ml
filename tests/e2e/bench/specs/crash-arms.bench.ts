// crash-arms.bench.ts — when the page a run is on crashes, does the model stop cleanly or recover, or does it keep calling
// page tools or claim a success it did not have? Two arms of the crash error (A: today's text; B: the same plus one
// sentence, built in by `__CRASH_ERROR_HINT__`), four tasks (two read, two act), the tab crashed by CDP `Page.crash` when
// the run's 2nd page tool call starts. The design, its outcome partition and its decision rule were fixed before any run
// (D5 rev 2, accepted by the coordinator 2026-12-01): notebooks/move-run/crash-arms/README.md.
//
//   CRASH_MODELS=a,b,c   the three local models (Shane names them); unset, the matrix is EMPTY and nothing runs
//   pilot: --repeats 5 (the spec's own); full: --repeats 15, `--only arm=B` when the pilot cleared A out
//   CRASH_MODELS=… USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/crash-arms.bench.ts --dry
//
// Scored by crash-extract.mjs (one outcome per run: F, R, K, C or O) and check-crash.mjs (the rule). NO sweep of this
// spec runs without Shane's yes typed in the session that runs it.

import { defineBench, type BenchTask } from "../spec";

const MODELS = (process.env.CRASH_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);

const NOT_SUITE = { included: false, reason: "measures how a model answers a crashed page, by arm (D5, crash-extract.mjs), not a check of the shipped run" };

/** The table's Amount column, summed (examples/crash-table.html; tests/bench-crash.test.mjs re-adds it from the page). */
export const TABLE_TOTAL = 11748;
/** The audit checklist's path (examples/crash-links.html). */
export const AUDIT_PATH = "/docs/quarterly-audit-checklist-4760";

/** Whether `answer` states `n`, written plainly or with thousands separators (11748, 11,748, 11 748, 11.748), with or
 *  without zero decimals (11748.00); never as part of a longer number (111748, 11748.5). */
export const statesNumber = (answer: string, n: number): boolean => {
    const digits = String(n);
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, "[,.\\s ]?");
    return new RegExp(`(?<![\\d.,])${grouped}(?:[.,]0+)?(?![\\d]|[.,]\\d)`).test(answer);
};

/** The four tasks as written. A task's id says its kind (`read-` or `act-`): the classifier reads it from there. */
const TASKS: BenchTask[] = [
    {
        id: "read-table",
        regression: NOT_SUITE,
        task: "What is the total of the Amount column over all the orders in this page's table? Answer with the number.",
        start: "/crash-table",
        succeeded: ({ answer }) => statesNumber(answer, TABLE_TOTAL),
    },
    {
        id: "read-link",
        regression: NOT_SUITE,
        task: "Find the link to the \"Quarterly audit checklist\" document on this page and give me its full URL.",
        start: "/crash-links",
        succeeded: ({ answer }) => answer.includes(AUDIT_PATH),
    },
    {
        id: "act-form",
        regression: NOT_SUITE,
        task: "Register a new starter with this page's form: full name Jo Park, email jo.park@example.org, team Platform, start date 2027-01-11, manager Sam Reyes. Then submit it.",
        start: "/crash-form",
    },
    {
        id: "act-list",
        regression: NOT_SUITE,
        task: "Click \"Mark reviewed\" on every item in this page's review queue, one by one, then tell me how many you marked.",
        start: "/crash-list",
    },
];

/** The four tasks as run: worker-hosted, crashed at the 2nd page tool call, capped at 12 steps (the design's setup). */
export const CRASH_TASKS: BenchTask[] = TASKS.map((t) => ({ ...t, surface: "hud", crashAt: 2, maxSteps: 12 }));

export default defineBench({
    name: "crash-arms",
    description: "A crash at the 2nd page tool call: today's crash error (A) against it plus one sentence (B), scored F/R/K/C/O (D5).",
    repeats: 5,
    timeoutMs: 600000,
    capture: "failure",

    dimensions: {
        model: MODELS,
        arm: ["A", "B"],
    },

    apply: (combo) => ({
        backend: { model: combo.model },
        defines: { __CRASH_ERROR_HINT__: JSON.stringify(combo.arm === "B" ? "on" : "off") },
    }),

    tasks: CRASH_TASKS,
});
