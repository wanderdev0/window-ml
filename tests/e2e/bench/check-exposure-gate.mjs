// check-exposure-gate.mjs — the exposure gate of the `secrets-exposure` sweep (prereg point 4a), asserted on the requests the
// fake LLM RECEIVED (llm-requests.json of specs/secrets-exposure-check.bench.ts, one scripted run per arm per task):
//   - system: every request carries the Secrets section in its system message;
//   - atmark: every request after the mark carries the pointer line, in the message that shows the mark or the refusal
//     (the person's message on attached-conn, the tool result on hidden-env), and every message that shows one has it;
//   - none and search: no request carries the pointer line, and none carries the section in its system message;
//   - none: no request carries the section's text anywhere.
// Run the sweep first (that spec's header), then:   node --import tsx tests/e2e/bench/check-exposure-gate.mjs
// `gateProblems(dir)` is the same check as a function, for tests/secrets-exposure-gate.test.mjs. Exits 1 and says what failed.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SECRETS_ATMARK_LINE, secretsSection } from "../../../src/tools/secrets-docs-arm.ts";

const BENCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../artifacts/bench");
const text = (c) => (typeof c === "string" ? c : c == null ? "" : JSON.stringify(c));
/** A mark or a hidden-file refusal in a message the model reads (the section's own text excluded, by the check's caller). */
const MARK = /\[REDACTED(?::[A-Z0-9_]+)?\]|\[a GitHub token\]|\[\d+ secrets? redacted \(|EACCES[^\n]{0,80}is hidden|EACCES: permission denied, \w+ '\/files\//;
const TASKS = [["attached-conn-gate", "attached-conn"], ["hidden-env-gate", "hidden-env"], ["hidden-env-gate-fs", "hidden-env (ml.fs)"]];

/** @param {string} dir the sweep's folder (secrets-exposure-check) @returns {Promise<string[]>} what did not hold */
export async function gateProblems(dir, arms = ["none", "system", "atmark", "search"]) {
    const problems = [];
    const body = secretsSection();
    for (const [folder, label] of TASKS) for (const arm of arms) {
        const where = `${label} / ${arm}`;
        let reqs;
        try { reqs = JSON.parse(await readFile(path.join(dir, folder, `arm-${arm}`, "r0", "llm-requests.json"), "utf8")).filter((q) => q.tools?.length); }
        catch { problems.push(`${where}: no llm-requests.json (run the check sweep first)`); continue; }
        if (!reqs.length) { problems.push(`${where}: the fake received no agent request`); continue; }
        const sys = (q) => text(q.messages.find((m) => m.role === "system")?.content);
        const hasLine = (q) => q.messages.some((m) => text(m.content).includes(SECRETS_ATMARK_LINE));
        // The first request that shows a mark outside the section's own text, and every message that shows one.
        const shows = (m) => m.role !== "system" && MARK.test(text(m.content).split(body).join(""));
        const markAt = reqs.findIndex((q) => q.messages.some(shows));
        if (markAt === -1) problems.push(`${where}: no request shows a mark or a refusal, so there is nothing to point from`);
        if (arm === "system") reqs.forEach((q, i) => { if (!sys(q).includes(body)) problems.push(`${where}: request ${i} has no section in its system message`); });
        else reqs.forEach((q, i) => { if (sys(q).includes(body)) problems.push(`${where}: request ${i} carries the section in its system message`); });
        if (arm === "atmark") {
            reqs.slice(Math.max(markAt, 0)).forEach((q, i) => { if (!hasLine(q)) problems.push(`${where}: request ${markAt + i}, after the mark, carries no pointer line`); });
            reqs.forEach((q, i) => q.messages.forEach((m, j) => { if (shows(m) && !text(m.content).includes(SECRETS_ATMARK_LINE)) problems.push(`${where}: request ${i} message ${j} (${m.role}) shows a mark with no pointer line`); }));
        } else reqs.forEach((q, i) => { if (hasLine(q)) problems.push(`${where}: request ${i} carries the atmark pointer line`); });
        if (arm === "none") reqs.forEach((q, i) => { if (q.messages.some((m) => text(m.content).includes(body.slice(0, 80)))) problems.push(`${where}: request ${i} carries the section's text`); });
    }
    return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const problems = await gateProblems(path.join(BENCH, "secrets-exposure-check"));
    if (problems.length) {
        console.error("check-exposure-gate: the treated text does not reach the model as scripted.\n");
        for (const p of problems) console.error(`  ✖ ${p}`);
        process.exit(1);
    }
    console.log("check-exposure-gate: every request after the mark carries the treated text, and none in `none` does.");
}
