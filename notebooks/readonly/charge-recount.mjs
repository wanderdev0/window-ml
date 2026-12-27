// charge-recount.mjs — could a change of the read-only dialect's charge rates stop a script that finishes today? Reads the
// recorded facts of JS cells (docs/spec/CELL_FACTS.md) in run exports and prints COUNTS only: no source, no names, no paths.
//
//     node notebooks/readonly/charge-recount.mjs <run.json>...        (or a list of paths on stdin)
//
// No replay: a cell's new cost is at most its steps outside the re-priced calls, plus those calls' charge times the largest
// raise of a rate (RAISE), plus the most a table method can now be charged for each call it made (TABLE_CALL). A cell under
// the budget by that bound cannot flip. One over it is counted as "to look at", with the re-priced calls it made. What no
// record names: `Array(n)`, a rest pattern, `new Set`/`new Map`, and a printed string. They were free or have no row, so
// `sources` counts the cells whose script holds one of them and used over 10,000 steps.

import { readFileSync } from "node:fs";

const BUDGET = 3_000_000;
/** The largest raise: `Object.assign`, 128 elements a step to 4. */
const RAISE = 32;
const REPRICED = /^(Object\.(keys|values|entries|assign)|Array\.from|(array|set|map)\.entries|Promise\.(all|allSettled)|JSON\.stringify|console\.\w+)$/;
/** Table methods were charged nothing for their cells. The most one call can be charged now: MAX_COLLECTION cells, 32 a step. */
const TABLE = /^table\.(copy|records|select|col|head)$/, TABLE_CALL = 1_000_000 / 32;
const UNNAMED = /\bArray\(|new (Set|Map|Array)\b|\[[^\]]*\.\.\.\w+\]\s*=|console\./;

const paths = process.argv.length > 2 ? process.argv.slice(2) : readFileSync(0, "utf8").split("\n").filter(Boolean);
const count = { files: 0, unreadable: 0, jsInside: 0, withSteps: 0, alreadyStopped: 0, cannotFlip: 0, toLookAt: 0, sources: 0, tableCells: 0, tableCalls: 0 };
const used = [], look = [];
const cellsOf = (doc) => (doc.session ?? doc).steps ?? [];
for (const p of paths) {
    let doc;
    try { doc = JSON.parse(readFileSync(p, "utf8")); count.files++; } catch { count.unreadable++; continue; }
    for (const step of cellsOf(doc)) {
        const c = step.cell;
        if (!c || c.lang !== "js" || c.ran !== "inside") continue;
        count.jsInside++;
        if (typeof c.steps?.used !== "number") continue;
        count.withSteps++;
        if (c.stopped) { count.alreadyStopped++; continue; }
        const charged = (c.lifted ?? []).filter((l) => REPRICED.test(l.name)).reduce((n, l) => n + l.charged, 0);
        const tables = (c.lifted ?? []).filter((l) => TABLE.test(l.name)).reduce((n, l) => n + l.calls, 0);
        if (tables) { count.tableCells++; count.tableCalls += tables; }
        const bound = c.steps.used + charged * (RAISE - 1) + tables * TABLE_CALL;
        used.push(c.steps.used);
        if (c.steps.used > 10_000 && UNNAMED.test(JSON.stringify(step.arguments ?? ""))) count.sources++;
        if (bound <= BUDGET) { count.cannotFlip++; continue; }
        count.toLookAt++;
        look.push({ used: c.steps.used, repriced: charged, bound });
    }
}
used.sort((a, b) => a - b);
const at = (q) => used[Math.min(used.length - 1, Math.floor(q * used.length))] ?? null;
console.log(JSON.stringify({ ...count, steps: { median: at(0.5), p90: at(0.9), p99: at(0.99), max: at(1) }, look }, null, 2));
