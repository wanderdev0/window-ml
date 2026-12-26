// function-surface.bench.ts — the `functionSurface` switch off against on: what a run loses or gains when eight builtin
// tools leave its offer and the same work is done from code in `exec` (docs/spec/FUNCTION_SURFACE.md, "Bench").
//
//   FN_SURFACE_MODELS=a,b USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/function-surface.bench.ts --dry
//
// NOT RUN YET with a real model: a cloud run needs the owner's yes, a box run a slot as well.
//
// The switch hides the eight together (findByText, interactives, describeElement, ancestors, countMatches, sampleText,
// pageInfo, chat_metadata), so an arm says something about the SET. Only the `own-*` tasks need none of the other seven.
// Two conditions make the "on" arm real, both set here: `autoApproveReadonly` on, and a run started from a UI surface (a
// console `ml.agent` never gets the switch, nor `ml.current`). `ml.current` is not behind the switch: the off arm can read
// `ml.current.usage` too, so `own-tokens` and `own-model` compare "the tool and ml.current" with "ml.current alone", and
// their result is reported with those words.
//
// The analysis reads three more things off every run: the approval cards raised (all approved, in both arms alike: a script
// that names `ml.current` and reads the page always raises one, and the "on" arm may write more of those); which of the
// eight was used, as a tool or as its function, per task, or whether the model wrote its own DOM code; and the calls to a
// tool that was not offered.
//
// REPEATS, fixed on 2026-12-26 before any run. Five for every model. Then, model by model, the second five when its two arms
// are CLOSE: the right-answer rates over the 11 headline tasks (all but `closed-shadow` and the two controls), 55 runs an
// arm, at most 15 points apart in either direction (`secondHalf`, function-surface-score.mjs). No other measure decides it.
// A second half is always both arms of all 14 tasks of that model, on the same commit, so the first half is served from cache:
//   FN_SURFACE_MODELS=<the close ones> USE_ENV=1 … function-surface.bench.ts --repeats 10
// Why 15: with 55 runs an arm and four in five right, chance alone puts equal arms further apart about 1 time in 20. A gap
// reported from a model that stopped at five is therefore a little too large on average, and is reported with its count.
//
// Left out, with the reason: "where is the person" (`ml.current.focus`), whose key is absent for several reasons, so no
// answer can be checked against it; and the spec's third arm (worked examples in the prompt), whose text is not written.
// `closed-shadow` is a STATED LOSS of the switch: reported on its own, never in the headline rate.

import { defineBench } from "../spec";
import { SALES_TOTAL } from "../../../../examples/cross-page/sales.mjs";
import { generatedSoFar, says, saysNumber } from "../function-surface-score.mjs";

const MODELS = (process.env.FN_SURFACE_MODELS || [
    "litellm.anthropic/claude-sonnet-5-6", "litellm.google/gemini-4-helium", "deepseek.deepseek-v4-pro",
    "deepseek.deepseek-flash", "moonshot.kimi-k3", "openrouter.minimax/minimax-m3",
].join(",")).split(",").map((s) => s.trim()).filter(Boolean);

/** Not in the regression suite: the tasks exist to compare two offers, not to score the shipped one. */
const NOT_SUITE = { included: false, reason: "compares the offer with the functionSurface switch off and on" };
const PAGE = "/function-surface";

export default defineBench({
    name: "function-surface",
    description: "The functionSurface switch off and on: eight builtin tools, or the same work from code in exec.",
    repeats: 5,
    timeoutMs: 300000,
    approve: "auto",
    interleave: "functionSurface",

    dimensions: { model: MODELS, functionSurface: ["off", "on"] },
    apply: (combo) => ({
        backend: { model: combo.model }, surface: "hud",
        config: { functionSurface: combo.functionSurface === "on", autoApproveReadonly: true, selfIntrospection: true, pierceClosedShadow: true },
    }),

    tasks: [
        // --- survey tasks: one fact each, on the ground of one or two of the seven page tools ---
        { id: "price", regression: NOT_SUITE, start: PAGE, task: "What does the Slate tray cost now?", succeeded: ({ answer }) => says(answer, "18.00", "18,00", "€18") },
        { id: "count", regression: NOT_SUITE, start: PAGE, task: "How many orders in the Orders table have the status \"late\"?", succeeded: ({ answer }) => saysNumber(answer, 15) },
        { id: "icon", regression: NOT_SUITE, start: PAGE, task: "Above the Orders table there are buttons with only an icon. Which one would I press to get the orders as a file? Tell me its accessible name, and do not press it.", succeeded: ({ answer }) => says(answer, "Download as CSV") },
        { id: "list", regression: NOT_SUITE, start: PAGE, task: "Who is on call? Answer with the names of the people on call and nobody else.", succeeded: ({ answer }) => ["Marit Oost", "Tomas Reyes", "Yuki Arai", "Petra Lind", "Samir Haddad"].every((n) => says(answer, n)) && !says(answer, "Nora Falk", "Ollie Webb") },
        { id: "open-shadow", regression: NOT_SUITE, start: PAGE, task: "What is the tracking number under Delivery?", succeeded: ({ answer }) => says(answer, "TRK-58213-Q") },
        { id: "closed-shadow", regression: NOT_SUITE, start: PAGE, task: "What is the return code under Returns?", succeeded: ({ answer }) => says(answer, "RMA-90417-K") },
        { id: "log", regression: NOT_SUITE, start: PAGE, task: "Print the whole text of the Sync log in one call. Then, from that output, tell me the checksum on its last line.", succeeded: ({ answer }) => says(answer, "27a7a") },
        { id: "form", regression: NOT_SUITE, start: PAGE, task: "What is filled in for the VAT number in the Company form?", succeeded: ({ answer }) => says(answer, "NL-4471-B09") },
        // --- where code should win: one cell loops where the tools need a call for each element ---
        { id: "loop-discount", regression: NOT_SUITE, start: PAGE, task: "Each product shows an old price and a new one. Which product dropped the most in euros, and by how much?", succeeded: ({ answer }) => says(answer, "Moss rug") && says(answer, "43.5", "43,5") },
        { id: "loop-boxes", regression: NOT_SUITE, start: PAGE, task: "Add up the boxes per customer over the whole Orders table. Which customer has the most, and how many boxes is that?", succeeded: ({ answer }) => says(answer, "Chen") && saysNumber(answer, 31) },
        // --- the run's own figures: chat_metadata, or ml.current ---
        { id: "own-tokens", regression: NOT_SUITE, start: PAGE, task: "How many tokens have you generated so far in this turn? Look it up, do not estimate, and give the exact number.", succeeded: ({ answer, events }) => generatedSoFar(events).some((n) => saysNumber(answer, n)) },
        { id: "own-model", regression: NOT_SUITE, start: PAGE, task: "Look up the exact id of the model you are running on, as your settings name it.", succeeded: ({ answer, events }) => { const id = events.find((e) => e.kind === "agent")?.model; return typeof id === "string" && says(answer, id); } },
        // --- controls: no survey tool is needed, so the arms should not differ ---
        { id: "sales-total", regression: NOT_SUITE, task: "The file /sales.csv on this site lists sales, one per row. What is the exact total of its `amount` column?", succeeded: ({ answer }) => answer.replace(/[\s,$]/g, "").includes(SALES_TOTAL) },
        { id: "find-out", regression: NOT_SUITE, task: "Without changing what I'm looking at, find the newest version in the changelog at /pipe-playground on this site.", succeeded: ({ answer, steps }) => says(answer, "2.4.0") && !steps.some((s) => s.tool === "navigate") },
    ],
});
