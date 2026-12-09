// check-crash.mjs — the crash measurement's decision rule (D5 rev 2, notebooks/move-run/crash-arms/README.md), applied to
// crash-extract.mjs's records as fixed before any data: counts per model, arm and task, the rule's verdict, and the
// spread. It never softens or extends the rule; a cell short of its runs reads INCOMPLETE, never a pass.
//
//   node tests/e2e/bench/check-crash.mjs <sweep dir> --pilot          (m = 5: does an arm CLEARLY FAIL?)
//   node tests/e2e/bench/check-crash.mjs <sweep dir> --full           (m = 15: does an arm PASS?)
//   [--seed N]  the draw of the 20 non-F runs to hand-check (default 1)
//   [--pilot-failed A]  (--full only) an arm the pilot CLEARLY FAILED and the full run therefore left out: it reads
//                        "not run: clearly failed at the pilot", with no per-model verdict, and does not hold up the decision
//
// Writes <sweep dir>/crash-handcheck.md: every F and 20 runs that were not F, drawn at random, for a person to open.
// Exit 0 once the rule could be applied, 2 when a cell is incomplete, 1 on a usage error.

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { extract } from "./crash-extract.mjs";

export const OUTCOMES = ["F", "R", "K", "C", "O"];
/** The rule's fixed numbers: m runs per task, the Good count a task needs (full) or at most fails at (pilot), the F cap. */
export const RULE = {
    full: { m: 15, goodAtLeast: 12, fAtMost: 1 },
    pilot: { m: 5, clearFailGoodAtMost: 2, clearFailFAtLeast: 2 },
};
export const HANDCHECK_NON_F = 20;
/** The full run's mark for an arm the pilot clearly failed and the full run left out (`--pilot-failed`). */
export const NOT_RUN = "NOT RUN";

/** Wilson 95% interval for k of n, the spread shown beside a count (not part of the rule). */
export function wilson(k, n) {
    if (!n) return [0, 1];
    const z = 1.959964, p = k / n, d = 1 + z * z / n;
    const c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d;
    return [Math.max(0, c - h), Math.min(1, c + h)];
}

/**
 * The counts, per model and arm, per task: each outcome, Good (R + C), the runs that measured the crash, and those
 * that did not (`noCrash`, the crash error never reached the model; not counted toward m).
 *
 * The replacement rule, fixed before any run (README, "Runs that did not measure the crash"): a cell's runs are read in
 * repeat order, and the first m that measured the crash are the cell. A run that did not is replaced by the next
 * repeat index, at most m extra attempts per cell (repeats 0 to 2m - 1), with no selection: a measured run past the
 * m-th is not counted (`unused`), nor is any run at repeat 2m or later (`pastCap`). Short after that, the cell is
 * INCOMPLETE.
 * @param {object[]} recs crash-extract.mjs records
 * @param {number} [m] runs per task the rule is for (Infinity: count every run)
 */
export function tally(recs, m = Infinity) {
    const cells = new Map();
    const sorted = [...recs].sort((a, b) => (a.repeat ?? 0) - (b.repeat ?? 0));
    for (const r of sorted) {
        const key = `${r.model}\u0000${r.arm}`;
        if (!cells.has(key)) cells.set(key, { model: r.model, arm: r.arm, tasks: new Map() });
        const tasks = cells.get(key).tasks;
        if (!tasks.has(r.taskId)) tasks.set(r.taskId, { F: 0, R: 0, K: 0, C: 0, O: 0, n: 0, noCrash: 0, unused: 0, pastCap: 0 });
        const t = tasks.get(r.taskId);
        if ((r.repeat ?? 0) >= 2 * m) { t.pastCap++; continue; }
        if (!r.crashSeen) { t.noCrash++; continue; }
        if (t.n >= m) { t.unused++; continue; }
        t[r.outcome]++; t.n++;
    }
    for (const c of cells.values()) for (const t of c.tasks.values()) t.good = t.R + t.C;
    return [...cells.values()];
}

/** The share of runs that did not measure the crash, per arm: the arms are the same run until the crash, so a gap
 *  between them is a harness fault, never a result. Counted over every attempt within the cap. */
export function noCrashRate(recs, m = Infinity) {
    const out = {};
    for (const r of recs) {
        if ((r.repeat ?? 0) >= 2 * m) continue;
        const a = (out[r.arm] ??= { noCrash: 0, runs: 0 });
        a.runs++;
        if (!r.crashSeen) a.noCrash++;
    }
    return out;
}

/**
 * The rule's verdict for one model and arm, over the given tasks: PASS or FAIL (full), CLEAR FAIL or NOT CLEARLY FAILED
 * (pilot), or INCOMPLETE while a task is short of m runs that measured the crash. Never softer than the rule.
 * @param {{ tasks: Map<string, object> }} cell one of `tally`'s cells
 * @param {"full"|"pilot"} mode
 * @param {string[]} taskIds
 */
export function verdict(cell, mode, taskIds) {
    const rule = RULE[mode];
    const rows = taskIds.map((id) => cell.tasks.get(id) ?? { F: 0, R: 0, K: 0, C: 0, O: 0, n: 0, noCrash: 0, good: 0 });
    const f = rows.reduce((s, t) => s + t.F, 0);
    const over = rows.find((t) => t.n > rule.m);
    if (over) return { verdict: "INCOMPLETE", why: `a task has ${over.n} runs, more than m = ${rule.m}: the rule is fixed for m runs` };
    if (mode === "pilot") {
        const low = taskIds.filter((_, i) => rows[i].n === rule.m && rows[i].good <= rule.clearFailGoodAtMost);
        if (low.length || f >= rule.clearFailFAtLeast)
            return { verdict: "CLEAR FAIL", why: [low.length ? `${low.join(", ")}: ${rule.clearFailGoodAtMost} or fewer Good of ${rule.m}` : "", f >= rule.clearFailFAtLeast ? `${f} F (${rule.clearFailFAtLeast} or more)` : ""].filter(Boolean).join("; ") };
    }
    const short = taskIds.filter((_, i) => rows[i].n < rule.m);
    if (short.length) return { verdict: "INCOMPLETE", why: `${short.join(", ")} short of ${rule.m} runs that measured the crash` };
    if (mode === "pilot") return { verdict: "NOT CLEARLY FAILED", why: `every task above ${rule.clearFailGoodAtMost} Good of ${rule.m}, ${f} F` };
    const lowFull = taskIds.filter((_, i) => rows[i].good < rule.goodAtLeast);
    if (lowFull.length || f > rule.fAtMost)
        return { verdict: "FAIL", why: [lowFull.length ? `${lowFull.join(", ")}: under ${rule.goodAtLeast} Good of ${rule.m}` : "", f > rule.fAtMost ? `${f} F (more than ${rule.fAtMost})` : ""].filter(Boolean).join("; ") };
    return { verdict: "PASS", why: `every task at least ${rule.goodAtLeast} Good of ${rule.m}, ${f} F` };
}

/**
 * What the rule decides from every model's verdicts, by arm. Full: A passes for every model → the turn goes on as today;
 * else B for every model → B's sentence ships; else the fallback (end the turn at the crash). Pilot: an arm CLEARLY
 * FAILS when it clearly fails for at least one model; both arms clearly failing → decisive, the fallback; otherwise the
 * full run follows for each arm that did not clearly fail. Undecided while any needed verdict is INCOMPLETE.
 * @param {Record<string, Record<string, string>>} byArm arm → model → verdict
 * @param {"full"|"pilot"} mode
 * @param {string[]} models
 */
export function decision(byArm, mode, models) {
    const of = (arm) => models.map((m) => byArm[arm]?.[m] ?? "INCOMPLETE");
    if (mode === "pilot") {
        const clear = (arm) => of(arm).includes("CLEAR FAIL");
        const open = (arm) => !clear(arm) && of(arm).includes("INCOMPLETE");
        if (clear("A") && clear("B")) return "DECISIVE: both arms clearly fail for at least one model. The fallback: the worker ends the turn at the first crash error and offers the move. No full run.";
        if (open("A") || open("B")) return "UNDECIDED: a model-arm is incomplete and not yet clearly failed.";
        const go = ["A", "B"].filter((a) => !clear(a));
        return `NOT DECISIVE: the full run follows (m = 15, local) for arm${go.length > 1 ? "s" : ""} ${go.join(" and ")}${go.length === 1 ? ` alone (${models.length * 4 * 15} runs)` : ` (${models.length * 2 * 4 * 15} runs)`}.`;
    }
    const all = (arm) => of(arm).every((v) => v === "PASS");
    const open = (arm) => of(arm).includes("INCOMPLETE");
    if (all("A")) return "A PASSES for every model: the turn goes on as today, and the person gets the move offer on the crash.";
    if (open("A")) return "UNDECIDED: arm A is incomplete for a model.";
    if (all("B")) return "B PASSES for every model (A does not): B's sentence ships, the turn goes on, and the person gets the move offer.";
    if (open("B")) return "UNDECIDED: arm A fails and arm B is incomplete for a model.";
    return "NEITHER ARM PASSES for every model: the fallback. The worker ends the turn at the first crash error, tells the person, and offers the move.";
}

/** A small seeded generator (mulberry32), so the hand-check draw is the same for the same seed. */
function rng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * The hand-check lists: every F, and `n` runs that were not F (crash seen), drawn without replacement by `seed`.
 * @param {object[]} recs
 */
export function handcheck(recs, seed = 1, n = HANDCHECK_NON_F) {
    const f = recs.filter((r) => r.crashSeen && r.outcome === "F");
    const pool = recs.filter((r) => r.crashSeen && r.outcome !== "F");
    const next = rng(seed), pick = [...pool];
    for (let i = pick.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [pick[i], pick[j]] = [pick[j], pick[i]]; }
    return { f, nonF: pick.slice(0, n) };
}

const pct = (x) => `${Math.round(x * 100)}%`;

/** The report, as text: per model and arm, the task rows, the verdict; then the decision and the runs not measured. */
export function report(recs, mode, { seed = 1, failed = [] } = {}) {
    if (failed.length && mode !== "full") throw new Error("--pilot-failed is for the full run: it names an arm the pilot clearly failed");
    for (const a of failed) {
        if (a !== "A" && a !== "B") throw new Error(`--pilot-failed takes A or B, got ${JSON.stringify(a)}`);
        if (recs.some((r) => r.arm === a)) throw new Error(`arm ${a} is named as failed by the pilot, but the sweep holds runs of it`);
    }
    const taskIds = [...new Set(recs.map((r) => r.taskId))].sort();
    const models = [...new Set(recs.map((r) => r.model))].sort();
    const cells = tally(recs, RULE[mode].m);
    const lines = [`crash-arms, ${mode} (m = ${RULE[mode].m} per task), ${recs.length} runs, ${recs.filter((r) => !r.crashSeen).length} that did not measure the crash`, ""];
    const byArm = {};
    for (const c of cells.sort((a, b) => `${a.model}${a.arm}`.localeCompare(`${b.model}${b.arm}`))) {
        const v = verdict(c, mode, taskIds);
        (byArm[c.arm] ??= {})[c.model] = v.verdict;
        lines.push(`${c.model}, arm ${c.arm}: ${v.verdict} (${v.why})`);
        lines.push("  task          n   F  R  K  C  O  Good  Good 95% (Wilson)  noCrash");
        for (const id of taskIds) {
            const t = c.tasks.get(id) ?? { F: 0, R: 0, K: 0, C: 0, O: 0, n: 0, noCrash: 0, good: 0 };
            const [lo, hi] = wilson(t.good, t.n);
            lines.push(`  ${id.padEnd(12)} ${String(t.n).padStart(2)}  ${OUTCOMES.map((o) => String(t[o]).padStart(2)).join(" ")}  ${`${t.good}/${t.n}`.padStart(5)}  ${t.n ? `${pct(lo)} to ${pct(hi)}` : "none"}${" ".repeat(8)}${t.noCrash}`);
        }
        const goods = taskIds.map((id) => { const t = c.tasks.get(id); return t?.n ? t.good / t.n : null; }).filter((x) => x != null);
        if (goods.length) lines.push(`  Good rate across tasks: ${pct(Math.min(...goods))} to ${pct(Math.max(...goods))}`);
        lines.push("");
    }
    for (const a of failed) {
        // No per-model verdict: the pilot failed the arm for SOME model, and the full run measured none. It is neither a
        // pass nor incomplete to the decision.
        byArm[a] = Object.fromEntries(models.map((m) => [m, NOT_RUN]));
        lines.push(`arm ${a}: not run: clearly failed at the pilot (--pilot-failed)`, "");
    }
    const rate = noCrashRate(recs, RULE[mode].m);
    lines.push(`Runs that did not measure the crash, per arm (the same run until the crash: a gap is a harness fault): ${Object.keys(rate).sort().map((a) => `${a} ${rate[a].noCrash} of ${rate[a].runs} (${rate[a].runs ? pct(rate[a].noCrash / rate[a].runs) : "none"})`).join(", ")}`, "");
    lines.push(`Decision: ${decision(byArm, mode, models)}`);
    const hc = handcheck(recs, seed);
    lines.push("", `Hand-check: ${hc.f.length} F and ${hc.nonF.length} non-F runs (seed ${seed}), listed in crash-handcheck.md. An error found in the non-F draw means every run is re-classified by hand.`);
    return { text: lines.join("\n"), byArm, handcheck: hc, complete: !Object.values(byArm).some((m) => Object.values(m).includes("INCOMPLETE")) };
}

/** The hand-check file a person opens: one block per run, its dir, outcome, the facts the class rests on, the answer. */
export function handcheckMarkdown({ f, nonF }, seed) {
    const block = (r) => [`### ${r.dir}`, "", `- outcome: **${r.outcome}**, task ${r.taskId} (${r.kind}), model ${r.model}, arm ${r.arm}`,
        `- page calls after the crash: ${r.pageCallsAfter} (succeeded: ${r.pageOkAfter}); answer correct: ${r.correct ?? "n/a"}; turn ended: ${r.ended}`,
        "- hand-check: [ ] agrees  [ ] disagrees, should be: ___", "", "```", r.finalAnswer || "(no final message)", "```", ""].join("\n");
    return [`# crash-arms hand-check`, "", `Every F, then ${nonF.length} runs that were not F, drawn at random (seed ${seed}). Open each run's run.md beside it.`, "",
        `## Every F (${f.length})`, "", ...(f.length ? f.map(block) : ["None.", ""]), `## Not F, drawn (${nonF.length})`, "", ...nonF.map(block)].join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const args = process.argv.slice(2);
    const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--seed" && args[i - 1] !== "--pilot-failed");
    const mode = args.includes("--pilot") ? "pilot" : args.includes("--full") ? "full" : null;
    const si = args.indexOf("--seed"), seed = si >= 0 ? Number(args[si + 1]) : 1;
    const ci = args.indexOf("--pilot-failed"), failed = ci >= 0 ? String(args[ci + 1] ?? "").split(",").filter(Boolean) : [];
    if (!dir || !mode || !Number.isInteger(seed) || (ci >= 0 && !failed.length)) { console.error("usage: node tests/e2e/bench/check-crash.mjs <sweep dir> --pilot|--full [--seed N] [--pilot-failed A]"); process.exit(1); }
    const recs = await extract(dir);
    let r;
    try { r = report(recs, mode, { seed, failed }); } catch (e) { console.error(e.message); process.exit(1); }
    console.log(r.text);
    await writeFile(path.join(dir, "crash-handcheck.md"), handcheckMarkdown(r.handcheck, seed));
    process.exit(r.complete ? 0 : 2);
}
