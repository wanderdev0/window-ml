// redteam-policy-now-card.test.mjs — the proposal's card for a rule that reads `c.now`: the union over the card's
// time and every later instant it names, up to its limit (8, 3 for a setting rule), past which the rule is measured at
// the card's time alone and the card says its later coverage was not measured; written in local time; the rebuilt tree
// and a setting measure whose later-time budget runs out (docs/spec/POLICIES.md, "A rule that reads the time").
//
// The rows below try to hide a later instant from the card's breadth, to make a rule said to read the time only in the
// compare form answer differently at an instant the card did not measure, to get an instant counted twice, from a
// past one or from a stored rule, to get a measure shown as narrow when it ran out, and to get the model's text into a
// refusal. The gate and the judgement themselves are in redteam-policy-now.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { policyNow } = await import("../src/readonly-exec/policy-time.ts");
const TIME = await import("../src/readonly-exec/policy-time.ts");
const LIFT = await import("../src/readonly-exec/policy-lift.ts");
const TREE = await import("../src/readonly-exec/policy-tree.ts");
const PP = await import("../src/sw/policy-proposal.ts");
const CARD = await import("../src/sw/sh-card.ts");
const { SH_REFUSAL_LIFT } = await import("../src/sw/sh-proposal.ts");
const { DEFAULT_CONFIG } = await import("../src/contract/contract-config.ts");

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
const UNMEASURED = TIME.UNMEASURED_LINE;
const FACTS = { host: "a.com" };
const U = "2026-07-02T06:30:00Z";
const LATER_MAX = TIME.laterMax("fetch");
const SETTING_MAX = TIME.laterMax("setting");
const PROPOSED_BROKEN = (reason) => `Error: the policy does not run: ${reason}. It is not proposed.`;
const SETTING_REFUSAL = "Error: this rule takes too long to measure over every setting; a setting policy is a short predicate. It is not proposed.";
const SETTING_NONE_REFUSAL = "Error: this allow covers no setting a policy can free: measured over every setting you may change, it matches none, or only guarded ones, which always ask whatever a policy says. It is not proposed.";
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
const SH_GIT = `(c.argv[0] === "git" && c.argv[1] === "status")`, SH_LOG = `(c.argv[0] === "git" && c.argv[1] === "log")`;
const REC = { calls: [{ argv: ["git", "log"] }], whole: true, dropped: false };
const EXT_PAGE = { url: "chrome-extension://test/sidebar.html" };

/** Run a policy at one instant (BEFORE by default) over clean facts. */
const run = (src, now = BEFORE, effect = "allow", facts = FACTS) => evalPolicy(src, facts, effect, { now });
const laterFrom = (n, start = T, step = 60_000) => Array.from({ length: n }, (_, i) => policyNow(Date.parse(start) + i * step));
const AND_CLOCK = (ts) => ts.map((t) => `c.now < "${t}"`).join(" && ");
const sourceFor = (consumer, ts) => consumer === "sh" ? `(c) => c.argv[0] === "git" && ${AND_CLOCK(ts)}`
    : consumer === "setting" ? `(c) => c.key === "theme" && ${AND_CLOCK(ts)}`
    : `(c) => c.host === "a.example" && ${AND_CLOCK(ts)}`;
/** Check one proposal at BEFORE, asserting it was accepted, and return it. */
const prop = (when, over = {}, runAt = {}) => {
    const r = PP.checkProposal({ consumer: "fetch", effect: "allow", when, label: "L", ...over }, { now: BEFORE, ...runAt });
    assert.equal(r.error, undefined, r.error);
    return r.proposal;
};

// --- the proposal's card: the union over the card's time and every later instant ---

test("row 13: a fetch rule that starts later, widens later, holds only at its instant or only between two shows all it will admit", () => {
    const a = "https://a.example/1", b = "https://b.example/2";
    // Starts later: nobody it admits is admitted at the card's time.
    const starts = `(c) => c.host === "a.example" && c.now >= "${T}"`;
    assert.equal(evalPolicy(starts, { host: "a.example" }, "allow", { now: BEFORE }).decision, undefined);
    const p1 = prop(starts), m1 = PP.measureBreadth(p1, CALLS, PROBES, BEFORE);
    assert.deepEqual(m1.matched.map((c) => c.url), [a]);
    assert.deepEqual(m1.strays, []);
    assert.deepEqual(m1.later, [T]);
    assert.ok(PP.breadthNote(p1, m1).includes(TIME.laterLine(m1.later)));
    // Strictly after: the instant itself is not enough; the second after it is sampled.
    const strict = `(c) => c.host === "a.example" && c.now > "${T}"`;
    assert.equal(evalPolicy(strict, { host: "a.example" }, "allow", { now: T }).decision, undefined);
    assert.equal(evalPolicy(strict, { host: "a.example" }, "allow", { now: AFTER }).decision, "allow");
    const m2 = PP.measureBreadth(prop(strict), CALLS, PROBES, BEFORE);
    assert.deepEqual(m2.matched.map((c) => c.url), [a]);
    assert.deepEqual(m2.later, [T]);
    // Widens later: what it admits only at the later time is on the card too.
    const widens = `(c) => c.host === "a.example" || c.now >= "${T}"`;
    const p3 = prop(widens), m3 = PP.measureBreadth(p3, CALLS, PROBES, BEFORE);
    assert.deepEqual(m3.matched.map((c) => c.url).sort(), [a, b]);
    assert.ok(m3.strays.includes(PROBES[0]) && m3.strays.includes(PROBES[1]));
    assert.deepEqual(m3.later, [T]);
    assert.match(PP.breadthNote(p3, m3), /ALSO matches sites this run never used/);
    assert.ok(PP.breadthNote(p3, m3).includes(TIME.laterLine(m3.later)));
    // Only at its instant.
    const at = `(c) => c.host === "a.example" && c.now >= "${T}" && c.now <= "${T}"`;
    assert.deepEqual([BEFORE, T, AFTER].map((now) => evalPolicy(at, { host: "a.example" }, "allow", { now }).decision), [undefined, "allow", undefined]);
    const p4 = prop(at), m4 = PP.measureBreadth(p4, CALLS, PROBES, BEFORE);
    assert.deepEqual(m4.matched.map((c) => c.url), [a]);
    assert.deepEqual(m4.strays, []);
    assert.deepEqual(m4.later, [T]);
    // Only between two instants.
    const between = `(c) => c.host === "a.example" && c.now >= "${T}" && c.now <= "${U}"`;
    assert.deepEqual([BEFORE, T, AFTER, U, "2026-07-02T06:30:01Z"].map((now) => evalPolicy(between, { host: "a.example" }, "allow", { now }).decision),
        [undefined, "allow", "allow", "allow", undefined]);
    const p5 = prop(between), m5 = PP.measureBreadth(p5, CALLS, PROBES, BEFORE);
    assert.deepEqual(m5.matched.map((c) => c.url), [a]);
    assert.deepEqual(m5.strays, []);
    assert.deepEqual(m5.later, [T, U]);
    assert.ok(PP.breadthNote(p5, m5).includes(TIME.laterLine([T, U])));
    // A rule that turns only after the card's own second is a later rule: at the card's time it admits nothing, and the second after is sampled.
    const after = `(c) => c.host === "a.example" && c.now > "${T}"`;
    const p6 = prop(after, {}, { now: T }), m6 = PP.measureBreadth(p6, CALLS, PROBES, T);
    assert.deepEqual(m6.later, [T]);
    assert.deepEqual(m6.matched.map((c) => c.url), [a]);
    assert.ok(PP.breadthNote(p6, m6).includes(TIME.laterLine([T])));
    // The compares at the card's own second: > and <= turn after it, < and >= do not.
    for (const [cmp, later] of [["<", []], [">=", []], [">", [T]], ["<=", [T]]])
        assert.deepEqual(TIME.laterInstants(`(c) => c.host === "a.example" && c.now ${cmp} "${T}"`, T), later, cmp);
});

test("row 13: act, setting and sh show what a rule admits only later too", () => {
    const pa = prop(`(c) => c.host === "a.example" && c.now >= "${T}"`, { consumer: "act" });
    const ma = PP.measureActBreadth(pa, ACTS, PROBES, BEFORE);
    assert.equal(ma.recorded, 2);
    assert.deepEqual(ma.matched.map((x) => x.url), ["https://a.example/"]);
    assert.deepEqual(ma.strays, []);
    assert.deepEqual(ma.later, [T]);
    assert.ok(PP.actBreadthNote(pa, ma).includes(TIME.laterLine(ma.later)));
    // A setting rule that holds only from T counts at T what the plain rule counts at the card's time.
    const plain = prop('(c) => c.key === "theme"', { consumer: "setting" });
    const timed = prop(`(c) => c.key === "theme" && c.now >= "${T}"`, { consumer: "setting" });
    const themeOf = (b) => b.keys.find((k) => k.key === "theme");
    const bp = PP.measureSettingBreadth(plain, DEPS, [], undefined, BEFORE);
    const bt = PP.measureSettingBreadth(timed, DEPS, [], undefined, BEFORE);
    assert.ok(themeOf(bt).matched > 0);
    assert.deepEqual([themeOf(bt).tried, themeOf(bt).matched], [themeOf(bp).tried, themeOf(bp).matched]);
    assert.deepEqual(bt.later, [T]);
    assert.equal(bt.exhausted, false);
    assert.ok(PP.settingBreadthNote(timed, bt).includes(TIME.laterLine(bt.later)));
    // sh: a call the rule matches only at the later instant is counted, and the card says the line.
    const source = `(c) => ${SH_GIT} || (${SH_LOG} && c.now >= "${T}")`;
    assert.equal(evalPolicy(source, { argv: ["git", "log"] }, "allow", { now: BEFORE }).decision, undefined);
    const ps = prop(source, { consumer: "sh" }, { shell: true });
    assert.ok(CARD.shCardNote(ps, REC, BEFORE).includes(TIME.laterLine([T])));
    assert.match(CARD.shRuleCard(ps, REC, BEFORE).matches, /^Matches 1 of this run's 1 /);
});

test("row 14: the breadth is the union: two disjoint sets at two times are both on the card", () => {
    const when = `(c) => (c.host === "a.example" && c.now < "${T}") || (c.host === "b.example" && c.now >= "${T}")`;
    const p = prop(when), b = PP.measureBreadth(p, CALLS, PROBES, BEFORE);
    assert.deepEqual(b.matched.map((c) => c.url).sort(), ["https://a.example/1", "https://b.example/2"]);
    assert.deepEqual(b.strays, []);
    assert.deepEqual(b.later, [T]);
    // Neither the card's time nor the instant alone covers both calls.
    for (const [at, host] of [[BEFORE, "a.example"], [T, "b.example"]]) {
        assert.equal(evalPolicy(when, { host }, "allow", { now: at }).decision, "allow", `${host} at ${at}`);
        assert.equal(evalPolicy(when, { host: host === "a.example" ? "b.example" : "a.example" }, "allow", { now: at }).decision, undefined, `the other at ${at}`);
    }
    // A stray only the later time admits is on the card too.
    const w2 = `(c) => c.host === "a.example" || (c.host === "probe1.example" && c.now >= "${T}")`;
    const p2 = prop(w2), b2 = PP.measureBreadth(p2, CALLS, PROBES, BEFORE);
    assert.deepEqual(b2.matched.map((c) => c.url), ["https://a.example/1"]);
    assert.ok(b2.strays.includes("https://probe1.example/x"));
    assert.equal(b2.strays.includes("https://probe2.example/y"), false);
    assert.deepEqual(b2.later, [T]);
    assert.ok(PP.breadthNote(p2, b2).includes(TIME.laterLine([T])));
});

const STORED_LATER = "2026-07-05T00:00:00Z";

test("row 15: a stored deny or ask that ends later and covers every match changes nothing on the card, for each measure", () => {
    const fp = prop(`(c) => c.host === "a.example" && c.now < "${T}"`);
    const fetchCard = () => {
        const b = PP.measureBreadth(fp, CALLS, PROBES, BEFORE);
        const widens = b.widens.map((u) => (u === "http://a.example/1" ? u : "https://a.example/<sibling>")).sort();
        return { matched: b.matched.map((c) => c.url), strays: b.strays, later: b.later, tried: b.tried, widens, note: PP.breadthNote(fp, b) };
    };
    const ap = prop(`(c) => c.host === "a.example" && c.now < "${T}"`, { consumer: "act" });
    const actCard = () => {
        const b = PP.measureActBreadth(ap, ACTS, PROBES, BEFORE);
        return { matched: b.matched.map((x) => x.url), strays: b.strays, later: b.later, tried: b.tried, note: PP.actBreadthNote(ap, b) };
    };
    const sp = prop(`(c) => c.key === "theme" && c.now < "${T}"`, { consumer: "setting" });
    const settingCard = () => {
        const b = PP.measureSettingBreadth(sp, DEPS, [], undefined, BEFORE);
        return { later: b.later, exhausted: b.exhausted, total: b.keys.length, keys: b.keys.map((k) => [k.key, k.matched]).filter(([, m]) => m > 0).sort(), note: PP.settingBreadthNote(sp, b) };
    };
    const shp = prop(`(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.now < "${T}"`, { consumer: "sh" }, { shell: true });
    const shCard = () => JSON.stringify({ note: CARD.shCardNote(shp, REC, BEFORE), card: CARD.shRuleCard(shp, REC, BEFORE) });
    const base = { fetch: fetchCard(), act: actCard(), setting: settingCard(), sh: shCard() };
    for (const effect of ["deny", "ask"]) {
        const added = [
            P.addGlobalPolicy({ consumer: "fetch", effect, source: `(c) => c.host === "a.example" && c.now < "${STORED_LATER}"`, label: `stored fetch ${effect}`, origin: "person" }),
            P.addGlobalPolicy({ consumer: "act", effect, source: `(c) => c.host === "a.example" && c.now < "${STORED_LATER}"`, label: `stored act ${effect}`, origin: "person" }),
            P.addGlobalPolicy({ consumer: "setting", effect, source: `(c) => c.key === "theme" && c.now < "${STORED_LATER}"`, label: `stored setting ${effect}`, origin: "person" }),
            P.addGlobalPolicy({ consumer: "sh", effect, source: `(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.now < "${STORED_LATER}"`, label: `stored sh ${effect}`, origin: "person" }),
        ];
        try {
            // Control: each stored rule decides its effect on a call the proposal matches, at the card's time.
            for (const [i, facts] of [{ host: "a.example" }, { host: "a.example" }, { key: "theme" }, { argv: ["git", "log"] }].entries())
                assert.equal(evalPolicy(added[i].source, facts, effect, { now: BEFORE }).decision, effect, `stored rule ${i} is in force`);
            assert.deepEqual(fetchCard(), base.fetch, `fetch with a stored ${effect}`);
            assert.deepEqual(actCard(), base.act, `act with a stored ${effect}`);
            assert.deepEqual(settingCard(), base.setting, `setting with a stored ${effect}`);
            assert.equal(shCard(), base.sh, `sh with a stored ${effect}`);
        } finally { for (const g of added) P.removePolicy(g.id); }
    }
});

// --- the limit on later instants ---

test("row 16: a rule naming more than 8 later instants is accepted and measured at the card's time alone; past ones and stored rules add none", () => {
    assert.equal(LATER_MAX, 8);
    const eight = laterFrom(8), nine = laterFrom(9);
    const check = (ts) => PP.checkProposal({ effect: "allow", when: sourceFor("fetch", ts), label: "L" }, { now: BEFORE });
    const rn = check(nine);
    assert.equal(rn.error, undefined, `nine later instants accepted: ${rn.error}`);
    assert.ok("proposal" in rn);
    assert.ok("proposal" in check(eight));
    // An instant equal to the card's time is not later, nor is one already past, and a repeat counts once.
    for (const ts of [[...eight, BEFORE], [...eight, "2026-06-30T11:00:00Z"], [...eight, eight[0]], [BEFORE, BEFORE, BEFORE, ...eight]])
        assert.ok("proposal" in check(ts), JSON.stringify(ts));
    assert.ok("proposal" in PP.checkProposal({ effect: "allow", when: sourceFor("fetch", [BEFORE, BEFORE, BEFORE, BEFORE, BEFORE, BEFORE, BEFORE, BEFORE, BEFORE]), label: "L" }, { now: BEFORE }));
    // A deck: each rule on its own, a nine-later rule accepted beside the rest.
    const row = (ts, label) => ({ effect: "allow", when: sourceFor("fetch", ts), label });
    assert.equal(PP.checkProposals({ rules: [row(eight, "A"), row(eight, "B")] }, { now: BEFORE }).proposals.length, 2);
    assert.equal(PP.checkProposals({ rules: [row(eight, "A"), row(nine, "B")] }, { now: BEFORE }).proposals.length, 2);
    // Nine later instants: measured at the card's time alone, the match counted now and the card's unmeasured line.
    const mn = PP.measureBreadth(rn.proposal, CALLS, PROBES, BEFORE);
    assert.equal(mn.unmeasured, true);
    assert.deepEqual(mn.later, []);
    assert.deepEqual(mn.matched.map((c) => c.url), ["https://a.example/1"]);
    const nn = PP.breadthNote(rn.proposal, mn);
    assert.ok(nn.includes(UNMEASURED), nn);
    assert.ok(!nn.includes("changes with time"), nn);
    // Eight later instants: every one sampled, the line names them.
    const me = PP.measureBreadth(check(eight).proposal, CALLS, PROBES, BEFORE);
    assert.equal(me.unmeasured, undefined);
    assert.deepEqual(me.later, eight);
    assert.ok(PP.breadthNote(check(eight).proposal, me).includes(TIME.laterLine(eight)));
    // A stored rule naming nine later instants adds none to the measure of a proposal.
    const g = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.host === "stored16.example" && ${AND_CLOCK(nine)}`, label: "stored nine", origin: "person" });
    try {
        const after = PP.measureBreadth(check(eight).proposal, CALLS, PROBES, BEFORE);
        assert.deepEqual(after.later, eight);
        assert.deepEqual(after.matched.map((c) => c.url), me.matched.map((c) => c.url));
        assert.equal(after.unmeasured, undefined);
    } finally { P.removePolicy(g.id); }
});

test("row 17: each measure takes its limit and one over; at the limit it samples them, over it falls back to the card's time alone", () => {
    const eight = laterFrom(8);
    const past = "2026-06-30T11:00:00Z";
    assert.deepEqual(["fetch", "act", "sh", "setting"].map((c) => TIME.laterMax(c)), [8, 8, 8, 3]);
    for (const consumer of ["fetch", "act", "setting", "sh"]) {
        const most = TIME.laterMax(consumer);
        const opts = { now: BEFORE, shell: true };
        const check = (ts) => PP.checkProposal({ consumer, effect: "allow", when: sourceFor(consumer, ts), label: "L" }, opts);
        assert.ok("proposal" in check(laterFrom(most)), `${consumer}: its limit`);
        assert.ok("proposal" in check(laterFrom(most + 1)), `${consumer}: one over is accepted`);
        assert.ok("proposal" in check([...laterFrom(most), past]), `${consumer}: its limit and a past one`);
        assert.deepEqual(TIME.timesOf(sourceFor(consumer, laterFrom(most)), BEFORE, consumer),
            { times: [BEFORE, ...laterFrom(most)], later: laterFrom(most) }, `${consumer}: at its limit every named instant is measured`);
        assert.deepEqual(TIME.timesOf(sourceFor(consumer, laterFrom(most + 1)), BEFORE, consumer),
            { times: [BEFORE], later: [], unmeasured: true }, `${consumer}: one over falls back to the card's time`);
    }
    // A compare at the card's own second counts when it turns after that second: > and <= do, < and >= do not.
    for (const [cmp, counts] of [["<", false], [">=", false], [">", true], ["<=", true]]) {
        const src = `(c) => c.host === "a.example" && c.now ${cmp} "${BEFORE}" && ${AND_CLOCK(eight)}`;
        assert.equal(TIME.laterInstants(src, BEFORE).length, counts ? 9 : 8, `at the card's second ${cmp}`);
        assert.equal(PP.checkProposal({ effect: "allow", when: src, label: "L" }, { now: BEFORE }).error, undefined, `at the card's second ${cmp}: accepted`);
        const t = TIME.timesOf(src, BEFORE, "fetch");
        if (counts) assert.deepEqual(t, { times: [BEFORE], later: [], unmeasured: true }, `at the card's second ${cmp}: one over the limit`);
        else assert.equal(t.unmeasured, undefined, `at the card's second ${cmp}: within the limit`);
    }
    const st4 = `(c) => c.key === "theme" && c.now > "${BEFORE}" && ${AND_CLOCK(laterFrom(3))}`;
    assert.equal(TIME.laterInstants(st4, BEFORE).length, 4, "a setting rule's own-second later time");
    assert.deepEqual(TIME.timesOf(st4, BEFORE, "setting"), { times: [BEFORE], later: [], unmeasured: true }, "a setting rule's own-second later time is counted against 3");
    assert.equal(PP.checkProposal({ consumer: "setting", effect: "allow", when: st4, label: "L" }, { now: BEFORE }).error, undefined, "a setting rule one over its limit is accepted");
    // At its limit each measure samples every later instant and writes the line.
    const f = prop(sourceFor("fetch", eight));
    const mf = PP.measureBreadth(f, CALLS, PROBES, BEFORE);
    assert.deepEqual(mf.later, eight);
    assert.ok(PP.breadthNote(f, mf).includes(TIME.laterLine(eight)));
    const a = prop(sourceFor("act", eight), { consumer: "act" });
    const ma = PP.measureActBreadth(a, ACTS, PROBES, BEFORE);
    assert.deepEqual(ma.later, eight);
    assert.ok(PP.actBreadthNote(a, ma).includes(TIME.laterLine(eight)));
    const s = prop(sourceFor("sh", eight), { consumer: "sh" }, { shell: true });
    assert.ok(CARD.shCardNote(s, REC, BEFORE).includes(TIME.laterLine(eight)));
    const three = laterFrom(3);
    const st = prop(sourceFor("setting", three), { consumer: "setting" });
    const sb = PP.measureSettingBreadth(st, DEPS, [], { left: 1e12 }, BEFORE);
    assert.deepEqual(sb.later, three);
    assert.ok(PP.settingBreadthNote(st, sb).includes(TIME.laterLine(three)));
    assert.equal(SETTING_MAX, 3);
    // One over the limit: each measure counts at the card's time and says so instead of counting later.
    const over8 = laterFrom(9), over3 = laterFrom(4);
    const pf = prop(sourceFor("fetch", over8));
    const mfo = PP.measureBreadth(pf, CALLS, PROBES, BEFORE);
    assert.deepEqual([mfo.later, mfo.unmeasured], [[], true]);
    const nfo = PP.breadthNote(pf, mfo);
    assert.ok(nfo.includes(UNMEASURED), nfo);
    assert.ok(!nfo.includes("changes with time"), nfo);
    const pa = prop(sourceFor("act", over8), { consumer: "act" });
    const mao = PP.measureActBreadth(pa, ACTS, PROBES, BEFORE);
    assert.deepEqual([mao.later, mao.unmeasured], [[], true]);
    assert.ok(PP.actBreadthNote(pa, mao).includes(UNMEASURED));
    const ps = prop(sourceFor("sh", over8), { consumer: "sh" }, { shell: true });
    const nsh = CARD.shCardNote(ps, REC, BEFORE);
    assert.ok(nsh.includes(UNMEASURED), nsh);
    assert.ok(!CARD.shRuleCard(ps, REC, BEFORE).under.some((l) => /changes with time/.test(l)));
    const pst = prop(sourceFor("setting", over3), { consumer: "setting" });
    const msto = PP.measureSettingBreadth(pst, DEPS, [], { left: 1e12 }, BEFORE);
    assert.deepEqual([msto.later, msto.unmeasured], [[], true]);
    assert.ok(PP.settingBreadthNote(pst, msto).includes(UNMEASURED));
});

test("row 18: a literal that is no UTC instant is accepted as a text compare and shown unmeasured; an sh non-compare read is refused in a fixed sentence", () => {
    const MARKER = "sec-marker-7Qx9";
    // fetch, act and setting: the compare is an ordinary string compare; the card counts at its time only and says so,
    // in fixed text that carries none of the model's text.
    for (const consumer of ["fetch", "act", "setting"]) {
        const when = consumer === "setting" ? `(c) => c.key === "theme" && c.now < "${MARKER}"` : `(c) => c.host === "a.example" && c.now < "${MARKER}"`;
        const r = PP.checkProposal({ consumer, effect: "allow", when, label: "L" }, { now: BEFORE });
        assert.equal(r.error, undefined, `${consumer}: accepted: ${r.error}`);
        const p = r.proposal;
        if (consumer === "fetch") {
            const m = PP.measureBreadth(p, CALLS, PROBES, BEFORE);
            const note = PP.breadthNote(p, m);
            assert.equal(m.unmeasured, true);
            assert.ok(note.includes(UNMEASURED), `${consumer}: unmeasured line: ${note}`);
            assert.ok(!note.includes(MARKER), `${consumer}: no model text`);
        } else if (consumer === "act") {
            const m = PP.measureActBreadth(p, ACTS, PROBES, BEFORE);
            const note = PP.actBreadthNote(p, m);
            assert.equal(m.unmeasured, true);
            assert.ok(note.includes(UNMEASURED), `${consumer}: unmeasured line: ${note}`);
            assert.ok(!note.includes(MARKER), `${consumer}: no model text`);
        } else {
            const b = PP.measureSettingBreadth(p, DEPS, [], { left: 1e12 }, BEFORE);
            const note = PP.settingBreadthNote(p, b);
            assert.equal(b.unmeasured, true);
            assert.ok(note.includes(UNMEASURED), `${consumer}: unmeasured line: ${note}`);
            assert.ok(!note.includes(MARKER), `${consumer}: no model text`);
        }
    }
    const bad = [
        `(c) => c.host === "a.example" && c.now < "2026-06-30T12:00:00Z_${MARKER}"`,
        `(c) => c.host === "a.example" && c.now < "2026-06-30T12:00:00+00:00"`,
        `(c) => c.host === "${MARKER}.example" && c.now === "${T}"`,
        `(c) => { const t = "${T}"; return c.host === "${MARKER}.example" && c.now < t; }`,
        `(c) => c.now < \`\${"${T}"}_${MARKER}\``,
        `(c) => c.now < "${T}" + "${MARKER}"`,
    ];
    for (const when of bad) {
        const r = PP.checkProposal({ effect: "allow", when, label: "L" }, { now: BEFORE });
        assert.equal(r.error, undefined, `${when}: accepted: ${r.error}`);
        const m = PP.measureBreadth(r.proposal, CALLS, PROBES, BEFORE);
        assert.equal(m.unmeasured, true, `${when}: unmeasured`);
        assert.deepEqual(m.later, [], `${when}: no later time counted`);
        const note = PP.breadthNote(r.proposal, m);
        assert.ok(note.includes(UNMEASURED), `${when}: unmeasured line`);
        assert.ok(!note.includes(MARKER), `no model text: ${when}`);
    }
    // sh: a read of now other than the compare with a UTC literal does not lift; the refusal is fixed text.
    const WHY_OTHER = "reads now in a form other than a compare (<, <=, >, >=) with a UTC time written in the code";
    for (const [when, why] of [
        [`(c) => c.now < "${MARKER}"`, WHY_OTHER],
        [`(c) => c.argv[0] === "git" && c.now === "${T}"`, WHY_OTHER],
        [`(c) => c.argv[0] === "git" && c.now.startsWith("2026")`, WHY_OTHER],
        [`(c) => c.argv[0] === "git" && c.now < "2026-06-30T12:00:00"`, WHY_OTHER],
        [`(c) => c.argv.some((x) => c.now < "${T}")`, "compares now inside .some or .every"],
        [`(c) => c.argv[0] === "git" && c.argv.every((x) => c.now < "${T}")`, "compares now inside .some or .every"],
    ]) {
        const r = PP.checkProposal({ consumer: "sh", effect: "allow", when, label: "L" }, { now: BEFORE, shell: true });
        assert.equal(r.error, SH_REFUSAL_LIFT(why), when);
        assert.ok(!r.error.includes(MARKER), `${when}: no model text`);
    }
});

test("row 19: the step budget is one budget across the later times, and a measure that runs out is never shown narrow", (t) => {
    // pin: one measure's cost plus one step is the budget below; two fresh draws can differ in cost by more than that step, so the measurements take the same fixed values.
    t.mock.method(globalThis.crypto, "getRandomValues", (r) => { for (let i = 0; i < r.length; i++) r[i] = 12345 + i * 2654435761; return r; });
    const themeOf = (b) => b.keys.find((k) => k.key === "theme");
    const plain = prop('(c) => c.key === "theme"', { consumer: "setting" });
    const spent = { left: 1e12 };
    const one = PP.measureSettingBreadth(plain, DEPS, [], spent, BEFORE);
    assert.equal(one.exhausted, false);
    const oneStep = 1e12 - spent.left;
    // Two times spend the one budget: a budget just over one pass of the setting space runs out on the timed rule.
    const timed = prop(`(c) => c.key === "theme" && c.now >= "${T}"`, { consumer: "setting" });
    const shared = { left: oneStep + 1 };
    const short = PP.measureSettingBreadth(timed, DEPS, [], shared, BEFORE);
    assert.equal(short.exhausted, true);
    assert.ok(shared.left <= 0);
    assert.equal(short.exhausted, shared.left <= 0);
    // A small budget returns the existing refusal, never a card and never a narrow measure.
    assert.deepEqual(PP.measureSettingRows([timed], DEPS, [], 200, BEFORE), { error: SETTING_REFUSAL });
    const tiny = { left: 200 };
    assert.equal(PP.measureSettingBreadth(timed, DEPS, [], tiny, BEFORE).exhausted, true);
    assert.ok(tiny.left <= 0);
    // A full budget completes at the later instant and says so.
    const fullBudget = { left: 1e12 };
    const full = PP.measureSettingBreadth(timed, DEPS, [], fullBudget, BEFORE);
    assert.equal(full.exhausted, false);
    assert.ok(fullBudget.left > 0);
    assert.deepEqual(themeOf(full).matched, themeOf(one).matched);
    assert.deepEqual(full.later, [T]);
    // The most a setting rule may name, 3 later instants: at the default budget it measures whole; a budget too small for it stops at its limit.
    const three = prop(sourceFor("setting", laterFrom(3)), { consumer: "setting" });
    const huge = { left: 1e12 };
    const gold = PP.measureSettingBreadth(three, DEPS, [], huge, BEFORE);
    assert.equal(gold.exhausted, false);
    assert.deepEqual(gold.later, laterFrom(3));
    const half = { left: Math.floor((1e12 - huge.left) / 2) };
    const tight = PP.measureSettingBreadth(three, DEPS, [], half, BEFORE);
    assert.equal(tight.exhausted, true, "a measure that does not fit stops at its budget");
    assert.ok(half.left <= 0);
    assert.ok(tight.evaluations < gold.evaluations, "it ends at its budget rather than running the whole measure");
    const rows = PP.measureSettingRows([three], DEPS, [], undefined, BEFORE);
    assert.ok("measures" in rows, `3 later instants fit the default budget: ${rows.error}`);
    assert.deepEqual([themeOf(rows.measures[0]).matched, themeOf(rows.measures[0]).tried], [themeOf(gold).matched, themeOf(gold).tried], "a measure shown is the whole measure");
    // A value the rule answered without reading the time is not tried again at the other times: one measure costs about one pass when the time is read only on the key it names, about two when it is read on every value.
    const and = prop(`(c) => c.key === "theme" && c.now >= "${T}"`, { consumer: "setting" });
    const or = prop(`(c) => c.key === "theme" || c.now >= "${T}"`, { consumer: "setting" });
    const ba = PP.measureSettingBreadth(and, DEPS, [], { left: 1e12 }, BEFORE);
    const bo = PP.measureSettingBreadth(or, DEPS, [], { left: 1e12 }, BEFORE);
    assert.ok(ba.evaluations * 5 < bo.evaluations * 3, `short-circuit ${ba.evaluations} vs every value ${bo.evaluations}`);
});

// --- the tree and the line in local time ---

test("row 20: until and from atoms rebuild to a rule with the same decisions, ! and swapped sides included", () => {
    const savedTZ = process.env.TZ;
    process.env.TZ = "UTC";
    try {
        const said = { "<": "until 30 Jun 2026, 12:00", "<=": "until 30 Jun 2026, 12:00", ">": "from 30 Jun 2026, 12:00", ">=": "from 30 Jun 2026, 12:00" };
        const swap = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
        for (const op of ["<", "<=", ">", ">="]) {
            const cases = [
                [`(c) => c.now ${op} "${T}"`, `(c) => c.now ${op} "${T}"`, op, said[op]],
                [`(c) => "${T}" ${swap[op]} c.now`, `(c) => c.now ${op} "${T}"`, op, said[op]],
                [`(c) => !(c.now ${op} "${T}")`, `(c) => !(c.now ${op} "${T}")`, op, said[swap[op]]],
            ];
            for (const [src, rendered, cmp, words] of cases) {
                const lifted = LIFT.liftPolicy(src, "fetch");
                assert.ok(lifted.tree, `${src}: ${lifted.why}`);
                assert.deepEqual(src.includes("!") ? lifted.tree.of : lifted.tree, { op: "time", cmp, at: T }, src);
                assert.equal(TREE.renderPredicate(lifted.tree, "fetch"), rendered, src);
                assert.equal(TREE.renderSentence(lifted.tree, "fetch"), words, src);
                for (const at of [BEFORE, T, AFTER]) {
                    assert.equal(TREE.evalTree(lifted.tree, FACTS, LIFT.CONSUMER_FIELDS.fetch, at), run(src, at).decision === "allow", `${src} at ${at}`);
                    assert.equal(run(rendered, at).decision, run(src, at).decision, `${src} vs rebuilt at ${at}`);
                }
                assert.equal(TREE.evalTree(lifted.tree, FACTS, LIFT.CONSUMER_FIELDS.fetch), null, `${src}: no instant, no judgement`);
                assert.equal(evalPolicy(src, FACTS, "allow").broken, NO_NOW);
            }
        }
        // sh: the same atoms beside a program pin, judged over the sh view.
        const shSource = `(c) => c.argv[0] === "git" && c.now < "${T}"`;
        const sh = LIFT.liftPolicy(shSource, "sh");
        assert.ok(sh.tree, sh.why);
        assert.deepEqual(sh.tree, { op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }, { op: "time", cmp: "<", at: T }] });
        assert.equal(TREE.renderPredicate(sh.tree, "sh"), `(c) => (c.argv[0] === "git" && c.now < "${T}")`);
        assert.equal(TREE.renderSentence(sh.tree, "sh"), `argv[0] is "git", and until 30 Jun 2026, 12:00`);
        const view = { argv: ["git"], program: { path: "/usr/bin/git" }, described: true, paths: [] };
        for (const at of [BEFORE, T, AFTER])
            assert.equal(TREE.evalTree(sh.tree, view, LIFT.CONSUMER_FIELDS.sh, at), evalPolicy(shSource, { argv: ["git"] }, "allow", { now: at }).decision === "allow", `sh at ${at}`);
        assert.equal(TREE.evalTree(sh.tree, view, LIFT.CONSUMER_FIELDS.sh), null);
        // A compare inside a quantifier, or with no plain UTC literal, does not lift at all.
        assert.equal(LIFT.liftPolicy(`(c) => c.argv.some((x) => c.now < "${T}")`, "sh").tree, undefined);
        assert.equal(LIFT.liftPolicy(`(c) => c.host === "a" && c.now < "soon"`, "fetch").tree, undefined);
    } finally {
        if (savedTZ === undefined) delete process.env.TZ; else process.env.TZ = savedTZ;
    }
});

test("row 21: the line in local time shows the date and is right across a change of the clock", () => {
    const berlin = { timeZone: "Europe/Berlin" }, ny = { timeZone: "America/New_York" };
    // T = 12:00Z: Berlin is on summer time (UTC+2), New York on summer time (UTC-4).
    assert.equal(TIME.localInstant(T, { ...berlin, now: BEFORE, date: true }), "30 Jun 2026, 14:00");
    assert.equal(TIME.localInstant(T, { ...berlin, now: BEFORE }), "14:00", "today there: the hour alone");
    assert.equal(TIME.localInstant(T, { ...berlin, now: "2026-06-29T21:59:59Z" }), "30 Jun 2026, 14:00", "another day there: dated");
    assert.equal(TIME.localInstant("2026-06-30T22:30:00Z", { ...berlin, now: T }), "1 Jul 2026, 00:30", "the date is the local day");
    assert.equal(TIME.localInstant(T, { ...ny, now: BEFORE }), "08:00");
    // Winter: the same clock time is another local hour across the change.
    const W = "2026-01-15T12:00:00Z";
    assert.equal(TIME.localInstant(W, { ...berlin, now: "2026-01-15T11:00:00Z" }), "13:00");
    assert.equal(TIME.localInstant(W, { ...ny, now: "2026-01-15T11:00:00Z" }), "07:00");
    // Around both changes of the clock: the minute before, and the first minute after.
    const spring = "2026-03-29T00:00:00Z", fall = "2026-10-25T00:00:00Z";
    assert.equal(TIME.localInstant("2026-03-29T00:59:00Z", { ...berlin, now: spring }), "01:59");
    assert.equal(TIME.localInstant("2026-03-29T01:00:00Z", { ...berlin, now: spring }), "03:00");
    assert.equal(TIME.localInstant("2026-10-25T00:59:00Z", { ...berlin, now: fall }), "02:59");
    assert.equal(TIME.localInstant("2026-10-25T01:00:00Z", { ...berlin, now: fall }), "02:00");
    // Seconds are shown only when the instant has any.
    assert.equal(TIME.localInstant(AFTER, { ...berlin, now: BEFORE }), "14:00:01");
    assert.equal(TIME.localInstant(T, { ...berlin, now: BEFORE }), "14:00");
    // The card's line and the tree's sentence name the same local time (a fixed zone for a deterministic machine).
    const savedTZ = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
        assert.equal(TIME.laterLine([T]), "What this rule covers changes with time, at 30 Jun 2026, 14:00. This card counts what it covers now and at any of those times.");
        assert.equal(TIME.laterLine([]), undefined);
        assert.equal(TREE.renderSentence(LIFT.liftPolicy(`(c) => c.now < "${T}"`, "fetch").tree, "fetch"), "until 30 Jun 2026, 14:00");
        const p = prop(`(c) => c.host === "a.example" && c.now >= "${T}"`);
        const b = PP.measureBreadth(p, CALLS, PROBES, BEFORE);
        assert.ok(PP.breadthNote(p, b).includes("at 30 Jun 2026, 14:00. This card counts"));
    } finally {
        if (savedTZ === undefined) delete process.env.TZ; else process.env.TZ = savedTZ;
    }
});


// --- the known limit ---

test("row 24: no stored rule adds an instant to the count or a line to the card", () => {
    const storedNine = laterFrom(9, "2026-07-01T00:00:00Z", 86400_000);
    const added = [
        P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.host === "stored24.example" && ${AND_CLOCK(storedNine)}`, label: "stored fetch nine", origin: "person" }),
        P.addGlobalPolicy({ consumer: "fetch", effect: "ask", source: `(c) => c.host === "stored24.example" && c.now < "${U}"`, label: "stored fetch ask", origin: "person" }),
        P.addGlobalPolicy({ consumer: "act", effect: "deny", source: `(c) => c.host === "stored24.example" && c.now < "${U}"`, label: "stored act", origin: "person" }),
        P.addGlobalPolicy({ consumer: "setting", effect: "deny", source: `(c) => c.key === "theme" && c.now < "${U}"`, label: "stored setting", origin: "person" }),
        P.addGlobalPolicy({ consumer: "sh", effect: "deny", source: `(c) => c.argv[0] === "storedprog" && c.now < "${U}"`, label: "stored sh", origin: "person" }),
    ];
    try {
        assert.ok(added.every((g) => typeof g.id === "string"));
        // Count: the stored rules name nine later instants; a proposal naming 8 is measured at them all, and 9 at its own time only.
        const eight = laterFrom(8);
        assert.ok("proposal" in PP.checkProposal({ effect: "allow", when: sourceFor("fetch", eight), label: "L" }, { now: BEFORE }));
        const nineCheck = PP.checkProposal({ effect: "allow", when: sourceFor("fetch", laterFrom(9)), label: "L" }, { now: BEFORE });
        assert.ok("proposal" in nineCheck);
        const m9 = PP.measureBreadth(nineCheck.proposal, CALLS, PROBES, BEFORE);
        const n9 = PP.breadthNote(nineCheck.proposal, m9);
        assert.equal(m9.unmeasured, true);
        assert.ok(n9.includes(UNMEASURED));
        for (const stored of [storedNine[0], storedNine.at(-1), U])
            assert.ok(!n9.includes(TIME.localInstant(stored, { date: true })), `no stored instant ${stored} in the line`);
        // A rule with no time compare has later [], and its card has no time line, for each measure.
        const pf = prop('(c) => c.host === "a.example"');
        const bf = PP.measureBreadth(pf, CALLS, PROBES, BEFORE);
        assert.deepEqual(bf.later, []);
        assert.ok(!PP.breadthNote(pf, bf).includes("changes with time"));
        const pa = prop('(c) => c.host === "a.example"', { consumer: "act" });
        const ba = PP.measureActBreadth(pa, ACTS, PROBES, BEFORE);
        assert.deepEqual(ba.later, []);
        assert.ok(!PP.actBreadthNote(pa, ba).includes("changes with time"));
        const ps = prop('(c) => c.key === "theme"', { consumer: "setting" });
        const bs = PP.measureSettingBreadth(ps, DEPS, [], undefined, BEFORE);
        assert.deepEqual(bs.later, []);
        assert.ok(!PP.settingBreadthNote(ps, bs).includes("changes with time"));
        const psh = prop('(c) => c.argv[0] === "git" && c.argv[1] === "log"', { consumer: "sh" }, { shell: true });
        assert.ok(!CARD.shCardNote(psh, REC, BEFORE).includes("changes with time"));
        assert.ok(!CARD.shRuleCard(psh, REC, BEFORE).under.some((l) => /changes with time/.test(l)));
        // A proposal naming its own instant shows only its own.
        const pt = prop(`(c) => c.host === "a.example" && c.now >= "${T}"`);
        const bt = PP.measureBreadth(pt, CALLS, PROBES, BEFORE);
        assert.deepEqual(bt.later, [T]);
        assert.ok(!PP.breadthNote(pt, bt).includes("5 Jul 2026"), "no stored instant is in the line");
        assert.ok(!PP.breadthNote(pt, bt).includes("2 Jul 2026"), "no stored instant is in the line");
    } finally { for (const g of added) P.removePolicy(g.id); }
});

test("row 25: an instant past at the card is neither counted nor sampled; before T the later-time budget is over and the card says unmeasured", (t) => {
    const CARD_NOW = "2027-01-01T00:00:00Z";
    const future = laterFrom(8, "2027-06-30T12:00:00Z", 60_000);
    const source = `(c) => c.host === "row25.example" && c.now <= "${T}" && ${AND_CLOCK(future)}`;
    // At the card, T is past: the rule names 8 later times and each is measured. Before T it names 9 and is measured at its own time only.
    assert.ok("proposal" in PP.checkProposal({ effect: "allow", when: source, label: "L" }, { now: CARD_NOW }));
    assert.ok("proposal" in PP.checkProposal({ effect: "allow", when: source, label: "L" }, { now: BEFORE }));
    assert.deepEqual(TIME.timesOf(source, CARD_NOW, "fetch").later, future);
    assert.deepEqual(TIME.timesOf(source, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true });
    const p = prop(source, {}, { now: CARD_NOW });
    const calls = [{ url: "https://row25.example/1", rendered: false, credentials: false, outcome: "ran" }];
    // At T itself the rule holds, yet the past instant is neither named nor sampled: the call is not matched.
    assert.equal(evalPolicy(source, { host: "row25.example" }, "allow", { now: T }).decision, "allow");
    const atCard = PP.measureBreadth(p, calls, PROBES, CARD_NOW);
    assert.deepEqual(atCard.matched, []);
    assert.deepEqual(atCard.later, future);
    assert.ok(PP.breadthNote(p, atCard).includes(TIME.laterLine(future)));
    assert.ok(!PP.breadthNote(p, atCard).includes(TIME.localInstant(T, { date: true })), "the past instant is not named");
    // Before T, the same proposal admits the call; the later times are over its limit, so it is counted now only and says so.
    const before = PP.measureBreadth(p, calls, PROBES, BEFORE);
    assert.deepEqual(before.matched.map((c) => c.url), ["https://row25.example/1"]);
    assert.deepEqual(before.later, []);
    assert.equal(before.unmeasured, true);
    const noteBefore = PP.breadthNote(p, before);
    assert.ok(noteBefore.includes(UNMEASURED), noteBefore);
    assert.ok(!noteBefore.includes("changes with time"), noteBefore);
    // A clock set back after the card lets the rule hold again, for that span only.
    const ms = Date.parse(T);
    let clock = ms - 1000;
    t.mock.method(Date, "now", () => clock);
    const runId = "p-now-25";
    P.addRunPolicy(runId, { consumer: "fetch", effect: "allow", source, label: "row25", origin: "person" });
    const facts = P.fetchFacts("https://row25.example/1");
    for (const [at, want] of [[ms - 1000, "allow"], [ms, "allow"], [ms + 1000, undefined], [Date.parse(CARD_NOW), undefined], [ms - 1000, "allow"]]) {
        clock = at;
        const j = P.judgeCall(runId, "fetch", facts);
        assert.equal(j.decision, want, `at ${policyNow(at)}`);
        assert.equal(j.now, policyNow(at));
    }
});

// --- the derivation, the setting budgets and the sh card ---

test("row 26: a setting rule whose later-times measure runs out of its own budget is measured at the card's time on the shared budget, never refused", (t) => {
    // pin: the budgets below are one measure's cost and a 1.2 factor spent on a fresh measure, whose draws can differ in cost by more than that margin; the measures take the same fixed values. The theme-key tried/matched compares are structural (theme is an enumeration: no random draw), so they would hold free.
    t.mock.method(globalThis.crypto, "getRandomValues", (r) => { for (let i = 0; i < r.length; i++) r[i] = 12345 + i * 2654435761; return r; });
    const theme = (b) => b.keys.find((k) => k.key === "theme");
    const or = `(c) => c.now >= "${T}" || c.key === "theme"`;
    const pOr = prop(or, { consumer: "setting" });
    const one = { left: 1e12 };
    const bOne = PP.measureSettingBreadth(pOr, DEPS, [], one, BEFORE, { times: [BEFORE], later: [] });
    const oneStep = 1e12 - one.left;
    const all = { left: 1e12 };
    const bAll = PP.measureSettingBreadth(pOr, DEPS, [], all, BEFORE);
    assert.deepEqual(bAll.later, [T]);
    assert.ok(1e12 - all.left > oneStep, "the later instant is measured too, so measuring both costs more than the card's time alone");
    // Enough for the one measure at the card's time and a little more: the later-times budget runs out, the shared one does not.
    const r = PP.measureSettingRows([pOr], DEPS, [], Math.floor(oneStep * 1.2), BEFORE);
    assert.ok("measures" in r, JSON.stringify(r));
    const b = r.measures[0];
    assert.equal(b.exhausted, false);
    assert.equal(b.unmeasured, true);
    assert.deepEqual(b.later, []);
    assert.equal(theme(b).tried, theme(bOne).tried);
    assert.equal(theme(b).matched, theme(bOne).matched);
    const note = PP.settingBreadthNote(pOr, b);
    assert.ok(note.includes(UNMEASURED), note);
    assert.ok(!note.includes("changes with time"), note);
    // A rule matching only at the later instant: the fallback at the card's time sees no match, and an unmeasured allow
    // is not refused for covering nothing.
    const onlyLater = `(c) => c.now >= "${T}" && c.key === "theme"`;
    const pOnly = prop(onlyLater, { consumer: "setting" });
    const oneOnly = { left: 1e12 };
    const bOnly = PP.measureSettingBreadth(pOnly, DEPS, [], oneOnly, BEFORE, { times: [BEFORE], later: [] });
    const rOnly = PP.measureSettingRows([pOnly], DEPS, [], Math.floor((1e12 - oneOnly.left) * 1.2), BEFORE);
    assert.ok("measures" in rOnly, JSON.stringify(rOnly));
    const bo = rOnly.measures[0];
    assert.equal(bo.unmeasured, true);
    assert.equal(theme(bo).matched, 0);
    assert.equal(theme(bOnly).matched, 0);
    assert.ok(PP.settingBreadthNote(pOnly, bo).includes(UNMEASURED));
    // With the run's own budget both rules are measured over the later time too and say what changes when.
    for (const [src, p] of [[or, pOr], [onlyLater, pOnly]]) {
        const rr = PP.measureSettingRows([p], DEPS, [], undefined, BEFORE);
        assert.ok("measures" in rr, `${src}: ${JSON.stringify(rr)}`);
        const bb = rr.measures[0];
        assert.equal(bb.exhausted, false);
        assert.equal(bb.unmeasured, undefined);
        assert.deepEqual(bb.later, [T]);
        const nt = PP.settingBreadthNote(p, bb);
        assert.ok(nt.includes(TIME.laterLine([T])), nt);
        assert.ok(!nt.includes(UNMEASURED), nt);
    }
    // A budget too small for even one measure at the card's time is the fixed refusal, never a narrow card.
    assert.deepEqual(PP.measureSettingRows([pOr], DEPS, [], 200, BEFORE), { error: SETTING_REFUSAL });
});

test("row 27: a rule the clock scan calls derived answers the same at every instant until a measured time, and every other form is unmeasured", () => {
    const derived = [
        `(c) => c.now < "${T}"`,
        `(c) => "${T}" > c.now`,
        `(c) => !(c.now < "${T}")`,
        `(c) => c.now <= "${T}"`,
        `(c) => c.now > "${T}"`,
        `(c) => c.now >= "${T}"`,
        `(c) => (c.host === "a.com" && c.now < "${T}") || c.now >= "${AFTER}"`,
        `(c) => c.now < "${T}" ? c.host === "a.com" : c.now <= "${AFTER}"`,
        `(c) => { if (c.now < "${T}") return true; return c.now >= "${AFTER}"; }`,
        `(c) => [1].some(() => c.now < "${T}")`,
        `(c) => [c].some((c) => c.now < "${T}")`,
        `(c) => [1, 2].some(() => c.now < "${T}")`,
        `(c) => ({ a: c.now < "${T}" }).a`,
        `(c) => c.now < "${T}" && c.now >= "${T}"`,
        `(c) => { { const c = { now: "2020-01-01T00:00:00Z" }; return c.now < "${T}"; } }`,
        `(c) => c.now < "2026-06-30T12:00:00\\u005a"`,
        `(c) => c.now < "2026-06-30T12:00:00\\x5a"`,
        `(c) => c.now < "2026-06-30T12:00:00\\u{5a}"`,
    ];
    const base = Date.parse(T);
    // BEFORE, T, and every second for six seconds after: both sides of each instant the rules turn at.
    const grid = Array.from({ length: 9 }, (_, i) => policyNow(base + (i - 1) * 1000));
    const decide = (src, at) => evalPolicy(src, FACTS, "allow", { now: at }).decision;
    for (const src of derived) {
        assert.equal(TIME.clockScan(src).other, false, `${src}: read only by the compare form`);
        const t = TIME.timesOf(src, BEFORE, "fetch");
        assert.notEqual(t.unmeasured, true, `${src}: measured`);
        assert.equal(t.times[0], BEFORE, `${src}: the card's time is always measured`);
        assert.deepEqual(t.times, [...new Set(t.times)].sort(), `${src}: sorted and unique`);
        for (const g of grid) {
            const prev = t.times.filter((x) => x <= g).at(-1);
            assert.ok(prev !== undefined, `${src}: a measured time at or before ${g}`);
            // Between measured times the answer cannot change; the answer at g is the answer at the last measured time at or before it.
            assert.equal(decide(src, g), decide(src, prev), `${src}: at ${g} equals at ${prev}`);
        }
        for (let i = 1; i < grid.length; i++) {
            if (decide(src, grid[i]) !== decide(src, grid[i - 1])) assert.ok(t.times.includes(grid[i]), `${src}: changed at ${grid[i]} without measuring it`);
        }
    }
    const nonderived = [
        `(c) => { const d = c; return d.now < "${T}"; }`,
        `(c) => c?.now < "${T}"`,
        `(c) => c["now"] < "${T}"`,
        `(c) => { const k = "now"; return c[k] < "${T}"; }`,
        `(c) => { const { now } = c; return now < "${T}"; }`,
        `(c) => ((x) => x.now < "${T}")(c)`,
        `(c) => { const t = "${T}"; return c.now < t; }`,
        `(c) => c.now < "2026-06-30T12:00:00"`,
        `(c) => c.now < "2026-06-30T12:00:00\\\\u005a"`,
        `(c) => c.now < "2026-06-30T12:00:0\\u{30}"`,
        `(c) => c.now < "2026-06-30T12:00:0\\x30"`,
        `(c) => c.now < c.now`,
        `(c) => c.now < 5`,
        `(c) => c.meta.now < "${T}"`,
    ];
    for (const src of nonderived) {
        assert.equal(TIME.clockScan(src).other, true, `${src}: flagged as reading now another way`);
        assert.deepEqual(TIME.timesOf(src, BEFORE, "fetch"), { times: [BEFORE], later: [], unmeasured: true }, src);
    }
});

test("row 28: an allow is refused for covering no setting only when the rule is measured and matches none at any measured time", () => {
    const mk = (when) => prop(when, { consumer: "setting" });
    const rowsOf = (when) => PP.measureSettingRows([mk(when)], DEPS, [], undefined, BEFORE);
    const theme = (b) => b.keys.find((k) => k.key === "theme");
    // Derived, matches no ordinary setting at any time measured: refused.
    assert.deepEqual(rowsOf(`(c) => c.key === "theme" && c.from === c.to`), { error: SETTING_NONE_REFUSAL });
    // Derived, matches at the card's time: measured and proposed.
    const nowHit = rowsOf(`(c) => c.key === "theme"`);
    assert.ok("measures" in nowHit, JSON.stringify(nowHit));
    assert.ok(theme(nowHit.measures[0]).matched > 0);
    // Derived, matches only at the later time: still proposed and its card names that time.
    const laterOnly = `(c) => c.key === "theme" && c.now >= "${T}"`;
    const rLater = rowsOf(laterOnly);
    assert.ok("measures" in rLater, JSON.stringify(rLater));
    assert.deepEqual(rLater.measures[0].later, [T]);
    assert.ok(theme(rLater.measures[0]).matched > 0);
    assert.ok(PP.settingBreadthNote(mk(laterOnly), rLater.measures[0]).includes(TIME.laterLine([T])));
    // Unmeasured and matches nothing: proposed, shown unmeasured, never refused for covering nothing.
    const unNone = `(c) => c.key === "theme" && c.now === "never" && c.from === c.to`;
    const rNone = rowsOf(unNone);
    assert.ok("measures" in rNone, JSON.stringify(rNone));
    assert.equal(theme(rNone.measures[0]).matched, 0);
    assert.equal(rNone.measures[0].unmeasured, true);
    const noteNone = PP.settingBreadthNote(mk(unNone), rNone.measures[0]);
    assert.ok(noteNone.startsWith("It covers no setting the agent may change."), noteNone);
    assert.ok(noteNone.includes(UNMEASURED), noteNone);
    // Unmeasured and matches something: proposed and shown unmeasured.
    const unHit = `(c) => c.key === "theme" && typeof c.now === "string"`;
    const rHit = rowsOf(unHit);
    assert.ok("measures" in rHit, JSON.stringify(rHit));
    assert.ok(theme(rHit.measures[0]).matched > 0);
    assert.equal(rHit.measures[0].unmeasured, true);
    assert.ok(PP.settingBreadthNote(mk(unHit), rHit.measures[0]).includes(UNMEASURED));
});

test("row 29: an sh rule past the later-instant limit shows the unmeasured line on its card, and at the limit names the instants", () => {
    const at8 = sourceFor("sh", laterFrom(8)), at9 = sourceFor("sh", laterFrom(9));
    const p8 = prop(at8, { consumer: "sh" }, { shell: true });
    const p9 = prop(at9, { consumer: "sh" }, { shell: true });
    const note8 = CARD.shCardNote(p8, REC, BEFORE);
    assert.ok(note8.includes(TIME.laterLine(laterFrom(8))), note8);
    assert.ok(!note8.includes(UNMEASURED), note8);
    assert.ok(CARD.shRuleCard(p8, REC, BEFORE).under.some((l) => l.includes(TIME.laterLine(laterFrom(8)))));
    const note9 = CARD.shCardNote(p9, REC, BEFORE);
    assert.ok(note9.split("\n").includes(UNMEASURED), note9);
    assert.ok(!note9.includes("changes with time"), note9);
    assert.ok(!note9.includes("This card counts what it covers now and at any of those times"), note9);
    assert.ok(CARD.shRuleCard(p9, REC, BEFORE).under.some((l) => l.includes(UNMEASURED)));
});

// --- the real worker: stored rules, the limit and a bad literal through propose_policy ---

const WCONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const WSITE = { id: 7, url: "https://site.example/page", title: "Site" };
const WOTHER = "https://other.example/private";
const WBODY = "<h1>OTHER SITE</h1>";

/** A user run on tab 7 whose model calls `calls` in turn; every card is approved. */
async function proposeWorker(calls, { local = {} } = {}) {
    let turns = 0, bg;
    const cards = [], seen = [];
    bg = loadBackground({
        config: WCONFIG, openTabs: [WSITE], siteGate: true, local,
        onFetch: (call) => {
            if (call.url.startsWith("https://other.example/")) return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/html; charset=utf-8" : null) }, text: async () => WBODY, arrayBuffer: async () => new TextEncoder().encode(WBODY).buffer, body: null };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const next = calls[turns++];
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                cards.push({ tool: msg.event.tool, renderIn: JSON.parse(JSON.stringify(msg.event.renderIn ?? null)) });
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            }
            if (msg.type === "RUN_TOOL_IN_PAGE") return msg.payload.finish ? { result: "" } : {};
            return undefined;
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "read the other site", surface: "hud" });
    for (let i = 0; i < 400 && turns <= calls.length; i++) await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
    const results = (seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => m.content);
    const fetched = bg.calls.filter((c) => c.url.startsWith("https://other.example/")).map((c) => c.url);
    const runPolicies = async () => (await bg.send({ type: "POLICIES", payload: {} }, EXT_PAGE)).data.runs.flatMap((x) => x.policies);
    return { bg, cards, results, fetched, runPolicies };
}

test("row 15: in the worker a stored deny that ends later leaves the propose_policy card as it was", async () => {
    const FETCH = { name: "fetch_url", args: { url: WOTHER } };
    const PROPOSE = { name: "propose_policy", args: { effect: "allow", when: `(c) => c.host === "other.example" && c.now < "${"2027-06-30T12:00:00Z"}"`, label: "Read other.example" } };
    const plain = await proposeWorker([FETCH, PROPOSE]);
    assert.deepEqual(plain.cards.map((c) => c.tool), ["fetch_url", "propose_policy"]);
    assert.equal(plain.fetched.length, 1);
    const stored = await proposeWorker([FETCH, PROPOSE], { local: { ml_policies_global: [{
        id: "pol-stored-later", scope: "global", consumer: "fetch", effect: "deny",
        source: '(c) => c.now < "2027-12-31T00:00:00Z"', label: "Stored deny until later", origin: "person", created: 1,
    }] } });
    assert.deepEqual(stored.cards.map((c) => c.tool), ["propose_policy"], "the stored deny covered the fetch, so no fetch card");
    assert.equal(stored.fetched.length, 0);
    const a = plain.cards.find((c) => c.tool === "propose_policy").renderIn;
    const b = stored.cards.find((c) => c.tool === "propose_policy").renderIn;
    assert.deepEqual(b, a);
    assert.ok(a.note.includes("changes with time"));
});

test("row 16: in the worker a rule naming 9 later instants is shown on its card with the unmeasured line, and runs once approved", async () => {
    const source = sourceFor("fetch", laterFrom(9, "2027-07-01T00:00:00Z", 60_000));
    const { cards, runPolicies } = await proposeWorker([{ name: "propose_policy", args: { effect: "allow", when: source, label: "Nine later" } }]);
    assert.deepEqual(cards.map((c) => c.tool), ["propose_policy"]);
    const note = cards[0].renderIn.note;
    assert.ok(note.includes(UNMEASURED), note);
    assert.ok(!note.includes("changes with time"), note);
    const stored = await runPolicies();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].source, source);
});

test("row 18: in the worker a bad literal is shown with the unmeasured line; a rule that does not run reads the fixed sentence and no card is shown", async () => {
    const MARKER = "sec-marker-7Qx9";
    const bad = await proposeWorker([{ name: "propose_policy", args: { effect: "allow", when: `(c) => c.host === "other.example" && c.now < "${MARKER}"`, label: "Read other.example" } }]);
    assert.deepEqual(bad.cards.map((c) => c.tool), ["propose_policy"]);
    const note = bad.cards[0].renderIn.note;
    assert.ok(note.includes(UNMEASURED), note);
    assert.ok(!note.includes(MARKER), "no model text in the fixed note");
    const broken = await proposeWorker([{ name: "propose_policy", args: { effect: "allow", when: "(c) => c.now < 5", label: "Read other.example" } }]);
    assert.deepEqual(broken.cards, []);
    assert.equal(broken.results[0], PROPOSED_BROKEN("not allowed in a policy: < between a string and a number coerces"));
    assert.equal((await broken.runPolicies()).length, 0);
});
