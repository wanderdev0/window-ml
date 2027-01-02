// tests/test-shards.test.mjs — the CI unit-shard split (scripts/test-shards.mjs): the partition covers every test
// file once, weights and artifacts carry only what they need, and tests.yml runs four shards behind a gate that
// still reports the required `test (node 26)` check.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALL, GENRES } from "../scripts/test-genres.mjs";
import {
    DEFAULT_MS, SHARD_COUNT, SHARD_EXTRA_MS, UNLISTED_WARN_MS, WEIGHT_MIN_MS, WEIGHTS_PATH, buildWeights, fileSums, loadWeights, parseShard, partition, shardStart, slimTimings, slowestFirst, unlistedWarnings, weightOf,
} from "../scripts/test-shards.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = readFileSync(path.join(ROOT, ".github", "workflows", "tests.yml"), "utf8");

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

const flatten = (bins) => bins.flat();

// --- the partition: a deterministic, complete, disjoint split of ALL ---

test("the shards of ALL are disjoint and cover every file once, with no empty shard", () => {
    const bins = partition(ALL, SHARD_COUNT, loadWeights());
    assert.equal(bins.length, SHARD_COUNT);
    for (const b of bins) assert.ok(b.length > 0, "every shard runs something");
    const flat = flatten(bins);
    assert.equal(flat.length, ALL.length, "no file appears twice");
    assert.equal(new Set(flat).size, ALL.length, "no file appears twice");
    assert.deepEqual([...flat].sort(), [...ALL].sort(), "every file of ALL is in a shard");
});

test("the same file list and weights give the same partition every time", () => {
    const w = loadWeights();
    assert.deepEqual(partition(ALL, SHARD_COUNT, w), partition(ALL, SHARD_COUNT, w));
});

test("a file added on a branch (absent from the weights) lands in exactly one shard at that head", () => {
    const w = loadWeights();
    assert.equal(w.files["tests/zz-new-on-branch.test.mjs"], undefined);
    const withNew = [...ALL, "zz-new-on-branch.test.mjs"];
    const bins = partition(withNew, SHARD_COUNT, w);
    const flat = flatten(bins);
    assert.equal(flat.filter((f) => f === "zz-new-on-branch.test.mjs").length, 1, "the new file is in exactly one shard");
    assert.deepEqual([...flat].sort(), [...withNew].sort(), "and every other file is still in one shard");
});

test("a file deleted but still in the weights changes nothing but its own absence", () => {
    const w = loadWeights();
    const listed = Object.keys(w.files).map((k) => k.replace(/^tests\//, "")).find((f) => ALL.includes(f));
    assert.ok(listed, "some listed file is still in ALL");
    const remaining = ALL.filter((f) => f !== listed);
    const bins = partition(remaining, SHARD_COUNT, w);
    assert.ok(bins.every((b) => !b.includes(listed)), "the deleted file is in no shard");
    assert.deepEqual(flatten(bins).sort(), [...remaining].sort(), "every remaining file is in exactly one shard");
});

test("a genre run with --shard covers the genre exactly once, and only its files", () => {
    const w = loadWeights();
    for (const [name, g] of Object.entries(GENRES)) {
        const files = g.files;
        const flat = flatten(partition(files, SHARD_COUNT, w));
        assert.deepEqual([...flat].sort(), [...new Set(files)].sort(), `genre ${name}: every file once, nothing else`);
    }
});

test("heaviest first: a shard's total is within one heaviest file of the lightest shard's", () => {
    const w = loadWeights();
    const bins = partition(ALL, SHARD_COUNT, w);
    const sums = bins.map((b, i) => b.reduce((s, f) => s + weightOf(f, w), SHARD_EXTRA_MS[i]));
    const heaviest = Math.max(...ALL.map((f) => weightOf(f, w)));
    assert.ok(Math.max(...sums) - Math.min(...sums) <= heaviest, `shard sums ${sums.join(", ")} differ by more than ${heaviest} ms`);
});

test("the shards of ALL are even once shard 1's other steps are counted", () => {
    const w = loadWeights();
    const sums = partition(ALL, SHARD_COUNT, w).map((b, i) => b.reduce((s, f) => s + weightOf(f, w), SHARD_EXTRA_MS[i]));
    assert.ok(Math.max(...sums) <= Math.min(...sums) * 1.02, `shard totals ${sums.join(", ")} differ by more than 2%`);
});

test("only CI's split of a long list counts the extra steps: a short list or another shard count starts even", () => {
    const most = Math.max(...SHARD_EXTRA_MS);
    assert.deepEqual(shardStart(most * SHARD_COUNT + SHARD_COUNT, SHARD_COUNT), [...SHARD_EXTRA_MS]);
    assert.deepEqual(shardStart(most * SHARD_COUNT, SHARD_COUNT), new Array(SHARD_COUNT).fill(0), "an even share no larger than the extra");
    assert.deepEqual(shardStart(most * 100, SHARD_COUNT + 1), new Array(SHARD_COUNT + 1).fill(0));
    const few = partition(["a.test.mjs", "b.test.mjs", "c.test.mjs", "d.test.mjs"], SHARD_COUNT, { default: 2000, files: {} });
    assert.deepEqual(few, [["a.test.mjs"], ["b.test.mjs"], ["c.test.mjs"], ["d.test.mjs"]], "no shard of a short list is left empty");
});

test("the shard with extra time is the one whose job has steps of its own", () => {
    const own = [...jobBlock("unit-shard").matchAll(/if: .*matrix\.shard == (\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual([...new Set(own)], SHARD_EXTRA_MS.flatMap((ms, i) => (ms > 0 ? [i + 1] : [])));
    assert.equal(SHARD_EXTRA_MS.length, SHARD_COUNT);
});

test("slowestFirst: by measured weight, a file without one by the default, equal weights by name", () => {
    const w = { default: 2000, files: { "tests/slow.test.mjs": 9000, "tests/quick.test.mjs": 2100 } };
    const given = ["b.test.mjs", "quick.test.mjs", "a.test.mjs", "slow.test.mjs"];
    assert.deepEqual(slowestFirst(given, w), ["slow.test.mjs", "quick.test.mjs", "a.test.mjs", "b.test.mjs"]);
    assert.deepEqual(given[0], "b.test.mjs", "the list given is left as it was");
});

test("parseShard accepts i/n in range and refuses anything else", () => {
    assert.deepEqual(parseShard("1/3"), { index: 1, total: 3 });
    assert.deepEqual(parseShard("3/3"), { index: 3, total: 3 });
    assert.deepEqual(parseShard("2/2"), { index: 2, total: 2 });
    for (const bad of ["0/3", "4/3", "1/0", "-1/3", "a/3", "1", "1/3/2", "", null, undefined]) {
        assert.throws(() => parseShard(bad), `parseShard(${JSON.stringify(bad)}) should refuse`);
    }
});

// --- the weights file and the timing artifacts ---

test("weights: repo-relative tests/ paths mapping to positive ms, nothing else in the file", () => {
    const raw = JSON.parse(readFileSync(WEIGHTS_PATH, "utf8"));
    assert.deepEqual(Object.keys(raw).sort(), ["about", "default", "files"]);
    assert.equal(raw.default, DEFAULT_MS);
    assert.ok(typeof raw.about === "string" && raw.about.length > 0);
    for (const [f, ms] of Object.entries(raw.files)) {
        assert.match(f, /^tests\/[^/]+\.test\.(js|mjs)$/, `weight key ${f} is a repo-relative tests/ path`);
        assert.equal(typeof ms, "number", `weight of ${f} is a number`);
        assert.ok(Number.isFinite(ms) && ms >= WEIGHT_MIN_MS, `weight of ${f} is a finite ms at or above ${WEIGHT_MIN_MS}`);
    }
});

test("the timing artifact: one line per leaf test, file path, test name and ms, nothing else", () => {
    const reporter = [
        JSON.stringify({ k: "file", file: "/home/runner/work/window-ml/window-ml/tests/a.test.mjs", ms: 9000 }),
        JSON.stringify({ k: "test", file: "/home/runner/work/window-ml/window-ml/tests/a.test.mjs", name: "suite", ms: 5000, ok: true, nesting: 0, suite: true, first: true }),
        JSON.stringify({ k: "test", file: "/home/runner/work/window-ml/window-ml/tests/a.test.mjs", name: "a row", ms: 12.5, ok: true, nesting: 1, suite: false, first: false }),
        "not json",
    ].join("\n");
    const out = slimTimings(reporter, "/home/runner/work/window-ml/window-ml").trim().split("\n");
    assert.equal(out.length, 1, "the file row and the suite row are dropped");
    assert.deepEqual(JSON.parse(out[0]), { file: "tests/a.test.mjs", name: "a row", ms: 12.5 });
    assert.deepEqual(Object.keys(JSON.parse(out[0])), ["file", "name", "ms"]);
    assert.equal(slimTimings("", ROOT), "");
});

test("fileSums and buildWeights: sums per file per artifact, p90 across artifacts, under-min unlisted", () => {
    const art = (rows) => rows.map((r) => JSON.stringify(r)).join("\n");
    const abs = "/home/runner/work/window-ml/window-ml/tests/a.test.mjs";
    const t1 = art([{ file: abs, name: "one", ms: 100 }, { file: abs, name: "two", ms: 200 }, { file: "tests/b.test.mjs", name: "three", ms: 50 }]);
    const t2 = art([{ file: abs, name: "one", ms: 500 }, { file: "tests/b.test.mjs", name: "three", ms: 3000 }]);
    assert.deepEqual([...fileSums(t1)], [["tests/a.test.mjs", 300], ["tests/b.test.mjs", 50]]);
    const built = buildWeights([t1, t2], { minMs: 100, defaultMs: 777 });
    assert.equal(built.default, 777);
    assert.deepEqual(built.files, { "tests/a.test.mjs": 480, "tests/b.test.mjs": 2705 }, "p90 of [300, 500] and of [50, 3000]");
    assert.deepEqual(Object.keys(buildWeights([t1, t2])).sort(), ["about", "default", "files"]);
    assert.equal(buildWeights([t1, t2]).files["tests/b.test.mjs"], 2705, "2000 ms default floor: b is listed, a is not");
    assert.equal(buildWeights([t1, t2]).files["tests/a.test.mjs"], undefined);
});

test("buildWeights leaves out a harness that defines its importers' tests: it is no test file", () => {
    const rows = ["tests/some-ui-harness.mjs", "tests/a.test.mjs", "tests/b.test.js"].map((file) => JSON.stringify({ file, name: "a row", ms: 9000 }));
    assert.deepEqual(buildWeights([rows.join("\n")]).files, { "tests/a.test.mjs": 9000, "tests/b.test.js": 9000 });
});

test("unlistedWarnings names each long test file without a weight, longest first, and nothing else", () => {
    const row = (file, ms) => JSON.stringify({ file, name: `t ${ms}`, ms });
    const w = { default: 2000, files: { "tests/listed.test.mjs": 90_000 } };
    const text = [
        row("tests/listed.test.mjs", 300_000), row("tests/short.test.mjs", UNLISTED_WARN_MS - 1), row("tests/harness.mjs", 300_000),
        row("tests/sum.test.js", UNLISTED_WARN_MS / 2), row("tests/sum.test.js", UNLISTED_WARN_MS / 2), row("tests/long.test.mjs", 120_400),
    ].join("\n");
    assert.deepEqual(unlistedWarnings(text, w), [
        "tests/long.test.mjs took 120 s of test time and has no weight in tests/test-shard-weights.json: the shards counted it as 2 s.",
        "tests/sum.test.js took 60 s of test time and has no weight in tests/test-shard-weights.json: the shards counted it as 2 s.",
    ]);
    assert.deepEqual(unlistedWarnings("", w), []);
});

// --- tests.yml: the shards, the one typecheck, and the gate under the required name ---

test("the workflow is still named tests (merge-when-green gates on that name)", () => {
    assert.match(WORKFLOW, /^name: tests$/m);
});

test("every cache restore-keys is a prefix of its own step's key", () => {
    const steps = WORKFLOW.split(/\n(?=\s+- (?:name|uses|run):)/).filter((s) => /^\s+restore-keys:/m.test(s));
    assert.ok(steps.length >= 2, "found the cache steps");
    for (const step of steps) {
        const key = step.match(/^\s+key:\s*(\S.*)$/m)?.[1].trim();
        const restore = step.match(/^\s+restore-keys:\s*(\S.*)$/m)?.[1].trim();
        assert.ok(key && restore, "the cache step has a key and a restore-key");
        assert.ok(key.startsWith(restore), `restore-key ${restore} is a prefix of key ${key}`);
    }
});

test("unit-shard runs SHARD_COUNT shards, each its --shard=k/N slice, and uploads its timing file", () => {
    const job = jobBlock("unit-shard");
    assert.match(job, new RegExp(`shard: \\[${Array.from({ length: SHARD_COUNT }, (_, i) => i + 1).join(", ")}\\]`), "the matrix matches SHARD_COUNT");
    assert.match(job, new RegExp(`^\\s*- run: npm test -- --shard=\\$\\{\\{ matrix\\.shard \\}\\}/${SHARD_COUNT} --times-out=unit-times-\\$\\{\\{ matrix\\.shard \\}\\}\\.jsonl\\s*$`, "m"),
        "the run step itself passes --shard and --times-out, not only the failure-summary echo");
    assert.match(job, /name: unit-times-\$\{\{ matrix\.shard \}\}/);
    assert.match(job, /fail-fast: false/);
});

test("typecheck runs once in the unit work, in shard 1 beside the isolated-bundle suites", () => {
    const runs = WORKFLOW.split("\n").filter((l) => /^\s*-?\s*run: npm run typecheck\s*$/.test(l));
    assert.equal(runs.length, 1, "npm run typecheck appears once as a run step");
    assert.match(jobBlock("unit-shard"), /- name: Typecheck\n\s+if: matrix\.shard == 1\n\s+run: npm run typecheck/);
    assert.match(jobBlock("unit-shard"), /- name: The tools' suites against the isolated bundle\n\s+if: matrix\.shard == 1\n\s+run: node scripts\/test-isolated-bundle\.mjs/);
    assert.equal(WORKFLOW.includes("\n  unit-isolated-bundle:\n"), false, "the isolated-bundle job folds into shard 1");
});

test("the gate test (node 26) needs the unit work and requires success from it, not just non-failure", () => {
    const gate = jobBlock("test");
    assert.match(gate, /name: test \(node \$\{\{ matrix\.node \}\}\)/);
    assert.match(gate, /needs: \[changes, unit-shard\]/);
    assert.match(gate, /if: always\(\)/);
    assert.match(gate, /test "\$\{\{ needs\.changes\.result \}\}" = "success"/);
    assert.match(gate, /test "\$\{\{ needs\.unit-shard\.result \}\}" = "success"/);
    assert.doesNotMatch(gate, /unit-isolated-bundle/);
    assert.doesNotMatch(gate, /!=\s*"failure"/, "a skipped or cancelled job must fail the gate too");
    assert.match(gate, /needs\.changes\.outputs\.code/);
});

// --- the CLI and test.mjs's refusal paths, before any queue slot is taken ---

test("`test-shards.mjs list 1/4` prints exactly shard 1's files", () => {
    const out = execFileSync(process.execPath, [path.join(ROOT, "scripts", "test-shards.mjs"), "list", "1/4"], { cwd: ROOT, encoding: "utf8" });
    const printed = out.trim().split("\n").filter(Boolean).sort();
    assert.deepEqual(printed, [...partition(ALL, SHARD_COUNT, loadWeights())[0]].sort());
});

test("`test.mjs --shard=k/4` runs shard k's files and no other, for every k", () => {
    const bins = partition(ALL, SHARD_COUNT, loadWeights());
    const dir = mkdtempSync(path.join(os.tmpdir(), "wml-shard-probe-"));
    const probe = path.join(dir, "probe.cjs");
    writeFileSync(probe, [
        'const fs = require("node:fs");',
        'if (process.env.SHARD_PROBE_OUT && /run-test-files\\.mjs$/.test(process.argv[1] ?? "")) {',
        '    fs.writeFileSync(process.env.SHARD_PROBE_OUT, JSON.stringify(process.argv.slice(2)));',
        '    process.exit(0);',
        '}',
    ].join("\n"));
    try {
        for (let k = 1; k <= SHARD_COUNT; k++) {
            const out = path.join(dir, `shard-${k}.json`);
            const env = { ...process.env, TEST_SLOT: "off", NODE_OPTIONS: `--require ${probe}`, SHARD_PROBE_OUT: out };
            delete env.NODE_TEST_CONTEXT;
            const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test.mjs"), `--shard=${k}/${SHARD_COUNT}`, "--jobs", "3"], {
                cwd: ROOT, encoding: "utf8", timeout: 20000, env,
            });
            assert.equal(r.status, 0, `test.mjs --shard=${k}/${SHARD_COUNT} exited ${r.status}: ${r.stderr}`);
            assert.match(r.stdout, new RegExp(`shard ${k}/${SHARD_COUNT}`), `the run labels itself as shard ${k}`);
            const given = JSON.parse(readFileSync(out, "utf8"));
            assert.ok(given.includes("--jobs=3"), "the worker count reaches the runner");
            const ran = given.filter((a) => !a.startsWith("--")).map((f) => f.replace(/^tests\//, ""));
            assert.deepEqual([...ran].sort(), [...bins[k - 1]].sort(), `shard ${k} runs exactly its own files`);
            assert.deepEqual(ran, slowestFirst(bins[k - 1], loadWeights()), `shard ${k} gives its slowest files first`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("`test.mjs --times-out=<path>` writes only the slim {file, name, ms} leaf rows from a real run", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wml-times-out-"));
    try {
        const out = path.join(dir, "times.jsonl");
        const env = { ...process.env, TEST_SLOT: "off" };
        delete env.NODE_TEST_CONTEXT;
        const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test.mjs"), "--files", "node-pin.test.mjs", `--times-out=${out}`], {
            cwd: ROOT, encoding: "utf8", timeout: 30000, env,
        });
        assert.equal(r.status, 0, `test.mjs exited ${r.status}: ${r.stderr}`);
        const lines = readFileSync(out, "utf8").trim().split("\n").filter(Boolean);
        assert.ok(lines.length >= 1, "the written file has at least one leaf test row");
        for (const line of lines) {
            const row = JSON.parse(line);
            assert.deepEqual(Object.keys(row).sort(), ["file", "ms", "name"], "only file, name and ms");
            assert.equal(row.file, "tests/node-pin.test.mjs", "file is repo-relative");
            assert.equal(typeof row.name, "string");
            assert.ok(row.name.length > 0, "name is the leaf test's name");
            assert.ok(Number.isFinite(row.ms) && row.ms >= 0, "ms is a finite non-negative number");
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("test.mjs refuses a bad --shard, a missing --times-out value and --shard with --files before taking a slot", () => {
    // No CI, TEST_SLOT=off or inherited ticket: those make acquire() skip the queue silently and hide a refusal
    // that happened after it. A private TEST_SLOT_DIR keeps a moved refusal off the shared queue.
    const dir = mkdtempSync(path.join(os.tmpdir(), "wml-slot-refuse-"));
    const env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["CI", "GITHUB_ACTIONS", "TEST_SLOT", "TEST_SLOT_TICKET", "TEST_SLOT_JOBS", "NODE_TEST_CONTEXT"]) delete env[k];
    try {
        const run = (args) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "test.mjs"), ...args], { cwd: ROOT, encoding: "utf8", timeout: 20000, env });
        for (const args of [["--shard=0/3"], ["--shard=4/3"], ["--shard=x/3"], ["--shard"], ["--times-out"], ["--times-out="], ["--shard=1/3", "--files", "a.test.mjs"]]) {
            const r = run(args);
            assert.notEqual(r.status, 0, `${args.join(" ")} should be refused`);
            assert.match(r.stderr, /scripts\/test\.mjs:/, `${args.join(" ")} names the runner in the error`);
            assert.doesNotMatch(`${r.stdout}${r.stderr}`, /test-slot:/, `${args.join(" ")} refuses before the queue`);
            assert.deepEqual(readdirSync(dir), [], `${args.join(" ")} touches no queue state`);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
