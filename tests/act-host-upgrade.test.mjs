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
