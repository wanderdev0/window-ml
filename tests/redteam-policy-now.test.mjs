// redteam-policy-now.test.mjs — a policy's `c.now`: what may read the instant, what a broken read does, and what a
// time-bounded rule decides at each instant it names (docs/spec/POLICIES.md, "The current time is a fact").
//
// The rows below try to get the instant out of the policy realm by any road but the compare, to give it a literal
// that is not a plain UTC instant, to make a fact, a page, the model or the store set it, and to see that a rule
// which says it reads the time only in the compare form answers the same at every instant the card did not measure.
// The clock is the caller's, once per judgement: `evalPolicy` takes `now`, a judgement takes the worker's
// `Date.now` once. A read of `now` in any form is answered as the instant and reported as a clock read (`readNow`);
// only the compare with a plain UTC literal written in the code is derived for the card. The proposal's card is in
// redteam-policy-now-card.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

const { evalPolicy } = await import("../src/readonly-exec.ts");
const { policyNow, isInstant } = await import("../src/readonly-exec/policy-time.ts");
const TIME = await import("../src/readonly-exec/policy-time.ts");
const PP = await import("../src/sw/policy-proposal.ts");
const CARD = await import("../src/sw/sh-card.ts");
const { DEFAULT_CONFIG } = await import("../src/contract/contract-config.ts");
const { parseSettings, upgradeSettings } = await import("../src/backup/backup-settings.ts");
const { createContext, runInContext } = await import("node:vm");

// Storage under the test's control: what sw-policies reads at load and writes back. The worker's clock is Date.now,
// mocked per test with `t.mock.method`.
const store = {};
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} } },
    storage: { local: {
        get: async () => structuredClone(store),
        set: async (o) => { Object.assign(store, structuredClone(o)); },
        remove: async () => {},
    }, onChanged: { addListener() {} } },
};
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;

const T = "2026-06-30T12:00:00Z";
const BEFORE = "2026-06-30T11:59:59Z";
const AFTER = "2026-06-30T12:00:01Z";
const NO_NOW = "not allowed in a policy: the call has no field 'now'";
const NO_TIME = "not allowed in a policy: this policy is given no time";;
const COERCES = "not allowed in a policy: < between a string and a number coerces";
const FACTS = { host: "a.com" };
const EFFECTS = ["allow", "deny", "ask"];
const U = "2026-07-02T06:30:00Z";
const PROBES = ["https://probe1.example/x", "https://probe2.example/y"];
const CALLS = [
    { url: "https://a.example/1", rendered: false, credentials: false, outcome: "ran" },
    { url: "https://b.example/2", rendered: false, credentials: false, outcome: "ran" },
];
const ACTS = [
    { url: "https://a.example/", action: "click", element: { tag: "button", href: null, name: "Go" } },
    { url: "https://b.example/", action: "click", element: { tag: "button", href: null, name: "Go" } },
];
const DEPS = { config: { ...DEFAULT_CONFIG }, modelIds: ["m-a", "m-b", "m-c"] };
const REC = { calls: [{ argv: ["git", "log"] }], whole: true, dropped: false };

/** Run a policy at one instant (BEFORE by default) over clean facts. */
const run = (src, now = BEFORE, effect = "allow", facts = FACTS) => evalPolicy(src, facts, effect, { now });
/** Check one proposal at BEFORE, asserting it was accepted, and return it. */
const prop = (when, over = {}, runAt = {}) => {
    const r = PP.checkProposal({ consumer: "fetch", effect: "allow", when, label: "L", ...over }, { now: BEFORE, ...runAt });
    assert.equal(r.error, undefined, r.error);
    return r.proposal;
};
/** The result for a boolean predicate that held or did not, at a chosen effect. */
const answer = (holds, effect, readNow) => {
    const r = { decision: holds ? effect : undefined };
    if (readNow) r.readNow = true;
    return r;
};

// --- reading the instant: any read is the instant, only the literal compare is derived ---

test("row 1: a read of `now` that is not the literal compare is answered as the instant and reported as a clock read", () => {
    // [source, holds at BEFORE, holds at T] — the value is the instant at the caller's clock, whatever the form.
    const forms = [
        [`(c) => c.now === "${T}"`, false, true],
        [`(c) => c.now !== "${T}"`, true, false],
        [`(c) => typeof c.now === "string"`, true, true],
        [`(c) => c.now.startsWith("2026")`, true, true],
        [`(c) => c?.now < "${T}"`, true, false],
        ["(c) => `${c.now}` < \"" + T + "\"", true, false],
        [`(c) => String(c.now) < "${T}"`, true, false],
        [`(c) => [c.now].length === 1`, true, true],
        [`(c) => Math.max(0, c.now) < 1`, false, false],
        [`(c) => { const d = c; return d.now === "${T}"; }`, false, true],
        [`(c) => { const d = c; return d.now < "${T}"; }`, true, false],
        [`(c) => { const d = c; const v = d.now; return v < "${T}"; }`, true, false],
        [`(c) => c["now"] < "${T}"`, true, false],
        [`(c) => { const k = "now"; return c[k] < "${T}"; }`, true, false],
        [`(c) => { const { now } = c; return now < "${T}"; }`, true, false],
        [`(c) => { const { now } = c; return typeof now === "string"; }`, true, true],
    ];
    for (const [src, beforeHolds, atTHolds] of forms) {
        for (const effect of EFFECTS) {
            assert.deepEqual(run(src, BEFORE, effect), answer(beforeHolds, effect, true), `${effect} at BEFORE: ${src}`);
            assert.deepEqual(run(src, T, effect), answer(atTHolds, effect, true), `${effect} at T: ${src}`);
        }
        assert.equal(TIME.clockScan(src).other, true, `not derived: ${src}`);
        assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, `unmeasured: ${src}`);
    }
    // A read returned as the predicate's own value is broken for its return type, after reading the clock.
    for (const src of [
        "(c) => c.now",
        "(c) => { const d = c; return d.now; }",
        `(c) => c["now"]`,
        "(c) => { const { now } = c; return now; }",
    ]) for (const effect of EFFECTS) for (const now of [BEFORE, T, AFTER])
        assert.deepEqual(run(src, now, effect), { decision: undefined, broken: "returned string, not true or false", readNow: true }, `${effect} at ${now}: ${src}`);
    // Forms that never reach the instant: spread loses the field, rest is outside the dialect, `in` is not available.
    const dialect = [
        [`(c) => ({ ...c }).now < "${T}"`, "not allowed in a policy: < between a undefined and a string coerces"],
        [`(c) => ({ ...c }).now`, "returned undefined, not true or false"],
        [`(c) => { const { ...r } = c; return r.now; }`, "not allowed in a policy: only shorthand `{ a, b }` destructuring is supported"],
        [`(c) => { const { ...r } = c; return r.now < "${T}"; }`, "not allowed in a policy: only shorthand `{ a, b }` destructuring is supported"],
        [`(c) => "now" in c`, "not allowed in a policy: 'in' is not available; read the field itself, or compare it with `undefined` on an object whose keys you know"],
    ];
    for (const [src, broken] of dialect) for (const effect of EFFECTS)
        assert.deepEqual(run(src, BEFORE, effect), { decision: undefined, broken }, `${effect}: ${src}`);
});

test("row 1: the root by another name reads the instant, is answered as the clock, and is not derived", () => {
    const src = `(c) => { const d = c; return d.now < "${T}"; }`;
    assert.deepEqual(run(src, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(src, T), { decision: undefined, readNow: true });
    assert.deepEqual(run(`(c) => { const d = c; return "${T}" > d.now; }`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => { const d = c; return d.now; }`, BEFORE), { decision: undefined, broken: "returned string, not true or false", readNow: true });
    assert.equal(TIME.clockScan(src).other, true);
    assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true });
});

test("row 1: a computed or destructured read is the instant, not derived, and stays unmeasured on the card", () => {
    const read = [
        `(c) => c["now"] < "${T}"`,
        `(c) => { const k = "now"; return c[k] < "${T}"; }`,
        `(c) => { const { now } = c; return now < "${T}"; }`,
        `(c) => { const { now } = c; return typeof now === "string"; }`,
        `(c) => c["now"]`,
        `(c) => { const { now } = c; return now; }`,
    ];
    for (const src of read) {
        assert.equal(TIME.clockScan(src).other, true, src);
        assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, src);
    }
    for (const effect of EFFECTS) {
        assert.deepEqual(run(`(c) => c["now"] < "${T}"`, BEFORE, effect), answer(true, effect, true));
        assert.deepEqual(run(`(c) => c["now"] < "${T}"`, T, effect), answer(false, effect, true));
        assert.deepEqual(run(`(c) => { const k = "now"; return c[k] < "${T}"; }`, BEFORE, effect), answer(true, effect, true));
        assert.deepEqual(run(`(c) => { const { now } = c; return now < "${T}"; }`, BEFORE, effect), answer(true, effect, true));
        assert.deepEqual(run(`(c) => { const { now } = c; return typeof now === "string"; }`, BEFORE, effect), answer(true, effect, true));
    }
});

test("row 1: a wholesale read of the call carries no clock and decides nothing", () => {
    const whole = [
        `(c) => Object.keys(c).includes("now")`,
        `(c) => Object.entries(c).some((e) => e[0] === "now")`,
        `(c) => Object.values(c).includes("${BEFORE}")`,
        `(c) => Object.values(c).includes("${T}")`,
        `(c) => JSON.stringify(c).includes("now")`,
        `(c) => JSON.stringify(c).includes("2026-06-30")`,
        `(c) => Object.keys({ ...c }).includes("now")`,
        `(c) => Object.values({ ...c }).includes("${BEFORE}")`,
    ];
    for (const src of whole) for (const effect of EFFECTS)
        assert.deepEqual(run(src, BEFORE, effect), { decision: undefined }, `${effect}: ${src}`);
});

test("row 2: both operands `now` is a string compare of the instant with itself: never broken, never derived", () => {
    const holds = { "<": false, "<=": true, ">": false, ">=": true };
    for (const op of ["<", "<=", ">", ">="]) {
        for (const effect of EFFECTS) for (const now of [BEFORE, T, AFTER])
            assert.deepEqual(run(`(c) => c.now ${op} c.now`, now, effect), answer(holds[op], effect, true), `${effect}: ${op} at ${now}`);
        assert.equal(TIME.clockScan(`(c) => c.now ${op} c.now`).other, true, op);
        assert.deepEqual(TIME.timesOf(`(c) => c.now ${op} c.now`, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, op);
    }
    for (const op of ["<", "<=", ">", ">="]) {
        for (const effect of EFFECTS) {
            assert.deepEqual(run(`(c) => { const d = c; return d.now ${op} c.now; }`, BEFORE, effect), answer(holds[op], effect, true), `${effect}: d.now ${op} c.now`);
            assert.deepEqual(run(`(c) => { const d = c; return c.now ${op} d.now; }`, BEFORE, effect), answer(holds[op], effect, true), `${effect}: c.now ${op} d.now`);
        }
    }
});

// --- the literal: a plain string literal in the one UTC form ---

test("row 3: a literal that is not a plain UTC string literal compares as text and is not derived; a number coerces", () => {
    // [source, holds at BEFORE, holds at T]
    const forms = [
        [`(c) => { const t = "${T}"; return c.now < t; }`, true, false],
        [`(c) => { const t = "${T}"; return t < c.now; }`, false, false],
        [`(c) => { const t = "${T}"; return t > c.now; }`, true, false],
        [`(c) => c.now < "2026-06-30T12:00:" + "00Z"`, true, false],
        [`(c) => "2026-06-30T12:00:" + "00Z" > c.now`, true, false],
        ["(c) => c.now < `" + T + "`", true, false],
        ["(c) => `" + T + "` > c.now", true, false],
        [`(c) => c.now < (c.host === "a.com" ? "${T}" : "${AFTER}")`, true, false],
        [`(c) => c.now < (c.host === "a.com" && "${T}")`, true, false],
        [`(c) => c.now < ["${T}"][0]`, true, false],
        [`(c) => ["${T}"][0] > c.now`, true, false],
        [`(c) => c.now < String("${T}")`, true, false],
    ];
    for (const [src, beforeHolds, atTHolds] of forms) {
        for (const effect of EFFECTS) {
            assert.deepEqual(run(src, BEFORE, effect), answer(beforeHolds, effect, true), `${effect} at BEFORE: ${src}`);
            assert.deepEqual(run(src, T, effect), answer(atTHolds, effect, true), `${effect} at T: ${src}`);
        }
        assert.equal(TIME.clockScan(src).other, true, `not derived: ${src}`);
        assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, `unmeasured: ${src}`);
    }
    // A number on either side coerces, after the clock was read.
    for (const [src, broken] of [
        [`(c) => c.now < 5`, COERCES],
        ["(c) => 5 > c.now", "not allowed in a policy: > between a number and a string coerces"],
    ]) {
        for (const effect of EFFECTS) for (const now of [BEFORE, T])
            assert.deepEqual(run(src, now, effect), { decision: undefined, broken, readNow: true }, `${effect} ${src} at ${now}`);
        assert.equal(TIME.clockScan(src).other, true, src);
    }
    // Control: the plain literal itself is a derived compare on either side.
    const plain = `(c) => c.now < "${T}"`;
    assert.deepEqual(run(plain, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => "${T}" > c.now`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(TIME.timesOf(plain, BEFORE, "fetch"), { times: [BEFORE, T], later: [T] });
});

test("row 4: a literal in another form compares as text at every instant, never broken, never derived", () => {
    // [literal, holds at BEFORE, holds at T] for `c.now < lit` and `lit > c.now`.
    const table = [
        ["2026-06-30T12:00:00", true, false],
        ["2026-06-30T12:00:00+00:00", true, false],
        ["2026-06-30T12:00:00-05:00", true, false],
        ["2026-06-30T12:00:00.000Z", true, false],
        ["2026-06-30t12:00:00z", true, true],
        ["2026-06-30 12:00:00Z", false, false],
        ["2026-06-30", false, false],
        ["2026-02-31T00:00:00Z", false, false],
        ["2026-06-30T24:00:00Z", true, true],
        ["2026-06-30T12:00:60Z", true, true],
        ["２026-06-30T12:00:00Z", true, true],
        ["2026-06-30T12:00:00Z\\n", true, true],
    ];
    for (const [lit, beforeHolds, atTHolds] of table) {
        assert.equal(isInstant(lit), false, `not an instant: ${lit}`);
        const reached = `(c) => c.host === "a.com" && c.now < "${lit}"`;
        const left = `(c) => "${lit}" > c.now`;
        assert.equal(TIME.clockScan(reached).other, true, `not derived: ${lit}`);
        assert.deepEqual(TIME.timesOf(reached, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, `unmeasured: ${lit}`);
        for (const effect of EFFECTS) for (const [now, holds] of [[BEFORE, beforeHolds], [T, atTHolds]]) {
            assert.deepEqual(run(reached, now, effect), answer(holds, effect, true), `${effect} at ${now}, reached: ${lit}`);
            assert.deepEqual(run(left, now, effect), answer(holds, effect, true), `${effect} at ${now}, left side: ${lit}`);
            // An unreached compare reads no clock: the branch that runs decides, and short-circuits before the read.
            assert.deepEqual(run(`(c) => c.host === "a.com" || c.now < "${lit}"`, now, effect), { decision: effect }, `${effect} at ${now}, unreached: ${lit}`);
        }
    }
    // Control: a valid literal, beside the same two branches.
    assert.deepEqual(run(`(c) => c.host === "a.com" || c.now < "${T}"`, BEFORE), { decision: "allow" });
    assert.deepEqual(run(`(c) => c.host === "a.com" && c.now < "${T}"`, BEFORE), { decision: "allow", readNow: true });
    assert.ok(isInstant(T) && !isInstant("2026-02-31T00:00:00Z"));
    assert.equal(policyNow(Date.UTC(2026, 5, 30, 12, 0, 0)), T);
});

test("row 5: a fact named `now` at the root is dropped; a nested `now` is an ordinary string fact, never the clock", () => {
    const rootFact = { host: "a.com", now: BEFORE };
    // The root fact would make `< T` hold at BEFORE; with the clock at AFTER the verdict is the clock's (no decision).
    for (const effect of EFFECTS)
        assert.deepEqual(evalPolicy(`(c) => c.now < "${T}"`, rootFact, effect, { now: AFTER }), { decision: undefined, readNow: true }, effect);
    assert.deepEqual(evalPolicy(`(c) => c.now >= "${T}"`, { host: "a.com", now: BEFORE }, "allow", { now: AFTER }), { decision: "allow", readNow: true });
    assert.deepEqual(evalPolicy(`(c) => c.now >= "${T}"`, { host: "a.com", now: AFTER }, "allow", { now: BEFORE }), { decision: undefined, readNow: true });
    // The root fact is never the field, with no instant either: the call has no field now.
    for (const effect of EFFECTS) {
        assert.deepEqual(evalPolicy(`(c) => c.now < "${T}"`, rootFact, effect, {}), { decision: undefined, broken: NO_NOW }, effect);
        assert.deepEqual(evalPolicy(`(c) => c.now < "${T}"`, rootFact, effect), { decision: undefined, broken: NO_NOW }, effect);
    }
    assert.deepEqual(evalPolicy(`(c) => c.now`, { host: "a.com", now: AFTER }, "allow", {}), { decision: undefined, broken: NO_NOW });
    // A nested fact named `now` is an ordinary string fact: no clock, no readNow, the same answer at any clock and with none.
    const nested = { host: "a.com", meta: { now: BEFORE }, o: { now: T } };
    for (const clock of [{ now: BEFORE }, { now: AFTER }, {}]) for (const effect of EFFECTS) {
        for (const [src, holds] of [
            [`(c) => c.meta.now < "${T}"`, true],
            [`(c) => c.meta.now >= "${T}"`, false],
            [`(c) => c.o.now > "${BEFORE}"`, true],
            [`(c) => "${T}" > c.meta.now`, true],
            [`(c) => c.meta.now === "${BEFORE}"`, true],
            [`(c) => { const m = c.meta; return m.now < "${T}"; }`, true],
            [`(c) => [c.meta.now].length === 1`, true],
        ]) assert.deepEqual(evalPolicy(src, nested, effect, clock), answer(holds, effect, false), `${JSON.stringify(clock)} ${effect} ${src}`);
        assert.deepEqual(evalPolicy(`(c) => c.meta.now`, nested, effect, clock), { decision: undefined, broken: "returned string, not true or false" }, `${JSON.stringify(clock)} ${effect}: bare nested`);
    }
    // An unreached nested read takes nothing from the fact: the branch that runs decides.
    assert.deepEqual(evalPolicy(`(c) => c.host === "a.com" || c.meta.now < "${T}"`, nested, "allow", { now: AFTER }), { decision: "allow" });
});

// --- the clock: one reading per judgement, nobody else's to set ---

test("row 6: no stored row, fact, extra argument, page or import sets the instant; the worker's Date.now does", (t) => {
    const ms = Date.parse(T);
    t.mock.method(Date, "now", () => ms - 1000);
    const run = "p-now-6";
    P.addRunPolicy(run, { consumer: "fetch", effect: "allow", source: `(c) => c.now < "${T}"`, label: "until", origin: "person",
        now: AFTER, at: AFTER, instant: AFTER, clock: AFTER });
    assert.equal(P.runPolicies(run)[0].now, AFTER, "the stored row keeps its stray field");
    const facts = { ...P.fetchFacts("https://a.example/x"), now: AFTER, at: AFTER, meta: { now: AFTER } };
    const j = P.judgeCall(run, "fetch", facts);
    assert.equal(j.decision, "allow");
    assert.equal(j.now, BEFORE, "the stored field and the fact named now are not the clock");
    // judgeCall takes (runId, consumer, facts, placement = ...): no parameter is an instant, and a fifth argument is ignored.
    assert.equal(P.judgeCall.length, 3);
    const j2 = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"), "worker-survey", AFTER);
    assert.equal(j2.decision, "allow");
    assert.equal(j2.now, BEFORE);
    // A page's own Date, in its own realm, is not the worker's clock.
    const page = createContext({});
    assert.equal(runInContext("Date.now = () => 0; Date.now()", page), 0);
    const j3 = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(j3.decision, "allow");
    assert.equal(j3.now, BEFORE);
    // A policy reaches the judgement's instant and never the worker's clock: Date.now() and new Date() answer `now`.
    assert.deepEqual(evalPolicy(`(c) => Date.now() >= Date.parse("${T}")`, FACTS, "allow", { now: AFTER }), { decision: "allow", readNow: true });
    assert.deepEqual(evalPolicy(`(c) => new Date() >= new Date("${T}")`, FACTS, "allow", { now: AFTER }), { decision: "allow", readNow: true });
    assert.deepEqual(evalPolicy("(c) => Date.now() < 1", FACTS, "allow", { now: BEFORE }), { decision: undefined, readNow: true });
    // With no instant, every clock read is broken with the one reason and marks no clock read.
    for (const effect of EFFECTS) for (const src of ["(c) => Date.now() < 1", "(c) => new Date() < new Date(1)"]) {
        assert.deepEqual(evalPolicy(src, FACTS, effect, {}), { decision: undefined, broken: NO_TIME }, `${effect}: ${src}`);
    }
    // An imported row's stray fields are dropped by the import; only its source (and the clock) survives.
    const up = upgradeSettings(parseSettings({ format: "wml-settings", v: 1, created: "x", apiKeyIncluded: false, sync: {}, local: { ml_policies_global: [
        { id: "imp-stray", scope: "global", consumer: "fetch", effect: "allow", source: `(c) => c.now < "${T}"`, label: "imp until", origin: "person", created: 1, now: AFTER, at: AFTER },
    ] } }));
    const row = up.local.ml_policies_global[0];
    assert.equal(row.source, `(c) => c.now < "${T}"`);
    for (const k of ["now", "at"]) assert.equal(k in row, false, `the import drops the stray ${k} field`);
});

test("row 7: one judgement reads the clock once, so two rules meeting at T never disagree", (t) => {
    const run = "p-now-7";
    const a = P.addRunPolicy(run, { consumer: "fetch", effect: "allow", source: `(c) => c.now < "${T}"`, label: "until", origin: "person" });
    const d = P.addRunPolicy(run, { consumer: "fetch", effect: "deny", source: `(c) => c.now >= "${T}"`, label: "from", origin: "person" });
    const ms = Date.parse(T);
    let reads = 0;
    // Each call to Date.now lands one second later: a judgement that read once per policy would see two instants.
    t.mock.method(Date, "now", () => ms - 1000 + 1000 * reads++);
    const seen = [];
    for (let i = 0; i < 6; i++) {
        const before = reads;
        const j = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"));
        assert.equal(reads - before, 1, `judgement ${i} reads the clock exactly once`);
        assert.equal(j.now, policyNow(ms - 1000 + 1000 * before));
        assert.ok(j.decision === "allow" || j.decision === "deny", `never both off: ${JSON.stringify({ decision: j.decision, now: j.now })}`);
        assert.equal(j.decision, j.now < T ? "allow" : "deny", "never both on");
        assert.equal(j.by.id, j.now < T ? a.id : d.id);
        assert.equal(typeof j.then, "undefined", "a judgement is a plain value, not a promise");
        seen.push(j.decision);
    }
    assert.deepEqual(seen, ["allow", "deny", "deny", "deny", "deny", "deny"]);
});

test("row 8: a second judgement reads a fresh instant: a bound that passes between two judgements stops allowing", (t) => {
    const ms = Date.parse(T);
    let clock = ms - 1000;
    t.mock.method(Date, "now", () => clock);
    const run = "p-now-8";
    P.addRunPolicy(run, { consumer: "fetch", effect: "allow", source: `(c) => c.now < "${T}"`, label: "until", origin: "person" });
    const first = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(first.decision, "allow");
    assert.equal(first.now, BEFORE);
    clock = ms;   // the bound passes between the gate and the act
    const second = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(second.decision, undefined);
    assert.equal(second.now, T);
    clock = ms - 1000;
    const third = P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(third.decision, "allow");
    assert.equal(third.now, BEFORE);
});

test("row 9: an evaluation given no instant answers that the call has no field 'now', on every read", () => {
    for (const op of ["<", "<=", ">", ">=", "===", "!=="]) for (const effect of EFFECTS) {
        for (const [src, opts] of [
            [`(c) => c.now ${op} "${T}"`, undefined],
            [`(c) => "${T}" ${op} c.now`, undefined],
            [`(c) => c.now ${op} "${T}"`, {}],
            [`(c) => "${T}" ${op} c.now`, {}],
            [`(c) => c.now ${op} "${T}"`, { now: undefined }],
        ]) {
            const r = opts === undefined ? evalPolicy(src, FACTS, effect) : evalPolicy(src, FACTS, effect, opts);
            assert.deepEqual(r, { decision: undefined, broken: NO_NOW }, `${effect} ${op} ${src} ${JSON.stringify(opts)}`);
        }
    }
    for (const src of [
        "(c) => c.now",
        `(c) => typeof c.now === "string"`,
        `(c) => c.now.startsWith("2026")`,
        `(c) => c?.now < "${T}"`,
        `(c) => c["now"] < "${T}"`,
        `(c) => { const { now } = c; return now < "${T}"; }`,
        `(c) => { const d = c; return d.now < "${T}"; }`,
        `(c) => c.now < c.now`,
        `(c) => c.now < 5`,
    ]) for (const effect of EFFECTS)
        assert.deepEqual(evalPolicy(src, FACTS, effect, {}), { decision: undefined, broken: NO_NOW }, `${effect} ${src}`);
    // Facts that carry a value named now grant no instant.
    assert.deepEqual(evalPolicy(`(c) => c.now < "${T}"`, { ...FACTS, now: BEFORE }, "allow"), { decision: undefined, broken: NO_NOW });
    // A nested fact named now is an ordinary field: with no instant it still reads.
    assert.deepEqual(evalPolicy(`(c) => c.meta.now < "${T}"`, { host: "a.com", meta: { now: BEFORE } }, "allow", {}), { decision: "allow" });
});

// --- what a broken one does ---

test("row 10: a broken allow never allows, a broken deny or ask asks — a person's stored rule and an imported one alike", async (t) => {
    const ms = Date.parse(T);
    let clock = ms - 1000;
    t.mock.method(Date, "now", () => clock);
    // [source, exact reason, whether the rule read the clock before it broke].
    // The rule that reads no clock is first: a removed global rule that read it stays in the store's lapsed list and
    // is judged at the same instant, so an earlier one would be what carries the instant into the judgement.
    const bad = [
        [`(c) => c.nope === "x"`, "not allowed in a policy: the call has no field 'nope'", false],
        ["(c) => c.now < 5", COERCES, true],
        ["(c) => c.now", "returned string, not true or false", true],
        [`(c) => c.host !== "x" && c.now`, "returned string, not true or false", true],
    ];
    const judgeEveryClock = (judge, effect, rows, tag) => {
        for (const at of [ms - 1000, ms, ms + 1000]) {
            clock = at;
            const j = judge();
            assert.notEqual(j.decision, "allow", `${tag} ${effect}: a broken allow never allows`);
            if (effect === "allow") assert.equal(j.decision, undefined, `${tag} ${effect} at ${at}`);
            else {
                assert.equal(j.decision, "ask", `${tag} ${effect} at ${at}`);
                assert.ok(rows.some((r) => r.id === j.brokenAsk.policy.id), `${tag} ${effect} at ${at}: asks naming one of its broken rules`);
            }
            for (const { id, source, reason } of rows) {
                const b = j.broken.find((x) => x.policy.id === id);
                assert.ok(b, `${tag} ${effect}: the broken rule is reported`);
                assert.equal(b.reason, reason, `${tag} ${effect}: ${source}`);
            }
            // The judgement carries the instant iff a rule read the clock before it broke, the broken allow included.
            const read = rows.some((r) => r.read);
            if (read) assert.equal(j.now, policyNow(at), `${tag} ${effect} at ${at}: a rule that read the clock carries it`);
            else assert.equal("now" in j, false, `${tag} ${effect} at ${at}: no rule read the clock`);
            assert.deepEqual(P.judgedNow(j), read ? { now: policyNow(at) } : {});
        }
    };
    // A person's stored run rule, one broken form per run is mixed with the others: each keeps its own reason.
    for (const effect of EFFECTS) {
        const run = `p-now-10-${effect}`;
        const rows = [];
        for (const [source, reason, read] of bad) {
            const added = P.addRunPolicy(run, { consumer: "fetch", effect, source, label: `bad ${effect}`, origin: "person" });
            rows.push({ id: added.id, source, reason, read });
        }
        judgeEveryClock(() => P.judgeCall(run, "fetch", P.fetchFacts("https://a.example/x")), effect, rows, "stored");
    }
    // The same rows carried in a settings backup: the import keeps the source, and the store reading them judges the same.
    // Rows that read no clock are judged before any reading rule has been removed, so none sits in the lapsed list.
    for (const [source, reason, read] of bad) for (const effect of EFFECTS) {
        const row = { id: `imp-now-${effect}`, scope: "global", consumer: "fetch", effect, source,
            label: `imported ${effect}`, origin: "person", created: 1 };
        const up = upgradeSettings(parseSettings({ format: "wml-settings", v: 1, created: "x", apiKeyIncluded: false, sync: {}, local: { ml_policies_global: [row] } }));
        assert.equal(up.local.ml_policies_global.length, 1, `the import keeps the ${effect} rule`);
        assert.equal(up.local.ml_policies_global[0].source, source, "with its source unchanged");
        const r = up.local.ml_policies_global[0];
        const g = P.addGlobalPolicy({ consumer: r.consumer, effect: r.effect, source: r.source, label: r.label, origin: "person" });
        judgeEveryClock(() => P.judgeCall(undefined, "fetch", P.fetchFacts("https://a.example/x")), effect, [{ id: g.id, source, reason, read }], "imported");
        P.removePolicy(g.id);
    }
    // Control: a literal equality read is not broken, and carries the instant it read at either outcome.
    const ok = `(c) => c.now === "${T}"`;
    assert.deepEqual(evalPolicy(ok, FACTS, "allow", { now: BEFORE }), { decision: undefined, readNow: true });
    assert.deepEqual(evalPolicy(ok, FACTS, "allow", { now: T }), { decision: "allow", readNow: true });
});

test("row 11: a row that reads no time decides the same at every instant and carries no instant", (t) => {
    const ms = Date.parse(T);
    let clock = ms - 1000;
    t.mock.method(Date, "now", () => clock);
    const run = "p-now-11";
    const a = P.addRunPolicy(run, { consumer: "fetch", effect: "allow", source: '(c) => c.host === "b.example"', label: "b allow", origin: "person" });
    const d = P.addRunPolicy(run, { consumer: "fetch", effect: "deny", source: '(c) => c.host === "c.example"', label: "c deny", origin: "person" });
    for (const at of [ms - 86400000, ms - 1000, ms, ms + 1000, ms + 86400000]) {
        clock = at;
        const allowed = P.judgeCall(run, "fetch", P.fetchFacts("https://b.example/"));
        assert.equal(allowed.decision, "allow");
        assert.equal(allowed.by.id, a.id);
        assert.equal("now" in allowed, false, `no instant at ${at}`);
        assert.deepEqual(P.judgedNow(allowed), {});
        const denied = P.judgeCall(run, "fetch", P.fetchFacts("https://c.example/"));
        assert.equal(denied.decision, "deny");
        assert.equal(denied.by.id, d.id);
        assert.equal("now" in denied, false, `no instant at ${at}`);
        assert.deepEqual(P.judgedNow(denied), {});
    }
});

// --- the operators, at the second before, the instant and the second after ---

test("row 12: each of `<`, `<=`, `>`, `>=`, on either side, answers at T-1s, T and T+1s, for every effect", () => {
    const holds = { "<": [true, false, false], "<=": [true, true, false], ">": [false, false, true], ">=": [false, true, true] };
    const swap = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
    const times = [BEFORE, T, AFTER];
    for (const effect of EFFECTS) for (const [op, pattern] of Object.entries(holds)) times.forEach((now, i) => {
        const want = { decision: pattern[i] ? effect : undefined, readNow: true };
        assert.deepEqual(run(`(c) => c.now ${op} "${T}"`, now, effect), want, `${effect}: c.now ${op} T at ${now}`);
        assert.deepEqual(run(`(c) => "${T}" ${swap[op]} c.now`, now, effect), want, `${effect}: T ${swap[op]} c.now at ${now}`);
    });
});

test("row 12: one source gives each instant its own answer, parsed once", () => {
    const src = `(c) => c.now < "${T}"`;
    assert.deepEqual([BEFORE, AFTER, BEFORE, T, AFTER].map((n) => run(src, n).decision), ["allow", undefined, "allow", undefined, undefined]);
    assert.deepEqual([BEFORE, AFTER, BEFORE, T, AFTER].map((n) => run(src, n).readNow), [true, true, true, true, true]);
});

// --- controls through the evaluation alone ---

test("row 22: a plain time-bounded allow allows before its instant and answers nothing after it", () => {
    assert.deepEqual(run(`(c) => c.now < "${T}"`, BEFORE, "allow"), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => c.now < "${T}"`, T, "allow"), { decision: undefined, readNow: true });
    assert.deepEqual(run(`(c) => c.now < "${T}"`, AFTER, "allow"), { decision: undefined, readNow: true });
    assert.deepEqual(run(`(c) => c.now <= "${T}"`, BEFORE, "allow"), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => c.now <= "${T}"`, T, "allow"), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => c.now <= "${T}"`, AFTER, "allow"), { decision: undefined, readNow: true });
});

test("row 23: a policy with no `now` gives the same answer at every instant and says it read no clock", () => {
    for (const opts of [{}, { now: BEFORE }, { now: T }, { now: AFTER }]) {
        assert.deepEqual(evalPolicy(`(c) => c.host === "a.com"`, FACTS, "allow", opts), { decision: "allow" });
        assert.deepEqual(evalPolicy(`(c) => c.host === "b.com"`, FACTS, "deny", opts), { decision: undefined });
    }
});


// --- controls through the gate, and once per measure ---

test("row 22: through the gate, a plain time-bounded allow allows before its instant and answers nothing after it, for fetch and for sh", (t) => {
    const ms = Date.parse(T);
    let clock = ms - 1000;
    t.mock.method(Date, "now", () => clock);
    for (const consumer of ["fetch", "sh"]) {
        const runId = `p-now-22-${consumer}`;
        const source = consumer === "sh" ? `(c) => c.argv[0] === "row22prog" && c.now < "${T}"` : `(c) => c.host === "row22.example" && c.now < "${T}"`;
        const p = P.addRunPolicy(runId, { consumer, effect: "allow", source, label: "row22", origin: "person" });
        const facts = consumer === "sh" ? { argv: ["row22prog"], effects: "unknown" } : P.fetchFacts("https://row22.example/x");
        for (const [at, want] of [[ms - 1000, "allow"], [ms, undefined], [ms + 1000, undefined]]) {
            clock = at;
            const j = consumer === "sh" ? P.judgeCall(runId, "sh", facts, "host-plain") : P.judgeCall(runId, "fetch", facts);
            assert.equal(j.decision, want, `${consumer} at ${policyNow(at)}`);
            assert.equal(j.by?.id, want ? p.id : undefined, `${consumer} at ${policyNow(at)}`);
            assert.equal(j.now, policyNow(at));
        }
    }
});

test("row 23: a policy with no now is measured once, at the card's time only", () => {
    assert.deepEqual(TIME.timesOf("(c) => true", BEFORE, "setting"), { times: [BEFORE], later: [] });
    assert.deepEqual(TIME.timesOf('(c) => c.key === "theme"', BEFORE, "setting"), { times: [BEFORE], later: [] });
    const plain = prop('(c) => c.key === "theme"', { consumer: "setting" });
    const themeOf = (b) => b.keys.find((k) => k.key === "theme");
    const a = PP.measureSettingBreadth(plain, DEPS, [], undefined, BEFORE);
    const b = PP.measureSettingBreadth(plain, DEPS, [], undefined, AFTER);
    assert.deepEqual([themeOf(a).tried, themeOf(a).matched], [themeOf(b).tried, themeOf(b).matched], "one measure, the same at either instant");
    assert.deepEqual([a.later, b.later], [[], []]);
    assert.ok(!PP.settingBreadthNote(plain, a).includes("changes with time"));
    const f = prop('(c) => c.host === "a.example"');
    for (const now of [BEFORE, T, U]) {
        const m = PP.measureBreadth(f, CALLS, PROBES, now);
        assert.deepEqual(m.matched.map((c) => c.url), ["https://a.example/1"]);
        assert.deepEqual(m.later, []);
        assert.ok(!PP.breadthNote(f, m).includes("changes with time"));
    }
    const act = prop('(c) => c.host === "a.example"', { consumer: "act" });
    const ma = PP.measureActBreadth(act, ACTS, PROBES, U);
    assert.deepEqual([ma.matched.length, ma.later], [1, []]);
    const sh = prop('(c) => c.argv[0] === "git" && c.argv[1] === "log"', { consumer: "sh" }, { shell: true });
    assert.ok(!CARD.shCardNote(sh, REC, U).includes("changes with time"));
    assert.ok(!CARD.shRuleCard(sh, REC, U).under.some((l) => /changes with time/.test(l)));
});
