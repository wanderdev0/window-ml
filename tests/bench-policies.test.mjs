// bench-policies.test.mjs — global policies seeded before a harness run (runOnce `policies`, harness.mjs
// `seedGlobalPolicies`): a task's policies in the bench cell's identity and in what it hands run-once, the keys run-once
// refuses before anything launches, and the seed's own decisions (no restart without rules, a failed read-back stops the
// run) against a fake extension, with no browser.

import { test } from "node:test";
import assert from "node:assert/strict";

const { cellKey, runConfig } = await import("./e2e/bench/cells.mjs");
const { runOnce, policiesRefusal } = await import("./e2e/run-once.mjs");
const { seedGlobalPolicies } = await import("./e2e/harness.mjs");

const RULE = { consumer: "fetch", effect: "allow", source: "(c) => c.url.startsWith(\"http://127.0.0.1\")", label: "local pages" };

// --- the cell and its cache key ---

test("cellKey: a task's policies are part of the identity, and a cell without them keeps the key it had before", () => {
    const base = { combo: { fmt: "hex" }, task: { id: "a", task: "t" }, repeat: 0, effects: {} };
    // Pinned from main before policies entered the key (the same pin bench-metrics holds for display).
    assert.equal(cellKey(base, "c"), "aefeb7a03a9131ec");
    const at = (policies) => cellKey({ ...base, task: { ...base.task, policies } }, "c");
    assert.notEqual(at({ global: [RULE] }), cellKey(base, "c"));
    assert.notEqual(at({ global: [{ ...RULE, effect: "deny" }] }), at({ global: [RULE] }), "another rule is another cell");
});

test("runConfig hands run-once a task's policies, and nothing for a task without them", () => {
    const env = { backend: null, timeoutMs: 1000, capture: "failure" };
    const cell = { combo: { model: "m1" }, repeat: 0, effects: {}, task: { id: "p", task: "t", surface: "hud" } };
    const policies = { global: [RULE] };
    assert.deepEqual(runConfig({ ...cell, task: { ...cell.task, policies } }, env, "/tmp/x").policies, policies);
    assert.ok(!("policies" in runConfig(cell, env, "/tmp/x")));
});

// --- refused before anything launches ---

test("runOnce refuses a policies object with any key but `global`, naming it, before anything starts", async () => {
    assert.equal(policiesRefusal(null), null);
    assert.equal(policiesRefusal(undefined), null);
    assert.equal(policiesRefusal({ global: [RULE] }), null);
    assert.equal(policiesRefusal({}), null, "nothing to seed is not a mistake");
    for (const key of ["run", "site", "glboal"]) {
        assert.match(String(policiesRefusal({ global: [RULE], [key]: [RULE] })), new RegExp(`\`policies\\.${key}\``), key);
        await assert.rejects(runOnce({ surface: "hud", policies: { [key]: [RULE] } }), new RegExp(`^Error: runOnce: \`policies\\.${key}\``), `runOnce refuses ${key}`);
    }
    assert.match(String(policiesRefusal([RULE])), /`policies` is an object/, "a bare list is not the object");
});

// --- the seed itself, against a fake extension ---

/** A fake launch that records what the seed did; `listAnswer` is what the restarted worker's POLICIES list returns, or a
 *  function of the records the seed wrote. */
function fakeExt({ listAnswer }) {
    const calls = [];
    let marked = false, written = [];
    const worker = {
        url: () => "chrome-extension://abc/background.js",
        evaluate: async (_fn, arg) => {
            calls.push(["sw.evaluate", arg === undefined ? null : "arg"]);
            // The seed's three looks at a worker: the write (with an argument), the mark, then "is it marked?".
            if (arg !== undefined) { written = arg; return undefined; }
            if (!marked) { marked = true; return undefined; }
            return false;   // the restarted worker lacks the mark
        },
    };
    const page = {
        goto: async (u) => { calls.push(["goto", u]); },
        evaluate: async () => { calls.push(["page.evaluate"]); return typeof listAnswer === "function" ? listAnswer(written) : listAnswer; },
        close: async () => { calls.push(["close"]); },
    };
    const ext = {
        extensionId: "abc",
        sw: worker,
        context: {
            newPage: async () => { calls.push(["newPage"]); return page; },
            newCDPSession: async () => ({ send: async (m) => { calls.push(["cdp", m]); } }),
            serviceWorkers: () => [worker],
        },
    };
    return { ext, calls };
}

test("no rules to seed: nothing is written and the worker is not restarted", async () => {
    for (const rules of [[], undefined, null]) {
        const { ext, calls } = fakeExt({ listAnswer: { data: { global: [] } } });
        assert.deepEqual(await seedGlobalPolicies(ext, rules), [], String(rules));
        assert.deepEqual(calls, [], `${String(rules)}: no write, no CDP stop, no page`);
    }
});

test("rules to seed: written, the worker stopped, and each rule read back kept or dropped", async () => {
    const lines = [];
    // The worker keeps the first rule only, as its own validList would keep a valid one and drop `consumer: "nope"`.
    const { ext, calls } = fakeExt({ listAnswer: (written) => ({ data: { global: written.slice(0, 1) } }) });
    const rows = await seedGlobalPolicies(ext, [RULE, { ...RULE, consumer: "nope", label: "bad one" }], { log: (l) => lines.push(l) });
    assert.ok(calls.some(([k, m]) => k === "cdp" && m === "ServiceWorker.stopAllWorkers"), "the worker was stopped");
    assert.deepEqual(rows.map((r) => [r.index, r.kept]), [[0, true], [1, false]]);
    assert.match(lines.join("\n"), /\[0\] KEPT allow fetch "local pages"/);
    assert.match(lines.join("\n"), /\[1\] DROPPED "bad one"/);
    assert.ok(!lines.join("\n").includes("127.0.0.1"), "no rule's source is printed");
});

test("a read-back that does not answer with a list stops the run with PolicySeedReadBack, never a log of every rule dropped", async () => {
    for (const listAnswer of [undefined, { error: "no handler" }, { data: {} }, { data: { global: "x" } }]) {
        const lines = [];
        const { ext } = fakeExt({ listAnswer });
        await assert.rejects(seedGlobalPolicies(ext, [RULE], { log: (l) => lines.push(l) }), /^Error: PolicySeedReadBack/, JSON.stringify(listAnswer));
        assert.deepEqual(lines, [], "nothing logged as kept or dropped");
    }
});
