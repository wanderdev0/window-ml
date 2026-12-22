// act-host-upgrade.test.mjs — the `act` policies a person saved before a click's or a type's `host` fact dropped one
// trailing dot (src/fetch-canon.ts `policyHost`; docs/dev/policies.md). A FIXTURE of records written against the old
// dotted fact, `c.host === "site.example."`, read by the new code: a deny or an ask still decides the dotted page, an
// allow no longer passes it unasked, and nothing on the dotless page changes.
import { test } from "node:test";
import assert from "node:assert/strict";

const DOTTED = "https://site.example./page";
const PLAIN = "https://site.example/page";
const BTN = { tag: "button", href: null, name: "Go" };
const rec = (id, effect, source, created) => ({ id, scope: "global", consumer: "act", effect, source, label: id, origin: "person", created });

// What the previous build left in chrome.storage.local: three act records written against the dotted host it reported.
const OLD_STORE = {
    ml_policies_global: [
        rec("deny-dotted-click", "deny", '(c) => c.host === "site.example." && c.action === "click"', 1760000000000),
        rec("ask-dotted-type", "ask", '(c) => c.host === "site.example." && c.action === "type"', 1760000000001),
    ],
};
const ALLOW_DOTTED = rec("allow-dotted", "allow", '(c) => c.host === "site.example."', 1760000000002);

let stored = structuredClone(OLD_STORE);
globalThis.chrome = {
    storage: { local: {
        get: async () => structuredClone(stored),
        set: async (o) => { stored = { ...stored, ...structuredClone(o) }; },
    } },
};
const { resetStateRegistry } = await import("../src/state-registry.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const judge = (M, url, action) => M.judgeCall(undefined, "act", M.actFacts(url, action, BTN));

// --- a deny or an ask stored against the dotted host ---

test("a stored deny and ask written against the old dotted host fact still decide the dotted page", () => {
    assert.deepEqual(P.globalPolicies(), OLD_STORE.ml_policies_global, "the records are read unchanged");
    const click = judge(P, DOTTED, "click");
    assert.equal(click.decision, "deny");
    assert.equal(click.by?.label, "deny-dotted-click");
    const type = judge(P, DOTTED, "type");
    assert.equal(type.decision, "ask");
    assert.equal(type.by?.label, "ask-dotted-type");
});

test("the stored dotted-host records do not reach the dotless page, as before", () => {
    assert.equal(judge(P, PLAIN, "click").decision, undefined);
    assert.equal(judge(P, PLAIN, "type").decision, undefined);
});

// --- an allow stored against the dotted host ---

test("an allow stored against the old dotted host fact no longer passes the dotted page unasked", async () => {
    stored.ml_policies_global.push(ALLOW_DOTTED);
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=1");
    await R.policiesReady;
    // Before, the click was denied and the type asked; the allow decided nothing else on the dotted page, and now
    // decides nothing at all there: the card is shown.
    assert.equal(judge(R, DOTTED, "click").decision, "deny");
    assert.equal(judge(R, DOTTED, "type").decision, "ask");
    stored.ml_policies_global = [ALLOW_DOTTED];
    resetStateRegistry();
    const S = await import("../src/sw/sw-policies.ts?reload=2");
    await S.policiesReady;
    assert.equal(judge(S, DOTTED, "click").decision, undefined, "the old dotted allow passed the dotted page unasked");
    assert.equal(judge(S, PLAIN, "click").decision, undefined, "an allow on the dotted host never covered the dotless page");
});

// --- a stored deny or ask whose source throws on the stripped host (it expects the dot) ---

/** A source written to read the dot off the host: on the stripped host `match` is null and `[1]` throws. */
const DOT_RE = (host) => `(c) => c.host.match(/^(.*)\\.$/)[1] === ${JSON.stringify(host)}`;
const fetchRec = (id, effect, source, created) => ({ ...rec(id, effect, source, created), consumer: "fetch" });

/** Load the policies module over `records`, as a worker wakes on them. */
async function loadOver(records, tag) {
    stored = { ml_policies_global: records };
    resetStateRegistry();
    const M = await import(`../src/sw/sw-policies.ts?reload=${tag}`);
    await M.policiesReady;
    return M;
}

test("a stored deny that reads the dot off the host still denies a click and a type on the dotted page, not a broken ask", async () => {
    const M = await loadOver([rec("deny-dot-re", "deny", DOT_RE("site.example"), 1760000000003)], "throw-deny");
    for (const action of ["click", "type"]) {
        const j = judge(M, DOTTED, action);
        assert.equal(j.decision, "deny", `${action}: ${JSON.stringify(j)}`);
        assert.equal(j.by?.label, "deny-dot-re");
        assert.equal(j.brokenAsk, undefined, `${action}: decided, not a broken ask`);
        assert.match(j.broken[0]?.reason ?? "", /./, `${action}: the throw on the stripped host is still recorded`);
    }
    // Positive control: on the dotless page the former facts are absent, so the throw is a broken ask, as ruling 108 has it.
    const plain = judge(M, PLAIN, "click");
    assert.equal(plain.decision, "ask");
    assert.equal(plain.brokenAsk?.policy.label, "deny-dot-re");
});

test("a stored ask that reads the dot off the host still asks on the dotted page by its own label, not as a broken ask", async () => {
    const M = await loadOver([rec("ask-dot-re", "ask", DOT_RE("site.example"), 1760000000004)], "throw-ask");
    for (const action of ["click", "type"]) {
        const j = judge(M, DOTTED, action);
        assert.equal(j.decision, "ask", `${action}: ${JSON.stringify(j)}`);
        assert.equal(j.by?.label, "ask-dot-re");
        assert.equal(j.brokenAsk, undefined, `${action}: an ask by the policy, which a card may name, not a broken one`);
    }
});

test("a stored fetch deny that reads the dot off the host still denies a fetch of the dotted host, through the same branch", async () => {
    const M = await loadOver([fetchRec("deny-fetch-dot-re", "deny", DOT_RE("site.example"), 1760000000005)], "throw-fetch");
    const j = M.judgeCall(undefined, "fetch", M.fetchFacts("https://site.example./data.csv"));
    assert.equal(j.decision, "deny", JSON.stringify(j));
    assert.equal(j.by?.label, "deny-fetch-dot-re");
    assert.equal(j.brokenAsk, undefined);
});

test("a stored fetch allow that throws on the canonical facts but would hold on the spelling as written does not pass", async () => {
    // An allow never reads the former facts, broken or not: here it throws on the canonical URL (`match` is null) and
    // would decide the URL as written. The act twin is not written: act has former facts only on a dotted host, where the
    // trailing-dot gate answers before any allow is read.
    const M = await loadOver([fetchRec("allow-upper", "allow", '(c) => c.url.match(/^HTTPS:/)[0] === "HTTPS:"', 1760000000008)], "throw-allow");
    const j = M.judgeCall(undefined, "fetch", M.fetchFacts("HTTPS://site.example/data.csv"));
    assert.equal(j.decision, undefined, JSON.stringify(j));
    assert.equal(j.broken[0]?.policy.label, "allow-upper", "the throw is recorded");
    assert.equal(j.brokenAsk, undefined, "a broken allow is no opinion");
});

// --- a host with two trailing dots: one is dropped, never every one ---

test("a host spelled with two trailing dots keeps one: a deny on the host with one dot matches it, a deny on the bare host does not", async () => {
    const TWO = "https://site.example../page";
    assert.equal(P.actFacts(TWO, "click", BTN).host, "site.example.", "policyHost drops one trailing dot");
    assert.equal(P.fetchFacts(TWO).host, "site.example.", "and a fetch's facts the same");
    const one = await loadOver([rec("deny-one-dot", "deny", '(c) => c.host === "site.example."', 1760000000006)], "two-dots-a");
    assert.equal(judge(one, TWO, "click").decision, "deny");
    const bare = await loadOver([rec("deny-bare", "deny", '(c) => c.host === "site.example"', 1760000000007)], "two-dots-b");
    assert.equal(judge(bare, TWO, "click").decision, undefined, "the bare host is not this page's: it asks, by the trailing-dot gate");
});
