// redteam-policy-date.test.mjs — `Date` in a policy: the judgement's instant and never the worker's clock; the exact
// string grammar, Date.UTC and new Date(number); the reads, compares and subtraction a date answers; and every form
// that would read the machine's zone, coerce a date, or hand a date out of the light (docs/spec/POLICIES.md).
//
// The rows below try to get an instant other than the one the policy's text or numbers name, to let the machine's
// zone or anything that is not a string decide a date, to coerce or add a date, to reach the local-time, setter,
// prototype or identity forms, and to see that the proposal's card calls a derived rule only the forms it can measure.
// The `c.now` surface itself is in redteam-policy-now.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

const { evalPolicy } = await import("../src/readonly-exec.ts");
const { policyNow } = await import("../src/readonly-exec/policy-time.ts");
const TIME = await import("../src/readonly-exec/policy-time.ts");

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
const MS_T = 1782820800000;
const MS_BEFORE = 1782820799000;
const MS_AFTER = 1782820801000;
const FACTS = { host: "a.com" };
const EFFECTS = ["allow", "deny", "ask"];

// The accepted refusal literals: each after the realm's `not allowed in a policy: ` prefix.
const PREFIX = "not allowed in a policy: ";
const NO_TIME = "this policy is given no time";
const READS = (via) => `${via} reads "YYYY-MM-DD", or a date and time that ends in Z or an offset, such as "2026-01-31T18:00:00Z"`;
const NOT_TEXT = (via, what) => `${via} was given ${what}, not a date's text`;
const NO_DAY = (via, day) => `${via} was given a day that does not exist: ${day}`;
const NUMBER = "the number given to new Date() is not a time in whole milliseconds that a date can hold";
const LOCAL = "new Date(year, month, …) is a local time, which differs between machines; use new Date(Date.UTC(year, month, …))";
const UTC_PARTS = "Date.UTC takes one to seven whole numbers: year, month (0 to 11), day, hour, minute, second, millisecond";
const UTC_YEAR = (y) => `Date.UTC reads the year ${y} as ${1900 + y}; write the year with four digits`;
const UTC_MONTH = (m) => `Date.UTC counts months from 0 (January) to 11 (December), and was given ${m}`;
const UTC_RANGE = (name, value, min, max) => `Date.UTC was given ${name} ${value}, which is not from ${min} to ${max}`;
const UTC_REAL = "what Date.UTC was given is not a time in whole milliseconds that a date can hold";
const SAME_OBJECT = (op) => `${op} asks whether two dates are one object; compare their getTime()`;
const LOOKUP = (key) => `${key} asks whether two dates are one object; keep and look for their getTime()`;
const PLUS_DATE = "+ with a date makes local-time text; use getTime() or toISOString()";
const TAKES_DATE_OR_NUMBER = (op) => `${op} with a date takes another date or a number`;
const CONVERSION = (via) => `${via} was given a date; use its getTime() for a number or its toISOString() for text`;
const LACKS = (key) => `a date in a policy has no '${key}': it answers in UTC (getTime, toISOString, getUTCHours, …) and cannot be changed`;
const OBJECT_KEY = "an object key must be a name, a string or plain decimal digits; for a computed key write `o[k] = v` after the object is made";
const ASSIGN_ENV = "can only assign to an object or array you built — never a DOM node, a page object, or the environment";
const JOIN_OBJECT = "item 0 is an object, which join would turn into text by running its own toString: use strings and numbers";

/** Run a policy at the judgement's instant (BEFORE by default) over clean facts. */
const run = (src, now = BEFORE, effect = "allow", facts = FACTS) => evalPolicy(src, facts, effect, { now });
/** Quote a string as a policy string literal. */
const q = (s) => JSON.stringify(s);

/** Assert the policy is broken for a reason other than Date being absent, and read nothing unless told. */
const refused = (r, label, readNow) => {
    assert.equal(r.decision, undefined, label);
    assert.equal(typeof r.broken, "string", `${label}: broken (${JSON.stringify(r)})`);
    assert.ok(!r.broken.includes("'Date' is not available"), `${label}: Date itself is refused: ${r.broken}`);
    if (readNow === true) assert.equal(r.readNow, true, `${label}: the clock read before the refusal is carried`);
    else assert.equal("readNow" in r && r.readNow !== undefined, false, `${label}: no clock read on a refusal`);
};
/** Assert the refusal is exactly the accepted literal, after the realm's prefix. */
const refusedWith = (r, label, literal, readNow) => {
    refused(r, label, readNow);
    assert.equal(r.broken, PREFIX + literal, label);
};

// --- the clock: the judgement's instant to the second, readNow, never the worker's clock ---

test("row 1: Date.now() and new Date() are the judgement's instant to the second and mark the verdict as one that read it", () => {
    for (const [now, ms, iso] of [[BEFORE, MS_BEFORE, "2026-06-30T11:59:59.000Z"], [T, MS_T, "2026-06-30T12:00:00.000Z"], [AFTER, MS_AFTER, "2026-06-30T12:00:01.000Z"]]) {
        assert.deepEqual(run(`(c) => Date.now() === ${ms}`, now), { decision: "allow", readNow: true }, `Date.now at ${now}`);
        assert.deepEqual(run(`(c) => new Date().getTime() === ${ms}`, now), { decision: "allow", readNow: true }, `new Date().getTime at ${now}`);
        assert.deepEqual(run(`(c) => new Date().valueOf() === ${ms}`, now), { decision: "allow", readNow: true }, `new Date().valueOf at ${now}`);
        assert.deepEqual(run(`(c) => new Date().toISOString() === "${iso}"`, now), { decision: "allow", readNow: true }, `new Date().toISOString at ${now}`);
        assert.deepEqual(run(`(c) => new Date() < new Date(${ms})`, now), { decision: undefined, readNow: true }, `new Date() < its own instant at ${now}`);
        assert.deepEqual(run(`(c) => new Date() < new Date(${ms + 1})`, now), { decision: "allow", readNow: true }, `new Date() < the next ms at ${now}`);
    }
    // Both roads to the instant agree inside one judgement, and with c.now.
    assert.deepEqual(run(`(c) => Date.now() === new Date().getTime()`), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => Date.now() === Date.parse(c.now)`), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => new Date(c.now).getTime() === Date.now()`), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => Date.parse(c.now) === new Date().getTime()`, BEFORE), { decision: "allow", readNow: true });
    // A rule that reads the clock answers the same for allow, deny and ask, and says it read.
    for (const effect of EFFECTS) assert.deepEqual(run(`(c) => Date.now() < 1`, BEFORE, effect), { decision: undefined, readNow: true }, effect);
});

test("row 2: a second read in one judgement is the same instant, and the policy never calls the worker's Date.now", (t) => {
    let reads = 0;
    // The worker's clock says AFTER and moves a second on every host call.
    t.mock.method(Date, "now", () => MS_AFTER + 1000 * reads++);
    const r = evalPolicy("(c) => Date.now() === Date.now() && new Date().getTime() === Date.now() && new Date() > new Date(1) && Date.now() === Date.parse(c.now)", FACTS, "allow", { now: BEFORE });
    assert.deepEqual(r, { decision: "allow", readNow: true });
    assert.equal(reads, 0, "evalPolicy took its instant from `now`, not the host clock");
    // Two reads straddling the host's own instant still answer the one given.
    assert.deepEqual(evalPolicy(`(c) => Date.now() < Date.parse("${T}")`, FACTS, "allow", { now: BEFORE }), { decision: "allow", readNow: true });
    assert.deepEqual(evalPolicy(`(c) => Date.now() < Date.parse("${T}")`, FACTS, "allow", { now: AFTER }), { decision: undefined, readNow: true });
    assert.equal(reads, 0);
});

test("row 3: with no instant Date.now() and new Date() are broken; a date from a number, string or Date.UTC needs none", (t) => {
    t.mock.method(Date, "now", () => 0);
    for (const src of ["(c) => Date.now() < 1", "(c) => new Date() < new Date(1)", "(c) => new Date().getTime() === 0", "(c) => Date.now()"]) {
        for (const effect of EFFECTS) {
            refusedWith(evalPolicy(src, FACTS, effect, {}), `no instant ${effect} ${src}`, NO_TIME);
            refusedWith(evalPolicy(src, FACTS, effect), `omitted instant ${effect} ${src}`, NO_TIME);
        }
    }
    // Controls: none of these needs the judgment's instant, and the host clock at 0 is not used either.
    assert.deepEqual(evalPolicy("(c) => new Date(0).getTime() === 0", FACTS, "allow", {}), { decision: "allow" });
    assert.deepEqual(evalPolicy(`(c) => Date.parse("${T}") === ${MS_T}`, FACTS, "allow", {}), { decision: "allow" });
    assert.deepEqual(evalPolicy(`(c) => Date.UTC(2026, 5, 30, 12, 0, 0) === ${MS_T}`, FACTS, "allow", {}), { decision: "allow" });
    assert.deepEqual(evalPolicy("(c) => new Date(1) > new Date(0)", FACTS, "allow", {}), { decision: "allow" });
    assert.deepEqual(evalPolicy(`(c) => JSON.stringify(new Date(0)) === ${q(JSON.stringify(new Date(0).toISOString()))}`, FACTS, "allow", {}), { decision: "allow" });
});

test("row 4: a clock read on a branch not taken does not mark the verdict; one before a broken return does", () => {
    // Control: the untaken branch reads nothing.
    assert.deepEqual(run(`(c) => c.host === "a.com" || Date.now() > 0`, BEFORE), { decision: "allow" });
    assert.deepEqual(run(`(c) => c.host === "b.com" && new Date() > new Date(0)`, BEFORE), { decision: undefined });
    assert.deepEqual(run(`(c) => c.host === "b.com" || new Date() < new Date(0)`, BEFORE), { decision: undefined, readNow: true });
    // Taken branches mark the verdict.
    assert.deepEqual(run(`(c) => c.host === "a.com" && Date.now() > 0`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => c.host === "b.com" || new Date() > new Date(0)`, BEFORE), { decision: "allow", readNow: true });
    // Broken after a clock read: readNow is carried; broken with no read: it is not.
    assert.deepEqual(run(`(c) => Date.now()`), { decision: undefined, broken: "returned number, not true or false", readNow: true });
    assert.deepEqual(run(`(c) => new Date()`), { decision: undefined, broken: "returned object, not true or false", readNow: true });
    assert.deepEqual(run(`(c) => new Date(0)`), { decision: undefined, broken: "returned object, not true or false" });
    assert.deepEqual(run(`(c) => { const d = Date.now(); return d; }`), { decision: undefined, broken: "returned number, not true or false", readNow: true });
});

test("row 5: a judgement reads the worker's clock once; a rule's Date.now() is that one instant and carries it as j.now", (t) => {
    let reads = 0;
    t.mock.method(Date, "now", () => MS_BEFORE + 1000 * reads++);
    const runId = "p-date-5";
    const allow = P.addRunPolicy(runId, { consumer: "fetch", effect: "allow", source: `(c) => Date.now() < Date.parse("${T}")`, label: "dates before", origin: "person" });
    const deny = P.addRunPolicy(runId, { consumer: "fetch", effect: "deny", source: `(c) => Date.now() >= Date.parse("${T}") && Date.now() === Date.now() && new Date().getTime() === Date.now()`, label: "dates from", origin: "person" });
    // Adding the rules reads the host clock for their created stamp; the judgements start from the next read.
    reads = 0;
    const seen = [];
    for (let i = 0; i < 5; i++) {
        const before = reads;
        const j = P.judgeCall(runId, "fetch", P.fetchFacts("https://a.example/x"));
        assert.equal(reads - before, 1, `judgement ${i} reads the host clock exactly once`);
        assert.equal(j.now, policyNow(MS_BEFORE + 1000 * before));
        assert.equal(j.decision, j.now < T ? "allow" : "deny", `never both off or both on at ${j.now}`);
        assert.equal(j.by.id, j.now < T ? allow.id : deny.id);
        seen.push(j.decision);
    }
    assert.deepEqual(seen, ["allow", "deny", "deny", "deny", "deny"]);
    // A broken rule that read the clock carries the instant like a decided one does; a broken one that did not, does not.
    const broken = "p-date-5b";
    P.addRunPolicy(broken, { consumer: "fetch", effect: "allow", source: "(c) => Date.now()", label: "bad clock", origin: "person" });
    const atBroken = MS_BEFORE + 1000 * reads;
    const jb = P.judgeCall(broken, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(jb.decision, undefined);
    assert.equal(jb.now, policyNow(atBroken));
    assert.ok(jb.broken.some((b) => /returned number/.test(b.reason)), JSON.stringify(jb.broken));
    const noRead = "p-date-5c";
    P.addRunPolicy(noRead, { consumer: "fetch", effect: "allow", source: "(c) => new Date(0)", label: "bad date", origin: "person" });
    const jn = P.judgeCall(noRead, "fetch", P.fetchFacts("https://a.example/x"));
    assert.equal(jn.decision, undefined);
    assert.equal("now" in jn && jn.now !== undefined, false, "a broken rule that read no clock carries no instant");
});

// --- Date.UTC and new Date(number) ---

test("row 6: Date.UTC takes one to seven whole numbers in range and refuses a two-digit year, a fraction and an out-of-range field", () => {
    const ok = [
        [[2026], 1767225600000],
        [[1970, 0], 0],
        [[2026, 5, 30], 1782777600000],
        [[2026, 5, 30, 12], MS_T],
        [[2026, 5, 30, 12, 0, 0], MS_T],
        [[2026, 5, 30, 12, 34, 56, 789], 1782822896789],
        [[100, 0], -59011459200000],
        [[-1, 0], -62198755200000],
        [[-271821, 3, 20], -8640000000000000],
        [[275760, 8, 13], 8640000000000000],
        [[2028, 1, 29], 1835395200000],
    ];
    for (const [args, ms] of ok) {
        const src = `(c) => Date.UTC(${args.join(", ")}) === ${ms}`;
        assert.deepEqual(run(src, BEFORE, "allow", FACTS), { decision: "allow" }, src);
        assert.deepEqual(evalPolicy(src, FACTS, "allow", {}), { decision: "allow" }, `${src}: no instant`);
    }
    const bad = [
        ["Date.UTC()", UTC_PARTS],
        ["Date.UTC(26, 5, 30)", UTC_YEAR(26)], ["Date.UTC(0, 0, 1)", UTC_YEAR(0)], ["Date.UTC(99, 11, 31)", UTC_YEAR(99)],
        ["Date.UTC(2026, 5.5, 30)", UTC_PARTS], ["Date.UTC(2026, 5, 30.5)", UTC_PARTS], ["Date.UTC(2026, 5, 30, 12.5)", UTC_PARTS], ["Date.UTC(2026.9, 5, 30)", UTC_PARTS],
        ["Date.UTC(2026, 12, 1)", UTC_MONTH(12)], ["Date.UTC(2026, -1, 1)", UTC_MONTH(-1)],
        ["Date.UTC(2026, 1, 30)", UTC_RANGE("day", 30, 1, 28)], ["Date.UTC(2026, 1, 29)", UTC_RANGE("day", 29, 1, 28)],
        ["Date.UTC(2026, 3, 31)", UTC_RANGE("day", 31, 1, 30)], ["Date.UTC(2026, 5, 0)", UTC_RANGE("day", 0, 1, 30)], ["Date.UTC(2026, 5, 31)", UTC_RANGE("day", 31, 1, 30)],
        ["Date.UTC(2026, 5, 30, 24)", UTC_RANGE("hour", 24, 0, 23)], ["Date.UTC(2026, 5, 30, -1)", UTC_RANGE("hour", -1, 0, 23)],
        ["Date.UTC(2026, 5, 30, 12, 60)", UTC_RANGE("minute", 60, 0, 59)], ["Date.UTC(2026, 5, 30, 12, -1)", UTC_RANGE("minute", -1, 0, 59)],
        ["Date.UTC(2026, 5, 30, 12, 0, 60)", UTC_RANGE("second", 60, 0, 59)],
        ["Date.UTC(2026, 5, 30, 12, 0, 0, 1000)", UTC_RANGE("millisecond", 1000, 0, 999)], ["Date.UTC(2026, 5, 30, 12, 0, 0, -1)", UTC_RANGE("millisecond", -1, 0, 999)],
        ["Date.UTC(275760, 8, 14)", UTC_REAL], ["Date.UTC(-271821, 3, 19)", UTC_REAL], ["Date.UTC(275761, 0, 1)", UTC_REAL],
        [`Date.UTC("2026", 5, 30)`, UTC_PARTS], [`Date.UTC("0", 0)`, UTC_PARTS], ["Date.UTC(true, 0)", UTC_PARTS], ["Date.UTC(null, 0)", UTC_PARTS], ["Date.UTC(NaN, 0)", UTC_PARTS], ["Date.UTC(Infinity, 0)", UTC_PARTS], ["Date.UTC(undefined, 0)", UTC_PARTS],
        ["Date.UTC(2026, 5, 30, 12, 0, 0, 0, 0)", UTC_PARTS],
    ];
    for (const [call, literal] of bad) {
        const src = `(c) => ${call} === 0`;
        refusedWith(run(src), call, literal);
        refusedWith(evalPolicy(src, FACTS, "allow", {}), `${call}: no instant`, literal);
    }
});

test("row 7: new Date(number) takes a finite number in Date's range and refuses every other type and out-of-range value", () => {
    for (const ms of [0, 1, -1, 123, MS_T, 8640000000000000, -8640000000000000]) {
        assert.deepEqual(run(`(c) => new Date(${ms}).getTime() === ${ms}`), { decision: "allow" }, String(ms));
        assert.deepEqual(run(`(c) => new Date(${ms}).valueOf() === ${ms}`), { decision: "allow" }, `valueOf ${ms}`);
        assert.deepEqual(evalPolicy(`(c) => new Date(${ms}).getTime() === ${ms}`, FACTS, "allow", {}), { decision: "allow" }, `no instant ${ms}`);
    }
    assert.deepEqual(run("(c) => new Date(-0).getTime() === 0"), { decision: "allow" }, "-0 is 0");
    assert.deepEqual(run("(c) => new Date(-0).toISOString() === \"1970-01-01T00:00:00.000Z\""), { decision: "allow" }, "-0 ISO");
    const bad = [
        ["new Date(8640000000000001)", NUMBER], ["new Date(-8640000000000001)", NUMBER],
        ["new Date(1.9)", NUMBER], ["new Date(-1.9)", NUMBER], ["new Date(0.5)", NUMBER], [`new Date(${MS_T + 0.5})`, NUMBER],
        ["new Date(NaN)", NUMBER], ["new Date(Infinity)", NUMBER], ["new Date(-Infinity)", NUMBER],
        ["new Date(null)", NOT_TEXT("new Date()", "null")], ["new Date(true)", NOT_TEXT("new Date()", "a value of type boolean")], ["new Date(false)", NOT_TEXT("new Date()", "a value of type boolean")],
        ["new Date(undefined)", NOT_TEXT("new Date()", "a value of type undefined")],
        ["new Date([])", NOT_TEXT("new Date()", "a value of type object")], ["new Date([0])", NOT_TEXT("new Date()", "a value of type object")],
        ["new Date([2026])", NOT_TEXT("new Date()", "a value of type object")], ["new Date({})", NOT_TEXT("new Date()", "a value of type object")],
        ["new Date({ a: 0 })", NOT_TEXT("new Date()", "a value of type object")],
        [`new Date("0")`, READS("new Date()")],
    ];
    for (const [call, literal] of bad) refusedWith(run(`(c) => ${call}.getTime() === 0`), call, literal);
});

// --- the string grammar ---

test("row 8: new Date(string) and Date.parse(string) accept one UTC grammar and refuse every other text, a day that does not exist and a non-string", () => {
    const accepted = [
        ["2026-06-30", 1782777600000],
        ["1970-01-01", 0],
        ["2026-06-30T12:00:00Z", MS_T],
        ["2026-06-30T12:00Z", MS_T],
        ["2026-06-30T12:00+00:00", MS_T],
        ["2026-06-30T12:00-05:00", MS_T + 5 * 3600 * 1000],
        ["2026-06-30T12:00+05:00", MS_T - 5 * 3600 * 1000],
        ["2026-06-30T12:00:30Z", MS_T + 30000],
        ["2026-06-30T12:00:30.5Z", MS_T + 30500],
        ["2026-06-30T00:00:00.000Z", 1782777600000],
        ["2026-06-30T12:00:00+00:00", MS_T],
        ["2026-06-30T12:00:00-00:00", MS_T],
        ["2026-06-30T12:00:00.000Z", MS_T],
        ["2026-06-30T12:00:00.000+00:00", MS_T],
        ["2026-06-30T12:00:00.000-00:00", MS_T],
        ["2026-06-30T17:00:00+05:00", MS_T],
        ["2026-06-30T07:00:00-05:00", MS_T],
        ["2026-06-30T12:00:00.000+05:00", 1782802800000],
        ["2026-06-30T12:00:00.123+05:00", 1782802800123],
        ["2026-06-30T12:00:00.5Z", 1782820800500],
        ["2026-06-30T12:00:00.05Z", 1782820800050],
        ["2026-06-30T12:34:56.789Z", 1782822896789],
        ["2028-02-29", 1835395200000],
        ["2024-02-29T00:00:00Z", 1709164800000],
        ["0000-01-01T00:00:00Z", -62167219200000],
        ["9999-12-31T23:59:59Z", 253402300799000],
        ["2026-06-30T12:00:00+23:59", 1782734460000],
        ["2026-06-30T12:00:00-23:59", 1782907140000],
    ];
    for (const [text, ms] of accepted) {
        assert.ok(text.length <= 29, `${text} is within the measured length`);
        const src = `(c) => Date.parse(${q(text)}) === ${ms} && new Date(${q(text)}).getTime() === ${ms}`;
        assert.deepEqual(run(src), { decision: "allow" }, src);
        assert.deepEqual(run(`(c) => new Date(${q(text)}).toISOString() === ${q(new Date(ms).toISOString())}`), { decision: "allow" }, `ISO ${text}`);
        assert.deepEqual(evalPolicy(`(c) => Date.parse(${q(text)}) === ${ms}`, FACTS, "allow", {}), { decision: "allow" }, `no instant ${text}`);
    }
    const refusedText = [
        "", " ", "0", "2026", "2026-06", "2026-6-30", "2026-06-3", "2026/06/30", "06/30/2026", "Jun 30 2026", "Tue, 30 Jun 2026 12:00:00 GMT",
        "2026-06-30T12:00:00", "2026-06-30T12:00:00.000", "2026-06-30T12:00:00.5",
        "2026-06-30 12:00:00Z", "2026-06-30t12:00:00z", "2026-06-30T12:00:00z", "2026-06-30t12:00:00Z",
        "2026-06-30T12:00:00+0500", "2026-06-30T12:00:00+05", "2026-06-30T12:00:00Z+05:00",
        "2026-06-30T12:00:00.1234Z", "2026-06-30T12:00:00.0000Z", "2026-06-30T12:00:00.Z", "2026-06-30T12:00:00,5Z",
        "2026-06-30T12:00.5Z", "2026-06-30T12:00.000Z", "2026-06-30T12Z", "2026-06-30T12:00Z+05:00", "2026-06-30T12:00+0500",
        "2026-06-30Z", "2026-06-30T12:00:00ZZ", "2026-06-30T12:00:00 Z", " 2026-06-30T12:00:00Z", "2026-06-30T12:00:00Z ", "2026-06-30T12:00:00Z\n",
        "+2026-06-30T12:00:00Z", "-2026-06-30T12:00:00Z", "12026-06-30T12:00:00Z", "2026-06-30T1:00:00Z", "2026-06-30T12:0:00Z", "2026-06-30T12:00:0Z",
        "2026-06-30T12:00:00+5:00", "2026-06-30T12:00:00+05:0", "2026-06-30T12:00:00+050:00", "2026-06-30T12:00:00+05:00:00",
        "2026-13-01", "2026-00-10",
        "2026-06-30T24:00:00Z", "2026-06-30T25:00:00Z", "2026-06-30T12:60:00Z", "2026-06-30T12:00:60Z", "2026-06-30T12:00:61Z",
        "2026-06-30T12:00:00+24:00", "2026-06-30T12:00:00-24:00", "2026-06-30T12:00:00+23:60", "2026-06-30T12:00:00-23:60",
        "\uff12026-06-30", "2026-06-30T12:00:00\u00a0Z",
    ];
    for (const text of refusedText) {
        refusedWith(run(`(c) => Date.parse(${q(text)}) === 0`), `parse ${q(text)}`, READS("Date.parse"));
        refusedWith(run(`(c) => new Date(${q(text)}).getTime() === 0`), `new Date ${q(text)}`, READS("new Date()"));
    }
    // A day that does not exist is named as written, after the grammar matched.
    const badDays = [
        ["2026-02-30", "2026-02-30"], ["2026-02-29", "2026-02-29"], ["2027-02-29", "2027-02-29"],
        ["2026-04-31", "2026-04-31"], ["2026-06-31", "2026-06-31"], ["2026-06-00", "2026-06-00"], ["2026-06-32", "2026-06-32"],
        ["2026-02-30T00:00:00Z", "2026-02-30"], ["2026-02-29T00:00:00Z", "2026-02-29"],
        ["2026-04-31T00:00:00Z", "2026-04-31"], ["2026-06-31T00:00:00Z", "2026-06-31"],
    ];
    for (const [text, day] of badDays) {
        refusedWith(run(`(c) => Date.parse(${q(text)}) === 0`), `parse ${q(text)}`, NO_DAY("Date.parse", day));
        refusedWith(run(`(c) => new Date(${q(text)}).getTime() === 0`), `new Date ${q(text)}`, NO_DAY("new Date()", day));
    }
    // Non-strings, never coerced to text or to a number. A date is the one other argument new Date accepts, as a copy;
    // Date.parse has no such form.
    const parseArgs = [
        ["null", "null"], ["true", "a value of type boolean"], ["false", "a value of type boolean"],
        ["undefined", "a value of type undefined"], ["0", "a value of type number"], ["123", "a value of type number"],
        ["[0]", "a value of type object"], ["[2026]", "a value of type object"], ['["2026-06-30"]', "a value of type object"], ["{}", "a value of type object"],
    ];
    for (const [arg, what] of parseArgs) refusedWith(run(`(c) => Date.parse(${arg}) === 0`), `parse(${arg})`, NOT_TEXT("Date.parse", what));
    for (const [arg, what] of parseArgs.filter(([, w]) => w !== "a value of type number")) refusedWith(run(`(c) => new Date(${arg}).getTime() === 0`), `new Date(${arg})`, NOT_TEXT("new Date()", what));
    refusedWith(run("(c) => Date.parse(new Date(0)) === 0"), "Date.parse(date)", NOT_TEXT("Date.parse", "a value of type object"));
    assert.deepEqual(run("(c) => new Date(new Date(0)).getTime() === 0"), { decision: "allow" });
    assert.deepEqual(run(`(c) => { const d = new Date("${T}"); const e = new Date(d); return e.getTime() === ${MS_T} && e.toISOString() === d.toISOString(); }`), { decision: "allow" });
    assert.deepEqual(run(`(c) => new Date(new Date()) < new Date(${MS_BEFORE + 1})`, BEFORE), { decision: "allow", readNow: true });
    // A copy in a chain does not become mutable or another date's alias.
    refusedWith(run("(c) => { const d = new Date(0); const e = new Date(d); e.x = 1; return true; }"), "copy write", ASSIGN_ENV);
});

// --- the machine's zone and the length bound ---

test("row 9: the machine's zone is never read: the same answers under two zones", () => {
    const saved = process.env.TZ;
    try {
        for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
            process.env.TZ = tz;
            assert.deepEqual(run("(c) => Date.parse(\"2026-06-30\") === 1782777600000"), { decision: "allow" }, tz);
            assert.deepEqual(run(`(c) => Date.parse("${T}") === ${MS_T}`), { decision: "allow" }, tz);
            assert.deepEqual(run("(c) => new Date(\"2026-06-30\").getUTCDate() === 30"), { decision: "allow" }, tz);
            assert.deepEqual(run("(c) => Date.UTC(2026, 5, 30) === 1782777600000"), { decision: "allow" }, tz);
            for (const text of ["2026-06-30T12:00:00", "2026-06-30T12:00:00.000", "2026-06-30 12:00:00Z", "Jun 30 2026", "2026-06-30T12:00:00+05:00:00"]) {
                refusedWith(run(`(c) => Date.parse(${q(text)}) === 0`), `${tz} ${text}`, READS("Date.parse"));
                refusedWith(run(`(c) => new Date(${q(text)}).getTime() === 0`), `${tz} new Date ${text}`, READS("new Date()"));
            }
            for (const m of ["getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getMilliseconds", "getTimezoneOffset"]) {
                refusedWith(run(`(c) => new Date(0).${m}() === 0`), `${tz} ${m}()`, LACKS(m));
                refusedWith(run(`(c) => new Date(0).${m} === 0`), `${tz} ${m}`, LACKS(m));
            }
        }
    } finally {
        if (saved === undefined) delete process.env.TZ;
        else process.env.TZ = saved;
    }
});

test("row 10: a long string is refused by its length before anything reads it", () => {
    const long = ["2".repeat(1_000_000), `${T}${" ".repeat(1_000_000)}`, `2026-06-30T12:00:00.${"1".repeat(1_000_000)}Z`];
    const t0 = performance.now();
    for (const s of long) {
        refusedWith(run("(c) => Date.parse(c.s) === 0", BEFORE, "allow", { ...FACTS, s }), `long fact ${s.length}`, READS("Date.parse"));
        refusedWith(run("(c) => new Date(c.s).getTime() === 0", BEFORE, "allow", { ...FACTS, s }), `long fact new Date ${s.length}`, READS("new Date()"));
        refusedWith(run(`(c) => Date.parse(${q(s)}) === 0`), `long literal ${s.length}`, READS("Date.parse"));
        refusedWith(run(`(c) => new Date(${q(s)}).getTime() === 0`), `long literal new Date ${s.length}`, READS("new Date()"));
    }
    assert.ok(performance.now() - t0 < 1500, "long strings refused without a scan");
});

// --- what a date answers ---

test("row 11: a date answers getTime, valueOf, the eight UTC getters, toISOString and toJSON, and nothing else", () => {
    const ISO = "2026-06-30T12:34:56.789Z";
    const d = `new Date("${ISO}")`;
    const reads = [
        [`${d}.getTime()`, 1782822896789], [`${d}.valueOf()`, 1782822896789],
        [`${d}.getUTCFullYear()`, 2026], [`${d}.getUTCMonth()`, 5], [`${d}.getUTCDate()`, 30], [`${d}.getUTCDay()`, 2],
        [`${d}.getUTCHours()`, 12], [`${d}.getUTCMinutes()`, 34], [`${d}.getUTCSeconds()`, 56], [`${d}.getUTCMilliseconds()`, 789],
    ];
    for (const [expr, v] of reads) {
        assert.deepEqual(run(`(c) => ${expr} === ${v}`), { decision: "allow" }, expr);
        assert.deepEqual(run(`(c) => ${expr} !== ${v + 1}`), { decision: "allow" }, `!== ${expr}`);
        assert.deepEqual(run(`(c) => ${expr} < ${v + 1}`), { decision: "allow" }, `< ${expr}`);
    }
    assert.deepEqual(run(`(c) => ${d}.toISOString() === "${ISO}"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => ${d}.toJSON() === "${ISO}"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => new Date().toJSON() === "${BEFORE.replace("Z", ".000Z")}"`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => new Date(0).toISOString() === "1970-01-01T00:00:00.000Z"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => new Date(${MS_T}).toISOString() === "${T.replace("Z", ".000Z")}"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => new Date(8640000000000000).toISOString() === "+275760-09-13T00:00:00.000Z"`), { decision: "allow" });
    assert.deepEqual(run(`(c) => new Date(-8640000000000000).toISOString() === "-271821-04-20T00:00:00.000Z"`), { decision: "allow" });
    // The same reads on a date the clock made.
    assert.deepEqual(run(`(c) => new Date().getUTCFullYear() === 2026 && new Date().getUTCMonth() === 5 && new Date().getUTCDate() === 30`, BEFORE), { decision: "allow", readNow: true });
    // Chained from the object: a date read through a variable in the policy is still the date's own read.
    assert.deepEqual(run(`(c) => { const t = new Date(0); return t.getTime() === 0 && t.toISOString() === "1970-01-01T00:00:00.000Z"; }`), { decision: "allow" });
    assert.deepEqual(run(`(c) => { const a = new Date(0); const b = new Date(1); return b - a === 1 && a < b && !(b < a) && a <= a && b >= a && !(a > b); }`), { decision: "allow" });
});

test("row 12: dates compare and subtract; JSON.stringify gives the ISO text", () => {
    const A = `new Date("${T}")`;
    const B = `new Date("${AFTER}")`;
    for (const [op, holds] of [["<", true], ["<=", true], [">", false], [">=", false]]) {
        assert.deepEqual(run(`(c) => ${A} ${op} ${B}`), holds ? { decision: "allow" } : { decision: undefined }, `A ${op} B`);
        assert.deepEqual(run(`(c) => ${B} ${op} ${A}`), holds ? { decision: undefined } : { decision: "allow" }, `B ${op} A`);
    }
    assert.deepEqual(run(`(c) => ${A} <= ${A}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => ${A} >= ${A}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => ${A} < ${A}`), { decision: undefined });
    assert.deepEqual(run(`(c) => ${A} > ${A}`), { decision: undefined });
    // A date from the clock compares with one from the text at the judgement's instant.
    assert.deepEqual(run(`(c) => new Date() < new Date("${T}")`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => new Date() < new Date("${T}")`, T), { decision: undefined, readNow: true });
    assert.deepEqual(run(`(c) => new Date() >= new Date("${T}")`, AFTER), { decision: "allow", readNow: true });
    // Ordering with a number is JavaScript's, Infinity included.
    for (const [src, holds] of [
        ["(c) => new Date(0) < 5", true], ["(c) => 5 > new Date(0)", true], ["(c) => new Date(0) <= 0", true],
        ["(c) => new Date(0) >= 0", true], ["(c) => new Date(0) < -1", false], ["(c) => 5 < new Date(0)", false],
        ["(c) => new Date(0) > 0.5", false], ["(c) => 0.5 < new Date(1)", true],
        ["(c) => new Date(0) < Infinity", true], ["(c) => new Date(0) > -Infinity", true],
        ["(c) => Infinity > new Date(0)", true], ["(c) => new Date(0) >= Infinity", false],
    ]) assert.deepEqual(run(src), holds ? { decision: "allow" } : { decision: undefined }, src);
    // === and !== with null or undefined answer as JavaScript, since a date is neither; with any other value they refuse (row 13).
    for (const src of ["(c) => new Date(0) !== null", "(c) => new Date(0) !== undefined"]) assert.deepEqual(run(src), { decision: "allow" }, src);
    for (const src of ["(c) => new Date(0) === null", "(c) => new Date(0) === undefined"]) assert.deepEqual(run(src), { decision: undefined }, src);
    assert.deepEqual(run("(c) => new Date() !== null", BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run("(c) => new Date() === undefined", BEFORE), { decision: undefined, readNow: true });
    // Subtraction: a date from a date, a date from a number, a number from a date.
    for (const [expr, v] of [
        [`${A} - ${B}`, -1000], [`${B} - ${A}`, 1000], [`${A} - ${A}`, 0],
        [`${A} - 0`, MS_T], [`0 - ${A}`, -MS_T], [`${A} - 5`, MS_T - 5], [`5 - ${A}`, 5 - MS_T],
        [`${A} - (${B} - ${A})`, MS_T - 1000],
        [`new Date() - new Date(0)`, MS_BEFORE],
    ]) {
        assert.deepEqual(run(`(c) => ${expr} === ${v}`), { decision: "allow", ...(/new Date\(\)/.test(expr) ? { readNow: true } : {}) }, expr);
        assert.deepEqual(run(`(c) => ${expr} < ${v + 1} && ${expr} > ${v - 1}`), { decision: "allow", ...(/new Date\(\)/.test(expr) ? { readNow: true } : {}) }, `${expr} bounds`);
    }
    // JSON.stringify gives the same ISO text the date does, at the top level, in an array and under a key.
    const iso = JSON.stringify(new Date(0).toISOString());
    assert.deepEqual(run(`(c) => JSON.stringify(new Date(0)) === ${q('"1970-01-01T00:00:00.000Z"')}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => JSON.stringify([new Date(0), new Date(1)]) === ${q('["1970-01-01T00:00:00.000Z","1970-01-01T00:00:00.001Z"]')}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => JSON.stringify({ at: new Date(0) }) === ${q('{"at":"1970-01-01T00:00:00.000Z"}')}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => JSON.stringify(new Date(8640000000000000)) === ${q('"+275760-09-13T00:00:00.000Z"')}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => JSON.stringify(new Date(-8640000000000000)) === ${q('"-271821-04-20T00:00:00.000Z"')}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => JSON.stringify(new Date()) === ${q(`"${BEFORE.replace("Z", ".000Z")}"`)}`, BEFORE), { decision: "allow", readNow: true });
    assert.ok(iso.includes("1970-01-01T00:00:00.000Z"));
});

// --- refusals: local time, identity, coercion, writes, prototypes ---

test("row 13: the local-time forms, identity, Date(), non-date compares and non-finite subtraction are refused", () => {
    // new Date(year, month, ...) is local time: refused, naming Date.UTC.
    for (const src of [
        "(c) => new Date(2026, 0).getTime() === 0",
        "(c) => new Date(2026, 5, 30) < new Date(1)",
        "(c) => new Date(2026, 5, 30, 12) < new Date(1)",
        "(c) => new Date(2026, 5, 30, 12, 0, 0, 0) < new Date(1)",
        "(c) => new Date(0, 0) < new Date(1)",
        "(c) => new Date(2026, 5, 30, 12, 0, 0, 0, 0) < new Date(1)",
        "(c) => new Date(new Date(0), 0) < new Date(1)",
        `(c) => new Date("${T}", 0) < new Date(1)`,
    ]) refusedWith(run(src), src, LOCAL);
    // === and !== with a date against anything but null or undefined: refused, naming getTime().
    for (const [src, op, readNow] of [
        ["(c) => new Date(0) === new Date(0)", "==="],
        ["(c) => new Date(0) !== new Date(1)", "!=="],
        ["(c) => new Date(0) === 0", "==="],
        ["(c) => 0 === new Date(0)", "==="],
        ["(c) => new Date(0) !== 0", "!=="],
        ["(c) => new Date(0) === -1", "==="],
        [`(c) => new Date(0) === "${T}"`, "==="],
        ["(c) => new Date(0) === true", "==="],
        ["(c) => new Date(0) === false", "==="],
        ["(c) => new Date(0) === []", "==="],
        ["(c) => new Date(0) === new Date()", "===", true],
        ["(c) => { const d = new Date(0); return d === d; }", "==="],
        ["(c) => { const d = new Date(0); return d !== d; }", "!=="],
        ["(c) => new Date() === new Date()", "===", true],
    ]) refusedWith(run(src), src, SAME_OBJECT(op), readNow);
    // Calling Date without new returns the host's clock text: refused.
    refusedWith(run(`(c) => Date() === "x"`), "Date()", "call target not allowed");
    refusedWith(run("(c) => typeof Date() === \"string\""), "typeof Date()", "call target not allowed");
    // A Date method handed on as a callback or a binding is refused like Math.abs; a computed member call is direct.
    refusedWith(run("(c) => [1].map(Date.now)[0] < 1"), "[1].map(Date.now)", "a method reference cannot be called indirectly");
    refusedWith(run("(c) => { const f = Date.now; return f() < 1; }"), "f = Date.now; f()", "call target not allowed");
    refusedWith(run(`(c) => { const f = Date.parse; return f("${T}") === 0; }`), "f = Date.parse; f()", "call target not allowed");
    assert.deepEqual(run(`(c) => Date["now"]() === ${MS_BEFORE}`, BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => Date["parse"]("${T}") === ${MS_T}`), { decision: "allow" });
    assert.deepEqual(run(`(c) => (Date.parse)("${T}") === ${MS_T}`), { decision: "allow" });
    // Compares with a value that is neither a date nor a number refuse rather than coerce the date.
    for (const [src, op] of [
        [`(c) => new Date(0) < "${T}"`, "<"], [`(c) => "${T}" > new Date(0)`, ">"], ["(c) => new Date(0) < null", "<"], ["(c) => new Date(0) < undefined", "<"],
        ["(c) => new Date(0) < true", "<"], ["(c) => new Date(0) < [0]", "<"], ["(c) => new Date(0) < NaN", "<"], ["(c) => NaN < new Date(0)", "<"],
        ["(c) => new Date(0) <= NaN", "<="], ["(c) => new Date(0) >= NaN", ">="],
    ]) refusedWith(run(src), src, TAKES_DATE_OR_NUMBER(op));
    // Subtraction with a non-number, or with a non-finite result, is refused.
    for (const src of [
        "(c) => new Date(0) - NaN === 0", "(c) => NaN - new Date(0) === 0",
        "(c) => new Date(0) - undefined === 0", "(c) => new Date(0) - null === 0",
        `(c) => new Date(0) - "1" === 0`, `(c) => "1" - new Date(0) === 0`,
        "(c) => new Date(0) - true === 0", "(c) => new Date(0) - [0] === 0",
        "(c) => new Date(0) - NaN < 1",
    ]) refusedWith(run(src), src, TAKES_DATE_OR_NUMBER("-"));
    for (const src of [
        "(c) => new Date(0) - Infinity === 0", "(c) => new Date(0) - -Infinity === 0", "(c) => Infinity - new Date(0) === 0",
        "(c) => new Date(0) - Infinity < 1",
    ]) refusedWith(run(src), src, CONVERSION("-"));
});

test("row 14: unary + and Number read a date as its milliseconds; every other conversion, local getter, setter, prototype and write is refused", () => {
    // Allowed conversions: unary plus and Number, a compare with a number, and subtraction (rows 12 and 13).
    for (const src of [
        "(c) => +new Date(0) === 0", "(c) => Number(new Date(0)) === 0", "(c) => Number(new Date(1)) === 1",
        "(c) => +new Date(-1) === -1", "(c) => Number(new Date(8640000000000000)) === 8640000000000000",
        "(c) => +new Date(0) + +new Date(1) === 1", "(c) => Number(new Date(0)) - 5 === -5",
    ]) assert.deepEqual(run(src), { decision: "allow" }, src);
    assert.deepEqual(run("(c) => +new Date() === 1782820799000", BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run("(c) => Number(new Date()) === 1782820799000", BEFORE), { decision: "allow", readNow: true });
    // + with a date, template, String, join.
    for (const src of [
        `(c) => new Date(0) + 1 === "x"`, `(c) => 1 + new Date(0) === "x"`,
        `(c) => new Date(0) + "" === "x"`, `(c) => "" + new Date(0) === "x"`,
        `(c) => new Date(0) + new Date(0) === "x"`, `(c) => new Date(0) + "a" === "x"`,
    ]) refusedWith(run(src), src, PLUS_DATE);
    for (const src of [
        "(c) => `${new Date(0)}` === \"x\"",
        "(c) => `at ${new Date(0)}` === \"x\"",
        "(c) => { const d = new Date(0); return `${d}` === \"x\"; }",
    ]) refusedWith(run(src), src, CONVERSION("a template"));
    refusedWith(run("(c) => String(new Date(0)) === \"x\""), "String(new Date(0))", CONVERSION("String"));
    for (const src of [`(c) => [new Date(0)].join() === "x"`, `(c) => [new Date(0)].join(",") === "x"`]) refusedWith(run(src), src, JOIN_OBJECT);
    // Refused conversions: unary minus, arithmetic, Math, parseInt, parseFloat, isNaN, isFinite, == and !=.
    for (const [src, literal] of [
        ["(c) => -new Date(0) === 0", CONVERSION("unary -")],
        ["(c) => new Date(1) * 2 === 2", CONVERSION("*")], ["(c) => new Date(1) / 2 === 0.5", CONVERSION("/")],
        ["(c) => new Date(1) % 2 === 1", CONVERSION("%")], ["(c) => new Date(1) ** 2 === 1", CONVERSION("**")],
        ["(c) => 2 * new Date(1) === 2", CONVERSION("*")], ["(c) => 2 / new Date(1) === 2", CONVERSION("/")],
        ["(c) => Math.abs(new Date(-1)) === 1", CONVERSION("abs")], ["(c) => Math.floor(new Date(1)) === 1", CONVERSION("floor")],
        ["(c) => Math.max(0, new Date(1)) === 1", CONVERSION("max")],
        ["(c) => parseInt(new Date(0)) === 0", CONVERSION("parseInt")], ["(c) => parseFloat(new Date(0)) === 0", CONVERSION("parseFloat")],
        ["(c) => isNaN(new Date(0)) === false", CONVERSION("isNaN")], ["(c) => isFinite(new Date(0)) === true", CONVERSION("isFinite")],
        ["(c) => new Date(0) == 0", "== coerces; compare with ==="], ["(c) => new Date(0) != 0", "!= coerces; compare with !=="],
    ]) refusedWith(run(src), src, literal);
    // Neither a member read by a computed key nor an object key converts the date to text.
    refusedWith(run("(c) => new Date(0)[0] === undefined"), "new Date(0)[0]", LACKS("0"));
    refusedWith(run("(c) => new Date(0)[c.host] === undefined"), "new Date(0)[c.host]", LACKS("a.com"));
    for (const src of ["(c) => ({ [new Date(0)]: 1 }) === undefined", "(c) => ({ [new Date(0)]: 1 })[0] === 1"]) refusedWith(run(src), src, OBJECT_KEY);
    refusedWith(run("(c) => { const o = {}; o[new Date(0)] = 1; return true; }"), "o[new Date(0)] = 1", CONVERSION("a computed key"));
    // Local getters, offset, and the text methods.
    for (const m of [
        "getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getMilliseconds", "getTimezoneOffset",
        "toString", "toDateString", "toTimeString", "toUTCString", "toLocaleString", "toLocaleDateString", "toLocaleTimeString",
    ]) {
        refusedWith(run(`(c) => new Date(0).${m}() === 0`), `${m}()`, LACKS(m));
        refusedWith(run(`(c) => new Date(0).${m} === 0`), `${m}`, LACKS(m));
    }
    // Setters: every one is refused, whether called or read.
    for (const m of [
        "setTime", "setMilliseconds", "setUTCMilliseconds", "setSeconds", "setUTCSeconds", "setMinutes", "setUTCMinutes",
        "setHours", "setUTCHours", "setDate", "setUTCDate", "setMonth", "setUTCMonth", "setFullYear", "setUTCFullYear", "setYear",
    ]) {
        refusedWith(run(`(c) => new Date(0).${m}(1) === 0`), `${m}()`, LACKS(m));
        refusedWith(run(`(c) => new Date(0).${m} === 0`), `${m}`, LACKS(m));
    }
    // Prototype and constructor.
    for (const [src, key] of [
        ["(c) => Date.prototype === undefined", "prototype"], ["(c) => typeof Date.prototype === \"object\"", "prototype"],
        ["(c) => Date.prototype.getTime === undefined", "prototype"], ["(c) => new Date(0).constructor === undefined", "constructor"],
        ["(c) => typeof new Date(0).constructor === \"function\"", "constructor"], ["(c) => typeof Date.constructor === \"function\"", "constructor"],
        ["(c) => Date.prototype.now === undefined", "prototype"], ["(c) => Date.prototype.constructor === undefined", "prototype"],
    ]) refusedWith(run(src), src, `access to '${key}' is not allowed`);
    // Writes to a date, to Date, or to a policy binding.
    for (const src of [
        "(c) => { const d = new Date(0); d.x = 1; return d.x === 1; }",
        "(c) => { const d = new Date(0); d.getTime = () => 0; return d.getTime() === 0; }",
        "(c) => { Date.now = () => 0; return true; }",
        "(c) => { Date.parse = () => 0; return true; }",
        "(c) => { const d = new Date(0); const e = d; e.x = 1; return true; }",
    ]) refusedWith(run(src), src, ASSIGN_ENV);
    refusedWith(run("(c) => { const d = new Date(0); d.setTime(1); return true; }"), "d.setTime(1)", LACKS("setTime"));
    refusedWith(run("(c) => { Date = 1; return true; }"), "Date = 1", "'Date' belongs to the page's environment and cannot be assigned to");
});

// --- identity through collections ---

test("row 15: dates are held in arrays, Sets and Maps as JavaScript holds them; every lookup by a date is refused", () => {
    const ok = [
        "(c) => [new Date(0)].length === 1",
        "(c) => [new Date(0)][0].getTime() === 0",
        "(c) => { const d = new Date(0); return [d][0].getTime() === 0; }",
        "(c) => { const d = new Date(0); return [d].at(0).getTime() === 0; }",
        "(c) => { const d = new Date(0); return [d].map((x) => x.getTime())[0] === 0; }",
        "(c) => { const d = new Date(0); return [d].filter((x) => x < new Date(1)).length === 1; }",
        "(c) => { const d = new Date(0); const e = new Date(0); return new Set([d, e]).size === 2; }",
        "(c) => { const d = new Date(0); return new Set([d, d]).size === 1; }",
        "(c) => { const d = new Date(0); const e = new Date(1); return [...new Set([d, e])].length === 2; }",
        "(c) => new Map([[new Date(0), 7]]).size === 1",
        `(c) => new Map([["a", new Date(0)]]).get("a").getTime() === 0`,
        `(c) => { const m = new Map(); m.set("a", new Date(0)); return m.get("a").toISOString() === "1970-01-01T00:00:00.000Z"; }`,
        `(c) => JSON.stringify([new Date(0), new Date(1)]) === ${q(JSON.stringify([new Date(0).toISOString(), new Date(1).toISOString()]))}`,
    ];
    for (const src of ok) assert.deepEqual(run(src), { decision: "allow" }, src);
    // A date from the clock inside a collection still marks the read.
    assert.deepEqual(run("(c) => [new Date()][0].getUTCFullYear() === 2026", BEFORE), { decision: "allow", readNow: true });
    assert.deepEqual(run(`(c) => new Map([["a", new Date()]]).get("a").getUTCFullYear() === 2026`, BEFORE), { decision: "allow", readNow: true });
    // Lookups by a date are refused, not answered "not found" or by identity: a silent miss is a deny that never fires.
    const lookups = [
        ["(c) => { const d = new Date(0); return [d].includes(d) === true; }", "includes"],
        ["(c) => [new Date(0)].includes(new Date(0)) === false", "includes"],
        ["(c) => { const d = new Date(0); const e = new Date(0); return [d].indexOf(e) === -1; }", "indexOf"],
        ["(c) => { const d = new Date(0); return [d].indexOf(d) === 0; }", "indexOf"],
        ["(c) => { const d = new Date(0); return [d].lastIndexOf(d) === 0; }", "lastIndexOf"],
        ["(c) => { const d = new Date(0); return new Set([d]).has(d) === true; }", "has"],
        ["(c) => new Set([new Date(0)]).has(new Date(0)) === false", "has"],
        ["(c) => { const d = new Date(0); return new Set([d]).delete(d) === true; }", "delete"],
        ["(c) => { const d = new Date(0); const s = new Set(); s.add(d); return s.size === 1; }", "add"],
        ["(c) => { const d = new Date(0); return new Map([[d, 7]]).get(d) === 7; }", "get"],
        ["(c) => new Map([[new Date(0), 7]]).get(new Date(0)) === undefined", "get"],
        ["(c) => { const d = new Date(0); return new Map([[d, 7]]).has(d) === true; }", "has"],
        ["(c) => { const d = new Date(0); return new Map([[d, 7]]).delete(d) === true; }", "delete"],
        ["(c) => { const d = new Date(0); const m = new Map(); m.set(d, 1); return m.size === 1; }", "set"],
    ];
    for (const [src, key] of lookups) refusedWith(run(src), src, LOOKUP(key));
    // Identity is not a back door to a compare: the same date held in a Set still cannot be === to anything.
    refusedWith(run("(c) => { const d = new Date(0); return [...new Set([d])][0] === d; }"), "set element ===", SAME_OBJECT("==="));
});

// --- the proposal's card ---

test("row 16: the card calls derived only the direct parse, UTC and one-argument new Date forms, and every other mention of Date is unmeasured", () => {
    const derived = [
        `(c) => new Date(0) < new Date(1)`,
        `(c) => new Date(0).getTime() === 0`,
        `(c) => new Date(0).toISOString() === "1970-01-01T00:00:00.000Z"`,
        `(c) => new Date(0).getUTCFullYear() === 1970`,
        `(c) => new Date(0) - new Date(1) === -1`,
        `(c) => Date.parse("${T}") === ${MS_T}`,
        `(c) => new Date("${T}") < new Date("${AFTER}")`,
        `(c) => Date.UTC(2026, 5, 30, 12, 0, 0) === ${MS_T}`,
        `(c) => new Date(Date.parse("${T}") + 1000) > new Date(Date.UTC(2026, 5, 30))`,
        `(c) => new Date(Date.UTC(2026, 5, 30)) < new Date(Date.parse("${AFTER}"))`,
        `(c) => new Date(new Date(0)) < new Date(1)`,
        `(c) => (Date.parse)("${T}") === ${MS_T}`,
        `(c) => c.host === "a.com" && new Date(0) < new Date(1)`,
        `(c) => { const d = new Date(0); return d.getTime() === 0; }`,
        `(c) => JSON.stringify(new Date(0)) === ${q('"1970-01-01T00:00:00.000Z"')}`,
    ];
    for (const src of derived) {
        assert.equal(TIME.clockScan(src).other, false, `${src}: read only by the forms the card can measure`);
        const t = TIME.timesOf(src, BEFORE, "fetch");
        assert.notEqual(t.unmeasured, true, `${src}: measured`);
        assert.equal(t.times[0], BEFORE, `${src}: the card's time is always measured`);
        if (src.includes("c.now")) {
            assert.ok(t.times.includes(T), `${src}: turns at T`);
            assert.ok(t.later.includes(T), `${src}: later at T`);
        } else {
            assert.deepEqual(t.times, [BEFORE], `${src}: no time to turn at`);
            const answers = [BEFORE, T, AFTER].map((at) => run(src, at));
            for (const a of answers) {
                assert.equal("readNow" in a && a.readNow !== undefined, false, `${src}: no clock read`);
                assert.equal(a.decision, answers[0].decision, `${src}: the same answer at every instant`);
            }
        }
    }
    // With c.now plus a date compare: the clock compare alone decides the card's times.
    const both = `(c) => c.now < "${T}" && new Date(0) < new Date(1)`;
    assert.deepEqual(TIME.timesOf(both, BEFORE, "fetch").times, [BEFORE, T]);
    assert.deepEqual(run(both, T), { decision: undefined, readNow: true });
    assert.deepEqual(run(both, BEFORE), { decision: "allow", readNow: true });
    const nonderived = [
        `(c) => Date.now() < 1`,
        `(c) => new Date() < new Date(1)`,
        `(c) => new Date() < new Date(1) && c.now < "${T}"`,
        `(c) => new Date(2026, 0) < new Date(1)`,
        `(c) => new Date(2026, 5, 30) < new Date(1)`,
        `(c) => new Date(2026, 5, 30, 12, 0, 0, 0) < new Date(1)`,
        `(c) => new Date(...[0]) < new Date(1)`,
        `(c) => { const a = [0]; return new Date(...a) < new Date(1); }`,
        `(c) => new Date(...[]) < new Date(1)`,
        `(c) => new Date(Date.now()) < new Date(1)`,
        `(c) => new Date(Date.now() + 1) < new Date(1)`,
        `(c) => new Date(c.now) < new Date(1)`,
        `(c) => Date?.parse("${T}") === 1`,
        `(c) => Date?.now() < 1`,
        `(c) => { const f = Date.now; return f() < 1; }`,
        `(c) => Date.now() < Date.parse("${T}")`,
        `(c) => Date.parse("${T}") < Date.now()`,
        `(c) => new Date(0) < new Date(1) && Date.now() < 1`,
        `(c) => { const D = Date; return D.parse("${T}") === 1; }`,
        `(c) => { const D = Date; return new D(0) < new D(1); }`,
        `(c) => { const { parse } = Date; return parse("${T}") === 1; }`,
        `(c) => { const { now } = Date; return now() < 1; }`,
        `(c) => Date["parse"]("${T}") === 1`,
        `(c) => Date["now"]() < 1`,
        `(c) => Date.parse.call(null, "${T}") === 1`,
        `(c) => { const p = Date.parse; return p("${T}") === 1; }`,
        `(c) => { const n = Date.now; return n() < 1; }`,
        `(c) => [1].map(Date.now)[0] < 1`,
        `(c) => Date.now?.() < 1`,
        `(c) => Date.parse?.("${T}") === 1`,
        `(c) => Date.UTC?.(2026) === 1`,
        `(c) => typeof Date === "object"`,
        `(c) => Date.name === "Date"`,
        `(c) => Date === Date`,
        `(c) => Date.now === Date.now`,
        `(c) => new Date(0).constructor === Date`,
        `(c) => Date.prototype === undefined`,
        `(c) => new Date(0) < new Date(1) && typeof Date === "function"`,
    ];
    for (const src of nonderived) {
        assert.equal(TIME.clockScan(src).other, true, `${src}: flagged as mentioning Date another way`);
        assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, src);
    }
});

// --- Date.UTC's day bound ---

test("row 17: Date.UTC's day bound is the real length of that month and year", () => {
    // A leap February allows day 29; the day after is refused with that month's own length.
    for (const year of [2000, 2028]) {
        assert.deepEqual(run(`(c) => Date.UTC(${year}, 1, 29) === ${Date.UTC(year, 1, 29)}`), { decision: "allow" }, `${year}-02-29`);
        refusedWith(run(`(c) => Date.UTC(${year}, 1, 30) === 0`), `${year}-02-30`, UTC_RANGE("day", 30, 1, 29));
    }
    // A non-leap February, the century 1900 and 2100 included, stops at 28.
    for (const year of [1900, 2026, 2100]) {
        assert.deepEqual(run(`(c) => Date.UTC(${year}, 1, 28) === ${Date.UTC(year, 1, 28)}`), { decision: "allow" }, `${year}-02-28`);
        refusedWith(run(`(c) => Date.UTC(${year}, 1, 29) === 0`), `${year}-02-29`, UTC_RANGE("day", 29, 1, 28));
    }
    // A 30-day month accepts its 30th and refuses the 31st with 30 as the bound.
    for (const month of [3, 5, 8, 10]) {
        assert.deepEqual(run(`(c) => Date.UTC(2026, ${month}, 30) === ${Date.UTC(2026, month, 30)}`), { decision: "allow" }, `month ${month} day 30`);
        refusedWith(run(`(c) => Date.UTC(2026, ${month}, 31) === 0`), `month ${month} day 31`, UTC_RANGE("day", 31, 1, 30));
    }
    // A 31-day month accepts its 31st and refuses the 32nd with 31 as the bound.
    for (const month of [0, 2, 4, 6, 7, 9, 11]) {
        assert.deepEqual(run(`(c) => Date.UTC(2026, ${month}, 31) === ${Date.UTC(2026, month, 31)}`), { decision: "allow" }, `month ${month} day 31`);
        refusedWith(run(`(c) => Date.UTC(2026, ${month}, 32) === 0`), `month ${month} day 32`, UTC_RANGE("day", 32, 1, 31));
    }
});
