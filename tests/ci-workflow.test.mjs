// tests/ci-workflow.test.mjs — the shape of tests.yml after the 2026-12-23 job fold: the six required check names
// stay their own jobs, gallery rides in `tools`, the isolated-bundle suites ride in unit shard 1, and the hub and
// host gates share `hub-host` behind their own output flags.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SHARD_COUNT } from "../scripts/test-shards.mjs";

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

/** The steps of one job, as text blocks starting at each `- name:`/`- uses:`/`- run:`/`- if:` line. */
function stepsOf(job) {
    return job.split(/\n(?=      - )/).slice(1);
}

// --- the required status checks stay jobs with their names ---

test("the ruleset's required check names are still produced by jobs of their own", () => {
    const required = ["changes", "build", "bench", "mobile-bundle"];
    for (const id of required) assert.doesNotThrow(() => jobBlock(id), `required check ${id}`);
    for (const id of [...required, "e2e"]) {
        assert.doesNotMatch(jobBlock(id), /^    name:/m, `${id} has no job-level name that could change its required check name`);
    }
    assert.match(jobBlock("test"), /name: test \(node \$\{\{ matrix\.node \}\}\)/);
    assert.match(jobBlock("test"), /node: \[26\]/);
    assert.match(jobBlock("e2e-shard"), /name: e2e \(\$\{\{ matrix\.shard \}\}\/4\)/);
    assert.doesNotThrow(() => jobBlock("e2e"));
});

test("the workflow defines exactly the fourteen jobs of the folded layout", () => {
    const jobs = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n"));
    const ids = [...jobs.matchAll(/^  ([a-z][\w-]*):$/gm)].map((m) => m[1]);
    assert.deepEqual(ids.sort(), [
        "bench", "build", "changes", "e2e", "e2e-real-model", "e2e-shard", "hub-host", "mobile-android",
        "mobile-android-release", "mobile-bundle", "mobile-ios", "test", "tools", "unit-shard",
    ]);
});

// --- gallery rides in tools, gated on CODE ---

test("the gallery checks are the last steps of tools, gated on CODE == 'true'", () => {
    assert.equal(WORKFLOW.includes("\n  gallery:\n"), false, "the separate gallery job is gone");
    const job = jobBlock("tools");
    assert.match(job, /^    needs: changes$/m);
    assert.match(job, /^    env:\n      CODE: \$\{\{ needs\.changes\.outputs\.code \}\}$/m);
    assert.match(job, /^    timeout-minutes: 40$/m);
    assert.doesNotMatch(job, /^    if:/m, "tools has no job-level if: that could skip its own checks");
    const steps = stepsOf(job);
    const gated = steps.slice(-4);
    assert.match(gated[0], /^      - if: env\.CODE == 'true'\n        run: npm ci$/);
    assert.match(gated[1], /^      - name: Install Playwright Chromium\n        if: env\.CODE == 'true'$/m);
    assert.match(gated[2], /^      - name: Every gallery example renders\n        if: env\.CODE == 'true'\n        run: node scripts\/gallery\.mjs check --changed/m);
    assert.match(gated[3], /^      - name: The gallery CLI's and the browser clean-up's own tests.*\n        if: env\.CODE == 'true'\n        run: node scripts\/test\.mjs --files tests\/gallery\.test\.mjs tests\/clean-browser-orphans\.test\.mjs$/m);
    for (const s of steps.slice(0, -4)) assert.doesNotMatch(s, /^\s*(?:- )?if:/m, `runs on every change: ${s.split("\n")[0].trim()}`);
});

// --- the isolated bundle rides in unit shard 1 ---

test("shard 1 runs typecheck, the build and the isolated-bundle suites after its tests", () => {
    assert.equal(WORKFLOW.includes("\n  unit-isolated-bundle:\n"), false, "the separate isolated-bundle job is gone");
    const job = jobBlock("unit-shard");
    for (const step of [
        "      - name: Typecheck\n        if: matrix.shard == 1\n        run: npm run typecheck",
        "      - name: Build the bundles\n        if: matrix.shard == 1\n        run: npm run build",
        "      - name: The tools' suites against the isolated bundle\n        if: matrix.shard == 1\n        run: node scripts/test-isolated-bundle.mjs",
    ]) {
        assert.ok(job.includes(step), `unit-shard carries: ${step.split("\n")[0].trim()}`);
    }
    const testStep = job.indexOf(`--shard=\${{ matrix.shard }}/${SHARD_COUNT}`);
    assert.ok(testStep !== -1 && testStep < job.indexOf("name: Typecheck"), "the typecheck runs after the shard's tests");
});

// --- hub and host share one job, each gated by its own output ---

test("hub-host runs both gates behind HUB/HOST and nothing else is in it", () => {
    assert.equal(WORKFLOW.includes("\n  hub:\n"), false, "the separate hub job is gone");
    assert.equal(WORKFLOW.includes("\n  host:\n"), false, "the separate host job is gone");
    const job = jobBlock("hub-host");
    assert.match(job, /^    needs: changes$/m);
    assert.match(job, /^    if: needs\.changes\.outputs\.hub == 'true' \|\| needs\.changes\.outputs\.host == 'true'$/m);
    assert.match(job, /^    env:\n      HUB: \$\{\{ needs\.changes\.outputs\.hub \}\}\n      HOST: \$\{\{ needs\.changes\.outputs\.host \}\}$/m);
    assert.match(job, /^    timeout-minutes: 40$/m);
    const steps = stepsOf(job);
    const hubTest = steps.find((s) => s.includes("npm test -- --files $HUB_FILES"));
    assert.ok(hubTest, "the hub suite runs");
    assert.match(hubTest, /if: env\.HUB == 'true'/);
    const hostGate = steps.find((s) => s.includes("Run the ml.sh gate"));
    assert.ok(hostGate, "the ml.sh gate runs");
    assert.match(hostGate, /if: env\.HOST == 'true'/);
    // The specs come from the list, and the step after them fails on a skipped test.
    assert.match(hostGate, /PLAYWRIGHT_JSON_OUTPUT_NAME: host-specs\.json\n/);
    assert.match(hostGate, /specs="\$\(node scripts\/host-specs\.mjs list\)"\n[^]*npm run test:e2e -- \$specs --reporter=list,json$/m);
    assert.match(steps[steps.indexOf(hostGate) + 1], /run: node scripts\/host-specs\.mjs check host-specs\.json$/m);
    assert.match(jobBlock("changes"), /host_specs="\$\(node scripts\/host-specs\.mjs list\)"\n\s*if echo "\$files" \| grep -qxF "\$host_specs" \|\| /, "a change of a listed spec runs the host half");
    const setup = steps.filter((s) => /^      - (uses: actions\/(checkout|setup-node)|run: npm ci)/.test(s));
    assert.equal(setup.length, 3, "one checkout, one setup-node, one npm ci");
    for (const s of setup) assert.doesNotMatch(s, /^\s*(?:- )?if:/m, "the shared setup runs whichever half matched");
    const hubIndex = steps.indexOf(hubTest);
    assert.ok(hubIndex < steps.indexOf(hostGate), "the hub half runs before the host half");
    steps.forEach((step, i) => {
        if (setup.includes(step)) return;
        const ifLine = /^\s*(?:- )?if:\s*(.*)$/m.exec(step)?.[1] ?? "";
        assert.ok(ifLine, `step ${i + 1} after setup is gated`);
        if (i <= hubIndex) {
            assert.match(ifLine, /env\.HUB == 'true'/, `hub-half step ${i + 1} runs on HUB`);
            assert.doesNotMatch(ifLine, /env\.HOST/, `hub-half step ${i + 1} is not gated on HOST`);
        } else {
            assert.match(ifLine, /env\.HOST == 'true'/, `host-half step ${i + 1} runs on HOST`);
            assert.doesNotMatch(ifLine, /env\.HUB/, `host-half step ${i + 1} is not gated on HUB`);
        }
    });
});
