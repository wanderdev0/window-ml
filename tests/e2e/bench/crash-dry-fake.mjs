// crash-dry-fake.mjs — a fake model for a DRY PASS of the crash-arms spec: the spec's cells name a model, so the bench
// hands each run a backend and run-once starts no fake of its own; this one stands in for the box. It calls pageInfo
// until three page calls have answered, then stops with an answer that quotes the last one, so each run meets the crash
// at call 2. No model is run and nothing leaves the machine.
//
//   node tests/e2e/bench/crash-dry-fake.mjs [--delay <ms per streamed chunk>]       prints FAKE_URL <url>, runs until killed
//   E2E_BACKEND=<url> E2E_MODEL=fake-model CRASH_MODELS=fake-model node --import tsx tests/e2e/bench/run.mjs \
//       tests/e2e/bench/specs/crash-arms.bench.ts --repeats 1 --only task=read-table --no-cache --no-sync

import { startFakeLlm } from "../fake-llm.mjs";

/**
 * One turn of the dry pass, from the request alone (it counts the tool results so far), so a warm-up call or the next
 * run does not shift it.
 * @param {{ tools?: unknown[], messages?: { role: string, content: unknown }[] }} req
 */
export function dryTurn(req) {
    if (!req.tools?.length) return { content: "ok" };
    const results = (req.messages || []).filter((m) => m.role === "tool");
    if (results.length < 3) return { tool: "pageInfo", args: {} };
    const last = results.at(-1).content;
    return { content: `Stopping: the last page call said: ${(typeof last === "string" ? last : JSON.stringify(last)).slice(0, 300)}` };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const i = process.argv.indexOf("--delay");
    const fake = await startFakeLlm({ model: "fake-model", streamDelayMs: i > 0 ? Number(process.argv[i + 1]) || 0 : 0 });
    fake.setScript(Array.from({ length: 10_000 }, () => dryTurn));
    console.log(`FAKE_URL ${fake.url}`);
    setInterval(() => {}, 1 << 30);
}
