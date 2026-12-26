#!/usr/bin/env node
// host-specs.mjs — which e2e specs need a real process host (`wmlhost`), and whether a run of them skipped any test.
//
//   node scripts/host-specs.mjs list             the specs, one path per line; exit 1 when there is none
//   node scripts/host-specs.mjs check <report>   exit 1 when Playwright's JSON report has a skipped test, or none that ran
//
// The e2e shards have no `wmlhost`, so these specs skip there and the run is still green. The HOST half of the `hub-host`
// job in .github/workflows/tests.yml has one: it runs this list, and a skip in it is a failure.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const E2E = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "tests", "e2e");

/** THE MARKER of a spec that needs the host: the `test.skip(!…)` line that names `wmlhost`, which is what hides it without one. */
export const HOST_MARKER = /^\s*test\.skip\(!\w+,.*wmlhost/im;

/** The specs that need the host, as paths from the repository's root, sorted. */
export function hostSpecs(dir = E2E) {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".spec.mjs") && HOST_MARKER.test(fs.readFileSync(path.join(dir, f), "utf8"))).sort().map((f) => `tests/e2e/${f}`);
}

/** What is wrong with a finished run of the host specs, from Playwright's JSON report; null when nothing is. */
export function reportProblem(report) {
    const { expected = 0, skipped = 0, flaky = 0 } = report?.stats ?? {};
    const titles = [];
    const walk = (suite, file) => {
        for (const s of suite.specs ?? []) if ((s.tests ?? []).some((t) => t.status === "skipped")) titles.push(`${suite.file ?? file}: ${s.title}`);
        for (const s of suite.suites ?? []) walk(s, suite.file ?? file);
    };
    for (const s of report?.suites ?? []) walk(s, s.file);
    if (skipped || titles.length) return `${skipped || titles.length} test(s) skipped, and this job has everything they need:\n${titles.map((t) => `  ${t}`).join("\n")}`;
    return expected + flaky > 0 ? null : "no test ran";
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [cmd, file, ...rest] = process.argv.slice(2);
    let problem = null;
    if (cmd === "list" && !file) {
        const specs = hostSpecs();
        if (specs.length) console.log(specs.join("\n")); else problem = "no spec carries the marker";
    } else if (cmd === "check" && file && !rest.length) {
        try { problem = reportProblem(JSON.parse(fs.readFileSync(file, "utf8"))); } catch (e) { problem = `cannot read the report: ${e.message}`; }
    } else problem = "usage: host-specs.mjs list | check <report.json>";
    if (problem) { console.error(`host-specs: ${problem}`); process.exitCode = 1; }
}
