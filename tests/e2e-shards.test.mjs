// tests/e2e-shards.test.mjs — the CI e2e-shard split (scripts/e2e-shards.mjs): the partition covers every spec file
// once, the weights and timing artifacts carry only what they need, and tests.yml hands each shard its files by
// time instead of Playwright's test-count `--shard`, behind a gate that still reports the required `e2e` check.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    DEFAULT_MS, SHARD_COUNT, WEIGHT_MIN_MS, WEIGHTS_PATH, buildWeights, compareOutcomes, coverage, fileSums, gitSpecFiles, loadWeights, outcomes, partition, specFiles, specKey, times, weightOf,
} from "../scripts/e2e-shards.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = readFileSync(path.join(ROOT, ".github", "workflows", "tests.yml"), "utf8");
const SPECS = specFiles();

/** One job's YAML block from tests.yml (`  <name>:` up to the next job or top-level comment at that indent). */
function jobBlock(name) {
    const lines = WORKFLOW.split("\n");
    const start = lines.findIndex((l) => l === `  ${name}:`);
    assert.notEqual(start, -1, `tests.yml has a job named ${name}`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        if (/^  [\w-]+:$/.test(lines[i]) || /^  #/.test(lines[i])) { end = i; break; }
    }
    return lines.slice(start, end).join("\n");
}

/** One named step's text inside a job block (`      - name: <name>` up to the next `      - ` or comment). */
function stepBlock(job, name) {
    const lines = job.split("\n");
    const start = lines.findIndex((l) => l === `      - name: ${name}`);
    assert.notEqual(start, -1, `the job has a step named ${name}`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        if (/^      - /.test(lines[i]) || /^      #/.test(lines[i])) { end = i; break; }
    }
    return lines.slice(start, end).join("\n");
}

const flatten = (bins) => bins.flat();

// --- the partition: a deterministic, complete, disjoint split of the real spec files ---

test("specFiles finds every Playwright spec under tests/e2e, repo-relative and sorted", () => {
    assert.ok(SPECS.length > 50, `found ${SPECS.length} spec files`);
    for (const f of SPECS) assert.match(f, /^tests\/e2e\/(?:.+\/)?[^/]+\.spec\.mjs$/, `${f} is a repo-relative tests/e2e/ spec path`);
    assert.deepEqual(SPECS, [...SPECS].sort(), "sorted");
    assert.ok(SPECS.includes("tests/e2e/resource-panel.spec.mjs"), "a known spec is listed");
});

test("every spec file name is plain [a-z0-9._-], so Playwright's regex file filter matches it literally", () => {
    for (const f of SPECS) assert.match(path.posix.basename(f), /^[a-z0-9._-]+$/, `${f} has no regex metacharacter besides the dot`);
});

test("the shards of specFiles are disjoint and cover every spec once, with no empty shard", () => {
    const bins = partition(SPECS, SHARD_COUNT, loadWeights());
    assert.equal(bins.length, SHARD_COUNT);
    for (const b of bins) assert.ok(b.length > 0, "every shard runs something");
    const flat = flatten(bins);
    assert.equal(flat.length, SPECS.length, "no spec appears twice");
    assert.equal(new Set(flat).size, SPECS.length, "no spec appears twice");
    assert.deepEqual([...flat].sort(), [...SPECS].sort(), "every spec is in a shard");
});

test("the same file list and weights give the same partition every time", () => {
    const w = loadWeights();
    assert.deepEqual(partition(SPECS, SHARD_COUNT, w), partition(SPECS, SHARD_COUNT, w));
});

test("a spec added on a branch (absent from the weights) lands in exactly one shard at the default weight", () => {
    const w = loadWeights();
    const fresh = "tests/e2e/zz-new-on-branch.spec.mjs";
    assert.equal(w.files[fresh], undefined);
    assert.equal(weightOf(fresh, w), DEFAULT_MS);
    const withNew = [...SPECS, fresh];
    const bins = partition(withNew, SHARD_COUNT, w);
    const flat = flatten(bins);
    assert.equal(flat.filter((f) => f === fresh).length, 1, "the new spec is in exactly one shard");
    assert.deepEqual([...flat].sort(), [...withNew].sort(), "and every other spec is still in one shard");
});

test("a spec deleted but still in the weights changes nothing but its own absence", () => {
    const w = loadWeights();
    const listed = Object.keys(w.files).find((k) => SPECS.includes(k));
    assert.ok(listed, "some listed spec is still on disk");
    const remaining = SPECS.filter((f) => f !== listed);
    const bins = partition(remaining, SHARD_COUNT, w);
    assert.ok(bins.every((b) => !b.includes(listed)), "the deleted spec is in no shard");
    assert.deepEqual(flatten(bins).sort(), [...remaining].sort(), "every remaining spec is in exactly one shard");
});

test("heaviest first: a shard's total is within one heaviest spec of the lightest shard's", () => {
    const w = loadWeights();
    const bins = partition(SPECS, SHARD_COUNT, w);
    const sums = bins.map((b) => b.reduce((s, f) => s + weightOf(f, w), 0));
    const heaviest = Math.max(...SPECS.map((f) => weightOf(f, w)));
    assert.ok(Math.max(...sums) - Math.min(...sums) <= heaviest, `shard sums ${sums.join(", ")} differ by more than ${heaviest} ms`);
});

test("weights decide the split: a 8, b 5, c 4, d 3 over two shards gives [a, d] and [b, c]", () => {
    const w = { default: 100, files: { "tests/e2e/a.spec.mjs": 8, "tests/e2e/b.spec.mjs": 5, "tests/e2e/c.spec.mjs": 4, "tests/e2e/d.spec.mjs": 3 } };
    const files = ["tests/e2e/a.spec.mjs", "tests/e2e/b.spec.mjs", "tests/e2e/c.spec.mjs", "tests/e2e/d.spec.mjs"];
    assert.deepEqual(partition(files, 2, w), [
        ["tests/e2e/a.spec.mjs", "tests/e2e/d.spec.mjs"],
        ["tests/e2e/b.spec.mjs", "tests/e2e/c.spec.mjs"],
    ]);
});

test("partition accepts bare spec names and normalizes paths to tests/e2e/ keys", () => {
    assert.equal(specKey("a.spec.mjs"), "tests/e2e/a.spec.mjs");
    assert.equal(specKey("e2e/a.spec.mjs"), "tests/e2e/a.spec.mjs");
    assert.equal(specKey("./tests/e2e/a.spec.mjs"), "tests/e2e/a.spec.mjs");
    assert.equal(specKey("/home/runner/work/window-ml/window-ml/tests/e2e/a.spec.mjs"), "tests/e2e/a.spec.mjs");
    const w = { default: 10, files: { "tests/e2e/big.spec.mjs": 100 } };
    assert.deepEqual(partition(["small.spec.mjs", "tests/e2e/big.spec.mjs"], 2, w), [["tests/e2e/big.spec.mjs"], ["tests/e2e/small.spec.mjs"]]);
});

test("coverage names a spec on disk that is in no shard's list, one in two shards, and one listed but missing", () => {
    const disk = ["tests/e2e/a.spec.mjs", "tests/e2e/b.spec.mjs", "tests/e2e/new.spec.mjs"];
    const bins = [["tests/e2e/a.spec.mjs", "tests/e2e/gone.spec.mjs"], ["tests/e2e/b.spec.mjs", "tests/e2e/b.spec.mjs"]];
    assert.deepEqual(coverage(disk, bins), {
        missing: ["tests/e2e/new.spec.mjs"],
        duplicate: ["tests/e2e/b.spec.mjs"],
        absent: ["tests/e2e/gone.spec.mjs"],
    });
    const w = loadWeights();
    const real = partition(SPECS, SHARD_COUNT, w);
    assert.deepEqual(coverage(SPECS, real), { missing: [], duplicate: [], absent: [] }, "the real split covers the real spec files");
    const withNew = [...SPECS, "tests/e2e/zz-new.spec.mjs"];
    assert.deepEqual(coverage(withNew, partition(withNew, SHARD_COUNT, w)), { missing: [], duplicate: [], absent: [] }, "a new spec is covered too");
    assert.deepEqual(coverage(withNew, real).missing, ["tests/e2e/zz-new.spec.mjs"], "the old lists do not cover a spec added since");
});

test("`e2e-shards.mjs check` passes on the real tree and reports every spec's shard count", () => {
    const ok = execFileSync(process.execPath, [path.join(ROOT, "scripts", "e2e-shards.mjs"), "check"], { cwd: ROOT, encoding: "utf8" });
    assert.match(ok, new RegExp(`e2e-shards: ${gitSpecFiles().length} spec file\\(s\\) in ${SHARD_COUNT} shards`));
    assert.deepEqual(gitSpecFiles(), SPECS, "git's tracked spec files and the walk agree on the real tree");
});

test("`e2e-shards.mjs check` exits non-zero and names a tracked spec that no shard's list covers", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "e2e-shards-check-"));
    try {
        execFileSync("git", ["init", "-q"], { cwd: tmp });
        mkdirSync(path.join(tmp, "tests", "e2e"), { recursive: true });
        writeFileSync(path.join(tmp, "tests", "e2e", "a.spec.mjs"), "");
        writeFileSync(path.join(tmp, "tests", "e2e", "b.spec.mjs"), "");
        execFileSync("git", ["add", "tests/e2e/a.spec.mjs", "tests/e2e/b.spec.mjs"], { cwd: tmp });
        rmSync(path.join(tmp, "tests", "e2e", "b.spec.mjs"));
        let err;
        try {
            execFileSync(process.execPath, [path.join(ROOT, "scripts", "e2e-shards.mjs"), "check", tmp], { cwd: ROOT, encoding: "utf8" });
        } catch (e) {
            err = e;
        }
        assert.ok(err, "check exits non-zero");
        assert.equal(err.status, 1);
        assert.match(String(err.stderr), /spec file\(s\) in no shard: tests\/e2e\/b\.spec\.mjs/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

// --- the weights file and the timing artifacts ---

test("weights: repo-relative tests/e2e/ spec paths mapping to positive ms, nothing else in the file", () => {
    const raw = JSON.parse(readFileSync(WEIGHTS_PATH, "utf8"));
    assert.deepEqual(Object.keys(raw).sort(), ["about", "default", "files"]);
    assert.equal(raw.default, DEFAULT_MS);
    assert.ok(typeof raw.about === "string" && raw.about.includes("e2e-times-*/*.jsonl"), "the refresh command's glob matches the downloaded folders");
    for (const [f, ms] of Object.entries(raw.files)) {
        assert.match(f, /^tests\/e2e\/(?:.+\/)?[^/]+\.spec\.mjs$/, `weight key ${f} is a repo-relative tests/e2e/ spec path`);
        assert.equal(typeof ms, "number", `weight of ${f} is a number`);
        assert.ok(Number.isFinite(ms) && ms >= WEIGHT_MIN_MS, `weight of ${f} is a finite ms at or above ${WEIGHT_MIN_MS}`);
    }
});

test("times: Playwright's JSON report becomes one {file, ms} line per spec, retry attempts summed, nested suites included", () => {
    const report = {
        config: { rootDir: "/home/runner/work/window-ml/window-ml" },
        suites: [
            {
                title: "tests/e2e/a.spec.mjs",
                file: "tests/e2e/a.spec.mjs",
                specs: [
                    { title: "t1", file: "tests/e2e/a.spec.mjs", tests: [{ results: [{ status: "passed", duration: 1200.4 }] }] },
                    { title: "t2", file: "tests/e2e/a.spec.mjs", tests: [{ results: [{ status: "failed", duration: 500 }, { status: "passed", duration: 700, retry: 1 }] }] },
                ],
                suites: [
                    {
                        title: "group",
                        file: "tests/e2e/a.spec.mjs",
                        specs: [{ title: "t3", file: "tests/e2e/a.spec.mjs", tests: [{ results: [{ status: "passed", duration: 300 }] }] }],
                    },
                ],
            },
            {
                title: "tests/e2e/b.spec.mjs",
                file: "tests/e2e/b.spec.mjs",
                specs: [{ title: "t1", file: "tests/e2e/b.spec.mjs", tests: [{ results: [{ status: "skipped", duration: 0 }] }] }],
            },
            { title: "tests/e2e/bad.spec.mjs", file: "tests/e2e/bad.spec.mjs", specs: [] },
        ],
        errors: [],
        stats: { expected: 3, skipped: 1, unexpected: 0, flaky: 1 },
    };
    const out = times(JSON.stringify(report));
    const rows = out.trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(rows, [
        { file: "tests/e2e/a.spec.mjs", ms: 2700 },
        { file: "tests/e2e/b.spec.mjs", ms: 0 },
    ]);
    for (const r of rows) assert.deepEqual(Object.keys(r), ["file", "ms"], "only file and ms on a row");
    assert.equal(out.endsWith("\n"), true);
    assert.equal(times(JSON.stringify({ suites: [] })), "", "no specs, no lines");
});

test("fileSums and buildWeights: sums per spec per artifact, p90 across artifacts, under-min unlisted", () => {
    const art = (rows) => rows.map((r) => JSON.stringify(r)).join("\n");
    const abs = "/home/runner/work/window-ml/window-ml/tests/e2e/a.spec.mjs";
    const t1 = art([{ file: abs, ms: 100 }, { file: "tests/e2e/b.spec.mjs", ms: 50 }]);
    const t2 = art([{ file: abs, ms: 500 }, { file: "tests/e2e/b.spec.mjs", ms: 6000 }, { file: "tests/e2e/b.spec.mjs", ms: 10 }]);
    assert.deepEqual([...fileSums(t1)], [["tests/e2e/a.spec.mjs", 100], ["tests/e2e/b.spec.mjs", 50]]);
    assert.deepEqual([...fileSums(t2)], [["tests/e2e/a.spec.mjs", 500], ["tests/e2e/b.spec.mjs", 6010]]);
    const built = buildWeights([t1, t2], { minMs: 100, defaultMs: 777 });
    assert.equal(built.default, 777);
    assert.deepEqual(built.files, { "tests/e2e/a.spec.mjs": 460, "tests/e2e/b.spec.mjs": 5414 }, "p90 of [100, 500] and of [50, 6010]");
    assert.deepEqual(Object.keys(buildWeights([t1, t2])).sort(), ["about", "default", "files"]);
    const floor = buildWeights([t1, t2]);
    assert.equal(floor.files["tests/e2e/b.spec.mjs"], 5414, "5000 ms default floor: b is listed, a is not");
    assert.equal(floor.files["tests/e2e/a.spec.mjs"], undefined);
});

// --- tests.yml: the time-balanced shards, their timing artifacts, and the gate ---

test("the workflow is still named tests (merge-when-green gates on that name)", () => {
    assert.match(WORKFLOW, /^name: tests$/m);
});

test("e2e-shard runs SHARD_COUNT shards, each handed its file list from e2e-shards.mjs, not Playwright's --shard", () => {
    const job = jobBlock("e2e-shard");
    assert.match(job, new RegExp(`shard: \\[${Array.from({ length: SHARD_COUNT }, (_, i) => i + 1).join(", ")}\\]`), "the matrix matches SHARD_COUNT");
    assert.match(job, new RegExp(`name: e2e \\(\\$\\{\\{ matrix\\.shard \\}\\}/${SHARD_COUNT}\\)`), "the job name matches SHARD_COUNT");
    assert.match(job, /fail-fast: false/);
    const check = stepBlock(job, "Every spec file is in exactly one shard");
    assert.match(check, /run: node scripts\/e2e-shards\.mjs check\s*$/m, "the job runs check before Playwright");
    assert.ok(job.indexOf("- name: Every spec file is in exactly one shard") < job.indexOf("- name: Run E2E"), "the check runs before the tests");
    const run = stepBlock(job, "Run E2E");
    assert.match(run, /\$\{\{ matrix\.shard \}\}\/4\)/, "the step asks e2e-shards.mjs for this shard");
    assert.match(run, /node scripts\/e2e-shards\.mjs list \$\{\{ matrix\.shard \}\}\/4/, "the list command is the source of the files");
    assert.match(run, /mapfile -t files/, "the files are read into a bash array");
    assert.match(run, /--reporter=list,json/, "the list reporter and the JSON report are both on (the JSON feeds the weights)");
    assert.match(run, /--reporter=list,json "\$\{files\[@\]\}"/, "every listed file is passed to Playwright");
    assert.match(run, /test -n "\$files"/, "an empty list fails the step before mapfile makes one empty element");
    assert.match(run, /PLAYWRIGHT_JSON_OUTPUT_NAME: e2e-report\.json/, "the JSON report goes to a known file");
    assert.doesNotMatch(job, /--shard=/, "Playwright's test-count sharding is gone");
});

test("each e2e shard uploads its spec times, and the failure artifacts stay", () => {
    const job = jobBlock("e2e-shard");
    const extract = stepBlock(job, "Extract spec times");
    assert.match(extract, /node scripts\/e2e-shards\.mjs times e2e-report\.json > e2e-times-\$\{\{ matrix\.shard \}\}\.jsonl/);
    assert.match(extract, /if: always\(\)/, "written even when a test failed");
    assert.match(job, /name: e2e-times-\$\{\{ matrix\.shard \}\}/);
    assert.match(job, /name: e2e-results-\$\{\{ matrix\.shard \}\}/);
});

test("the e2e gate needs e2e-shard and requires success from it, not just non-failure", () => {
    const gate = jobBlock("e2e");
    assert.match(gate, /needs: \[changes, e2e-shard\]/);
    assert.match(gate, /if: always\(\)/);
    assert.match(gate, /test "\$\{\{ needs\.e2e-shard\.result \}\}" = "success"/);
    assert.doesNotMatch(gate, /!=\s*"failure"/, "a skipped or cancelled shard must fail the gate too");
    assert.match(gate, /needs\.changes\.outputs\.code/);
});

// --- comparing one shard's run in two logs ---

const CI_LOG = [
    "2026-12-26T05:41:20.4853846Z   ✓    1 tests/e2e/a.spec.mjs:50:1 › opens › and closes (1.0s)",
    "2026-12-26T05:41:21.0531227Z   ✘    2 tests/e2e/a.spec.mjs:81:1 › slow one (30.0s)",
    "2026-12-26T05:41:22.0531227Z   ✓    3 tests/e2e/a.spec.mjs:81:1 › slow one (retry #1) (553ms)",
    "2026-12-26T05:41:23.0531227Z   -    4 tests/e2e/b.spec.mjs:9:10 › needs a key",
    "2026-12-26T05:41:24.0531227Z some page said ✓ 5 of 6",
    "2026-12-26T05:54:46.3712475Z   1 passed (13.6m)",
].join("\n");

test("outcomes reads CI's timestamped log and a coloured raw one alike", () => {
    const want = { "tests/e2e/a.spec.mjs:50:1 opens › and closes": "passed", "tests/e2e/a.spec.mjs:81:1 slow one": "flaky", "tests/e2e/b.spec.mjs:9:10 needs a key": "skipped" };
    assert.deepEqual(Object.fromEntries(outcomes(CI_LOG)), want);
    const raw = CI_LOG.replace(/^\S+Z/gm, "").replaceAll("✓", "\x1b[32m✓\x1b[39m");
    assert.deepEqual(Object.fromEntries(outcomes(raw)), want);
    assert.equal(outcomes("  ✘  1 tests/e2e/a.spec.mjs:1:1 › t (1s)\n  ✘  2 tests/e2e/a.spec.mjs:1:1 › t (retry #1) (1s)\n").get("tests/e2e/a.spec.mjs:1:1 t"), "failed");
});

test("compareOutcomes names each kind of difference, and nothing when the runs agree", () => {
    const none = { onlyCi: [], onlyBox: [], skipped: [], failed: [], passed: [], retried: [] };
    const m = (o) => new Map(Object.entries(o));
    const ci = { a: "passed", b: "flaky", c: "skipped", d: "passed" };
    assert.deepEqual(compareOutcomes(m(ci), m(ci)), none);
    assert.deepEqual(compareOutcomes(m(ci), m({ ...ci, b: "passed" })), none, "a retry in CI alone is no finding");
    assert.deepEqual(compareOutcomes(m(ci), m({ a: "flaky", b: "failed", c: "passed", e: "failed" })), { onlyCi: ["d"], onlyBox: ["e"], skipped: ["c"], failed: ["b", "e"], passed: [], retried: ["a"] });
});

test("a test.fail() row, marked as a failure in both logs, is no difference; one that passes on the box is", () => {
    const log = CI_LOG.replace("✓    1", "✘    1"), key = "tests/e2e/a.spec.mjs:50:1 opens › and closes";
    assert.equal(outcomes(log).get(key), "failed");
    assert.ok(Object.values(compareOutcomes(outcomes(log), outcomes(log))).every((l) => !l.length));
    const diff = compareOutcomes(outcomes(log), outcomes(CI_LOG));
    assert.deepEqual([diff.failed, diff.passed], [[], [key]]);
});

// --- the CLI ---

test("`e2e-shards.mjs compare` exits 0 on agreement, 1 on a difference and 2 when a log holds no tests", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "e2e-compare-"));
    try {
        const file = (name, text) => { const p = path.join(dir, name); writeFileSync(p, text); return p; };
        const ci = file("ci.log", CI_LOG), late = file("late.log", CI_LOG.replace("✓    1", "✘    1")), empty = file("empty.log", "npm error\n");
        const run = (...args) => {
            try { return { code: 0, out: execFileSync(process.execPath, [path.join(ROOT, "scripts", "e2e-shards.mjs"), "compare", ...args], { cwd: ROOT, encoding: "utf8", stdio: "pipe" }) }; }
            catch (e) { return { code: e.status, out: e.stdout + e.stderr }; }
        };
        assert.equal(run(ci, ci).code, 0);
        const red = run(ci, late);
        assert.equal(red.code, 1);
        assert.match(red.out, /failed on the box, not in CI: 1\n {2}tests\/e2e\/a\.spec\.mjs:50:1 opens › and closes\n/);
        for (const args of [[ci, empty], [empty, ci], [ci]]) assert.equal(run(...args).code, 2);
        assert.match(run(ci, empty).out, /nothing was compared/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("`e2e-shards.mjs list 1/4` prints exactly shard 1's specs", () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "e2e-shards.mjs"), "list", "1/4"], { cwd: ROOT, encoding: "utf8" });
    const printed = out.trim().split("\n").filter(Boolean).sort();
    assert.deepEqual(printed, [...partition(SPECS, SHARD_COUNT, loadWeights())[0]].sort());
});
