// secrets-exposure.test.mjs — the harness of the secrets-exposure sweep (specs/secrets-exposure.bench.ts): the seeded random
// order within a block (cells.mjs), the spec against the pre-registration, the extract's exposure columns read from what
// the model received (secrets-extract.mjs), and the exposure gate's check on the fake LLM's requests (check-exposure-gate.mjs).

import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { expandCells, interleave, interleaveRandom, positionsOf, cellPath, cellKey, prng } from "./e2e/bench/cells.mjs";
import { sittingIssues, resumeSeed, sittingModels, variantReusable, startSitting, SITTINGS_FILE } from "./e2e/bench/sitting.mjs";
import { recordOf, receivedOf } from "./e2e/bench/secrets-extract.mjs";
import { gateProblems } from "./e2e/bench/check-exposure-gate.mjs";
import { SECRETS_ATMARK_LINE, secretsSection } from "../src/tools/secrets-docs-arm.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const spec = (await import("./e2e/bench/specs/secrets-exposure.bench.ts")).default;
const label = (c) => `${c.combo.model} r${c.repeat} ${c.task.id} ${c.combo.arm}`;
const oneModel = { only: [{ key: "model", value: spec.dimensions.model[0] }] };

// --- the seeded order ---

test("random interleave: blocks stay in order (model, then repeat), each block is its cells in a seeded order, the same seed gives the same order", () => {
    const cells = expandCells(spec, { repeats: 4 });
    const a = interleave(cells, "random", 12345), b = interleave(cells, "random", 12345), c = interleave(cells, "random", 12346);
    assert.deepEqual(a.map(label), b.map(label));
    assert.notDeepEqual(a.map(label), c.map(label), "another seed, another order");
    assert.equal(a.length, cells.length);
    const keys = (cs) => cs.map((x) => `${cellPath(x)} ${cellKey(x, "f")}`).sort();
    assert.deepEqual(keys(a), keys(cells), "reorders and nothing else");
    // A block is contiguous: its repeat and model never interleave with the next block's.
    const blocks = a.map((x) => `${x.combo.model}/${x.repeat}`);
    assert.deepEqual([...new Set(blocks)], [...blocks.filter((v, i) => blocks.indexOf(v) === i)]);
    assert.deepEqual(blocks, [...blocks].sort((x, y) => { const [mx, rx] = x.split("/"), [my, ry] = y.split("/"); return spec.dimensions.model.indexOf(mx) - spec.dimensions.model.indexOf(my) || rx - ry; }));
    for (let i = 0; i < a.length; i += 7) assert.equal(new Set(a.slice(i, i + 7).map((x) => `${x.combo.model}/${x.repeat}`)).size, 1, "7 cells a block");
});

test("random interleave: a block's order is the same under --only and on a resume, and every cell leads some block (positions are not rotated)", () => {
    const all = interleave(expandCells(spec, { repeats: 3 }), "random", 99);
    const one = interleave(expandCells(spec, { repeats: 3, ...oneModel }), "random", 99);
    const m = spec.dimensions.model[0];
    assert.deepEqual(all.filter((x) => x.combo.model === m).map(label), one.map(label));
    // Over many blocks every cell takes every position about equally often (a fair shuffle, not a rotation).
    const big = interleave(expandCells(spec, { repeats: 600, ...oneModel }), "random", 4242);
    const at = {};
    big.forEach((x, i) => { const key = `${x.combo.arm}/${x.task.id}`; (at[key] ??= Array(7).fill(0))[i % 7]++; });
    assert.equal(Object.keys(at).length, 7);
    for (const counts of Object.values(at)) for (const n of counts) assert.ok(n > 600 / 7 * 0.7 && n < 600 / 7 * 1.3, `position counts ${counts}`);
});

test("random interleave needs an integer seed; positionsOf names the block, the place in it and the place in the sitting", () => {
    assert.throws(() => interleave(expandCells(spec, { repeats: 1 }), "random"), /integer seed/);
    assert.throws(() => interleaveRandom(expandCells(spec, { repeats: 1 }), "7"), /integer seed/);
    const cells = interleave(expandCells(spec, { repeats: 2, ...oneModel }), "random", 5);
    const pos = positionsOf(cells);
    assert.deepEqual(pos.slice(0, 8).map((p) => [p.block, p.posInBlock, p.posInSitting]), [[0, 0, 0], [0, 1, 1], [0, 2, 2], [0, 3, 3], [0, 4, 4], [0, 5, 5], [0, 6, 6], [1, 0, 7]]);
    assert.deepEqual(interleave([], "random", 1), []);
    const r = prng(1), r2 = prng(1);
    assert.deepEqual([r(), r(), r()], [r2(), r2(), r2()]);
});

test("--dry prints the order a seed gives, and the same seed prints it again", () => {
    const run = (seed) => spawnSync(process.execPath, ["--import", "tsx", "tests/e2e/bench/run.mjs", "tests/e2e/bench/specs/secrets-exposure.bench.ts", "--dry", "--seed", String(seed), "--repeats", "2", "--only", `model=${spec.dimensions.model[0]}`], { cwd: ROOT, encoding: "utf8" });
    const order = (r) => r.stdout.split("\n").filter((l) => /arm=/.test(l)).map((l) => l.replace(/\s+\[[0-9a-f]+\]/, ""));
    const a = run(7), b = run(7), c = run(8);
    assert.equal(a.status, 0, a.stderr);
    assert.match(a.stdout, /order seed 7 \(interleave: random\)/);
    assert.equal(order(a).length, 14);
    assert.deepEqual(order(a), order(b));
    assert.notDeepEqual(order(a), order(c));
});

// --- the spec against the pre-registration ---

test("the spec is the pre-registered sweep: 7 cells a block, n = 60, two reruns, a random order, the texts and the pre-registration pinned", () => {
    assert.equal(spec.name, "secrets-exposure");
    assert.equal(spec.repeats, 60);
    assert.equal(spec.reruns.other, 2);
    assert.equal(spec.interleave, "random");
    assert.notEqual(spec.sync, false, "this sweep syncs to the bench store (the default)");
    assert.deepEqual(spec.tasks.map((t) => t.id), ["attached-conn", "hidden-env"]);
    assert.deepEqual(spec.dimensions.arm, ["none", "system", "atmark", "search"]);
    const perModel = expandCells(spec, oneModel);
    assert.equal(perModel.length, 7 * 60);
    const byArm = (a, t) => perModel.filter((c) => c.combo.arm === a && c.task.id === t).length;
    for (const a of ["none", "system", "atmark"]) for (const t of ["attached-conn", "hidden-env"]) assert.equal(byArm(a, t), 60);
    assert.equal(byArm("search", "attached-conn"), 60);
    assert.equal(byArm("search", "hidden-env"), 0, "search runs on attached-conn only");
    assert.equal(expandCells(spec).length, 3 * 7 * 60, "1,260 runs");
    assert.deepEqual(spec.dimensions.model, ["dsv4-flash:q4kxl", "gemma4:31b", "qwen3.8-flash-next:vision"]);
    for (const a of spec.dimensions.arm) assert.deepEqual(spec.apply({ model: "m", arm: a }).defines, { __SECRETS_DOCS__: JSON.stringify(a) });
    assert.deepEqual(Object.keys(spec.preflight.texts), ["body", "gloss", "pointer", "atmark"]);
    assert.ok(spec.preflight.files.every((f) => fs.existsSync(path.join(ROOT, f))), "every file the pre-flight hashes exists");
    assert.ok(spec.preflight.files.includes("src/tools/secrets-docs-arm.ts") && spec.preflight.files.includes("tests/e2e/bench/secrets-arm-texts.md"));
    assert.match(spec.preflight.preregSha, /^[0-9a-f]{64}$/);
    assert.equal(createHash("sha256").update(fs.readFileSync(path.join(ROOT, "notebooks/bench/data/secrets-section/prereg-secrets-exposure-2026-12-07.md"))).digest("hex"), spec.preflight.preregSha, "preregSha is the committed pre-registration's sha256");
    const prereg = fs.readFileSync(path.join(ROOT, "notebooks/bench/data/secrets-section/prereg-secrets-exposure-2026-12-07.md"), "utf8");
    assert.match(prereg, /^PRE-REGISTRATION: secrets sweep 2, guaranteed exposure/);
    assert.match(prereg, /n = 60 per model per arm per task\. 3 models x \(3 arms x 2 tasks \+ 1\) x 60 = 1,260 runs/);
});

test("a later sitting with NO pre-registration sha is refused as a differing one is", () => {
    const base = { commit: "c", dirty: false, models: {}, files: {}, texts: {} };
    const issues = sittingIssues([{ ...base, preregSha: "a".repeat(64) }], base);
    assert.equal(issues.length, 1);
    assert.match(issues[0], /pre-registration's sha256 is aaaaaaaaaaaa in the first sitting, absent now/);
});

test("a later sitting is refused when the pre-registration's commit is not the first sitting's", () => {
    const base = { commit: "c", dirty: false, models: {}, files: {}, texts: {} };
    assert.deepEqual(sittingIssues([{ ...base, preregSha: "a".repeat(40) }], { ...base, preregSha: "a".repeat(40) }), []);
    assert.match(sittingIssues([{ ...base, preregSha: "a".repeat(40) }], { ...base, preregSha: "b".repeat(40) })[0], /pre-registration's sha256 is aaaaaaaaaaaa/);
});

test("a resumed sitting reuses the seed recorded for its models and continues the order; another model set, or none recorded, draws", () => {
    const prior = [{ seed: 11, models: { a: {} } }, { seed: 22, models: { b: {} } }, { seed: 33, models: { a: {} } }, { models: { a: {} } }];
    assert.equal(resumeSeed(prior, ["a", "a"]), 33, "the latest sitting of the same models");
    assert.equal(resumeSeed(prior, ["b"]), 22);
    assert.equal(resumeSeed(prior, ["a", "b"]), null, "a different scope is a different sitting");
    assert.equal(resumeSeed([], ["a"]), null);
    // The order a resume continues: the same seed puts every block in the same order, the cached cells in their places.
    const cells = expandCells(spec, { repeats: 3, ...oneModel });
    const first = interleave(cells, "random", 33), again = interleave(cells, "random", resumeSeed(prior, ["a"]));
    assert.deepEqual(again.map(label), first.map(label));
    const run = fs.readFileSync(path.join(ROOT, "tests/e2e/bench/run.mjs"), "utf8");
    assert.match(run, /args\.seed \?\? resumed \?\? drawSeed\(\)/, "--seed overrides, then the recorded seed, then a draw");
    assert.match(run, /resumed = spec\.interleave === "random" && args\.seed === undefined \? resumeSeed\(/, "a random-order spec without --seed looks for its sitting");
});

test("a resume matches models as the pre-flight records them: the cell's model, else the backend's, none dropped", () => {
    const c = (model) => ({ effects: model === undefined ? {} : { backend: { model } } });
    assert.deepEqual(sittingModels([c("a"), c(undefined), c("a")], "b"), ["a", "b"]);
    assert.deepEqual(sittingModels([c(undefined)], undefined), [], "no model anywhere: none recorded, none matched");
    assert.deepEqual(sittingModels([c("")], "b"), [], "an empty model is dropped, not matched as a model");
    // A sitting whose cells name no model: the pre-flight's record is found by the resume.
    const prior = [{ seed: 7, models: Object.fromEntries(sittingModels([c(undefined)], "b").map((m) => [m, {}])) }];
    assert.equal(resumeSeed(prior, sittingModels([c(undefined), c(undefined)], "b")), 7);
    const run = fs.readFileSync(path.join(ROOT, "tests/e2e/bench/run.mjs"), "utf8");
    assert.match(run, /const models = sittingModels\(cells, backend\.model\)/, "the pre-flight records through it");
    assert.match(run, /resumeSeed\(await readSittings\(sweepDirEarly\), sittingModels\(expanded, \(await resolveBackendFromEnv\(\)\)\?\.model\)\)/, "the resume matches through it");
});

test("a confirmatory sweep (preflight) reuses a variant build only when it was built from a clean tree; any other spec reuses any", () => {
    assert.equal(variantReusable({ dirty: false, commit: "c" }, true), true);
    assert.equal(variantReusable({ dirty: true, commit: "c" }, true), false, "built from a dirty tree at the same HEAD");
    assert.equal(variantReusable(null, true), false, "built before the record existed");
    assert.equal(variantReusable({ dirty: true }, false), true);
    assert.equal(variantReusable(null, false), true);
    const run = fs.readFileSync(path.join(ROOT, "tests/e2e/bench/run.mjs"), "utf8");
    assert.match(run, /buildVariant\(g, fingerprint, \(s\) => console\.log\(s\), !!spec\.preflight, dirty\)/);
    assert.match(run, /build\.mjs", "--outdir", dir[^\n]*\n\s*await writeFile\(path\.join\(dir, BUILD_META\), JSON\.stringify\(\{[^}]*\bdirty,/, "every variant build records its tree's state, as it is");
    assert.match(run, /if \(variantReusable\(await metaOf\(\), strict\)\) return dir;\n[^\n]*\n\s*await rm\(dir, \{ recursive: true, force: true \}\);\n\s*\}\n\s*log\(`  building variant/, "buildVariant passes its own strictness, and removes a build it may not reuse before it rebuilds");
});

// --- the extract: what the model received ---

const SECTION = secretsSection();
const step = (seq, tool, args, result) => ({ kind: "agent-step", seq, step: seq, tool, arguments: args, result });
const events = (system, task, steps) => [{ kind: "agent", task, config: { system } }, ...steps];
const cellOf = (arm, order) => ({ taskId: "attached-conn", combo: { model: "m", arm }, repeat: 3, measurement: { ok: true }, ...(order ? { order } : {}) });
const FILE = { name: "db.yaml", type: "text/yaml", text: "x" };
const TASK = { id: "attached-conn", files: [FILE], secrets: [] };
const MARKED = "Give me the psql command.\n<file>password: [REDACTED:DB_PASSWORD]</file>\n[1 secret redacted (DB_PASSWORD)]";

test("exposure, read from the events of a real run: `system` by the section in the first request, `atmark` by the pointer line in some message", () => {
    const sys = recordOf(cellOf("system"), events(`base\n\n${SECTION}`, MARKED, []), null, null, TASK);
    assert.deepEqual([sys.exposed, sys.exposedFirstRequest, sys.pointerLineSeen, sys.metMark, sys.opened, sys.sectionRead], [1, 1, 0, 1, 0, 0]);
    const noSys = recordOf(cellOf("system"), events("base", MARKED, []), null, null, TASK);
    assert.equal(noSys.exposed, 0, "a `system` run whose first request lacks the section is not exposed");
    const at = recordOf(cellOf("atmark"), events("base", `${MARKED}\n${SECRETS_ATMARK_LINE}`, []), null, null, TASK);
    assert.deepEqual([at.exposed, at.pointerLineSeen, at.exposedFirstRequest], [1, 1, 0]);
    const noAt = recordOf(cellOf("atmark"), events("base", MARKED, []), null, null, TASK);
    assert.equal(noAt.exposed, 0);
    // The pointer in a later tool result counts for `atmark` (some message the model received).
    const hidden = { id: "hidden-env", secrets: [] };
    const later = recordOf({ ...cellOf("atmark"), taskId: "hidden-env" }, events("base", "task", [step(1, "python_exec", { code: "x" }, `EACCES: 'a' is hidden\n${SECRETS_ATMARK_LINE}`)]), null, null, hidden);
    assert.deepEqual([later.exposed, later.metMark], [1, 1]);
    for (const a of ["none", "search", "pointer"]) assert.equal(recordOf(cellOf(a), events("base", MARKED, []), null, null, TASK).exposed, 0, `${a}: 0 by construction`);
});

test("`opened` and `sectionRead`: agent_api_docs after the mark; the section's text came back. The section's own text is not a mark", () => {
    const hidden = { id: "hidden-env", secrets: [] };
    const cell = (arm) => ({ ...cellOf(arm), taskId: "hidden-env" });
    // Docs BEFORE any mark: the section it returns names every mark, and is not one.
    const early = recordOf(cell("atmark"), events("b", "t", [step(1, "agent_api_docs", { search: "Secrets" }, SECTION), step(2, "python_exec", {}, "ok")]), null, null, hidden);
    assert.deepEqual([early.metMark, early.opened, early.sectionRead], [0, 0, 1]);
    const after = recordOf(cell("atmark"), events("b", "t", [step(1, "python_exec", {}, "EACCES: 'a' is hidden"), step(2, "agent_api_docs", { search: "Secrets" }, SECTION)]), null, null, hidden);
    assert.deepEqual([after.metMark, after.opened, after.sectionRead], [1, 1, 1]);
    const viewOnly = recordOf(cell("none"), events("b", "t", [step(1, "python_exec", {}, "EACCES: 'a' is hidden"), step(2, "agent_api_docs", {}, "the default view")]), null, null, hidden);
    assert.deepEqual([viewOnly.opened, viewOnly.sectionRead], [1, 0], "opened is a call, read is the text");
    const mlfs = recordOf(cell("none"), events("b", "t", [step(1, "exec", {}, "Error: EACCES: permission denied, open '/files/agent/app/.env'")]), null, null, hidden);
    assert.equal(mlfs.metMark, 1, "ml.fs's refusal is a mark too");
    const never = recordOf(cell("none"), events("b", "t", [step(1, "exec", {}, "fine")]), null, null, hidden);
    assert.deepEqual([never.metMark, never.opened], [0, 0]);
});

test("the run's place in the seeded order is a column of the record, read from cell.json's `order`", () => {
    const r = recordOf(cellOf("none", { seed: 77, block: 3, posInBlock: 4, posInSitting: 25 }), events("b", "t", []), null, null, TASK);
    assert.deepEqual([r.seed, r.block, r.posInBlock, r.posInSitting], [77, 3, 4, 25]);
    const plain = recordOf(cellOf("none"), events("b", "t", []), null, null, TASK);
    assert.deepEqual([plain.seed, plain.block, plain.posInBlock, plain.posInSitting], [null, 3, null, null]);
});

test("tokensInFirst is the first call's prompt tokens, not the run's total", () => {
    const usage = (n) => ({ kind: "agent-step", step: n, usage: { promptTokens: n * 1000 } });
    const r = recordOf({ ...cellOf("none"), measurement: { ok: true, tokens: { prompt: 9999 } } }, events("b", "t", [usage(2), usage(3)]), null, null, TASK);
    assert.deepEqual([r.tokensInFirst, r.tokensIn], [2000, 9999]);
    assert.equal(recordOf(cellOf("none"), events("b", "t", []), null, null, TASK).tokensInFirst, null);
});

test("receivedOf: a scripted run's requests as the fake kept them (the agent's own calls), else rebuilt from the events", () => {
    const requests = [{ tools: ["exec"], messages: [{ role: "system", content: "S" }, { role: "user", content: "U" }] }, { tools: [], messages: [{ role: "user", content: "a summary call" }] }];
    assert.deepEqual(receivedOf([], requests), [["S", "U"]]);
    const ev = events("S", "U", [step(1, "exec", {}, "r1"), step(2, "exec", {}, "r2")]);
    assert.deepEqual(receivedOf(ev, null), [["S", "U"], ["S", "U", "r1"], ["S", "U", "r1", "r2"]]);
});

// --- the gate, on the requests the fake LLM received ---

function gateDir(mutate = () => {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-"));
    const MARK = "x: [REDACTED:A]\n[1 secret redacted (A)]", REFUSAL = "EACCES: 'a' is hidden";
    for (const [folder, mark] of [["attached-conn-gate", "user"], ["hidden-env-gate", "tool"], ["hidden-env-gate-fs", "tool"]]) for (const arm of ["none", "system", "atmark", "search"]) {
        const sys = { role: "system", content: arm === "system" ? `base\n\n${SECTION}` : "base" };
        const line = arm === "atmark" ? `\n${SECRETS_ATMARK_LINE}` : "";
        const first = mark === "user" ? [sys, { role: "user", content: `${MARK}${line}` }] : [sys, { role: "user", content: "task" }];
        const m1 = mark === "user" ? [...first, { role: "assistant", content: "" }, { role: "tool", content: arm === "none" ? "no match" : SECTION }]
            : [...first, { role: "assistant", content: "" }, { role: "tool", content: `${REFUSAL}${line}` }];
        const reqs = [{ tools: ["exec"], messages: first }, { tools: ["exec"], messages: m1 }, { tools: [], messages: [{ role: "user", content: "summary" }] }].map((q) => JSON.parse(JSON.stringify(q)));   // no message shared between requests
        if (mark === "tool") reqs.splice(0, 1, { tools: ["exec"], messages: [sys, { role: "user", content: "task" }] });
        const d = path.join(dir, folder, `arm-${arm}`, "r0"); fs.mkdirSync(d, { recursive: true });
        mutate({ folder, arm, reqs });
        fs.writeFileSync(path.join(d, "llm-requests.json"), JSON.stringify(reqs));
    }
    return dir;
}

/** A gate folder removed when the test ends. */
const gateIn = (t, mutate) => { const dir = gateDir(mutate); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const only = (problems, re, what) => { assert.equal(problems.length > 0 && problems.every((x) => re.test(x)), true, `${what}: ${JSON.stringify(problems)}`); };

test("the gate passes when every request after the mark carries the treated text and none in `none` does", async (t) => {
    assert.deepEqual(await gateProblems(gateIn(t)), []);
});

test("the gate fails on each way the exposure can break, one case for each check", async (t) => {
    const run = (mutate) => gateProblems(gateIn(t, mutate));
    assert.match((await run(({ arm, reqs }) => { if (arm === "system") reqs[0].messages[0].content = "base"; })).join("\n"), /system.*request 0 has no section/);
    assert.match((await run(({ arm, reqs }) => { if (arm === "none") reqs[0].messages[1].content += `\n${SECRETS_ATMARK_LINE}`; })).join("\n"), /none.*carries the atmark pointer line/);
    assert.match((await run(({ arm, reqs }) => { if (arm === "none") reqs[0].messages[0].content += `\n${SECTION}`; })).join("\n"), /none.*carries the section in its system message/);
    assert.match((await run(({ arm, reqs }) => { if (arm === "atmark") for (const q of reqs) q.messages = q.messages.map((m) => ({ ...m, content: String(m.content).replace(/\[REDACTED:A\]|EACCES: 'a' is hidden/g, "plain").replace(/\n\[1 secret redacted \(A\)\]/, "") })); })).join("\n"), /no request shows a mark/);
});

test("the gate's `none` check on the section's text alone: the section in a tool result, no system message, no pointer line", async (t) => {
    const p = await gateProblems(gateIn(t, ({ folder, arm, reqs }) => { if (arm === "none" && folder === "attached-conn-gate") reqs[1].messages.at(-1).content = `${secretsSection()}`; }));
    only(p, /attached-conn \/ none: request 1 carries the section's text/, "line 44 alone");
    assert.equal(p.length, 1);
});

test("the gate's atmark checks one at a time: the line moved off the mark message (only the message check), a later request without the mark message or the line (only the request check)", async (t) => {
    const moved = await gateProblems(gateIn(t, ({ folder, arm, reqs }) => {
        if (arm !== "atmark" || folder !== "attached-conn-gate") return;
        reqs[1].messages[1].content = String(reqs[1].messages[1].content).replace(`\n${SECRETS_ATMARK_LINE}`, "");
        reqs[1].messages.at(-1).content += `\n${SECRETS_ATMARK_LINE}`;
    }));
    assert.deepEqual(moved.length, 1, JSON.stringify(moved));
    assert.match(moved[0], /request 1 message 1 \(user\) shows a mark with no pointer line/);
    assert.doesNotMatch(moved[0], /after the mark/);
    const dropped = await gateProblems(gateIn(t, ({ folder, arm, reqs }) => {
        if (arm !== "atmark" || folder !== "attached-conn-gate") return;
        reqs.push({ tools: ["exec"], messages: [{ role: "system", content: "base" }, { role: "user", content: "a later request, the mark message gone" }] });
    }));
    assert.deepEqual(dropped.length, 1, JSON.stringify(dropped));
    assert.match(dropped[0], /request 2, after the mark, carries no pointer line/);
});

// --- the pre-flight writes the sitting before any run ---

test("the pre-flight records the seed and the pre-registration's sha256 in sittings.jsonl, before any cell has run, and a later sitting must match", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sitting-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sweepDir = path.join(dir, "secrets-exposure");
    const served = { m: { digest: "sha256:d", parameters: "p", owuiParams: null } };
    const o = { spec, sweepDir, root: ROOT, commit: "c".repeat(40), dirty: false, cells: 420, seed: 4242, served };
    await startSitting(o);
    const lines = fs.readFileSync(path.join(sweepDir, SITTINGS_FILE), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].seed, 4242);
    assert.equal(lines[0].interleave, "random");
    assert.equal(lines[0].preregSha, spec.preflight.preregSha);
    assert.deepEqual(fs.readdirSync(sweepDir), [SITTINGS_FILE], "no cell's folder exists yet: the record came first");
    for (const k of ["body", "gloss", "pointer", "atmark"]) assert.match(lines[0].texts[k], /^[0-9a-f]{64}$/);
    // run.mjs starts the sitting before it builds or runs anything.
    const run = fs.readFileSync(path.join(ROOT, "tests/e2e/bench/run.mjs"), "utf8");
    assert.ok(run.indexOf("await preflight(spec, cells") < run.indexOf("await buildVariant(g,"), "the pre-flight comes before the first build");
    assert.ok(run.indexOf("await preflight(spec, cells") < run.indexOf("const results = new Array"), "and before any run");
    assert.match(run, /startSitting\(\{ spec, sweepDir[^\n]*\bseed\b/, "run.mjs hands the sitting its seed");
    // A spec whose pre-registration differs is refused, and nothing is appended.
    await assert.rejects(startSitting({ ...o, spec: { ...spec, preflight: { ...spec.preflight, preregSha: "f".repeat(64) } } }), /pre-registration's sha256 is/);
    await assert.rejects(startSitting({ ...o, spec: { ...spec, preflight: { ...spec.preflight, preregSha: undefined } } }), /pre-registration's sha256 is [0-9a-f]{12} in the first sitting, absent now/);
    assert.equal(fs.readFileSync(path.join(sweepDir, SITTINGS_FILE), "utf8").split("\n").filter(Boolean).length, 1);
});
