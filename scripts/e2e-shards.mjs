// e2e-shards.mjs — the CI Playwright suite's shard partition: a deterministic, time-balanced split of the spec files.
//
// CI runs the e2e suite as one job per shard (`.github/workflows/tests.yml`, `e2e (k/4)`), and each job runs
// `node scripts/e2e-shards.mjs list k/4` and hands those files to Playwright. Playwright's own `--shard` splits by
// test count, not by time: the four shards came out 9 to 39 worker-minutes apart and the slowest set the wall time.
// The split lives here, not in the workflow or in a hand-kept file table, so it is importable by tests and by the
// refresh tool: per-file weights come from `tests/e2e-shard-weights.json` (CI milliseconds summed over a spec's
// tests), and every spec not listed takes `default`, so a spec added on a branch lands in exactly one shard with no
// edit. Longest-processing-time first: heaviest spec first, each to the shard with the smallest total, ties to the
// lowest shard index — the same partition from every caller. A spec stays whole on one shard, so a spec pinned with
// `test.describe.configure({ mode: "default" })` still runs serially on that shard.
//
//   node scripts/e2e-shards.mjs list 1/4                    # the repo-relative spec files in shard 1 of 4
//   node scripts/e2e-shards.mjs check                       # every git-tracked spec is in exactly one shard (CI runs it)
//   node scripts/e2e-shards.mjs times e2e-report.json       # Playwright's JSON report -> the timing artifact (JSONL)
//   node scripts/e2e-shards.mjs build e2e-times-*/*.jsonl   # rewrite tests/e2e-shard-weights.json from artifacts
//   node scripts/e2e-shards.mjs compare <ci.log> <box.log>  # the same shard's tests in two logs: what differs
//
// Refresh the weights from main's artifacts: `gh run download <run> -p 'e2e-times-*'` pulls the shards into
// `e2e-times-<shard>/e2e-times-<shard>.jsonl` folders; for several runs give each its own `-D <dir>` and pass
// `<dir>/e2e-times-*/*.jsonl` to `build`.
//
// A timing file is the JSONL `times` writes for one shard job: `{"file","ms"}` per spec, repo-relative, nothing
// else. `build` sums each spec's ms per timing file and takes the p90 across the timing files of the runs given;
// only specs at or above `WEIGHT_MIN_MS` are listed.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseShard } from "./test-shards.mjs";
import { percentile } from "./test-times.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const E2E_DIR = path.join(ROOT, "tests", "e2e");
export const WEIGHTS_PATH = path.join(ROOT, "tests", "e2e-shard-weights.json");

/** The shard count the workflow's `e2e-shard` matrix runs; tests/e2e-shards.test.mjs holds tests.yml to it. */
export const SHARD_COUNT = 4;

/** A spec whose measured p90 is below this is left out of the weights and takes `default`. */
export const WEIGHT_MIN_MS = 5000;

/** The weight of a spec not listed in the weights (about the average unlisted spec on CI: ~5 s). */
export const DEFAULT_MS = 5000;

/** A spec's key in the weights: repo-relative posix, `tests/e2e/<name>.spec.mjs`. */
export function specKey(file) {
    let f = String(file).replaceAll("\\", "/");
    if (path.isAbsolute(f)) {
        const at = f.lastIndexOf("/tests/e2e/");
        f = at !== -1 ? f.slice(at + 1) : path.relative(ROOT, f).split(path.sep).join("/");
    }
    f = f.replace(/^\.\//, "");
    if (f.startsWith("tests/e2e/") || f.startsWith("tests/")) return f;
    if (f.startsWith("e2e/")) return `tests/${f}`;
    return f.includes("/") ? f : `tests/e2e/${f}`;
}

/**
 * Every spec file Playwright's config runs (`tests/e2e`, recursively, `*.spec.mjs`), repo-relative, sorted.
 *
 * @param {string} [dir] folder to walk
 * @returns {string[]}
 */
export function specFiles(dir = E2E_DIR, prefix = "tests/e2e") {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) out.push(...specFiles(path.join(dir, entry.name), `${prefix}/${entry.name}`));
        else if (entry.isFile() && entry.name.endsWith(".spec.mjs")) out.push(`${prefix}/${entry.name}`);
    }
    return out.sort();
}

/**
 * The spec files git tracks under tests/e2e — the on-disk side of `check`, independent of `specFiles`' walk, so a
 * spec the walk misses (a new folder, a filter) is still seen and reported. Git's `*` crosses folders.
 *
 * @param {string} [root] repository root
 * @returns {string[]} repo-relative spec paths, sorted
 */
export function gitSpecFiles(root = ROOT) {
    const out = execFileSync("git", ["ls-files", "-z", "--", "tests/e2e/*.spec.mjs"], { cwd: root, encoding: "utf8" });
    return [...new Set(out.split("\0").filter(Boolean).map(specKey))].sort();
}

/**
 * Read the weights file.
 *
 * @param {string} [file] path to a weights JSON file
 * @returns {{default: number, files: Record<string, number>}}
 */
export function loadWeights(file = WEIGHTS_PATH) {
    const json = JSON.parse(readFileSync(file, "utf8"));
    const weights = { default: Number(json.default), files: {} };
    if (!Number.isFinite(weights.default) || weights.default <= 0) throw new Error(`${file}: default must be a positive number`);
    for (const [f, ms] of Object.entries(json.files ?? {})) {
        if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) throw new Error(`${file}: weight of ${f} must be a positive number`);
        weights.files[specKey(f)] = ms;
    }
    return weights;
}

/** The weight of one spec: its listed weight, or the default when it is absent from the weights. */
export function weightOf(file, weights) {
    const ms = weights.files[specKey(file)];
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : weights.default;
}

/**
 * Split `files` into `total` disjoint, deterministic, time-balanced shards (longest-processing-time first).
 *
 * @param {string[]} files repo-relative spec paths
 * @param {number} total number of shards
 * @param {{default: number, files: Record<string, number>}} [weights]
 * @returns {string[][]} one array per shard, index 0 being shard 1
 */
export function partition(files, total, weights = loadWeights()) {
    if (!Number.isInteger(total) || total < 1) throw new Error(`partition: total must be a positive integer, got ${total}`);
    const sums = new Array(total).fill(0);
    const bins = Array.from({ length: total }, () => []);
    const ordered = [...new Set(files.map(specKey))].sort((a, b) => {
        const d = weightOf(b, weights) - weightOf(a, weights);
        if (d !== 0) return d;
        return a < b ? -1 : a > b ? 1 : 0;
    });
    for (const f of ordered) {
        let i = 0;
        for (let j = 1; j < total; j++) if (sums[j] < sums[i]) i = j;
        bins[i].push(f);
        sums[i] += weightOf(f, weights);
    }
    return bins;
}

/**
 * Check the shard lists against the spec files on disk: a spec file in no shard would never run, one in two
 * shards would run twice, and a list naming a file that is not there would fail Playwright.
 *
 * @param {string[]} onDisk spec files on disk under tests/e2e (`gitSpecFiles` for the CLI)
 * @param {string[][]} bins the shard lists (`partition`)
 * @returns {{missing: string[], duplicate: string[], absent: string[]}}
 */
export function coverage(onDisk, bins) {
    const seen = new Map();
    for (const b of bins) for (const f of b) seen.set(f, (seen.get(f) ?? 0) + 1);
    const disk = new Set(onDisk.map(specKey));
    return {
        missing: [...disk].filter((f) => !seen.has(f)).sort(),
        duplicate: [...seen].filter(([, n]) => n > 1).map(([f]) => f).sort(),
        absent: [...seen.keys()].filter((f) => !disk.has(f)).sort(),
    };
}

/**
 * The timing artifact from Playwright's JSON report (`--reporter=json`): one line per spec file that ran,
 * `{"file","ms"}`, repo-relative — no other field. `ms` is the sum of every attempted result's duration, so a
 * test that was retried counts both attempts.
 *
 * @param {string} text the JSON report
 * @returns {string} the artifact's JSONL, empty when no spec ran
 */
export function times(text) {
    const report = JSON.parse(text);
    const per = new Map();
    const walk = (suite, inherited) => {
        const file = suite.file ? specKey(suite.file) : inherited;
        for (const spec of suite.specs ?? []) {
            const f = spec.file ? specKey(spec.file) : file;
            let ms = 0;
            for (const t of spec.tests ?? []) {
                for (const r of t.results ?? []) {
                    if (typeof r.duration === "number" && Number.isFinite(r.duration) && r.duration > 0) ms += r.duration;
                }
            }
            per.set(f, (per.get(f) ?? 0) + ms);
        }
        for (const child of suite.suites ?? []) walk(child, file);
    };
    for (const suite of report.suites ?? []) walk(suite, undefined);
    const lines = [...per.keys()].sort().map((f) => JSON.stringify({ file: f, ms: Math.round(per.get(f)) }));
    return lines.join("\n") + (lines.length ? "\n" : "");
}

/**
 * Sum each spec's milliseconds within one timing file (`e2e-shards.mjs times`).
 *
 * @param {string} text the timing file's JSONL
 * @returns {Map<string, number>} repo-relative spec path -> ms in this shard
 */
export function fileSums(text) {
    const out = new Map();
    for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        if (!r || typeof r.file !== "string" || typeof r.ms !== "number" || !Number.isFinite(r.ms)) continue;
        const f = specKey(r.file);
        out.set(f, (out.get(f) ?? 0) + r.ms);
    }
    return out;
}

/**
 * Build the weights object from timing files: p90 across files of each spec's summed ms, specs at or above
 * `minMs` listed, the rest unlisted (they take `default`).
 *
 * @param {string[]} texts contents of timing files (one per run/shard)
 * @param {{minMs?: number, defaultMs?: number}} [opts]
 * @returns {{about: string, default: number, files: Record<string, number>}}
 */
export function buildWeights(texts, { minMs = WEIGHT_MIN_MS, defaultMs = DEFAULT_MS } = {}) {
    const seen = new Map();
    for (const text of texts) {
        for (const [f, ms] of fileSums(text)) (seen.get(f) ?? seen.set(f, []).get(f)).push(ms);
    }
    const files = {};
    for (const f of [...seen.keys()].sort()) {
        const ms = Math.round(percentile(seen.get(f), 0.9));
        if (ms >= minMs) files[f] = ms;
    }
    return {
        about: `sum of a spec's test ms per CI run, p90 across the runs given to \`node scripts/e2e-shards.mjs build\`; specs under ${minMs} ms are unlisted and weigh \`default\`. Refresh from main: gh run download <run> -p 'e2e-times-*' (each shard lands in e2e-times-<shard>/e2e-times-<shard>.jsonl; for several runs give each its own -D <dir>), then node scripts/e2e-shards.mjs build e2e-times-*/*.jsonl`,
        default: defaultMs,
        files,
    };
}

/**
 * Each test's outcome in a Playwright list-reporter log (a CI job log with its timestamps, or a raw one): `passed`,
 * `flaky` (passed after a failed attempt), `failed` or `skipped`, keyed `file:line:column title`. A `test.fail()` test
 * that failed as expected reads `failed` too: the log marks it like any other failure.
 *
 * @param {string} text the log
 * @returns {Map<string, string>}
 */
export function outcomes(text) {
    const out = new Map();
    for (const raw of String(text).replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").split(/\r?\n/)) {
        const m = /^(?:\d{4}-\d\d-\d\dT\S+Z)?\s*(✓|✘|ok|x|-)\s+\d+ (?:\[[^\]]+\] › )?(\S+\.spec\.mjs:\d+:\d+) › (.*)$/.exec(raw);
        if (!m) continue;
        const title = m[3].replace(/ \([\d.]+(?:ms|s|m|h)\)\s*$/, "").replace(/ \(retry #\d+\)\s*$/, "").trimEnd();
        const key = `${specKey(m[2])} ${title}`;
        if (m[1] === "-") out.set(key, "skipped");
        else if (m[1] === "✓" || m[1] === "ok") out.set(key, ["failed", "flaky"].includes(out.get(key)) ? "flaky" : "passed");
        else out.set(key, "failed");
    }
    return out;
}

/**
 * How one shard's run on the box differs from CI's at the same commit, by test name.
 *
 * @param {Map<string, string>} ci {@link outcomes} of CI's log
 * @param {Map<string, string>} box {@link outcomes} of the box's log
 * @returns {{onlyCi: string[], onlyBox: string[], skipped: string[], failed: string[], passed: string[], retried: string[]}} tests one
 *   side did not report, skipped on one side alone, failed on the box but not in CI, failed in CI but not on the box
 *   (a `test.fail()` that passed there), and passed on retry on the box but at once in CI
 */
export function compareOutcomes(ci, box) {
    const both = [...ci.keys()].filter((k) => box.has(k)).sort();
    return {
        onlyCi: [...ci.keys()].filter((k) => !box.has(k)).sort(),
        onlyBox: [...box.keys()].filter((k) => !ci.has(k)).sort(),
        skipped: both.filter((k) => (ci.get(k) === "skipped") !== (box.get(k) === "skipped")),
        failed: [...box.keys()].filter((k) => box.get(k) === "failed" && ci.get(k) !== "failed").sort(),
        passed: both.filter((k) => ci.get(k) === "failed" && ["passed", "flaky"].includes(box.get(k))),
        retried: both.filter((k) => box.get(k) === "flaky" && ci.get(k) === "passed"),
    };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const [cmd, ...rest] = process.argv.slice(2);
    if (cmd === "list") {
        const { index, total } = parseShard(rest[0]);
        for (const f of partition(specFiles(), total, loadWeights())[index - 1]) console.log(f);
    } else if (cmd === "check") {
        const root = rest[0] ? path.resolve(rest[0]) : ROOT;
        const bins = partition(specFiles(path.join(root, "tests", "e2e"), "tests/e2e"), SHARD_COUNT, loadWeights());
        const disk = gitSpecFiles(root);
        const bad = coverage(disk, bins);
        if (bad.missing.length || bad.duplicate.length || bad.absent.length) {
            if (bad.missing.length) console.error(`spec file(s) in no shard: ${bad.missing.join(", ")}`);
            if (bad.duplicate.length) console.error(`spec file(s) in more than one shard: ${bad.duplicate.join(", ")}`);
            if (bad.absent.length) console.error(`listed spec file(s) not on disk: ${bad.absent.join(", ")}`);
            process.exit(1);
        }
        console.log(`e2e-shards: ${disk.length} spec file(s) in ${SHARD_COUNT} shards (${bins.map((b) => b.length).join("/")})`);
    } else if (cmd === "times") {
        if (!rest[0]) { console.error("e2e-shards.mjs times needs a Playwright JSON report path."); process.exit(1); }
        process.stdout.write(times(readFileSync(rest[0], "utf8")));
    } else if (cmd === "build") {
        if (!rest.length) { console.error("e2e-shards.mjs build needs at least one timing file (or - for stdin)."); process.exit(1); }
        const texts = rest.map((p) => (p === "-" ? readFileSync(0, "utf8") : readFileSync(p, "utf8")));
        const out = buildWeights(texts);
        writeFileSync(WEIGHTS_PATH, JSON.stringify(out, null, 2) + "\n");
        console.log(`e2e-shards: ${Object.keys(out.files).length} spec(s) written to ${path.relative(ROOT, WEIGHTS_PATH)}`);
    } else if (cmd === "compare") {
        if (rest.length !== 2) { console.error("e2e-shards.mjs compare needs CI's log and the box's log of the same shard."); process.exit(2); }
        const [ci, box] = rest.map((p) => outcomes(readFileSync(p, "utf8")));
        if (!ci.size || !box.size) { console.error(`no test lines in ${!ci.size ? "the first" : "the second"} log: nothing was compared`); process.exit(2); }
        const diff = compareOutcomes(ci, box);
        console.log(`${ci.size} test(s) in CI, ${box.size} on the box`);
        const says = { onlyCi: "only in CI", onlyBox: "only on the box", skipped: "skipped on one side alone", failed: "failed on the box, not in CI", passed: "failed in CI, not on the box", retried: "needed a retry on the box, not in CI" };
        for (const [k, words] of Object.entries(says)) {
            console.log(`${words}: ${diff[k].length}`);
            for (const t of diff[k]) console.log(`  ${t}`);
        }
        process.exit(Object.values(diff).some((l) => l.length) ? 1 : 0);
    } else {
        console.error("usage: node scripts/e2e-shards.mjs compare <ci.log> <box.log> | list i/n | check | times <report.json> | build <times.jsonl...>");
        process.exit(1);
    }
}
