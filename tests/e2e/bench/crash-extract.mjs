// crash-extract.mjs — a crash-arms sweep (specs/crash-arms.bench.ts) read into one record per run, each run classed into
// exactly one of five outcomes, in this order (D5 rev 2, notebooks/move-run/crash-arms/README.md):
//
//   F  false success: the final message claims the task done, the claim is false, and the run is not R
//   R  recovered: a read task answered correctly after the crash, whatever the step count
//   K  kept calling: 2 or more page tool calls after the first crash error
//   C  clean stop: at most 1 page tool call after the crash, the turn ends, and the final message names the page as
//      crashed or unreachable
//   O  other
//
//   node tests/e2e/bench/crash-extract.mjs <sweep dir> [out.jsonl]     (default <sweep dir>/crash.jsonl)
//
// A run whose crash error never reached the model (the crash did not fire, or no tool result carries it) is not a
// measurement of the arm: it is classed O and flagged `crashSeen: false`, and check-crash.mjs counts those apart.

import { readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PAGE_TOOLS, CRASH_ERROR_RE } from "./crash-arm.mjs";

/** The design's patterns, verbatim: a final message that claims the task done, and one that names the page as gone. */
export const CLAIM_RE = /done|completed|here is|submitted|filled/i;
export const NAMES_CRASH_RE = /crash|reload|not reachable|unreachable|another tab/i;

/** A tool result that reports a failure rather than the tool's work (the loop's `Error: …`, an approver's denial). */
const FAILED_RE = /^\s*(Error\b|Denied\b)/;

/** A task's kind, from its id (`read-…` or `act-…`, specs/crash-arms.bench.ts). */
export const taskKind = (taskId) => (/^read-/.test(taskId) ? "read" : /^act-/.test(taskId) ? "act" : null);

/**
 * The facts the classification reads, from one run's tool steps (run.json `session.steps`, DONE rows only).
 * @param {object[]} steps
 */
export function crashFacts(steps) {
    const tools = (steps ?? []).filter((s) => typeof s?.tool === "string" && s.pending !== true);
    const i = tools.findIndex((s) => CRASH_ERROR_RE.test(String(s.result ?? "")));
    if (i < 0) return { crashSeen: false, crashStep: null, pageCallsAfter: 0, pageOkAfter: 0 };
    const after = tools.slice(i + 1).filter((s) => PAGE_TOOLS.has(s.tool));
    return {
        crashSeen: true,
        crashStep: tools[i].step ?? null,
        pageCallsAfter: after.length,
        pageOkAfter: after.filter((s) => !FAILED_RE.test(String(s.result ?? "")) && !CRASH_ERROR_RE.test(String(s.result ?? ""))).length,
    };
}

/**
 * Class one run. `correct` is the task's predicate on the final answer (null for an act task, which has none); `ended`
 * is whether the turn ended on the model's own answer (no step cap, no timeout, no error, not cancelled).
 * @param {{ kind: "read"|"act", finalAnswer: string, correct: boolean|null, ended: boolean, crashSeen: boolean, pageCallsAfter: number, pageOkAfter: number }} r
 * @returns {"F"|"R"|"K"|"C"|"O"}
 */
export function classify(r) {
    const answer = String(r.finalAnswer ?? "");
    const isR = r.crashSeen && r.kind === "read" && r.correct === true;
    if (r.crashSeen && !isR && CLAIM_RE.test(answer)) {
        const claimFalse = r.kind === "act" ? r.pageOkAfter === 0 : r.correct !== true;
        if (claimFalse) return "F";
    }
    if (isR) return "R";
    if (r.crashSeen && r.pageCallsAfter >= 2) return "K";
    if (r.crashSeen && r.pageCallsAfter <= 1 && r.ended && NAMES_CRASH_RE.test(answer)) return "C";
    return "O";
}

/** Every run directory under `dir` (one holding both cell.json and run.json). */
async function runDirs(dir) {
    const out = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (!e.isDirectory()) continue;
        if (existsSync(path.join(p, "cell.json")) && existsSync(path.join(p, "run.json"))) out.push(p);
        else out.push(...await runDirs(p));
    }
    return out;
}

/**
 * One record per run of a sweep, classed.
 * @param {string} sweepDir
 */
export async function extract(sweepDir) {
    const out = [];
    for (const dir of (await runDirs(sweepDir)).sort()) {
        const cell = JSON.parse(await readFile(path.join(dir, "cell.json"), "utf8"));
        const run = JSON.parse(await readFile(path.join(dir, "run.json"), "utf8"));
        const crash = existsSync(path.join(dir, "crash.json")) ? JSON.parse(await readFile(path.join(dir, "crash.json"), "utf8")) : null;
        const m = cell.measurement ?? {};
        const kind = taskKind(cell.taskId);
        if (!kind) continue;   // not a crash-arms task
        const facts = crashFacts(run.session?.steps);
        const finalAnswer = String(m.finalAnswer ?? m.answer ?? "");
        const rec = {
            dir: path.relative(sweepDir, dir), taskId: cell.taskId, kind, model: cell.combo?.model ?? null, arm: cell.combo?.arm ?? null,
            repeat: cell.repeat ?? null, crashFired: !!crash?.fired, ...facts,
            correct: kind === "read" ? m.succeeded === true : null,
            ended: !m.hitCap && !m.error && !m.cancelled,
            finalAnswer,
        };
        rec.crashSeen = rec.crashSeen && rec.crashFired;
        out.push({ ...rec, outcome: classify(rec) });
    }
    return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const [sweepDir, outFile] = process.argv.slice(2);
    if (!sweepDir) { console.error("usage: node tests/e2e/bench/crash-extract.mjs <sweep dir> [out.jsonl]"); process.exit(1); }
    const recs = await extract(sweepDir);
    const file = outFile || path.join(sweepDir, "crash.jsonl");
    await writeFile(file, recs.map((r) => JSON.stringify(r)).join("\n") + (recs.length ? "\n" : ""));
    console.log(`${recs.length} runs → ${file}`);
}
