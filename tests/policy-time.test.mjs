// policy-time.test.mjs — how a policy reads the time, `c.now`, a string like any other fact, and what its text is said to read.

import test from "node:test";
import assert from "node:assert/strict";
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { clockScan, laterInstants, policyInstants, policyEnds, policyNow, isInstant, timesOf } = await import("../src/readonly-exec/policy-time.ts");

const T = "2026-06-30T12:00:00Z", BEFORE = "2026-06-30T11:59:59Z", AFTER = "2026-06-30T12:00:01Z";
const run = (source, now = T, effect = "allow", facts = { host: "a.com" }) => evalPolicy(source, facts, effect, { now });
const ABSENT = "not allowed in a policy: the call has no field 'now'";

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

// --- every other read is a read of a string ---

test("the time is a string: any read by name answers it, and the verdict says it was read", () => {
    for (const src of [
        `(c) => c.now === "${T}"`, "(c) => c.now.length === 20", '(c) => c.now.slice(0, 10) === "2026-06-30"', '(c) => c.now.startsWith("2026-06")', "(c) => /T12:/.test(c.now)",
        '(c) => typeof c.now === "string"', '(c) => c["now"].endsWith("Z")', '(c) => { const k = "now"; return c[k].length === 20; }', `({ now }) => now === "${T}"`,
        `(c) => { const { now } = c; return now <= "${T}"; }`, '(c) => c.now < "2026-07"', `(c) => c?.now === "${T}"`, '(c) => ["2026-06-30"].includes(c.now.slice(0, 10))',
    ]) for (const effect of ["allow", "deny", "ask"]) assert.deepEqual(run(src, T, effect), { decision: effect, readNow: true }, `${effect}: ${src}`);
});

test("a compare with a number, a field of the string that is not there, and now of anything but the call are broken, as for any fact", () => {
    for (const src of ["(c) => c.now < 5", "(c) => 5 > c.now", "(c) => c.now", "(c) => c.now.lenght > 1", `(c) => c.host.now < "${T}"`, `(c) => c.o.nope < "${T}"`, "(c) => c.now()"])
        for (const effect of ["allow", "deny", "ask"]) {
            const r = run(src, T, effect, { host: "a.com", o: { a: 1 } });
            assert.equal(r.decision, undefined, src);
            assert.ok(r.broken, src);
        }
    assert.deepEqual(run(`(c) => c.o.now === "${BEFORE}"`, T, "allow", { o: { now: BEFORE } }), { decision: "allow" }, "a deeper fact of that name is that fact");
});

test("a wholesale read of the call holds no time", () => {
    for (const src of ['(c) => Object.keys(c).includes("now")', '(c) => JSON.stringify(c).includes("2026")', '(c) => Object.values({ ...c }).length !== 1'])
        assert.deepEqual(run(src), { decision: undefined }, src);
});

test("a compare with text that is no instant is judged as the text it is, and breaks nothing", () => {
    for (const lit of ["2026-06-30T12:00:00", "2026-06-30", "2026-06-31T00:00:00Z", "MARKER"]) {
        assert.deepEqual(run(`(c) => c.now < "${lit}"`), { decision: T < lit ? "allow" : undefined, readNow: true }, lit);
        assert.deepEqual(run(`(c) => c.host === "a.com" || c.now < "${lit}"`), { decision: "allow" }, lit);
    }
});

test("with no instant given the compare is broken, and a policy that does not reach it is not", () => {
    for (const src of [`(c) => c.now < "${T}"`, "(c) => c.now.length === 20", "({ now }) => now.length === 20"])
        assert.deepEqual(evalPolicy(src, {}), { decision: undefined, broken: ABSENT }, src);
    assert.deepEqual(evalPolicy(`(c) => c.a === 1 || c.now < "${T}"`, { a: 1 }), { decision: "allow" });
});

test("a fact named now is never taken for the time, with an instant given or without", () => {
    assert.deepEqual(run(`(c) => c.now === "${AFTER}"`, AFTER, "allow", { now: BEFORE }), { decision: "allow", readNow: true });
    assert.deepEqual(evalPolicy("(c) => c.now.length > 0", { now: BEFORE }), { decision: undefined, broken: ABSENT });
    assert.deepEqual(run('(c) => Object.keys(c).includes("now")', T, "allow", { now: BEFORE }), { decision: undefined });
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

// --- what a rule's text is said to read (POLICIES.md, "A rule that reads the time", the table) ---

/** Each source, and whether its times are derived. Over the facts of FORMS_FACTS every one of them reads the time when judged. */
const FORMS = [
    [`(c) => c.now < "${T}"`, true], [`(c) => "${T}" <= c.now`, true], [`(call) => !(call.now > "${T}")`, true],
    [`(c) => c.l.some((x) => c.now >= "${T}")`, true], [`(c) => c.l.every((x) => c[x] === 2 || c.now < "${T}")`, false],
    [`(c) => { const h = c.host; return c.now < "${T}" && h.length > 0; }`, true],
    [`(c) => c.argv[c.n].length > 0 && c.now < "${T}"`, true], [`(c) => c["n" + ""] === 2 || c.now < "${T}"`, false],
    // A literal that is not a full, real instant.
    ['(c) => c.now < "2026-01-31"', false], ['(c) => c.now < "2026-02-30T12:00:00Z"', false], ['(c) => "2026-06-30T24:00:00Z" > c.now', false],
    // A read by name in any other form.
    ['(c) => c.now.slice(0, 10) === "2026-06-30"', false], ['(c) => c.now.startsWith("2026")', false], ["(c) => /^2026/.test(c.now)", false],
    [`(c) => c.now === "${T}"`, false], [`(c) => { const t = c.now; return t < "${T}"; }`, false], [`(c) => c["now"] < "${T}"`, false],
    [`({ now }) => now < "${T}"`, false], [`(c) => { const { now } = c; return now < "${T}"; }`, false], [`(c) => [c].some(({ now }) => now < "${T}")`, false],
    [`(c) => { for (const { now } of [c]) { if (now < "${T}") return true; } return false; }`, false],
    [`(c) => c?.now < "${T}"`, false], ["(c) => c.now <= c.now", false], ["(c) => `${c.now}`.length === 20", false],
    [`const L = "${T}";\n(c) => c.now < L`, false], [`(c) => c.now < "${T.slice(0, 10)}" + "${T.slice(10)}"`, false], [`(c) => c.now < \`${T}\``, false],
    // The call under another name, or handed on.
    [`(c) => { const d = c; return d.now < "${T}"; }`, false], [`(c) => [c].some((d) => d.now < "${T}")`, false],
    [`const f = (d) => d.now < "${T}";\n(c) => f(c)`, false], [`(c) => ({ c }).c.now < "${T}"`, false], [`const f = (c) => c.now < "${T}";\nf`, false],
    [`(c) => (c.n === 1 ? c : c).now < "${T}"`, false],
    // A key computed at run time: on the call, and on anything once the call was handed on.
    [`(c) => { const k = "now"; return c[k] < "${T}"; }`, false], [`(c) => c["n" + "ow"] < "${T}"`, false], [`(c) => c[\`now\`] < "${T}"`, false],
    [`(c) => ["now"].some((k) => c[k] < "${T}")`, false], [`(c) => { const d = [c]; const k = "now"; return d[0][k] < "${T}"; }`, false],
    [`const f = (d, k) => d[k] < "${T}";\n(c) => f(c, "now")`, false],
    // The function as a declaration or an expression, parentheses, and a name written with an escape.
    [`function when(c) { return c.now < "${T}"; }`, true], [`const h = "a.com";\nfunction when(c) { return c.host === h && "${T}" > c.now; }`, true],
    [`function when(c) { const d = c; return d.now < "${T}"; }`, false],
    [`(function (c) { return c.now < "${T}"; })`, true], [`((c) => ((c).now) < ("${T}"))`, true], [`(c) => (c?.now) < "${T}"`, false],
    [`(c) => c.n\\u006fw < "${T}"`, true], [`(c) => c["n\\u006fw"] < "${T}"`, false],
];
const FORMS_FACTS = { host: "a.com", n: 1, l: ["n"], argv: ["a", "b"] };

test("a rule's times are derived only when every read of the time is a compare of the call's own now with a full, real instant", () => {
    for (const [src, derived] of FORMS) {
        assert.equal(clockScan(src).other, !derived, src);
        assert.equal(timesOf(src, BEFORE, "fetch").unmeasured, derived ? undefined : true, src);
    }
    for (const src of ["(c) => c.argv[c.n] === \"b\"", '(c) => c["host"] === "a.com"', '({ host }) => host === "a.com"', '(c) => { const d = c; return d.host === "a.com"; }', "() => true", "(c) => Object.keys(c).length > 0"])
        assert.deepEqual([clockScan(src), timesOf(src, BEFORE, "fetch")], [{ atoms: [], other: false }, { times: [BEFORE], later: [] }], src);
});

test("no evaluation reads the time in a rule whose text is said to read none, and a derived rule changes at no time it does not name", () => {
    const at = (s) => policyNow(Date.parse(T) + s * 1000), clock = [-86400, -2, -1, 0, 1, 2, 86400].map(at);
    for (const [src, derived] of FORMS) {
        const seen = clock.map((now) => run(src, now, "allow", FORMS_FACTS));
        assert.ok(seen.some((r) => r.readNow), `the evaluator answers now: ${src} (${seen[0].broken})`);
        const scan = clockScan(src);
        assert.ok(scan.atoms.length > 0 || scan.other, src);
        if (!derived) continue;
        // Between two of the measured times the answer is one answer: the time before is the last measured at or before it.
        const { times } = timesOf(src, clock[0], "fetch");
        clock.forEach((now, i) => assert.deepEqual(seen[i], run(src, times.filter((t) => t <= now).at(-1), "allow", FORMS_FACTS), `${src} at ${now}`));
    }
});

test("past the limit of later instants the rule is measured at the card's time alone and said to be", () => {
    const over = (n) => `(c) => ${Array.from({ length: n }, (_, i) => `c.now < "${policyNow(Date.parse(T) + i * 1000)}"`).join(" || ")}`;
    for (const [consumer, most] of [["fetch", 8], ["act", 8], ["sh", 8], ["setting", 3]]) {
        assert.equal(timesOf(over(most), BEFORE, consumer).later.length, most, consumer);
        assert.deepEqual(timesOf(over(most + 1), BEFORE, consumer), { times: [BEFORE], later: [], unmeasured: true }, consumer);
        assert.equal(laterInstants(over(most + 1), BEFORE).length, most + 1);
    }
});

test("the instant is UTC to the second", () => {
    assert.equal(policyNow(Date.UTC(2026, 5, 30, 12, 0, 0, 999)), T);
    assert.ok(isInstant(T) && !isInstant(null) && !isInstant([T]));
});

// --- when a rule ends ---

test("a rule ends at the earliest bound its whole condition needs, and a bound any other part can do without is none", () => {
    const LATE = "2026-07-30T12:00:00Z";
    for (const [source, at] of [
        [`(c) => c.now < "${T}"`, T], [`(c) => c.now <= "${T}"`, AFTER], [`(c) => "${T}" > c.now`, T],
        [`(c) => c.host === "a.com" && (c.now < "${LATE}" && c.now < "${T}")`, T],
        [`(c) => !(c.now >= "${T}")`, T], [`(c) => !(c.host === "b.com" || c.now > "${T}")`, AFTER], [`(c) => !!(c.now < "${T}")`, T],
        [`const h = "a.com";\n(c) => c.host === h && c.now < "${T}"`, T],
        [`(c) => c.now >= "${T}"`], [`(c) => !(c.now < "${T}")`], [`(c) => c.host === "a.com" || c.now < "${T}"`],
        [`(c) => !(c.host === "a.com" && c.now >= "${T}")`], [`(c) => c.host === "a.com" ? c.now < "${T}" : true`],
        [`(c) => { return c.now < "${T}"; }`], [`(c) => c.now < "soon"`], [`(c) => c.now < "2026-06-30"`], [`(c) => c.now.slice(0, 10) === "2026-06-30"`], ["(c) => true"], ["(c) =>"],
    ]) assert.equal(policyEnds(source), at, source);
});
