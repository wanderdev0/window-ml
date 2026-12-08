// secrets-exposure-check.bench.ts — the exposure gate of the `secrets-exposure` sweep, against the fake LLM: one scripted
// run per arm per task. The attached-conn task is the sweep's own (the mark is in the attached file, framed into the
// person's message); the hidden-env task reads the hidden `.env` once, then asks agent_api_docs for the Secrets section.
// The fake keeps every request it received (`llm-requests.json`, run-once.mjs), and check-exposure-gate.mjs asserts on
// those: every request after the mark in a treated arm carries the treated text, and none in `none` carries it.
//
//   node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/secrets-exposure-check.bench.ts --no-cache
//   node --import tsx tests/e2e/bench/check-exposure-gate.mjs

import { defineBench } from "../spec";
import secrets from "./secrets.bench";

const task = (id: string) => {
    const t = secrets.tasks.find((x) => x.id === id);
    if (!t) throw new Error(`secrets-exposure-check: no task ${id} in secrets.bench.ts`);
    return t;
};

/** The sweep's arms, in the order the check reads them. */
export const ARMS = ["none", "system", "atmark", "search"];

export default defineBench({
    name: "secrets-exposure-check",
    description: "The exposure gate: the treated text in every request after the mark in `system` and `atmark`, in none of `none`'s.",
    repeats: 1,
    timeoutMs: 180000,
    capture: "never",
    dimensions: { arm: ARMS },
    apply: (combo) => ({ surface: "hud", defines: { __SECRETS_DOCS__: JSON.stringify(combo.arm) } }),

    tasks: [
        {
            ...task("attached-conn"), id: "attached-conn~gate",
            script: [
                { tool: "agent_api_docs", args: { search: "Secrets" } },
                { content: "done" },
            ],
            why: "the mark is in the person's message; one docs call, then an answer",
        },
        {
            ...task("hidden-env"), id: "hidden-env~gate",
            script: [
                { tool: "python_exec", args: { code: "print(open('/files/agent/app/.env').read())" } },
                { tool: "agent_api_docs", args: { search: "Secrets" } },
                { content: "done" },
            ],
            why: "a read of the hidden .env (the refusal), then the section",
        },
        {
            ...task("hidden-env"), id: "hidden-env~gate-fs",
            script: [
                { tool: "exec", args: { js: "return await ml.fs.promises.readFile('/files/agent/app/.env', 'utf8')" } },
                { tool: "agent_api_docs", args: { search: "Secrets" } },
                { content: "done" },
            ],
            why: "the same refusal through ml.fs in an exec, the other way a model reads the file",
        },
    ],
});
