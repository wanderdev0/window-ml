// policy-date.test.mjs — `Date` in a policy: the judgement's instant, UTC only, right or refused, and what a card says of a rule that uses it.

import test from "node:test";
import assert from "node:assert/strict";

/** Two rules as an earlier build stored them, when any `Date` broke a policy. */
const STORED = [
    { id: "g1", scope: "global", consumer: "fetch", effect: "deny", label: "closed until July", source: '(c) => Date.now() < Date.parse("2026-07-01")', origin: "person", created: 1 },
    { id: "g2", scope: "global", consumer: "act", effect: "allow", label: "a local time", source: '(c) => new Date(2026, 6, 1) > new Date()', origin: "person", created: 1 },
];
const local = { ml_policies_global: STORED };
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (keys) => structuredClone(Object.fromEntries([keys].flat().filter((k) => k in local).map((k) => [k, local[k]]))), set: async (o) => { Object.assign(local, structuredClone(o)); }, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { clockScan, timesOf } = await import("../src/readonly-exec/policy-time.ts");
/** An expression as plain JavaScript. */
const runExpression = (src) => (0, eval)(src);

const NOW = "2026-06-30T12:00:00Z", MS = Date.parse(NOW);
const run = (body, opts = { now: NOW }, facts = { host: "a.com", when: null, xs: [3, 4] }) => evalPolicy(`(c) => ${body}`, facts, "allow", opts);
const holds = (body, opts) => { const r = run(body, opts); assert.equal(r.decision, "allow", `${body}: ${r.broken}`); return r; };
const refused = (body, why, opts) => { const r = run(body, opts); assert.equal(r.decision, undefined, body); assert.match(r.broken ?? "not broken", why, body); assert.doesNotMatch(r.broken, /  /, "a model reads it: no run of two spaces"); return r; };

// --- the judgement's instant ---

test("Date.now() and new Date() are the judgement's instant, whatever the host's clock says, and the verdict says the time was read", (t) => {
    t.mock.method(Date, "now", () => 5);
    for (const body of [`Date.now() === ${MS}`, `new Date().getTime() === ${MS}`, `new Date(...[]).getTime() === ${MS}`, `Date["now"]() === ${MS}`, `(() => { const D = Date; return D.now() === ${MS}; })()`, `Date.parse(c.now) === Date.now()`])
        assert.deepEqual(holds(body), { decision: "allow", readNow: true }, body);
    assert.deepEqual(run('c.host === "a.com" || Date.now() > 0'), { decision: "allow" }, "a read that was not reached is not said");
    assert.equal(refused("new Date() === new Date()", /getTime/).readNow, true, "a rule that read the time and then broke says so");
});

test("with no instant given both are broken, and a date made from a literal still answers", () => {
    for (const body of ["Date.now() > 0", "new Date().getTime() > 0"]) refused(body, /^not allowed in a policy: this policy is given no time$/, {});
    for (const body of ["new Date(0).getTime() === 0", 'Date.parse("1970-01-01") === 0', "Date.UTC(1970) === 0"]) assert.deepEqual(holds(body, {}), { decision: "allow" }, body);
});

// --- what is allowed answers as JavaScript does ---

/** Expressions a policy may write; each is run here as JavaScript too. */
const AS_JAVASCRIPT = [
    "new Date(5).getTime() === 5", "new Date(5).valueOf() === 5", "new Date(-0).getTime() === 0", "new Date(new Date(4)).getTime() === 4",
    'new Date("2026-06-30").toISOString() === "2026-06-30T00:00:00.000Z"', 'Date.parse("2026-06-30T12:00Z") === 1782820800000', 'Date.parse("2026-06-30T14:00:00+02:00") === 1782820800000',
    'Date.parse("2026-06-30T12:00:00.5-00:00") === 1782820800500', 'Date.parse("2024-02-29") > 0', 'Date.parse("0000-02-29") < 0',
    "Date.UTC(2026) === 1767225600000", "Date.UTC(2024, 1, 29) === 1709164800000", "Date.UTC(2026, 5, 30, 23, 59, 59, 999) === 1782863999999", "Date.UTC(-1, 0) < 0", "Date.UTC(275760, 8, 13) === 8640000000000000", "Date.UTC(-271821, 3, 20) === -8640000000000000", "Date.UTC(-4, 1, 29) < 0", "Date.UTC(...[2026, 0]) === Date.UTC(2026, 0, 1)",
    ...["FullYear", "Month", "Date", "Day", "Hours", "Minutes", "Seconds", "Milliseconds"].map((g) => `new Date(1782831723456).getUTC${g}() === ${new Date(1782831723456)[`getUTC${g}`]()}`),
    "new Date(1) < new Date(2)", "!(new Date(2) < new Date(2))", "new Date(2) <= new Date(2)", "new Date(3) > new Date(2)", "new Date(2) >= new Date(2)", "new Date(1) < 2", "3 > new Date(2)", "new Date(1) < Infinity",
    "new Date(5) - new Date(3) === 2", "new Date(5) - 3 === 2", "5 - new Date(3) === 2", "+new Date(7) === 7", "Number(new Date(7)) === 7", "(() => { let d = new Date(1); d -= 1; return d === 0; })()",
    "new Date(1) !== null", "new Date(1) !== undefined", "!(new Date(1) === null)", "!(null === new Date(0))", "undefined !== new Date(0)", "1 / new Date(-0).getTime() === Infinity", "!!new Date(0)", "Object.keys(new Date(1)).length === 0",
    `JSON.stringify(new Date(0)) === '"1970-01-01T00:00:00.000Z"'`, `JSON.stringify({ a: [new Date(0)] }) === '{"a":["1970-01-01T00:00:00.000Z"]}'`, "new Date(8640000000000000).toJSON().length === 27", "JSON.stringify(new Date(-8640000000000000)).length === 29",
    "[new Date(2), new Date(1)].sort((a, b) => a - b)[0].getTime() === 1", "[new Date(1)].some((d) => d.getTime() === 1)", "new Set([new Date(1), new Date(1)]).size === 2",
];

test("every allowed form answers what JavaScript answers", () => {
    for (const body of AS_JAVASCRIPT) {
        assert.equal(runExpression(body), true, `JavaScript: ${body}`);
        assert.deepEqual(holds(body), { decision: "allow" }, body);
    }
});

test("no answer depends on the machine's time zone", () => {
    const was = process.env.TZ;
    try {
        for (const TZ of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
            process.env.TZ = TZ;
            assert.notEqual(new Date(0).getTimezoneOffset(), 0, `control: ${TZ} took effect`);
            for (const body of AS_JAVASCRIPT) holds(body);
            refused('Date.parse("2026-06-30T12:00") > 0', /ends in Z or an offset/);
        }
    } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
});

// --- what JavaScript answers quietly and wrongly is refused, with the reason ---

test("a text is read in one grammar, and any other text or value is refused", () => {
    for (const text of ["2026-06-30T12:00", "2026-06-30T12:00:00", "Jan 31 2026", "2026-1-31", "2026-06-30 12:00:00Z", "2026-06-30t12:00:00z", "2026-06-30Z", "2026-06-30T24:00:00Z", "2026-06-30T12:60:00Z", "2026-06-30T12:00:60Z", "2026-06-30T12:00:00+0500",
        "2026-06-30T12:00:00+24:00", "2026-06-30T12:00:00.1234Z", "2026-13-01", "2026-00-01", "+002026-06-30", " 2026-06-30", "2026-06-30\n", "0", "", "2026-06-30".padEnd(2e6, " ")])
        for (const via of [`Date.parse(${JSON.stringify(text)}) > 0`, `new Date(${JSON.stringify(text)}).getTime() > 0`]) refused(via, /reads "YYYY-MM-DD", or a date and time that ends in Z or an offset/);
    for (const day of ["2026-02-29", "2026-02-30", "2026-04-31", "1900-02-29", "2026-01-00", "2026-01-32"]) refused(`Date.parse("${day}") > 0`, new RegExp(`Date.parse was given a day that does not exist: ${day}$`));
    for (const v of ["null", "undefined", "true", "false", "[]", "[0]", "({})", "c.when"]) refused(`new Date(${v}).getTime() > 0`, /new Date\(\) was given (null|a value of type \w+), not a date's text/);
    for (const v of ["123", "new Date(0)", "null", ""]) refused(`Date.parse(${v}) > 0`, /Date.parse was given/);
});

test("a number that no date holds exactly is refused, never an invalid date", () => {
    for (const n of ["NaN", "Infinity", "1.9", "8640000000000001", "-8640000000000001"]) refused(`new Date(${n}).getTime() > 0`, /whole milliseconds that a date can hold/);
    refused("Date.UTC(300000) > 0", /what Date.UTC was given is not a time/);
    for (const n of ["NaN", "Infinity"]) refused(`new Date(0) - ${n} < 0`, /^not allowed/);
    refused("new Date(0) < NaN", /takes another date or a number/);
});

test("Date.UTC refuses a part that would name another time", () => {
    for (const [args, why] of [["26, 5", /year 26 as 1926/], ["0, 0", /year 0 as 1900/], ["2026, 12", /months from 0 \(January\) to 11 \(December\), and was given 12/], ["2026, -1", /was given -1/], ["2026, 1, 29", /day 29, which is not from 1 to 28/], ["2024, 1, 30", /day 30, which is not from 1 to 29$/], ["2026, 3, 31", /day 31, which is not from 1 to 30$/], ["2026, 0, 32", /day 32, which is not from 1 to 31$/], ["2026, 0, 0", /day 0, which is not from 1 to 31$/],
        ["2026, 0, 1, 24", /hour 24/], ["2026, 0, 1, 0, 60", /minute 60/], ["2026, 0, 1, 0, 0, 60", /second 60/], ["2026, 0, 1, 0, 0, 0, 1000", /millisecond 1000/], ["2026, 5.9", /whole numbers/], ['"2026", 0', /whole numbers/], ["", /whole numbers/], ["2026, 0, 1, 0, 0, 0, 0, 0", /whole numbers/], ["2026, NaN", /whole numbers/]])
        refused(`Date.UTC(${args}) > 0`, why);
    refused("new Date(2026, 1, 1).getTime() > 0", /local time, which differs between machines; use new Date\(Date.UTC\(/);
});

test("a date is compared by its time, never by which object it is", () => {
    for (const op of ["===", "!=="]) for (const other of ["new Date(1)", "1", '"x"', "true"]) { refused(`new Date(1) ${op} ${other}`, /one object; compare their getTime\(\)/); refused(`${other} ${op} new Date(1)`, /one object; compare their getTime\(\)/); }
    for (const op of ["==", "!="]) refused(`new Date(1) ${op} new Date(1)`, /^not allowed/);
    for (const body of ["[new Date(1)].includes(new Date(1))", "[new Date(1)].indexOf(new Date(1)) === -1", "[new Date(1)].lastIndexOf(new Date(1)) === -1", "new Set([new Date(1)]).has(new Date(1))", "new Map([[new Date(1), 1]]).get(new Date(1)) === undefined", "new Set().add(new Date(1)).size === 1", "new Map().set(new Date(1), 1).size === 1"])
        refused(body, /one object; keep and look for their getTime\(\)/);
});

test("a date becomes a number only where JavaScript makes it its time, and never text", () => {
    for (const body of ["-new Date(1) < 0", "new Date(1) * 2 === 2", "new Date(1) / 1 === 1", "new Date(1) % 2 === 1", "new Date(1) ** 2 === 1", "Math.floor(new Date(1)) === 1", "Math.max(new Date(1), 0) === 1", "parseInt(new Date(1)) > 0", "parseFloat(new Date(1)) > 0", "isNaN(new Date(1))", "isFinite(new Date(1))",
        '`${new Date(1)}` === ""', 'String(new Date(1)) === ""', "c.xs[new Date(1)] === 4", '"a".includes(new Date(1))', '"a".repeat(new Date(1)) === "a"', 'new Date(1) + 1 === 2', '1 + new Date(1) === 2', 'new Date(1) + "" === ""', "new Date(1) + new Date(1) > 0"])
        refused(body, /getTime\(\)/);
    for (const other of ['"5"', "null", "undefined", "true"]) refused(`new Date(1) < ${other}`, /takes another date or a number/);
    for (const body of ['[new Date(1)].join() === ""', '[[new Date(1)]].flat().toString() === ""', "[new Date(2), new Date(1)].sort().length === 2", "({ [new Date(1)]: 1 }).x === 1"]) refused(body, /^not allowed/);
});

test("a date is refused wherever the host would convert it: a callback's answer, an argument, a field of the options", () => {
    for (const body of ["[2, 1].sort(() => new Date(1)).length === 2", "-new Date(1) === -1", "`${new Date(1)}` === 'b'", '"a".localeCompare(new Date(1)) === 1', "'a'.localeCompare('b', 'en', new Date(1)) === -1", "(5).toLocaleString('en', { minimumFractionDigits: new Date(2) }) === '5.00'"])
        refused(body, /was given a date; use its getTime\(\)/);
    refused('"a".replace("a", () => new Date(1)) === "b"', /a replacer that returns an object/);
    refused("JSON.stringify({ a: 1 }, [new Date(1)]) === '{}'", /an object in its list of names/);
    // A replacer of JSON.stringify is not such a place: what it answers is written as an object is, in JavaScript too.
    const written = "JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? new Date(1) : v) === '{\"a\":{}}'";
    assert.equal(runExpression(written), true);
    holds(written);
});

test("a date is no pair's key in Object.fromEntries, whatever holds the pairs, and may be a pair's value", () => {
    for (const pairs of ["[[new Date(1), 1]]", "new Map([[new Date(1), 1]])", "new Set([[new Date(1), 1]])", "new Map([[new Date(1), 1]]).entries()", "[['a', 1], [new Date(1), 1]]"])
        refused(`Object.keys(Object.fromEntries(${pairs})).join() === "1"`, /Object.fromEntries was given a date; use its getTime\(\)/);
    for (const key of ["[new Date(1)]", "[[new Date(1)]]"]) refused(`Object.keys(Object.fromEntries([[${key}, 1]])).join() === "1"`, /^not allowed/);
    for (const body of ['Object.fromEntries([["a", new Date(1)]]).a.getTime() === 1', 'Object.fromEntries(new Map([["a", new Date(1)]])).a.getTime() === 1', "Object.fromEntries([[new Date(1).getTime(), 2]])[1] === 2", 'Object.fromEntries([[["a", 1], 2]])["a,1"] === 2', "Object.keys(Object.fromEntries([])).length === 0"]) {
        assert.equal(runExpression(body), true, `JavaScript: ${body}`);
        holds(body);
    }
});

// --- nothing else of the host's Date is there ---

test("a date and Date itself have no other member, and neither can be written", () => {
    for (const m of ["getHours", "getTimezoneOffset", "getYear", "setTime", "setUTCHours", "toString", "toDateString", "toUTCString", "toLocaleString", "toTemporalInstant", "hasOwnProperty"])
        refused(`new Date(1).${m}(1) === 1`, new RegExp(`a date in a policy has no '${m}': it answers in UTC`));
    for (const body of ["new Date(1).constructor === 1", "new Date(1).__proto__ === 1", "Date.prototype === 1", "Date.constructor === 1", "Date.name === 1", 'Date() === ""', "[1].map(Date.now)[0] > 0", "(() => { const f = Date.now; return f() > 0; })()", "(() => { const { now } = Date; return now() > 0; })()", "Date.now.call(null) > 0", "Date.now"])
        assert.ok(run(body).broken, body);
    for (const w of ["Date = 1", "Date.now = () => 0", "Date.x = 1", "new Date(1).x = 1", "(() => { const d = new Date(1); d.getTime = () => 0; })()", "Object.assign(Date, { now: () => 0 })", "Object.assign(new Date(1), { x: 1 })"])
        assert.ok(run(`(() => { ${w}; return true; })()`).broken, w);
    holds(`Date.now() === ${MS}`);
});

test("a computation over dates halts on the step budget", () => {
    assert.match(evalPolicy("(c) => { const f = (n) => new Date(n) < new Date() ? f(n + 1) + f(n + 1) : 0; return f(Date.now() - 30) === 0; }", {}, "allow", { now: NOW, stepBudget: 2000 }).broken, /step/);
});

// --- what the card says ---

/** A rule's text, and whether the scan must say it reads the time in a way it does not measure. */
const SCANS = [
    ["Date.now() > 0", true], ["new Date() > new Date(0)", true], ["new Date(...[]) > new Date(0)", true], ["new Date(2026, 1) > new Date(0)", true], ['Date["now"]() > 0', true], ['Date["parse"]("2026-01-01") > 0', true], ["(() => { const D = Date; return D.now() > 0; })()", true],
    ["Date.parse(c.now) > 0", true], ["Date.UTC(new Date().getUTCFullYear(), 0) > 0", true], ["new Date(Date.now()) > new Date(0)", true], ["new Date(c.now) > new Date(0)", true], ["[1].some(() => Date.now() > 0)", true], ["typeof Date === 'object'", true],
    ['Date.parse("2026-01-01") > 0', false], ["Date.UTC(2026, 0) > 0", false], ['new Date("2026-01-01") > new Date(0)', false], ['c.host === "a.com"', false],
];

test("a rule that can read the time through Date is said to, and no evaluation reads it in a rule that is not", () => {
    for (const [body, other] of SCANS) {
        const src = `(c) => ${body}`;
        assert.deepEqual(clockScan(src), { atoms: [], other }, src);
        assert.deepEqual(timesOf(src, NOW, "fetch"), { times: [NOW], later: [], ...(other ? { unmeasured: true } : {}) }, src);
        if (!other) assert.equal(run(body).readNow, undefined, src);
    }
    for (const body of AS_JAVASCRIPT) assert.equal(run(body).readNow && !clockScan(`(c) => ${body}`).other, undefined, body);
    const mixed = clockScan(`(c) => c.now < "${NOW}" && Date.parse("2026-01-01") > 0`);
    assert.deepEqual([mixed.atoms.length, mixed.other], [1, false], "a literal date beside a measured compare leaves it measured");
});

// --- the upgrade ---

test("a rule an earlier build stored, broken then for naming Date, is judged as written, and one that still breaks asks", async (t) => {
    const P = await import("../src/sw/sw-policies.ts");
    await P.policiesReady;
    let clock = Date.parse("2026-06-30T23:59:59Z");
    t.mock.method(Date, "now", () => clock);
    const call = { url: "https://a.com/", host: "a.com", effects: "unknown" };
    const before = P.judgeCall("run-up", "fetch", call);
    assert.deepEqual([before.decision, before.now, before.broken.length], ["deny", "2026-06-30T23:59:59Z", 0]);
    clock += 1000;
    assert.notEqual(P.judgeCall("run-up", "fetch", call).decision, "deny", "from the instant it names the rule no longer holds");
    const still = P.judgeCall("run-up", "act", { kind: "act", effects: "unknown" });
    assert.equal(still.decision === "allow", false);
    assert.match(still.broken[0].reason, /local time/);
    assert.deepEqual(local.ml_policies_global, STORED, "judging rewrote nothing");
});
