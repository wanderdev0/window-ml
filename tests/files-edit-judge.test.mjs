// files-edit-judge.test.mjs — a model's delete under attached/ is judged as every other call is (`judgeCall`, src/sw/sw-policies.ts): what each kind of rule answers, whose rule it is, and that a call no rule decides asks. docs/spec/FILE_MANAGE.md, "The `files-edit` consumer".
import { test } from "node:test";
import assert from "node:assert/strict";

const stored = {};
globalThis.chrome = { storage: { local: { get: async () => ({ ...stored }), set: async (o) => { Object.assign(stored, o); } } }, runtime: {} };
const P = await import("../src/sw/sw-policies.ts");
const { validList } = await import("../src/sw/policy-valid.ts");
await P.policiesReady;

const FILE = { op: "delete", path: "attached/aa/a.csv", exists: true, referenced: false, attachedAt: "2026-12-20T10:00:00Z", size: 10, lastRead: "2026-12-21T10:00:00Z" };
let n = 0;
/** What a call no rule decides is judged: nothing, and its caller asks (`judgeRunDelete`, tests/files-edit-delete.test.mjs). */
const NONE = undefined;
/** Judge one call of a fresh run holding `rules`, each `[effect, source]`. */
function judge(rules, facts = {}) {
    const run = `run${++n}`;
    for (const [effect, source] of rules) P.addRunPolicy(run, { consumer: "files-edit", effect, source, label: `${effect} ${source}`, origin: "person" });
    return P.judgeCall(run, "files-edit", P.filesEditFacts({ ...FILE, ...facts }));
}

// --- what a run's rules answer ---

test("files-edit judge: with no rule nothing is decided, a clean allow allows, and the strictest rule that matches wins in either order", () => {
    assert.equal(judge([]).decision, NONE);
    assert.equal(judge([["allow", "(c) => true"]]).decision, "allow");
    for (const other of ["deny", "ask"]) {
        const pair = [["allow", "(c) => true"], [other, '(c) => c.op === "delete"']];
        for (const rules of [pair, [...pair].reverse()]) {
            const j = judge(rules);
            assert.equal(j.decision, other);
            assert.equal(j.by.effect, other);
        }
    }
    assert.equal(judge([["ask", "(c) => true"], ["deny", "(c) => true"]]).decision, "deny");
});

test("files-edit judge: a broken deny or ask beside an allow asks, a clean deny still wins over a broken one, and a broken allow decides nothing", () => {
    for (const effect of ["deny", "ask"]) assert.equal(judge([["allow", "(c) => true"], [effect, "(c) => c.nothing"]]).decision, "ask", effect);
    assert.equal(judge([["deny", "(c) => true"], ["ask", "(c) => c.nothing"]]).decision, "deny");
    const j = judge([["allow", "(c) => c.nothing"]]);
    assert.equal(j.decision, NONE);
    assert.equal(j.broken.length, 1);
});

test("files-edit judge: an allow that read an unknown fact does not fire, so nothing decides the call, and one that read others holds", () => {
    assert.equal(judge([["allow", "(c) => !c.referenced"]], { referenced: null }).decision, NONE);
    assert.equal(judge([["allow", "(c) => c.size < 100"]], { size: null }).decision, NONE);
    assert.equal(judge([["allow", "(c) => c.size < 100"]], { referenced: null }).decision, "allow");
});

test("files-edit judge: the time is read once and reported only when a rule read it", () => {
    const ended = judge([["allow", '(c) => c.now < "2020-01-01T00:00:00Z"']]);
    assert.equal(ended.decision, NONE);
    assert.match(ended.now, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(judge([["allow", '(c) => c.now < "2999-01-01T00:00:00Z"']]).decision, "allow");
    assert.equal("now" in judge([["allow", "(c) => true"]]), false);
});

// --- whose rule it is ---

test("files-edit judge: another run's rule and another consumer's never answer, and a global rule answers in every session until it is removed", () => {
    const at = (run) => P.judgeCall(run, "files-edit", P.filesEditFacts(FILE)).decision;
    P.addRunPolicy("owner", { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x", origin: "person" });
    P.addRunPolicy("fetcher", { consumer: "fetch", effect: "allow", source: "(c) => true", label: "x", origin: "person" });
    assert.deepEqual(["owner", "other", "fetcher"].map(at), ["allow", NONE, NONE]);
    const everywhere = P.addGlobalPolicy({ consumer: "files-edit", effect: "allow", source: "(c) => true", label: "g", origin: "person" });
    assert.deepEqual(["owner", "other", "fetcher", "a-later-one"].map(at), ["allow", "allow", "allow", "allow"]);
    P.removePolicy(everywhere.id);
    assert.deepEqual(["owner", "other"].map(at), ["allow", NONE]);
});

test("files-edit judge: a stored rule is read back at either scope, and its effect can be edited to any", () => {
    const row = (scope) => ({ id: "p1", scope, consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x" });
    for (const scope of ["global", "run"]) assert.equal(validList([row(scope)], scope).length, 1, scope);
    const rule = P.addRunPolicy("edited", { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x", origin: "person" });
    for (const effect of ["ask", "deny", "allow"]) assert.equal(P.editPolicy(rule.id, { effect }).effect, effect);
});

test("files-edit judge: the session view's default row for it asks", () => {
    const row = P.sessionPolicies("owner").rows.find((r) => r.consumer === "files-edit" && r.layer === "default");
    assert.equal(row.entry.effect, "ask");
    assert.equal(row.entry.label, "Built-in: a delete under attached/ that no policy matches asks");
});
