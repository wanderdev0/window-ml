// files-edit-judge.test.mjs — the judge of a model's delete under attached/ (`judgeFilesEdit`, src/sw/sw-policies.ts): what each kind of rule answers, and that nothing answers "ask". docs/spec/FILE_MANAGE.md, "The `files-edit` consumer".
import { test } from "node:test";
import assert from "node:assert/strict";

const stored = {};
globalThis.chrome = { storage: { local: { get: async () => ({ ...stored }), set: async (o) => { Object.assign(stored, o); } } }, runtime: {} };
const P = await import("../src/sw/sw-policies.ts");
const { validList } = await import("../src/sw/policy-valid.ts");
await P.policiesReady;

const FILE = { op: "delete", path: "attached/aa/a.csv", exists: true, referenced: false, attachedAt: "2026-12-20T10:00:00Z", size: 10, lastRead: "2026-12-21T10:00:00Z" };
let n = 0;
/** Judge one call of a fresh run holding `rules`, each `[effect, source]`. */
function judge(rules, facts = {}) {
    const run = `run${++n}`;
    for (const [effect, source] of rules) P.addRunPolicy(run, { consumer: "files-edit", effect, source, label: `${effect} ${source}`, origin: "person" });
    return P.judgeFilesEdit(run, { ...FILE, ...facts });
}

// --- what a run's rules answer ---

test("files-edit judge: no rule is no answer, a clean allow allows, and a deny or an ask beside it refuses in either order", () => {
    assert.equal(judge([]).decision, undefined);
    assert.equal(judge([["allow", "(c) => true"]]).decision, "allow");
    for (const other of ["deny", "ask"]) {
        const pair = [["allow", "(c) => true"], [other, '(c) => c.op === "delete"']];
        for (const rules of [pair, [...pair].reverse()]) {
            const j = judge(rules);
            assert.equal(j.decision, "deny", other);
            assert.equal(j.by.effect, other);
        }
    }
    assert.equal(judge([["ask", "(c) => true"]]).decision, "deny", "an ask alone never asks");
});

test("files-edit judge: a broken deny or ask refuses over an allow, and a broken allow answers nothing", () => {
    for (const effect of ["deny", "ask"]) assert.equal(judge([["allow", "(c) => true"], [effect, "(c) => c.nothing"]]).decision, "deny", effect);
    const j = judge([["allow", "(c) => c.nothing"]]);
    assert.equal(j.decision, undefined);
    assert.equal(j.broken.length, 1);
});

test("files-edit judge: no operation but delete is allowed, whatever the rule says", () => {
    for (const op of ["create", "write", "rename", "move", "mkdir"]) {
        const j = judge([["allow", "(c) => true"]], { op });
        assert.equal(j.decision, undefined, op);
        assert.equal(j.by, undefined, op);
    }
});

test("files-edit judge: an allow that read an unknown fact answers nothing, and one that read others holds", () => {
    assert.equal(judge([["allow", "(c) => !c.referenced"]], { referenced: null }).decision, undefined);
    assert.equal(judge([["allow", "(c) => c.size < 100"]], { size: null }).decision, undefined);
    assert.equal(judge([["allow", "(c) => c.size < 100"]], { referenced: null }).decision, "allow");
});

test("files-edit judge: the time is read once and reported only when a rule read it", () => {
    const ended = judge([["allow", '(c) => c.now < "2020-01-01T00:00:00Z"']]);
    assert.equal(ended.decision, undefined);
    assert.match(ended.now, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(judge([["allow", '(c) => c.now < "2999-01-01T00:00:00Z"']]).decision, "allow");
    assert.equal("now" in judge([["allow", "(c) => true"]]), false);
});

// --- whose rule it is ---

test("files-edit judge: another run's rule is not read, a global one is dropped from storage, and another consumer's never answers", () => {
    P.addRunPolicy("owner", { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x", origin: "person" });
    assert.equal(P.judgeFilesEdit("owner", FILE).decision, "allow");
    assert.equal(P.judgeFilesEdit("other", FILE).decision, undefined);
    P.addRunPolicy("fetcher", { consumer: "fetch", effect: "allow", source: "(c) => true", label: "x", origin: "person" });
    assert.equal(P.judgeFilesEdit("fetcher", FILE).decision, undefined);
    const row = (scope) => ({ id: "p1", scope, consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x" });
    assert.equal(validList([row("global")], "global").length, 0);
    assert.equal(validList([row("run")], "run").length, 1);
});

test("files-edit judge: the session view's default row for it refuses", () => {
    const row = P.sessionPolicies("owner").rows.find((r) => r.consumer === "files-edit" && r.layer === "default");
    assert.equal(row.entry.effect, "deny");
});
