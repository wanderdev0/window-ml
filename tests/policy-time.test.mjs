// policy-time.test.mjs — how a policy reads the time: `c.now` against a literal instant, and nothing else.

import test from "node:test";
import assert from "node:assert/strict";
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { policyInstants, policyEnds, policyNow, isInstant } = await import("../src/readonly-exec/policy-time.ts");
const { NOW_REFUSAL } = await import("../src/readonly-exec/limits.ts");

const T = "2026-06-30T12:00:00Z", BEFORE = "2026-06-30T11:59:59Z", AFTER = "2026-06-30T12:00:01Z";
const run = (source, now = T, effect = "allow", facts = { host: "a.com" }) => evalPolicy(source, facts, effect, { now });
const REFUSED = `not allowed in a policy: ${NOW_REFUSAL}`;

// --- the compare ---

test("each operator, either way round, answers for the second before, the instant and the second after", () => {
    const want = { "<": [1, 0, 0], "<=": [1, 1, 0], ">": [0, 0, 1], ">=": [0, 1, 1] };
    const swapped = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
    for (const [op, holds] of Object.entries(want)) [BEFORE, T, AFTER].forEach((now, i) => {
        const decision = holds[i] ? "allow" : undefined;
        assert.deepEqual(run(`(c) => c.now ${op} "${T}"`, now), { decision, readNow: true }, `c.now ${op} T at ${now}`);
        assert.deepEqual(run(`(c) => "${T}" ${swapped[op]} c.now`, now), { decision, readNow: true }, `T ${swapped[op]} c.now at ${now}`);
    });
});

test("the root may go by another name, and the compare may stand in a nested arrow", () => {
    assert.equal(run(`(call) => { const d = call; return d.now >= "${T}"; }`).decision, "allow");
    assert.equal(run(`(c) => c.l.some((x) => x === 1 && c.now <= "${T}")`, T, "allow", { l: [1] }).decision, "allow");
});

test("a verdict says it read the time only when the compare was reached", () => {
    assert.deepEqual(run(`(c) => c.host === "a.com" || c.now < "${T}"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => c.host === "b.com" || c.now < "${T}"`), { decision: undefined, readNow: true });
});

// --- every other read is broken ---

test("any other read of the time is broken, whatever the effect", () => {
    const bad = [
        "(c) => c.now", '(c) => c["now"] < "' + T + '"', '(c) => { const k = "now"; return c[k] < "' + T + '"; }',
        `(c) => { const { now } = c; return now < "${T}"; }`, `({ now }) => now < "${T}"`, `(c) => { const n = c.now; return n < "${T}"; }`,
        `(c) => c?.now < "${T}"`, `(c) => c.now === "${T}"`, `(c) => c.now !== "${T}"`, "(c) => c.now < c.now", "(c) => typeof c.now === \"string\"",
        "(c) => `${c.now}` < \"" + T + "\"", "(c) => c.now.startsWith(\"2026\")", "(c) => [c.now].length === 1", `(c) => String(c.now) < "${T}"`,
        `(c) => { const t = "${T}"; return c.now < t; }`, "(c) => c.now < `" + T + "`", `(c) => c.now < "2026" + "-06-30T12:00:00Z"`,
        `(c) => c.now < ["${T}"][0]`, "(c) => c.now < 5", `(c) => c.host.now < "${T}"`, `(c) => c.o.now < "${T}"`,
    ];
    for (const src of bad) for (const effect of ["allow", "deny", "ask"]) {
        const r = run(src, BEFORE, effect, { host: "a.com", o: { now: BEFORE } });
        assert.equal(r.decision, undefined, src);
        assert.match(r.broken ?? "", /^not allowed in a policy: /, src);
    }
});

test("a wholesale read of the call holds no time", () => {
    for (const src of ['(c) => Object.keys(c).includes("now")', '(c) => JSON.stringify(c).includes("2026")', '(c) => Object.values({ ...c }).length !== 1'])
        assert.deepEqual(run(src), { decision: undefined }, src);
});

test("a literal that is not an instant in the one form breaks the policy on a call that never reaches it", () => {
    for (const lit of ["2026-06-30T12:00:00", "2026-06-30T12:00:00+00:00", "2026-06-30T12:00:00.000Z", "2026-06-30t12:00:00z", "2026-06-30 12:00:00Z", "2026-06-30",
        "2026-02-31T00:00:00Z", "2026-06-30T24:00:00Z", "2026-06-30T12:00:60Z", "2026-06-30T12:60:00Z", "2026-06-30T12:00:00Z\\n", "２026-06-30T12:00:00Z", "MARKER"]) {
        const r = run(`(c) => c.host === "a.com" || c.now < "${lit}"`);
        assert.deepEqual(r, { decision: undefined, broken: REFUSED }, lit);
    }
});

test("with no instant given the compare is broken, and a policy that does not reach it is not", () => {
    assert.deepEqual(evalPolicy(`(c) => c.now < "${T}"`, {}), { decision: undefined, broken: REFUSED });
    assert.deepEqual(evalPolicy(`(c) => c.a === 1 || c.now < "${T}"`, { a: 1 }), { decision: "allow" });
});

test("a fact named now is refused as every other read, never taken for the clock", () => {
    assert.equal(run(`(c) => c.now < "${T}"`, AFTER, "allow", { now: BEFORE }).decision, undefined);
});

test("one source gives each instant its own answer though it is parsed once", () => {
    const src = `(c) => c.now < "${T}"`;
    assert.deepEqual([BEFORE, AFTER, BEFORE].map((n) => run(src, n).decision), ["allow", undefined, "allow"]);
});

// --- the instants a rule names ---

test("the instants of a rule are listed from its text, once each and in order", () => {
    assert.deepEqual(policyInstants(`(c) => c.now >= "${AFTER}" || (c.host === "x" && "${T}" > c.now) || c.now < "${AFTER}"`), [T, AFTER]);
    assert.deepEqual(policyInstants(`(c) => c.host === "${T}"`), []);
    assert.deepEqual(policyInstants("(c) => c.now <"), []);
});

test("the instant is UTC to the second", () => {
    assert.equal(policyNow(Date.UTC(2026, 5, 30, 12, 0, 0, 999)), T);
    assert.ok(isInstant(T) && !isInstant(null) && !isInstant([T]));
});

// --- when a rule ends ---

test("a rule ends at the earliest bound its whole condition needs, and a bound any other part can do without is none", () => {
    const LATE = "2026-07-30T12:00:00Z";
    for (const [source, at] of [
        [`(c) => c.now < "${T}"`, T], [`(c) => c.now <= "${T}"`, T], [`(c) => "${T}" > c.now`, T],
        [`(c) => c.host === "a.com" && (c.now < "${LATE}" && c.now < "${T}")`, T],
        [`(c) => !(c.now >= "${T}")`, T], [`(c) => !(c.host === "b.com" || c.now > "${T}")`, T], [`(c) => !!(c.now < "${T}")`, T],
        [`const h = "a.com";\n(c) => c.host === h && c.now < "${T}"`, T],
        [`(c) => c.now >= "${T}"`], [`(c) => !(c.now < "${T}")`], [`(c) => c.host === "a.com" || c.now < "${T}"`],
        [`(c) => !(c.host === "a.com" && c.now >= "${T}")`], [`(c) => c.host === "a.com" ? c.now < "${T}" : true`],
        [`(c) => { return c.now < "${T}"; }`], [`(c) => c.now < "soon"`], ["(c) => true"], ["(c) =>"],
    ]) assert.equal(policyEnds(source), at, source);
});
