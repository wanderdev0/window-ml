// test-shards.mjs — the CI unit-suite shard partition: a deterministic, time-balanced split of the test files.
//
// CI runs the unit suite as one job per shard (`.github/workflows/tests.yml`, `unit (k/4)`) and each runs
// `node scripts/test.mjs --shard=k/4`. The split lives here, not in the workflow or in a hand-kept file table, so
// it is importable by tests and by the refresh tool: per-file weights come from `tests/test-shard-weights.json`
// (CI milliseconds summed over a file's tests), and every file not listed takes `default`, so a file added on a
// branch lands in exactly one shard without an edit. Longest-processing-time first: heaviest file first, each to
// the shard with the smallest total, ties to the lowest shard index — the same partition from every caller. A shard
// whose CI job has more to do than its test files starts with that time on its total (SHARD_EXTRA_MS).
//
//   node scripts/test-shards.mjs list 1/4              # the bare file names in shard 1 of 4
//   node scripts/test-shards.mjs build unit-times.jsonl ...  # rewrite tests/test-shard-weights.json from timing files
//
// A timing file is the JSONL `scripts/test.mjs --times-out` writes for one run: `{"file","name","ms"}` per test,
// repo-relative, nothing else. `build` sums each file's tests per timing file and takes the p90 across the timing
// files given; only files at or above `WEIGHT_MIN_MS` are listed.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { percentile } from "./test-times.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WEIGHTS_PATH = path.join(ROOT, "tests", "test-shard-weights.json");

/** The shard count the workflow's `unit-shard` matrix runs; tests/test-shards.test.mjs holds tests.yml to it. */
export const SHARD_COUNT = 4;

/** A file whose measured p90 is below this is left out of the weights and takes `default`. */
export const WEIGHT_MIN_MS = 2000;

/** The weight of a file not listed in the weights (about the average unlisted file on CI, process start included). */
export const DEFAULT_MS = 2000;

/** A file without a weight is named at the end of a shard's run from this much test time on. */
export const UNLISTED_WARN_MS = 60_000;

/**
 * What shard 1's CI job runs beside its test files, in test ms: the typecheck, a build and the tools' suites against the
 * isolated bundle. Those steps took 87 to 99 s, and a shard gets through about 3.4 ms of tests in each ms.
 */
export const SHARD_EXTRA_MS = Object.freeze([316_000, 0, 0, 0]);

/**
 * The time each shard starts with. Only a split into SHARD_COUNT is CI's, and a list so small that shard 1's extra is
 * more than an even share (a genre) gets none: shard 1 would be left without a file.
 *
 * @param {number} testMs the weight of all the files to split
 * @param {number} total number of shards
 * @returns {number[]} one number per shard, index 0 being shard 1
 */
export function shardStart(testMs, total) {
    const counts = total === SHARD_COUNT && testMs / total > Math.max(...SHARD_EXTRA_MS);
    return counts ? [...SHARD_EXTRA_MS] : new Array(total).fill(0);
}

/** A test file's key in the weights: repo-relative, `tests/<basename>`, whether given bare or with its folder. */
const keyOf = (file) => (file.startsWith("tests/") ? file : `tests/${file}`);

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
        weights.files[f] = ms;
    }
    return weights;
}

/**
 * Parse a `--shard=i/n` value (1-based shard i of n).
 *
 * @param {string} spec
 * @returns {{index: number, total: number}}
 */
export function parseShard(spec) {
    const m = /^(\d+)\/(\d+)$/.exec(String(spec ?? "").trim());
    if (!m) throw new Error(`--shard must look like i/n (for example 1/4), got ${JSON.stringify(spec)}`);
    const index = Number(m[1]);
    const total = Number(m[2]);
    if (total < 1 || index < 1 || index > total) throw new Error(`--shard ${spec}: need n >= 1 and 1 <= i <= n`);
    return { index, total };
}

/** The weight of one test file: its listed weight, or the default when it is absent from the weights. */
export function weightOf(file, weights) {
    const ms = weights.files[keyOf(file)];
    return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : weights.default;
}

/**
 * Test files in the order to start them: slowest first by weight, equal weights by name. A long file
 * that starts last runs on alone while every other worker is idle. scripts/run-test-files.mjs keeps this order; `node --test`
 * does not, it sorts by name.
 *
 * @param {string[]} files bare test file names or repo-relative paths
 * @param {{default: number, files: Record<string, number>}} [weights]
 * @returns {string[]} a new list
 */
export function slowestFirst(files, weights = loadWeights()) {
    return [...files].sort((a, b) => {
        const d = weightOf(b, weights) - weightOf(a, weights);
        if (d !== 0) return d;
        const ka = keyOf(a);
        const kb = keyOf(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
}

/**
 * Split `files` into `total` disjoint, deterministic, time-balanced shards (longest-processing-time first).
 *
 * @param {string[]} files bare test file names or repo-relative paths
 * @param {number} total number of shards
 * @param {{default: number, files: Record<string, number>}} [weights]
 * @returns {string[][]} one array per shard, index 0 being shard 1
 */
export function partition(files, total, weights = loadWeights()) {
    if (!Number.isInteger(total) || total < 1) throw new Error(`partition: total must be a positive integer, got ${total}`);
    const bins = Array.from({ length: total }, () => []);
    const ordered = slowestFirst([...new Set(files)], weights);
    const sums = shardStart(ordered.reduce((ms, f) => ms + weightOf(f, weights), 0), total);
    for (const f of ordered) {
        let i = 0;
        for (let j = 1; j < total; j++) if (sums[j] < sums[i]) i = j;
        bins[i].push(f);
        sums[i] += weightOf(f, weights);
    }
    return bins;
}

/**
 * The `--times-out` artifact from the timing reporter's JSONL: one line per leaf test, `{file, name, ms}` with the
 * file repo-relative — no other field (no reporter flags, environment, header or machine name). Suites and files
 * are dropped: their rows repeat the leaf tests' time.
 *
 * @param {string} text reporter JSONL (`scripts/test-times-reporter.mjs`)
 * @param {string} root repo root the absolute file paths are made relative to
 * @returns {string} the artifact's JSONL, empty when there are no leaf tests
 */
export function slimTimings(text, root) {
    const lines = [];
    for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        if (!r || typeof r.file !== "string" || typeof r.name !== "string" || typeof r.ms !== "number" || !Number.isFinite(r.ms) || r.suite) continue;
        const rel = path.isAbsolute(r.file) ? path.relative(root, r.file) : r.file;
        lines.push(JSON.stringify({ file: rel.split(path.sep).join("/"), name: r.name, ms: r.ms }));
    }
    return lines.join("\n") + (lines.length ? "\n" : "");
}

/**
 * What a shard's run says about its long files that have no weight: each was counted as `default`, so its shard ran
 * longer than the split planned. Advice only.
 *
 * @param {string} text the run's timing file (`scripts/test.mjs --times-out`)
 * @param {{default: number, files: Record<string, number>}} [weights]
 * @returns {string[]} one line per file, the longest first; none when every long file has a weight
 */
export function unlistedWarnings(text, weights = loadWeights()) {
    return [...fileSums(text)]
        .filter(([f, ms]) => /\.test\.m?js$/.test(f) && ms >= UNLISTED_WARN_MS && !Object.hasOwn(weights.files, f))
        .sort((a, b) => b[1] - a[1])
        .map(([f, ms]) => `${f} took ${Math.round(ms / 1000)} s of test time and has no weight in tests/test-shard-weights.json: the shards counted it as ${weights.default / 1000} s.`);
}

/**
 * Sum each file's test milliseconds within one timing file (`scripts/test.mjs --times-out`).
 *
 * @param {string} text the timing file's JSONL
 * @returns {Map<string, number>} repo-relative file -> ms summed over its tests in this run
 */
export function fileSums(text) {
    const out = new Map();
    for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let r;
        try { r = JSON.parse(line); } catch { continue; }
        if (!r || typeof r.file !== "string" || typeof r.name !== "string" || typeof r.ms !== "number" || !Number.isFinite(r.ms)) continue;
        const f = keyOf(r.file.replaceAll("\\", "/").replace(/^.*?(tests\/[^/]+)$/, "$1"));
        out.set(f, (out.get(f) ?? 0) + r.ms);
    }
    return out;
}

/**
 * Build the weights object from timing files: p90 across files of each test file's summed ms, files at or above
 * `minMs` listed, the rest unlisted (they take `default`). A timing row names the file its test is DEFINED in, which
 * can be a shared harness: a file that is no test file is in no shard, so it is left out.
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
        if (ms >= minMs && /^tests\/[^/]+\.test\.(js|mjs)$/.test(f)) files[f] = ms;
    }
    return {
        about: `sum of a file's test ms per CI run, p90 across the runs given to \`node scripts/test-shards.mjs build\`; files under ${minMs} ms are unlisted and weigh \`default\`. Refresh: gh run download <main run> -p 'unit-times-*', then node scripts/test-shards.mjs build <files>`,
        default: defaultMs,
        files,
    };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
    const [cmd, ...rest] = process.argv.slice(2);
    if (cmd === "list") {
        const { index, total } = parseShard(rest[0]);
        const { ALL } = await import("./test-genres.mjs");
        for (const f of partition(ALL, total, loadWeights())[index - 1]) console.log(f);
    } else if (cmd === "build") {
        if (!rest.length) { console.error("test-shards.mjs build needs at least one timing file (or - for stdin)."); process.exit(1); }
        const texts = rest.map((p) => (p === "-" ? readFileSync(0, "utf8") : readFileSync(p, "utf8")));
        const out = buildWeights(texts);
        writeFileSync(WEIGHTS_PATH, JSON.stringify(out, null, 2) + "\n");
        console.log(`test-shards: ${Object.keys(out.files).length} file(s) written to ${path.relative(ROOT, WEIGHTS_PATH)}`);
    } else {
        console.error("usage: node scripts/test-shards.mjs list i/n | build <times.jsonl...>");
        process.exit(1);
    }
}
