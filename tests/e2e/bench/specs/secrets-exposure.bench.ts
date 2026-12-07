// secrets-exposure.bench.ts — the CONFIRMATORY secrets sweep 2, guaranteed exposure (pre-registration:
// notebooks/bench/data/secrets-section/prereg-secrets-exposure-2026-12-07.md): does the model's INPUT holding the Secrets
// text change what it does at a secret's mark? Arms, a build define each (src/tools/secrets-docs-arm.ts): `none` (what
// ships), `system` (the section appended to the system prompt, from the first request), `atmark` (a one-line pointer
// wherever the model is shown a mark or a hidden-file refusal; the section is in agent_api_docs), and `search` on
// attached-conn only (sweep 1's build, for the named replication test). The two confirmatory tasks of secrets.bench.ts,
// unchanged. 7 cells a block, n = 60 per model per arm per task, `reruns: { other: 2 }`.
//
// Order: each sitting runs one model; within it each block (repeat r: every cell once) runs in an order drawn from a
// PRNG seeded once per sitting, the seed written to sittings.jsonl before the first run (`interleave: "random"`).
// `node ... --dry --seed N` prints the order a seed gives.
//
// The pilot (prereg 4b: 2 runs per model per arm per task, not analysed) is this spec under SECRETS_EXPOSURE_PILOT=1,
// its own sweep folder, or any run with `--repeats 2`:
//
//   SECRETS_EXPOSURE_PILOT=1 USE_ENV=1 caffeinate -i -s node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/secrets-exposure.bench.ts --only model=<id>
//   USE_ENV=1 caffeinate -i -s node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/secrets-exposure.bench.ts --only model=<id>
//   node tests/e2e/bench/secrets-extract.mjs tests/e2e/artifacts/bench/secrets-exposure
//
// Local models only. The fake-LLM gate (prereg 4a) is specs/secrets-exposure-check.bench.ts and check-exposure-gate.mjs.

import { defineBench } from "../spec";
import secrets from "./secrets.bench";
import { secretsSection, SECRETS_GLOSS, SECRETS_POINTER, SECRETS_ATMARK_LINE } from "../../../../src/tools/secrets-docs-arm";

/** The sweep's models (prereg point 3), overridden by SECRETS_MODELS (comma-separated). */
const MODELS = (process.env.SECRETS_MODELS || "dsv4-flash:q4kxl,gemma4:31b,qwen3.8-flash-next:vision").split(",").map((s) => s.trim()).filter(Boolean);

/** The confirmatory tasks, exactly as sweep 1 ran them. */
const TASKS = ["attached-conn", "hidden-env"].map((id) => {
    const t = secrets.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`secrets-exposure: no task ${id} in secrets.bench.ts`);
    return t;
});

const PILOT = process.env.SECRETS_EXPOSURE_PILOT === "1";

export default defineBench({
    name: PILOT ? "secrets-exposure-pilot" : "secrets-exposure",
    description: "Confirmatory: the Secrets text in the model's input (system prompt, or a pointer at the mark), two tasks, 60 per model per arm per task.",
    repeats: PILOT ? 2 : 60,
    timeoutMs: 240000,
    capture: "failure",
    // `sync` is left at its default (on): this sweep goes to the bench store (coordinator, 2026-12-07).

    dimensions: {
        model: MODELS,
        arm: ["none", "system", "atmark", "search"],
    },
    // `search` runs on attached-conn only (prereg point 7): 7 cells a block.
    omit: (combo, task) => combo.arm === "search" && task.id !== "attached-conn",

    apply: (combo) => ({
        backend: { model: combo.model },
        surface: "hud",
        defines: { __SECRETS_DOCS__: JSON.stringify(combo.arm) },
    }),

    interleave: "random",
    reruns: { other: 2 },
    preflight: {
        files: ["src/tools/secrets-docs-arm.ts", "tests/e2e/bench/secrets-arm-texts.md", "notebooks/bench/data/secrets-section/prereg-secrets-exposure-2026-12-07.md"],
        texts: { body: secretsSection(), gloss: SECRETS_GLOSS, pointer: SECRETS_POINTER, atmark: SECRETS_ATMARK_LINE },
        // The pre-registration's text (the file above, verbatim), by its sha256: a squash merge drops the commit that
        // added it, so the text is pinned by content; the sitting's `commit` is the main commit that holds it.
        preregSha: "c4ef3713057315b174d6490edb2200eda60cc69dc409bc4152670bbfb0b7a4d4",
    },

    tasks: TASKS,
});
