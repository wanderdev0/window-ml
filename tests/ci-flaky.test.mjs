// ci-flaky.test.mjs — the log parsers, the history tally, the verdicts and the local runner's hint of scripts/ci-flaky.mjs, on fixture logs (no network).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanLog, flakeHintFromReport, flakeHintLines, kindOf, mainRuns, mapSome, parseNodeTestLog, parsePlaywrightLog, shellRegexLiteral, tally, verdict } from "../scripts/ci-flaky.mjs";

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

test("a ✘ that a complete summary lists nowhere failed as declared (`test.fail()`), and is `passed`", () => {
    const other = `${T}  1 failed\n${T}    b.spec.mjs:2:2 › really failed`;
    for (const summary of [`${T}  7 passed (1m)`, `${other}\n${T}  7 passed (1m)`]) {
        const { tests } = parsePlaywrightLog(`${T}  ✘  1 a.spec.mjs:1:1 › declared to fail (1s)\n${summary}`);
        assert.equal(tests.find((t) => t.key === "a.spec.mjs › declared to fail").status, "passed", summary);
        assert.equal(tests.find((t) => t.key === "b.spec.mjs › really failed")?.status, summary.includes("really") ? "failed" : undefined);
    }
});

test("an entry the summary pads with ─ is the marks' own test: one record, `failed` or `flaky`", () => {
    const pad = (t) => `${T}${`    ${t} `.padEnd(100, "─")}`;
    const { tests } = parsePlaywrightLog([
        `${T}  ✘  1 a.spec.mjs:1:1 › short (1s)`, `${T}  ✘  2 a.spec.mjs:1:1 › short (1s) (retry #1)`,
        `${T}  ✘  3 a.spec.mjs:5:1 › shaky (1s)`, `${T}  ✓  4 a.spec.mjs:5:1 › shaky (1s) (retry #1)`,
        `${T}  1 failed`, pad("a.spec.mjs:1:1 › short"), `${T}  1 flaky`, pad("a.spec.mjs:5:1 › shaky"), `${T}  7 passed (1m)`,
    ].join("\n"));
    assert.deepEqual(tests.map((t) => [t.key, t.status]), [["a.spec.mjs › short", "failed"], ["a.spec.mjs › shaky", "flaky"]]);
});

test("a ✘ keeps its `failed` when the summary is cut off, was interrupted, or was printed before it", () => {
    const mark = `${T}  ✘  1 a.spec.mjs:1:1 › t (1s)`;
    for (const log of [mark, `${mark}\n${T}  2 skipped`, `${mark}\n${T}  1 interrupted\n${T}    a.spec.mjs:1:1 › t\n${T}  7 passed (1m)`, `${T}  7 passed (1m)\n${mark}`])
        assert.equal(parsePlaywrightLog(log).tests[0].status, "failed", log);
});

// --- Playwright: the marks alone, when the job ended before the summary printed ---

const markLine = (m, n, suffix = "") => `${T}  ${m}  ${n} a.spec.mjs:1:1 › t (1s)${suffix}`;

test("with no summary block, a failed mark then a retry pass is `flaky`", () => {
    const [t] = parsePlaywrightLog([markLine("✘", 1), markLine("✓", 2, " (retry #1)")].join("\n")).tests;
    assert.equal(t.status, "flaky");
});

test("with no summary block, a failed mark and a failed retry is `failed`", () => {
    const [t] = parsePlaywrightLog([markLine("✘", 1), markLine("✘", 2, " (retry #1)")].join("\n")).tests;
    assert.equal(t.status, "failed");
});

test("the summary's failed list makes a record for a test whose marks were cut off, and it is `failed`", () => {
    const log = `${T}  1 failed\n${T}    a.spec.mjs:1:1 › lost\n${T}  5 passed (1m)\n`;
    const { tests } = parsePlaywrightLog(log);
    assert.deepEqual(tests.map((t) => [t.key, t.status]), [["a.spec.mjs › lost", "failed"]]);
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

test("one run listing a test twice (a title in two files) counts as its worst status", () => {
    const r = { id: 9, url: "https://x/9", jobs: [{ kind: "unit", tests: [{ key: "dup", status: "failed" }] }, { kind: "unit", tests: [{ key: "dup", status: "passed" }] }] };
    const [e] = tally([r], () => true);
    assert.deepEqual([e.seen, e.failed.length, e.flaky.length], [1, 1, 0]);
});

test("a test both flaky and failed on main gets `failed on main too`, not `known flake`", () => {
    const both = tally([run(1, [{ key: "x", status: "flaky" }]), run(2, [{ key: "x", status: "failed" }])], () => true)[0];
    assert.equal(verdict(both, 2), "failed on main too (2 of 2)");
});

// --- which runs on main are read ---

test("mainRuns reads the newest n of the passed and failed runs together, and asks for no cancelled one", () => {
    const rows = { success: [9, 5, 4, 1], failure: [8, 7, 2] }, asked = [];
    const list = (conclusion, limit) => { asked.push(conclusion); return rows[conclusion].slice(0, limit).map((id) => ({ databaseId: id, url: `https://x/${id}` })); };
    for (const [n, ids] of [[1, [9]], [4, [9, 8, 7, 5]], [7, [9, 8, 7, 5, 4, 2, 1]], [30, [9, 8, 7, 5, 4, 2, 1]]])
        assert.deepEqual(mainRuns(n, list), ids.map((id) => ({ id, url: `https://x/${id}` })), `n = ${n}`);
    assert.deepEqual([...new Set(asked)].sort(), ["failure", "success"]);
});

test("mapSome keeps the items' order, runs at most `atOnce` together, and starts nothing after a failure", async () => {
    let now = 0, most = 0;
    const out = await mapSome([5, 1, 4, 2, 3], 2, async (x) => { most = Math.max(most, ++now); for (let i = 0; i < x; i++) await null; now--; return x * 10; });
    assert.deepEqual([out, most], [[50, 10, 40, 20, 30], 2]);
    assert.deepEqual(await mapSome([], 2, async () => assert.fail("no item")), []);
    const started = [];
    await assert.rejects(mapSome([1, 2, 3, 4, 5], 2, async (x) => { started.push(x); if (x === 1) throw new Error("one failed"); for (let i = 0; i < 5; i++) await null; }), /one failed/);
    await new Promise((r) => setImmediate(r));   // the other worker has ended its item by now
    assert.deepEqual(started, [1, 2]);
});

// --- which CI jobs hold a test list ---

test("kindOf names the e2e and unit jobs CI runs, and nothing else", () => {
    assert.equal(kindOf("e2e (1/3)"), "e2e");
    assert.equal(kindOf("unit (1/3)"), "unit");
    assert.equal(kindOf("unit (4/4)"), "unit");
    assert.equal(kindOf("unit (isolated bundle)"), "unit");
    assert.equal(kindOf("test (node 26)"), "unit");
    for (const n of ["e2e", "build", "unit (${{ matrix.shard }}/3)"]) assert.equal(kindOf(n), null, n);
});

// --- the hint a failing local run prints ---

test("flakeHintFromReport: failing titles from the runner's parseRun give the hint lines", () => {
    const parseRun = (text, root, genreOf) => new Map([["f", { tests: [{ ok: true, name: "fine" }, { ok: false, name: "broken one" }] }]]);
    const lines = flakeHintFromReport("text", { parseRun, root: "/r", genreOf: () => "core" });
    assert.equal(lines[1], "  node scripts/ci-flaky.mjs 'broken one'");
});

test("flakeHintFromReport: no failures give no lines, and a parseRun that throws gives none rather than throwing", () => {
    const ok = () => new Map([["f", { tests: [{ ok: true, name: "fine" }] }]]);
    assert.deepEqual(flakeHintFromReport("t", { parseRun: ok, root: "/r", genreOf: () => "core" }), []);
    const boom = () => { throw new Error("x"); };
    assert.deepEqual(flakeHintFromReport("t", { parseRun: boom, root: "/r", genreOf: () => "core" }), []);
});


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

test("scripts/test.mjs calls the hint with the runner's own parseRun once the run has finished", () => {
    const src = readFileSync(new URL("../scripts/test.mjs", import.meta.url), "utf8");
    assert.match(src, /flakeHintFromReport\(reporterText, \{ parseRun,/);
    assert.match(src, /flakeHint\(text\);/);
});
