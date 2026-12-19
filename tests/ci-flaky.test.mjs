// ci-flaky.test.mjs — the log parsers, the history tally, the verdicts and the local runner's hint of scripts/ci-flaky.mjs, on fixture logs (no network).

import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLog, flakeHintLines, parseNodeTestLog, parsePlaywrightLog, shellRegexLiteral, tally, verdict } from "../scripts/ci-flaky.mjs";

const T = "2026-12-19T17:27:04.3983107Z ";
const FILE = "tests/e2e/site-access.spec.mjs";
const BAD = "@security ml.offerTools › 6d: a same-origin iframe";
const FLAKY = "cross-page.spec.mjs";

const e2eLog = [
    "﻿" + T + "Run npx playwright test",
    `${T}  ✓  1 ${FILE}:10:5 › @security ml.offerTools › 6a: fine (1.2s)`,
    `${T}  ✘  259 ${FILE}:2311:5 › ${BAD} (16.3s)`,
    `${T}  ✘  270 ${FILE}:2311:5 › ${BAD} (16.0s) (retry #1)`,
    `${T}  ✘  271 tests/e2e/${FLAKY}:5:1 › fetch_url rendered: the DOM-quiet settle (4.0s)`,
    `${T}  ✓  272 tests/e2e/${FLAKY}:5:1 › fetch_url rendered: the DOM-quiet settle (3.0s) (retry #1)`,
    `${T}  -  273 tests/e2e/x.spec.mjs:1:1 › skipped one`,
    `${T}`,
    `${T}  1 failed`,
    `${T}    ${FILE}:2311:5 › ${BAD}`,
    `${T}  1 flaky`,
    `${T}    tests/e2e/${FLAKY}:5:1 › fetch_url rendered: the DOM-quiet settle`,
    `${T}  4 skipped`,
    `${T}  343 passed (10.2m)`,
].join("\n");

// --- the log's wrapping: ANSI, timestamps, gh's job prefix ---

test("ANSI escapes, the BOM, the timestamp and gh's `<job>\\tUNKNOWN STEP\\t` prefix are all stripped", () => {
    const raw = ["e2e (3/3)\tUNKNOWN STEP\t﻿2026-12-19T17:17:52.8470651Z \u001b[31mhello\u001b[0m", `${T}\u001b[36;1m  ✘  1 a.spec.mjs:1:1 › t\u001b[0m`];
    assert.deepEqual(cleanLog(raw.join("\n")), ["hello", "  ✘  1 a.spec.mjs:1:1 › t"]);
});

test("a log read through gh's prefixed form parses to the same records as the raw one", () => {
    const prefixed = e2eLog.split("\n").map((l) => `e2e (3/3)\tUNKNOWN STEP\t${l}`).join("\n");
    assert.deepEqual(parsePlaywrightLog(prefixed), parsePlaywrightLog(e2eLog));
});

// --- Playwright: failed, flaky, passed ---

test("a test that failed on both attempts is `failed`, keyed without line and column", () => {
    const t = parsePlaywrightLog(e2eLog).tests.find((x) => x.key.includes("6d"));
    assert.equal(t.status, "failed");
    assert.equal(t.attempts, 2);
    assert.equal(t.key, `${FILE} › ${BAD}`);
});

test("a test that failed and then passed on retry is `flaky`", () => {
    const t = parsePlaywrightLog(e2eLog).tests.find((x) => x.key.includes("DOM-quiet"));
    assert.equal(t.status, "flaky");
});

test("a test that passed first try is `passed`; a skipped mark makes no record; the summary counts are read", () => {
    const { tests, summary } = parsePlaywrightLog(e2eLog);
    assert.equal(tests.find((x) => x.key.includes("6a")).status, "passed");
    assert.equal(tests.some((x) => x.key.includes("skipped one")), false);
    assert.deepEqual(summary, { failed: 1, flaky: 1, passed: 343, skipped: 4 });
});

test("the summary's flaky list decides when the marks alone are cut off", () => {
    const log = `${T}  ✓  1 a.spec.mjs:1:1 › t (1s) (retry #1)\n${T}  1 flaky\n${T}    a.spec.mjs:1:1 › t\n`;
    assert.equal(parsePlaywrightLog(log).tests[0].status, "flaky");
});

// --- node:test ---

const nodeLog = [
    `${T}✔ a passing test (1.5ms)`,
    `${T}✖ at the shown card's expiresAt its buttons go (294.293059ms)`,
    `${T}ℹ pass 1`,
    `${T}ℹ fail 1`,
    `${T}✖ failing tests:`,
    `${T}`,
    `${T}test at tests/x.test.mjs:259:1`,
    `${T}✖ at the shown card's expiresAt its buttons go (294.293059ms)`,
    `${T}  AssertionError [ERR_ASSERTION]: boom`,
].join("\n");

test("a node:test failure is read once although the failing-tests block repeats it; `failing tests:` is not a test", () => {
    const { tests, summary } = parseNodeTestLog(nodeLog);
    assert.deepEqual(tests.map((t) => [t.key, t.status]), [["a passing test", "passed"], ["at the shown card's expiresAt its buttons go", "failed"]]);
    assert.deepEqual(summary, { failed: 1, passed: 1 });
});

// --- history over runs: matching, absence, verdicts ---

const run = (id, tests) => ({ id, url: `https://x/${id}`, jobs: [{ kind: "e2e", tests }] });
const runs = [
    run(1, [{ key: "a.spec › flake", status: "flaky" }, { key: "a.spec › solid", status: "passed" }]),
    run(2, [{ key: "a.spec › flake", status: "passed" }, { key: "a.spec › solid", status: "passed" }, { key: "a.spec › broke", status: "failed" }]),
    run(3, [{ key: "a.spec › flake", status: "flaky" }, { key: "a.spec › solid", status: "passed" }]),
];

test("the title regex picks the tests whose key matches and tallies per run", () => {
    const e = tally(runs, (k) => /flake/.test(k));
    assert.equal(e.length, 1);
    assert.deepEqual([e[0].seen, e[0].failed.length, e[0].flaky.length], [3, 0, 2]);
    assert.equal(e[0].flaky[0].url, "https://x/1");
});

test("a test no log lists has no entry, and its verdict says no record on main", () => {
    assert.deepEqual(tally(runs, (k) => /offerTools/.test(k)), []);
    assert.match(verdict(undefined, 3), /^no record on main: likely this branch/);
});

test("verdicts: flaky, failed on main too, and listed-but-never-failing", () => {
    const [flake] = tally(runs, (k) => /flake/.test(k));
    const [broke] = tally(runs, (k) => /broke/.test(k));
    const [solid] = tally(runs, (k) => /solid/.test(k));
    assert.equal(verdict(flake, 3), "known flake on main (2 of 3 runs)");
    assert.equal(verdict(broke, 3), "failed on main too (1 of 3)");
    assert.match(verdict(solid, 3), /^no failure or flake recorded on main \(listed in 3 of 3 runs/);
});

// --- the hint a failing local run prints ---

test("the hint is one ci-flaky command per failing test, regex-escaped and single-quoted", () => {
    const lines = flakeHintLines([`it's (a) [b] x.y`]);
    assert.match(lines[0], /^failed tests/);
    assert.equal(lines[1], "  node scripts/ci-flaky.mjs 'it'\\''s \\(a\\) \\[b\\] x\\.y'");
    assert.equal(shellRegexLiteral("a|b"), "'a\\|b'");
});

test("the hint is capped at five commands with `+N more`, deduplicated, and empty when nothing failed", () => {
    const lines = flakeHintLines(["a", "a", "b", "c", "d", "e", "f", "g"]);
    assert.equal(lines.length, 1 + 5 + 1);
    assert.equal(lines.at(-1), "  +2 more");
    assert.deepEqual(flakeHintLines([]), []);
});

test("a long title is cut to 80 characters before escaping, so the regex is still a substring of it", () => {
    const [, cmd] = flakeHintLines(["x".repeat(200)]);
    assert.equal(cmd.length, "  node scripts/ci-flaky.mjs ''".length + 80);
});
