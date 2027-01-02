// policy-default-row.test.mjs — the session view's default row, held against the judge: for every consumer, what the row says is what
// `judgeCall` does with a call no stored policy matches, every stored policy that matches beats it, and what its words name as running
// unasked does run unasked (src/sw/sw-policies.ts `DEFAULT_ROWS`, src/sw/sw-policy-view.ts; docs/spec/POLICIES.md, "The effective view").
import { test } from "node:test";
import assert from "node:assert/strict";
import helpers from "./helpers.js";
const { ownRepo } = helpers;

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const P = await import("../src/sw/sw-policies.ts");
const V = await import("../src/sw/policy-valid.ts");
const { DEFAULT_ROW_ID } = await import("../src/sw/sw-policy-view.ts");
const { settingFacts } = await import("../src/sw/sw-policies.ts");
const { runBackgroundAgent } = await import("../src/agent/agent-host.ts");
await P.policiesReady;

const HASH = "h-default-row";
const button = { tag: "button", href: null, name: "Buy" };
const inRoot = { argv: ["pwd"], effects: [{ op: "read", res: { kind: "fs", inRoot: true, path: "/r/x" } }] };

// Calls of each consumer as the product builds their facts, never by hand (`sh`'s come from the host): a hand-made free fetch is what
// hid the fetch row's wrong effect. `free`: whether the built-in default lets the call run.
const CALLS = {
    fetch: [
        ...[false, true].flatMap((credentials) => [false, true].map((rendered) => ({ name: `credentials ${credentials}, rendered ${rendered}`, facts: P.fetchFacts("https://x.example/a", { credentials, rendered }), free: false }))),
        { name: "navigate", facts: P.navigateFacts("https://x.example/a"), free: false },
        { name: "not a URL", facts: P.fetchFacts("cache"), free: false },
    ],
    act: ["click", "type"].map((a) => ({ name: a, facts: P.actFacts("https://x.example/", a, button), free: false })),
    setting: ["ordinary", "guarded"].map((c) => ({ name: c, facts: settingFacts({ key: "theme", from: "auto", to: "dark", class: c, widens: false }), free: false })),
    "files-edit": [false, true].map((referenced) => ({ name: `a delete under attached/, referenced ${referenced}`, free: false,
        facts: P.filesEditFacts({ op: "delete", path: "attached/f1/a.txt", exists: true, referenced, attachedAt: "2026-12-01T00:00:00Z", size: 3, lastRead: "2026-12-01T00:00:00Z" }) })),
    page: [{ name: "a page's tool", facts: P.pageToolFacts("https://x.example", "add", "ab".repeat(32), { a: 1 }), free: false }],
    sh: [
        { name: "a read inside a root", facts: inRoot, placement: "host-sandbox", free: true },
        { name: "effects nobody resolved", facts: { argv: ["x"], effects: "unknown" }, placement: "host-sandbox", free: false },
    ],
};
const CONSUMERS = [...V.CONSUMERS].filter((c) => c !== "files");   // `files` has four hiding rules for defaults (files-hide-view.ts), no allow or ask

/** Runs `fn` with one stored policy of `consumer`; `matches` false makes a policy that matches no call, so the default decides. */
const withPolicy = (consumer, effect, matches, fn, layer = "global") => {
    const p = { consumer, effect, source: matches ? "(c) => true" : "(c) => false", label: `${effect} ${consumer}` };
    const kept = layer === "global" ? P.addGlobalPolicy(p) : P.addRunPolicy(HASH, { ...p, origin: "person" });
    try {
        const rows = P.sessionPolicies(HASH).rows.filter((r) => r.consumer === consumer);
        return fn(kept, rows.find((r) => r.layer === "default"), rows.find((r) => r.entry.id === kept.id));
    } finally { P.removePolicy(kept.id); }
};

// --- the row's effect is the judge's answer to a call no policy matches ---

test("every consumer the view lists has calls here", () => assert.deepEqual(Object.keys(CALLS).sort(), [...CONSUMERS].sort()));

for (const c of CONSUMERS)
test(`${c}: the default row's effect is what judgeCall does with a call no policy matches`, () => withPolicy(c, "allow", false, (_p, d) => {
    let freed = 0;
    for (const k of CALLS[c]) {
        const j = P.judgeCall(HASH, c, k.facts, k.placement);
        assert.deepEqual([j.decision, j.by], k.free ? ["allow", "builtin"] : [undefined, undefined], k.name);
        if (k.free) freed++;
    }
    assert.equal(d.entry.effect, freed ? "allow" : "ask", "allow only for a consumer the built-in default can free");
}));

test("the default rows' words: the built-in rule where it can free a call, a source that frees nothing where it cannot", () => {
    for (const c of CONSUMERS) withPolicy(c, "allow", false, (_p, d) => {
        if (d.entry.effect === "allow") assert.deepEqual([d.entry.label, d.entry.source], [P.BUILTIN_POLICY.label, P.BUILTIN_POLICY.source], c);
        else { assert.match(d.entry.label, /^Built-in: a .* asks/, c); assert.equal(d.entry.source, "(c) => false", c); }
    });
});

// --- every stored policy that matches beats the default, and a removal says what comes back ---

for (const c of CONSUMERS) for (const layer of ["global", "session"]) for (const effect of ["allow", "ask", "deny"])
test(`${c}: a ${layer} ${effect} beats the default, as judgeCall decides, and its removal is classed by its effect`, () => withPolicy(c, effect, true, (p, d, row) => {
    for (const k of CALLS[c]) assert.deepEqual([P.judgeCall(HASH, c, k.facts, k.placement).decision, P.judgeCall(HASH, c, k.facts, k.placement).by?.id], [effect, p.id], k.name);
    assert.deepEqual([row.wins, row.overriddenBy], [true, []], "the policy decides");
    assert.deepEqual([d.wins, d.overriddenBy, d.overrides], [false, [p.id], []], "the default does not");
    const reach = layer === "global" ? "all" : "session";
    if (effect === "allow") assert.deepEqual(row.removal, { class: "narrows", exposes: [], reach });
    else assert.deepEqual([row.removal.class, row.removal.reach, row.removal.exposes.map((e) => [e.id, e.effect])], ["widens", reach, [[DEFAULT_ROW_ID, d.entry.effect]]]);
}, layer));

for (const c of CONSUMERS)
test(`${c}: removing a deny over an allow names the allow, and the default for the calls the allow does not match`, () => withPolicy(c, "allow", true, (allow) =>
    withPolicy(c, "deny", true, (_deny, _d, row) => {
        assert.equal(row.removal.class, "widens");
        assert.deepEqual(row.removal.exposes.map((e) => e.id).sort(), [DEFAULT_ROW_ID, allow.id].sort());
    }, "session")));

// --- what the fetch row's words name as running unasked, driven through the gate (agent-host.ts `autoApprove`) ---

/** The URLs `runBackgroundAgent` put to the person, out of `calls`, with the gate's facts given by `deps`. */
async function asked(calls, deps) {
    const turns = calls.map((args, i) => ({ content: "", tool_calls: [{ id: `c${i}`, name: "fetch_url", arguments: args }] }));
    const cards = [];
    await runBackgroundAgent({ task: "t", systemPrompt: "SYS", tools: [{ name: "fetch_url", requiresApproval: true }], autoApproveSelfSource: true }, {
        callModel: async () => turns.shift() ?? { content: "done", tool_calls: [] },
        delegateTool: async () => ({ result: "ran" }),
        approve: async (r) => { cards.push(r.arguments); return true; },
        fetchPolicy: () => undefined,   // no policy matched
        fetchIsCurrentPage: () => false, fetchOnPageOrigin: () => false, fetchOriginGranted: () => false, fetchSameOrigin: () => false, fetchNeedsConsent: () => true,
        ...deps,
    });
    return cards;
}
const url = "https://x.example/a", plain = { url }, asYou = { url, credentials: true };
const own = { url: `https://raw.githubusercontent.com/${ownRepo()}/main/src/util.ts` };

for (const [name, calls, deps, cards] of [
    ["a fetch none of them covers asks, in either mode", [plain, asYou], {}, [plain, asYou]],
    ["the page the run is on, in either mode", [plain, asYou], { fetchIsCurrentPage: () => true }, []],
    ["that page's origin, in either mode", [plain, asYou], { fetchOnPageOrigin: () => true, fetchSameOrigin: () => true }, []],
    ["an origin approved in this run, in either mode", [plain, asYou], { fetchOriginGranted: () => true }, []],
    ["an approved URL, only without the person's login", [plain, asYou], { fetchNeedsConsent: () => false }, [asYou]],
    ["the extension's own source, only without the person's login", [own, { ...own, credentials: true }], {}, [{ ...own, credentials: true }]],
]) test(`what the fetch default row names as running unasked: ${name}`, async () => assert.deepEqual(await asked(calls, deps), cards));
