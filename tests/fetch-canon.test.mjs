// fetch-canon.test.mjs — the canonical fetch URL (src/fetch-canon.ts): what a trailing-dot host gets, and what state the
// code before canonical URLs left behind (a consent, an exec grant or a policy keyed by a spelling) gets from the new code.
//
// tests/redteam-canonical-fetch.test.mjs holds the red-team rows (a spelling of a denied URL is denied, a spelling of an
// approved one is the approved one). This file holds the helper's own rows, the trailing-dot ruling and the upgrade.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const requests = [];
globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    requests.push(url);
    return Object.defineProperty(new Response("BODY", { status: 200, headers: { "content-type": "text/plain" } }), "url", { value: url });
};

const C = await import("../src/fetch-canon.ts");
const { fetchTarget, fetchUrlFor } = await import("../src/sw/sw-fetch-url.ts");
const { consentFetch, fetchConsent, grantCredFetch, takeCredFetch, grantOnceFetch, takeOnceFetch } = await import("../src/sw/sw-consent.ts");
const { tabGrantsForCall, extractGrants } = await import("../src/sw/grant-extract.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const W = await import("../src/sw/worker-tools.ts");
const { intentFor } = await import("../src/sidebar/transcript/summaries.tsx");

const CANON = "https://data.example/reports/secret.csv";
const DOTTED = "https://data.example./reports/secret.csv";
const UPPER = "HTTPS://DATA.example:443/reports/./secret.csv";
const TAB = "https://site.example/report";

/** A page's ml.fetch on tab 5, as the router calls it for an untrusted page. */
async function pageFetch(url) {
    const before = requests.length;
    const r = await fetchUrlFor({ url }, { tabId: 5, frameUrl: TAB, tabUrl: TAB, untrusted: true, disclose: true });
    return { ...r, requests: requests.slice(before) };
}
const judge = (spelled, runId) => {
    const t = fetchTarget(spelled, TAB);
    return P.judgeCall(runId, "fetch", P.fetchFacts(t.url, { spelled }));
};
async function withPolicy(p, fn) {
    const pol = p.runId ? P.addRunPolicy(p.runId, { consumer: "fetch", effect: p.effect, source: p.source, label: p.label, origin: "card" })
        : P.addGlobalPolicy({ consumer: "fetch", effect: p.effect, source: p.source, label: p.label });
    try { return await fn(); } finally { P.removePolicy(pol.id); for (const m of [fetchConsent]) for (const s of m.values()) s.clear(); }
}

// --- the helper ---

test("canonicalFetchUrl is WHATWG's href, keeps a trailing dot, and is undefined for what does not parse", () => {
    assert.equal(C.canonicalFetchUrl(UPPER), CANON);
    assert.equal(C.canonicalFetchUrl("https://ｄａｔａ.example/reports/secret.csv"), CANON);
    assert.equal(C.canonicalFetchUrl("https://bücher.example/"), "https://xn--bcher-kva.example/");
    assert.equal(C.canonicalFetchUrl(DOTTED), DOTTED, "the dot stays in the URL: it is another string to approve");
    assert.equal(C.canonicalFetchUrl("https:///nohost"), "https://nohost/", "WHATWG reads it as a host, so it is judged as that URL");
    for (const bad of ["", "relative/x", "http://[", "https://", "https://%zz"]) assert.equal(C.canonicalFetchUrl(bad), undefined, bad);
    assert.equal(C.fetchKey("relative/x"), "relative/x");
});

test("policyHost lower-cases and strips ONE trailing dot; hostHasTrailingDot says when there was one", () => {
    assert.equal(C.policyHost(DOTTED), "data.example");
    assert.equal(C.policyHost("https://DATA.Example/x"), "data.example");
    assert.equal(C.policyHost("not a url"), "");
    assert.equal(C.hostHasTrailingDot(DOTTED), true);
    assert.equal(C.hostHasTrailingDot(CANON), false);
    assert.equal(P.fetchFacts(DOTTED).host, "data.example");
    assert.equal(P.fetchFacts(UPPER).url, CANON, "fetchFacts' url fact is canonical whatever it was handed");
});

// --- a trailing-dot host (the coordinator's ruling of 2026-12-14) ---

test("a trailing-dot host: a host deny and a host ask match it, a host allow does not cover it, so it asks", async () => {
    const host = `(c) => c.host === "data.example"`;
    await withPolicy({ effect: "deny", source: host, label: "d" }, () => assert.equal(judge(DOTTED).decision, "deny"));
    await withPolicy({ effect: "ask", source: host, label: "a" }, () => assert.equal(judge(DOTTED).decision, "ask"));
    await withPolicy({ effect: "allow", source: host, label: "ok" }, () => {
        assert.equal(judge(CANON).decision, "allow", "the allow covers the host as written without a dot");
        assert.equal(judge(DOTTED).decision, undefined, "the dotted spelling is left to the person");
    });
});

test("approving a URL does not approve its trailing-dot spelling: that call asks again", async () => {
    consentFetch(5, CANON);
    try {
        assert.equal(fetchTarget(DOTTED, TAB).url, DOTTED);
        assert.equal(fetchConsent.get(5).has(fetchTarget(DOTTED, TAB).url), false);
        const r = await pageFetch(DOTTED);
        assert.match(r.error ?? "", /hasn't been approved/);
        assert.deepEqual(r.requests, []);
    } finally { fetchConsent.get(5)?.clear(); }
});

// --- every store is keyed canonical, on both sides ---

test("the tab's one-time grants are minted and spent under the canonical URL, whichever spelling either side used", () => {
    grantCredFetch(6, UPPER);
    assert.equal(takeCredFetch(6, CANON), true);
    assert.equal(takeCredFetch(6, UPPER), false, "spent once");
    grantOnceFetch(6, CANON);
    assert.equal(takeOnceFetch(6, "https://data.example/x/../reports/secret.csv"), true);
    consentFetch(6, UPPER);
    assert.deepEqual([...fetchConsent.get(6)], [CANON]);
    fetchConsent.delete(6);
});

test("an exec's literal URLs are granted and shown on its card in canonical form", () => {
    const js = `await ml.fetch("${UPPER}"); await ml.fetch("${CANON}");`;
    assert.deepEqual(tabGrantsForCall({ name: "exec", args: { js }, builtByWorker: false, pyInWorker: false }).fetchUrls, [CANON, CANON]);
    assert.deepEqual(extractGrants("exec", { js }), [{ kind: "fetch-url", urls: [CANON] }]);
});

test("a remembered URL becomes a run policy naming the canonical URL", () => {
    const [pol] = P.rememberFetchUrls("run-canon-1", [UPPER]);
    try {
        assert.match(pol.source, /data\.example\/reports\/secret\.csv/);
        assert.doesNotMatch(pol.source, /DATA|:443|\/\.\//);
        assert.equal(judge(UPPER, "run-canon-1").decision, "allow");
    } finally { P.removePolicy(pol.id); }
});

// --- upgrade: state the code before canonical URLs wrote ---
// Before, approvals and policies were keyed by the URL as the call spelled it. That state meets this code on someone's
// machine: a consent or an allow keyed by a spelling must ask again (never error, never cover more), and a deny or an
// ask keyed by a spelling must still refuse or ask.

test("UPGRADE: a tab consent remembered under a spelling asks again, without an error, and requests nothing", async () => {
    fetchConsent.set(7, new Set([UPPER]));   // what consentFetch stored before: the URL as spelled
    try {
        const r = await fetchUrlFor({ url: UPPER }, { tabId: 7, frameUrl: TAB, tabUrl: TAB, untrusted: true, disclose: true });
        assert.match(r.error ?? "", /^Refused: "https:\/\/data\.example\/reports\/secret\.csv" hasn't been approved/);
        assert.deepEqual(requests.filter((u) => u.includes("data.example")).length, 0);
    } finally { fetchConsent.delete(7); }
});

test("UPGRADE: a remembered allow (a run policy) naming a spelling no longer covers it: the call asks", async () => {
    // rememberFetchUrls' source, as it was written for a URL spelled with an upper-case host and a default port.
    await withPolicy({ runId: "run-canon-2", effect: "allow", source: `(c) => c.kind === "fetch" && c.url === ${JSON.stringify(UPPER)}`, label: "old" }, () => {
        const j = judge(UPPER, "run-canon-2");
        assert.notEqual(j.decision, "allow");
        assert.notEqual(j.decision, "deny", "nothing new is refused: the person is asked");
    });
});

test("UPGRADE: a deny naming a spelling still refuses that spelling, on the tool's judge and the page's ml.fetch", async () => {
    await withPolicy({ effect: "deny", source: `(c) => c.url === ${JSON.stringify(UPPER)}`, label: "old-deny" }, async () => {
        const j = judge(UPPER);
        assert.equal(j.decision, "deny");
        assert.equal(j.by?.label, "old-deny");
        consentFetch(5, CANON);
        const r = await pageFetch(UPPER);
        assert.match(r.error ?? "", /Refused/);
        assert.deepEqual(r.requests, []);
    });
});

/** A run's worker `ml.fetch` (`runMl`, worker-tools.ts), reached through the worker's fetch_url on tab 5: what it requested. */
async function workerFetch(runId, url, setup) {
    const [tool] = W.buildWorkerTools(runId, 5, () => TAB, ["fetch_url"]);
    setup();
    const before = requests.length;
    try {
        // The tool answers a refusal as its result's text (the model reads it), a fetch as the fetched content.
        const text = await tool.run({ url }).then((r) => (typeof r === "string" ? r : JSON.stringify(r)), (e) => `Error: ${e?.message ?? e}`);
        return { text, requests: requests.slice(before) };
    } finally { W.dropWorkerTools(runId); }
}

test("UPGRADE: a deny naming a spelling refuses that spelling in a run's worker ml.fetch, over an origin grant or an allow on the canonical URL", async () => {
    const UP = "https://DATA.example/reports/secret.csv";
    await withPolicy({ effect: "deny", source: `(c) => c.url === ${JSON.stringify(UP)}`, label: "old-deny" }, async () => {
        // An origin the person approved a navigate to covers every URL under it, unless a policy refuses (originCovers).
        const granted = await workerFetch("run-canon-w1", UP, () => W.grantRunOrigin("run-canon-w1", "https://data.example"));
        assert.match(granted.text, /^Error: Refused: "https:\/\/data\.example\/reports\/secret\.csv"/);
        assert.deepEqual(granted.requests, []);
        // An allow naming the canonical URL answers the call, unless a deny matches it too (policyAllows).
        const allowed = await withPolicy({ runId: "run-canon-w2", effect: "allow", source: `(c) => c.url === ${JSON.stringify(CANON)}`, label: "allow-canon" },
            () => workerFetch("run-canon-w2", UP, () => {}));
        assert.match(allowed.text, /^Error: Refused: "https:\/\/data\.example\/reports\/secret\.csv"/);
        assert.deepEqual(allowed.requests, []);
        // Control: the canonical spelling is not what the deny names, so the grant serves it.
        const canon = await workerFetch("run-canon-w3", CANON, () => W.grantRunOrigin("run-canon-w3", "https://data.example"));
        assert.doesNotMatch(canon.text, /Refused/);
        assert.deepEqual(canon.requests, [CANON]);
    });
});

test("UPGRADE: a deny or an ask naming a host with its trailing dot still matches it", async () => {
    const dotted = `(c) => c.host === "data.example."`;
    await withPolicy({ effect: "deny", source: dotted, label: "old-dot" }, () => assert.equal(judge(DOTTED).decision, "deny"));
    await withPolicy({ effect: "ask", source: dotted, label: "old-dot-ask" }, () => assert.equal(judge(DOTTED).decision, "ask"));
    await withPolicy({ effect: "allow", source: dotted, label: "old-dot-allow" }, () => assert.equal(judge(DOTTED).decision, undefined, "an allow never reads the former facts"));
});

// --- the card names what is requested ---

test("a fetch_url step written with an upper-case or IDN host names the canonical URL on its card", () => {
    for (const spelled of [UPPER, "https://ｄａｔａ.example/reports/secret.csv"]) {
        const intent = intentFor({ tool: "fetch_url", arguments: { url: spelled } });
        assert.equal(intent?.target, CANON, spelled);
    }
});

// --- the former facts stay inside judgeCall ---
// What the old code gave a policy is kept for a deny or an ask to match; it is not a fact. No policy's condition reaches
// it, and nothing a page, the model or an export reads carries it (each gets facts by JSON or a structured clone).

test("the former facts are not among a call's facts: not a key, not in JSON, not in a structured clone", () => {
    const f = P.fetchFacts(UPPER.replace("DATA.example", "DATA.example."), { spelled: UPPER });
    assert.deepEqual(Object.keys(f).sort(), ["credentials", "effects", "host", "interactive", "kind", "method", "rendered", "url"]);
    for (const copy of [JSON.parse(JSON.stringify(f)), structuredClone(f)]) {
        assert.equal(Object.getOwnPropertySymbols(copy).length, 0);
        assert.equal(JSON.stringify(copy).includes("DATA"), false, "the as-written URL is gone");
        assert.equal(JSON.stringify(copy).includes("example./"), true, "the canonical URL keeps its dot");
        assert.equal(copy.host, "data.example");
    }
});

test("ADVERSARIAL: no policy condition reaches the former facts: an allow probing for them never fires", async () => {
    const { evalPolicy } = await import("../src/readonly-exec/policy-realm.ts");
    const f = P.fetchFacts(CANON, { spelled: UPPER });
    assert.equal(evalPolicy(`(c) => c.url === ${JSON.stringify(CANON)}`, f, "allow").decision, "allow", "control: a policy reads the canonical url");
    for (const probe of [
        `(c) => c.url.includes("DATA") || c.url.includes(":443")`,
        `(c) => Object.getOwnPropertySymbols(c).length > 0`,
        `(c) => Reflect.ownKeys(c).length > 8`,
        `(c) => Object.keys(c).length > 8`,
        `(c) => JSON.stringify(c).includes("DATA")`,
        `(c) => Object.values(c).some((v) => typeof v === "object" && v !== null && Array.isArray(v))`,
    ]) assert.notEqual(evalPolicy(probe, f, "allow").decision, "allow", probe);
});
