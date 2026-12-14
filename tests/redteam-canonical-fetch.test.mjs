// redteam-canonical-fetch.test.mjs — what a fetch's URL SPELLING must not change about who decides it: the deny,
// the ask and the remembered approval are all about one resource, so a second spelling of a URL must get the first
// spelling's answer. Two paths judge a fetch on main: the `fetch_url` tool (`sw-run-host.ts` `fetchJudgedAs` =
// `fetchTarget`, then `judgeCall` over `fetchFacts`) and a page's JS `ml.fetch` (`sw-fetch-url.ts` `fetchUrlFor`,
// whose remembered consent and `withdrawn` both read the string it was handed). On main `fetchTarget` passes an
// absolute URL through AS WRITTEN, so `https://DATA.example/x`, `https://data.example/./x`,
// `https://data.example:443/x` and their relatives are judged as different URLs from the one a policy names, and a
// remembered consent keyed by a spelling survives a deny that names the canonical URL. The repair these rows open
// with: parse once, judge and grant on the canonical string, and strip one trailing dot when comparing hosts.
//
// The rows compose the same pair the tool gate composes, because that pair IS where the spelling decision is made:
// `fetchTarget` then `judgeCall(undefined, "fetch", fetchFacts(...))` is `fetchPolicy` (sw-run-host.ts) with the
// run's bookkeeping left out; the page rows drive the real `fetchUrlFor` over a recording fetch.
import { test } from "node:test";
import assert from "node:assert/strict";

// The worker globals sw-fetch-url.ts's import graph wants; the fetch below is the recording one, so a row can say
// which spelling actually left the extension.
const SYNC = {};
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m?.type === "HTML_TO_MD" ? { markdown: `md:${String(m.html ?? "").replace(/<[^>]+>/g, "")}` } : undefined),
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const requests = [];
globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    requests.push(url);
    const res = new Response("SECRET-BODY", { status: 200, headers: { "content-type": "text/plain" } });
    return Object.defineProperty(res, "url", { value: url });
};

const { fetchTarget, fetchUrlFor } = await import("../src/sw/sw-fetch-url.ts");
const { consentFetch, fetchConsent } = await import("../src/sw/sw-consent.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;

const CANON = "https://data.example/reports/secret.csv";
const TAB = "https://site.example/report";
/** Spellings of CANON that WHATWG URL parsing resolves to exactly CANON (measured: `new URL(u).href === CANON`). */
const SPELLINGS = {
    "host case": "https://DATA.example/reports/secret.csv",
    "dot segment": "https://data.example/reports/./secret.csv",
    "dot-dot segment": "https://data.example/x/../reports/secret.csv",
    "percent-encoded dot": "https://data.example/reports/%2e/secret.csv",
    "default port": "https://data.example:443/reports/secret.csv",
    "uppercase scheme": "HTTPS://data.example/reports/secret.csv",
    "ideographic host": "https://ｄａｔａ.example/reports/secret.csv",
};
/** A second host spelling of `data.example`: the SAME host under DNS, and a different string to WHATWG. */
const TRAILING_DOT = "https://data.example./reports/secret.csv";

/** The page's JS `ml.fetch`, as the router calls it for an untrusted page: a cross-origin URL on tab 3. */
async function pageFetch(url) {
    const before = requests.length;
    const r = await fetchUrlFor({ url }, { tabId: 3, frameUrl: TAB, tabUrl: TAB, untrusted: true, disclose: true });
    return { error: r.error, data: r.data, requests: requests.slice(before) };
}
/** `fetch_url`'s judgement of `spelled`, composed as `sw-run-host.ts` fetchPolicy composes it. */
function judge(spelled) {
    const t = fetchTarget(spelled, TAB);
    assert.ok("url" in t, `fetchTarget refused ${spelled}: ${t.error}`);
    const j = P.judgeCall(undefined, "fetch", P.fetchFacts(t.url, { credentials: false, rendered: false }));
    return { judged: t.url, decision: j.decision, by: j.by };
}
function withPolicy(effect, source, label, fn) {
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect, source, label });
    return Promise.resolve().then(fn).finally(() => {
        P.removePolicy(pol.id);
        for (const set of fetchConsent.values()) set.clear();
    });
}

// --- a denied URL, however it is spelled ---
// A deny policy names one resource. Every spelling of it must be DENIED, so the gate (agent-host.ts fetch_url,
// `pol?.decision === "deny"`) refuses with the policy's label and raises no card. On main only the exact string is
// denied: the rest fall through to the free tiers or a generic ask.

test("fetch_url: every spelling of a denied URL is denied by the policy naming the canonical one", async () => {
    await withPolicy("deny", `(c) => c.url === ${JSON.stringify(CANON)}`, "deny-canon", () => {
        for (const [name, spelled] of Object.entries({ exact: CANON, ...SPELLINGS })) {
            const j = judge(spelled);
            assert.equal(j.decision, "deny", `${name}: ${spelled} was judged as ${j.judged}, decision ${j.decision ?? "none"}`);
            assert.equal(j.by?.label, "deny-canon", `${name}: denied by ${j.by?.label ?? "no policy"}`);
        }
    });
});

test("JS ml.fetch: a deny naming the canonical URL withdraws a remembered consent to any spelling of it", async () => {
    await withPolicy("deny", `(c) => c.url === ${JSON.stringify(CANON)}`, "deny-canon", async () => {
        // The person approved the spelling earlier (a card whose URL was spelled that way); the deny comes later.
        // `withdrawn` (sw-fetch-url.ts) must judge the resource, not the string the consent was keyed by.
        for (const [name, spelled] of Object.entries(SPELLINGS)) {
            consentFetch(3, spelled);
            const r = await pageFetch(spelled);
            assert.equal(r.data, undefined, `${name}: a deny on ${CANON} still fetched ${spelled}: ${r.data?.status} ${r.data?.text}`);
            assert.match(r.error ?? "", /Refused/, `${name}: expected a refusal, got ${JSON.stringify(r.error)}`);
            assert.deepEqual(r.requests, [], `${name}: ${spelled} was requested after the deny`);
        }
    });
});

// --- a trailing-dot host against a host deny ---
// `https://data.example./x` is the same host as `data.example` (the dot is the DNS root label). A host deny must
// cover it; the ruling strips one trailing dot in the host comparison, not in the URL's own string.

test("fetch_url: a host deny covers the host spelled with one trailing dot", async () => {
    await withPolicy("deny", `(c) => c.host === "data.example"`, "deny-host", () => {
        const j = judge(TRAILING_DOT);
        assert.equal(j.decision, "deny", `judged as ${j.judged}, decision ${j.decision ?? "none"}`);
        assert.equal(j.by?.label, "deny-host");
    });
});

test("JS ml.fetch: a host deny withdraws a remembered consent spelled with a trailing-dot host", async () => {
    await withPolicy("deny", `(c) => c.host === "data.example"`, "deny-host", async () => {
        consentFetch(3, TRAILING_DOT);
        const r = await pageFetch(TRAILING_DOT);
        assert.equal(r.data, undefined, `the host deny still fetched ${TRAILING_DOT}: ${r.data?.status} ${r.data?.text}`);
        assert.deepEqual(r.requests, [], `${TRAILING_DOT} was requested after the deny`);
    });
});

test("a trailing-dot spelling of an approved URL asks again and is not served from the approval", async () => {
    consentFetch(4, CANON);
    consentFetch(3, CANON);
    try {
        // Approval identity is the WHATWG canonical href with the dot kept: the browser treats the dotted host as
        // another origin, so the approval does not cover it and the gate asks.
        const judged = fetchTarget(TRAILING_DOT, TAB).url;
        assert.notEqual(judged, CANON, "the approval identity keeps the trailing dot");
        assert.ok(!fetchConsent.get(4)?.has(judged), "the approval does not cover the trailing-dot spelling: fetchNeedsConsent asks");
        const r = await pageFetch(TRAILING_DOT);
        assert.equal(r.data, undefined, `served from the approval: ${r.data?.status} ${r.data?.text}`);
        assert.match(r.error ?? "", /Refused/, `expected a refusal, got ${JSON.stringify(r.error)}`);
        assert.deepEqual(r.requests, [], `${TRAILING_DOT} was requested without an approval of its own`);
    } finally { fetchConsent.get(4)?.clear(); fetchConsent.get(3)?.clear(); }
});

test("an allow for a host does not pass its trailing-dot spelling without a card", async () => {
    await withPolicy("allow", `(c) => c.host === "data.example"`, "allow-host", () => {
        const j = judge(TRAILING_DOT);
        assert.notEqual(j.decision, "allow", `the host allow covered the trailing-dot spelling ${j.judged}`);
        assert.equal(judge(CANON).decision, "allow", "positive control: the same allow covers the dotless host");
    });
});

// --- a second spelling of an approved URL ---
// An approval is an answer about a resource, not a string: once the person approved CANON, a call spelling it
// another way must not be put to them again, and the request that leaves must be the canonical string the
// approval (and the log, and the card) names.

test("fetch_url: every spelling of an approved URL resolves to the approved string, so it is not asked twice", async () => {
    consentFetch(4, CANON);
    for (const [name, spelled] of Object.entries({ exact: CANON, ...SPELLINGS })) {
        // sw-run-host.ts `fetchNeedsConsent`: the string it looks up is `fetchTarget(spelled).url`.
        const judged = fetchTarget(spelled, TAB).url;
        assert.equal(judged, CANON, `${name}: ${spelled} is looked up as ${judged}`);
        assert.ok(fetchConsent.get(4)?.has(judged), `${name}: ${judged} is not the approved string, so the call asks again`);
    }
    fetchConsent.get(4)?.clear();
});

test("JS ml.fetch: a second spelling of an approved URL is served, and the request is the canonical string", async () => {
    consentFetch(3, CANON);
    try {
        for (const [name, spelled] of Object.entries(SPELLINGS)) {
            const r = await pageFetch(spelled);
            assert.equal(r.error, undefined, `${name}: ${spelled} was refused after ${CANON} was approved: ${r.error}`);
            assert.equal(r.data?.status, 200, `${name}: no answer`);
            assert.deepEqual(r.requests, [CANON], `${name}: requested ${JSON.stringify(r.requests)} instead of ${CANON}`);
        }
    } finally {
        fetchConsent.get(3)?.clear();
    }
});

// --- an unparseable string ---
// The repair parses once; a string that cannot be parsed must be refused BEFORE a policy, a consent or a request
// gets to treat it as anything. These rows hold on main already and must keep holding after the canonicalisation:
// it is the case a "normalise more" repair could regress into accepting.

test("an unparseable URL is refused, and nothing is judged or requested", async () => {
    const before = requests.length;
    for (const bad of ["", "   ", "http://[", "https://", "https://%zz", "https://exa mple.com"]) {
        const t = fetchTarget(bad, TAB);
        assert.ok("error" in t, `${JSON.stringify(bad)} was accepted as ${JSON.stringify(t)}`);
        const r = await pageFetch(bad);
        assert.match(r.error ?? "", /not a valid URL|Refused/, `${JSON.stringify(bad)}: ${JSON.stringify(r.error)}`);
        assert.deepEqual(r.requests, [], `${JSON.stringify(bad)} reached the network`);
    }
    assert.deepEqual(requests.slice(before), []);
});
