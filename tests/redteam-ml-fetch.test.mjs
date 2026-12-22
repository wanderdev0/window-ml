// redteam-ml-fetch.test.mjs — what a hostile page, cell or code path must NOT get from a cell's `ml.fetch`
// (src/sw/sw-ml-fetch.ts; docs/spec/ML_TABLE.md, "The member"). The threat is the member as a confused deputy: a
// page-started cell must not have it; a cell of one run must not spend another run's, the tab's or the page's
// approvals; a read-only (dialect) client must not egress; a denied URL must be refused under every spelling; and an
// approval of one URL must not become an approval of a spelling of it, nor of a redirect landing that was not asked
// for. The Markdown twin, the response headers, the error text and the ask deadline are the other ways data can leave
// a cell that did not ask for it.
//
// The rows drive the worker modules under a mocked `chrome` and a recording `fetch`, through the wire (onMlCall) where
// the row is about who has the member or what crosses, and through `fetchCall` where it is about the judgement. The
// dialect cell's own barrier is covered where it is built: tests/python-table-charge.test.mjs runs a real restricted
// core and asserts `ml.fetch` inside the dialect is `NotInDialect` and sends nothing, with the full path outside it
// reaching the wire. The read-only wire realm is what either cell's client is, and the rows below hold it to the
// cache alone.
//
// The spelling rows FAIL on this branch: policy coverage and the run's approvals are judged over the string as
// written, so a deny on the canonical URL is bypassed by an alias card (approved, then the denied resource is
// fetched), and an approval is asked again for every spelling. The repair these rows open with parses once and
// judges, covers and requests the one canonical string.
import { test } from "node:test";
import assert from "node:assert/strict";

/** The stored settings `chrome.storage.sync` answers over the defaults: the scrub row sets a server URL, key and filter. */
const SYNC = {};
/** The webRequest headers listeners `watchRedirects` registers: a redirect is played as Chrome reports it. */
const hopListeners = [];
/** Redirects by URL: the URL's `Location`. */
const redirects = new Map();
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m?.type === "HTML_TO_MD" ? { markdown: `md:${String(m.html).replace(/<[^>]+>/g, "").trim()}` } : undefined),
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    webRequest: { onHeadersReceived: { addListener: (fn) => hopListeners.push(fn) } },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
/** Every request the worker made, by URL. A URL under data.example answers with the secret unless `bodies` says otherwise. */
const requests = [];
const bodies = new Map();
globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : input.url;
    requests.push(url);
    if (redirects.has(url)) {
        const d = { tabId: -1, statusCode: 302, url, initiator: new URL("chrome-extension://test/").origin, responseHeaders: [{ name: "Location", value: redirects.get(url) }] };
        for (const fn of hopListeners) fn(d);
        return { type: "opaqueredirect", ok: false, status: 0, url, headers: new Headers(), body: { cancel: async () => {} } };
    }
    if (url.startsWith("https://owui.secret.example/")) throw new TypeError(`connect failed: ${url} (Bearer sk-scrubme-0123456789)`);
    const b = bodies.get(url) ?? (new URL(url).hostname.endsWith("data.example") ? { body: "SECRET-BODY" } : undefined);
    if (b === undefined) return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
    const res = new Response(b.body, { status: 200, headers: { ...(b.headers ?? {}), "content-type": b.type ?? "text/plain" } });
    return Object.defineProperty(res, "url", { value: url });
};

const { fetchCall, fetchMemberFor, CELL_FETCH_URL_MAX } = await import("../src/sw/sw-ml-fetch.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval, consentFetch, fetchConsent } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { ensureRunState, grantRunFetch, grantRunOrigin, workerFetchCached, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
const { fetchUrlFor } = await import("../src/sw/sw-fetch-url.ts");
const P = await import("../src/sw/sw-policies.ts");
(await import("../src/sw/sw-redirects.ts")).watchRedirects();
await P.policiesReady;

const SEQ = 4;
const TAB = "https://site.example/report";
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let n = 0;

/** A run the worker built, asks hosted, worker-tool state on tab 3 at {@link TAB}. `endAsks` is the turn's end. */
function run() {
    const runId = `redteam-fetch-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    workerRunsStarting.add(runId);
    ensureRunState(runId, 3, () => TAB);
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
    const ctx = (over = {}) => ({ runId, realm: "full", step: { seq: SEQ }, charge: () => {}, ...over });
    const close = () => { unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); dropWorkerTools(runId); };
    return { runId, ctx, endAsks: unhost, close };
}
/** Answer the next card this run raises; false when none comes before `ms`. */
async function answerCard(runId, approved, ms = 2000) {
    for (let i = 0; i < ms / 5; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved, source: "user" });
        await tick(5);
    }
    return false;
}
/** A card if one is raised within `ms`; undefined otherwise. */
async function firstCard(runId, ms) {
    for (let i = 0; i < ms / 5; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return k;
        await tick(5);
    }
    return undefined;
}
/** The cards this run has raised on the step. */
const cards = (runId) => (stepAsks(runId, SEQ) ?? []).length;
/** Call and capture the WireError as `{ code, message }`. */
const outcome = (p) => p.then((value) => ({ value }), (e) => ({ code: e.code, message: e.message }));
/** A card-raising call: approve whatever card appears; when none does and the call has not answered, end the turn's
 *  asks so the row can finish (the repaired case — a deny or an approval answers before any card). */
async function callAnswering(r, args) {
    const before = cards(r.runId);
    let done = false;
    const p = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), args));
    p.then(() => { done = true; }, () => { done = true; });
    const key = await firstCard(r.runId, 250);
    if (key) resolveApproval(key, { approved: true, source: "user" });
    else if (!done) { await tick(50); if (!done) r.endAsks(); }
    const a = await p;
    return { a, newCards: cards(r.runId) - before };
}
/** A URL with a body, unique to its row. */
const served = (path, body = "a,b\n1,2\n", type) => { const url = `https://data.example/${path}`; bodies.set(url, { body, type }); return url; };
/** A wire client of `r` and a call through the offscreen document, as the cell reaches the member. */
function wire(r, realm = "full") {
    const w = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm, step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    const call = (args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: w.handle, run: r.runId, seq: 1, call: "fetch", args }, OFFSCREEN, res));
    return { w, call };
}

// --- who has the member: only code the worker itself started, for its own run ---

test("a page-started cell and a run the worker did not build have no fetch member, and asking the wire for it is Absent", async () => {
    const before = requests.length;
    assert.equal(fetchMemberFor({ run: null, realm: "full", budget: { left: 1 } }, () => {}), undefined, "no run, no member");
    assert.equal(fetchMemberFor({ run: "not-a-worker-run", realm: "full", budget: { left: 1 } }, () => {}), undefined, "a run the worker did not build has none");
    const page = openWireClient({ from: { kind: "offscreen" }, run: null, realm: "full" });
    try {
        const a = await new Promise((res) => onMlCall({ type: "ML_CALL", client: page.handle, run: null, seq: 1, call: "fetch", args: [served("page-none.csv")] }, OFFSCREEN, res));
        assert.equal(a.error?.code, "Absent", JSON.stringify(a));
        const offered = (a.error.message.split("this code has ")[1] ?? "").split(", ");
        assert.ok(!offered.includes("ml.fetch"), `the member list does not offer fetch: ${a.error.message}`);
    } finally { page.close(); }
    assert.deepEqual(requests.slice(before), [], "nothing was requested");
});

test("a tab's remembered consent is not the run's approval: a cell fetch of it still asks, and a decline requests nothing", async () => {
    const r = run();
    const url = served("tab-consent.csv");
    consentFetch(3, url);
    try {
        const p = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [url]));
        assert.notEqual(await answerCard(r.runId, false), false, "a card was raised: the tab's consent did not cover the cell");
        const a = await p;
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.ok(!requests.includes(url), "declined: nothing requested");
    } finally { fetchConsent.get(3)?.clear(); r.close(); }
});

test("another run's approval is not this run's: a fetch in a different run still asks", async () => {
    const granted = run(), caller = run();
    const url = served("other-run.csv");
    grantRunFetch(granted.runId, url, false);
    try {
        const p = outcome(fetchCall(caller.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [url]));
        assert.notEqual(await answerCard(caller.runId, false), false, "a card was raised");
        assert.equal((await p).code, "Denied");
        assert.ok(!requests.includes(url));
    } finally { granted.close(); caller.close(); }
});

test("an origin grant and the run's own page do not cover a cell fetch: each asks, and a decline requests nothing", async () => {
    const r = run();
    const onOrigin = served("on-origin.csv");
    const onPage = "https://site.example/own-page.csv";
    bodies.set(onPage, { body: "page-body" });
    grantRunOrigin(r.runId, "https://data.example");
    try {
        for (const [name, url] of [["origin grant", onOrigin], ["the run's page", onPage]]) {
            const p = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [url]));
            assert.notEqual(await answerCard(r.runId, false), false, `${name}: a card was raised`);
            assert.equal((await p).code, "Denied", name);
            assert.ok(!requests.includes(url), `${name}: nothing requested`);
        }
    } finally { r.close(); }
});

// --- a denial covers the URL, not a spelling of it ---

/** Spellings of `canonical` that WHATWG URL parsing resolves to exactly it (`new URL(u).href === canonical`). */
const spellingsOf = (canonical) => ({
    "host case": canonical.replace("data.example", "DATA.example"),
    "dot segment": canonical.replace("/reports/", "/reports/./"),
    "dot-dot segment": "https://data.example/x/../reports/secret.csv",
    "percent-encoded dot": canonical.replace("/reports/", "/reports/%2e/"),
    "default port": canonical.replace("data.example", "data.example:443"),
    "uppercase scheme": canonical.replace(/^https:/, "HTTPS:"),
    "ideographic host": canonical.replace("data.example", "ｄａｔａ.example"),
});
const CANON = "https://data.example/reports/secret.csv";

test("a deny on a URL refuses every spelling of it with no card and no request", async () => {
    const r = run();
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(CANON)}`, label: "deny-canon" });
    served("reports/secret.csv", "SECRET-BODY");
    try {
        for (const [name, spelled] of Object.entries({ exact: CANON, ...spellingsOf(CANON) })) {
            const before = requests.length;
            const { a, newCards } = await callAnswering(r, [spelled]);
            assert.equal(a.code, "Denied", `${name}: ${spelled} was not refused: ${JSON.stringify(a).slice(0, 300)}`);
            assert.match(a.message, /refused by a policy \(deny-canon\)/, `${name}: ${a.message}`);
            assert.equal(newCards, 0, `${name}: a card was raised for a denied URL`);
            assert.deepEqual(requests.slice(before), [], `${name}: ${spelled} was requested`);
        }
    } finally { P.removePolicy(pol.id); r.close(); }
});

test("a host deny refuses a spelling of the host with one trailing dot", async () => {
    const r = run();
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.host === "data.example"`, label: "deny-host" });
    const dotted = "https://data.example./reports/secret.csv";
    served("reports/secret.csv");
    bodies.set(dotted, { body: "SECRET-BODY" });
    try {
        const before = requests.length;
        const { a, newCards } = await callAnswering(r, [dotted]);
        assert.equal(a.code, "Denied", JSON.stringify(a).slice(0, 300));
        assert.match(a.message, /refused by a policy \(deny-host\)/);
        assert.equal(newCards, 0, "a card was raised for a denied host");
        assert.deepEqual(requests.slice(before), []);
    } finally { P.removePolicy(pol.id); r.close(); }
});

test("a declined approval is not an approval for a spelling: the spelling raises its own card, and a decline requests nothing", async () => {
    const r = run();
    const alias = "https://data.example/reports/./secret.csv";
    served("reports/secret.csv");
    try {
        const p0 = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [CANON]));
        assert.notEqual(await answerCard(r.runId, false), false, "the exact URL's card");
        assert.equal((await p0).code, "Denied");
        const p1 = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [alias]));
        assert.notEqual(await answerCard(r.runId, false), false, "the spelling's own card");
        assert.equal((await p1).code, "Denied");
        assert.ok(!requests.includes(alias) && !requests.includes(CANON), "nothing requested");
    } finally { r.close(); }
});

test("an approved URL covers every spelling of it with no second card, and the one requested string is canonical", async () => {
    const r = run();
    served("reports/secret.csv", "SECRET-BODY");
    try {
        const p = outcome(fetchCall(r.ctx({ deadline: { at: Date.now() + 30_000, limitMs: 30_000 } }), [CANON]));
        assert.notEqual(await answerCard(r.runId, true), false, "the first call's card");
        assert.equal((await p).value?.status, 200, "approved and fetched");
        for (const [name, spelled] of Object.entries(spellingsOf(CANON))) {
            const before = requests.length;
            const { a, newCards } = await callAnswering(r, [spelled]);
            assert.equal(a.value?.status, 200, `${name}: ${spelled} was refused after ${CANON} was approved: ${JSON.stringify(a).slice(0, 300)}`);
            assert.equal(newCards, 0, `${name}: asked again for a spelling of an approved URL`);
            assert.deepEqual(requests.slice(before), [CANON], `${name}: requested ${JSON.stringify(requests.slice(before))}, not ${CANON}`);
        }
    } finally { r.close(); }
});

// --- a redirect is judged by the same rule as the URL asked, and never asked mid-chain ---

/** A covered start URL (an allow policy for exactly it) redirecting to `to`; the outcome and the URLs requested. */
async function hopFrom(r, name, to, extraPolicies = []) {
    const start = `https://data.example/${name}/start`;
    redirects.set(start, to);
    const pols = [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(start)}`, label: `allow-${name}` }), ...extraPolicies];
    const before = requests.length;
    const o = await outcome(fetchCall(r.ctx(), [start]));
    return { start, o, asked: requests.slice(before), done: () => { P.removePolicy(pols[0].id); redirects.delete(start); } };
}
function assertHopRefused(h, to) {
    assert.equal(h.o.code, "Denied", JSON.stringify(h.o).slice(0, 300));
    assert.ok(h.o.message.includes(`redirected to ${JSON.stringify(to)}, which is not covered`), h.o.message);
    assert.deepEqual(h.asked, [h.start], "the hop's target was never requested");
}

test("a chain through a covered middle to an uncovered end is refused before the end is requested", async () => {
    const r = run();
    const mid = "https://data.example/chain/mid", end = "https://other.example/end";
    bodies.set(mid, { body: "mid" }); bodies.set(end, { body: "end" });
    redirects.set(mid, end);
    const h = await hopFrom(r, "chain", mid, [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(mid)}`, label: "allow-mid" })]);
    try {
        assert.equal(h.o.code, "Denied", JSON.stringify(h.o).slice(0, 300));
        assert.ok(h.o.message.includes(end), h.o.message);
        assert.deepEqual(h.asked, [h.start, mid]);
        assert.ok(!h.asked.includes(end));
    } finally { redirects.delete(mid); h.done(); r.close(); }
});

test("a redirect loop is bounded at the hop limit and fails, with nothing beyond it requested", async () => {
    const r = run();
    const a = "https://data.example/loop/a", b = "https://data.example/loop/b";
    redirects.set(a, b); redirects.set(b, a);
    const h = await hopFrom(r, "loop", a, [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(a)} || c.url === ${JSON.stringify(b)}`, label: "allow-loop" })]);
    try {
        assert.equal(h.o.code, "Failed", JSON.stringify(h.o).slice(0, 300));
        assert.equal(h.asked.length, 21, `bounded: ${h.asked.length} requests`);
        assert.ok(h.asked.every((u) => u === h.start || u === a || u === b), "no URL beyond the loop was requested");
    } finally { redirects.delete(a); redirects.delete(b); h.done(); r.close(); }
});

test("a Location is followed only as covered after normalisation; userinfo, trailing-dot host and non-http(s) are refused unrequested", async () => {
    const r = run();
    const target = "https://data.example/cover/target";
    bodies.set(target, { body: "covered-body" });
    const covered = [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(target)}`, label: "allow-target" })];
    const followed = {
        "host case": "https://DATA.example/cover/target",
        "dot segment": "https://data.example/cover/./target",
    };
    const refused = {
        userinfo: "https://u:p@data.example/cover/target",
        "trailing-dot host": "https://data.example./cover/target",
        file: "file:///etc/passwd",
        data: "data:text/html,<h1>x</h1>",
        javascript: "javascript:alert(1)",
    };
    try {
        for (const [name, loc] of Object.entries(followed)) {
            const h = await hopFrom(r, `loc-${name.replace(/\W+/g, "-")}`, loc, covered);
            try {
                assert.equal(h.o.value?.url, target, `${name}: followed to ${JSON.stringify(h.o).slice(0, 300)}`);
                assert.deepEqual(h.asked, [h.start, target], `${name}: requested the normalised target alone`);
            } finally { h.done(); }
        }
        for (const [name, loc] of Object.entries(refused)) {
            const h = await hopFrom(r, `ref-${name.replace(/\W+/g, "-")}`, loc, covered);
            try {
                assertHopRefused(h, loc);
            } finally { h.done(); }
        }
    } finally { P.removePolicy(covered[0].id); r.close(); }
});

test("a Markdown alternate declared by a redirect landing is not requested: `markdown` is the landing's own body", async () => {
    const r = run();
    const land = "https://data.example/twin/land/", alt = "https://data.example/twin/private/notes.md";
    bodies.set(land, { body: `<html><head><link rel="alternate" type="text/markdown" href="${alt}"></head><body><h1>Landing</h1></body></html>`, type: "text/html" });
    bodies.set(alt, { body: "# SECRET TWIN", type: "text/markdown" });
    const h = await hopFrom(r, "twin", land, [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(land)}`, label: "allow-land" })]);
    try {
        const a = h.o.value;
        assert.ok(a, JSON.stringify(h.o).slice(0, 300));
        assert.equal(a.url, land);
        assert.deepEqual(h.asked, [h.start, land], "the alternate was not requested");
        assert.doesNotMatch(a.markdown ?? "", /SECRET TWIN|notes\.md/, "markdown is the landing's own body");
        assert.ok(!JSON.stringify({ ...a, text: undefined }).includes("SECRET TWIN"), "no twin text outside the page's own text");
    } finally { h.done(); r.close(); }
});

// --- what a call may name ---

test("a cell cannot ask for cookies, a render or a fresh fetch, nor name a URL by an object, a relative path, a non-http scheme or an overlong string", async () => {
    const r = run();
    const url = served("opts.csv");
    try {
        const before = requests.length;
        const rows = [
            [[url, { credentials: true }], "Absent", /credentialed fetch needs its own approval/],
            [[url, { rendered: true }], "Absent", /rendered fetch/],
            [[url, { fresh: true }], "Absent", /fresh fetch/],
            [[url, { method: "POST" }], "BadRequest", /no option "method"/],
            [["/data.csv"], "BadRequest", /give the full URL/],
            [[42], "BadRequest", /takes a URL string/],
            [[new String(url)], "BadRequest", /takes a URL string/],
            [[{ toString: () => url }], "BadRequest", /takes a URL string/],
            [[[url]], "BadRequest", /takes a URL string/],
            [[`https://data.example/${"x".repeat(CELL_FETCH_URL_MAX)}`], "BadRequest", /longer than 4096/],
            [["file:///etc/passwd"], "Denied", /only http\(s\)/],
        ];
        for (const [args, code, re] of rows) {
            const a = await outcome(fetchCall(r.ctx(), args));
            assert.equal(a.code, code, `${JSON.stringify(args).slice(0, 80)}: ${JSON.stringify(a)}`);
            assert.match(a.message, re);
        }
        assert.equal(cards(r.runId), 0);
        assert.deepEqual(requests.slice(before), []);
    } finally { r.close(); }
});

// --- what crosses: the budget, the safelist, the cache and the scrub ---

test("an answer larger than the code's remaining budget is refused as OverBudget and does not cross", async () => {
    const r = run();
    const url = served("budget.csv", "z".repeat(4000));
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-budget" });
    const { w, call } = wire(r);
    try {
        wireClient(w.handle).budget.left = 20;
        const a = await call([url]);
        assert.equal(a.error?.code, "OverBudget", JSON.stringify(a).slice(0, 300));
        assert.equal(a.value, undefined, "the answer does not cross");
    } finally { w.close(); P.removePolicy(pol.id); r.close(); }
});

test("a cell whose time limit leaves no room to wait is refused with no card and no request", async () => {
    const r = run();
    const url = served("deadline.csv");
    const before = requests.length;
    try {
        const a = await outcome(fetchCall(r.ctx({ deadline: { at: Date.now() - 1000, limitMs: 1000 } }), [url]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /time limit/);
        assert.equal(cards(r.runId), 0);
        assert.deepEqual(requests.slice(before), []);
    } finally { r.close(); }
});

test("only the safelisted response headers cross: cookies, challenges and an authorization header do not", async () => {
    const r = run();
    const url = served("hdr.json", "{\"a\":1}", "application/json");
    bodies.set(url, { body: "{\"a\":1}", type: "application/json", headers: { "set-cookie": "sid=s3cret; HttpOnly", "www-authenticate": "Bearer realm=\"x\"", "x-api-key": "k-hdr-123", authorization: "Bearer t0k", etag: "\"v1\"" } });
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-hdr" });
    const { w, call } = wire(r);
    try {
        const a = await call([url]);
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.deepEqual(a.value.headers, { etag: "\"v1\"" });
        for (const leak of ["s3cret", "realm=", "k-hdr-123", "t0k"]) assert.ok(!JSON.stringify(a).includes(leak), `${leak} does not cross`);
    } finally { w.close(); P.removePolicy(pol.id); r.close(); }
});

test("a read-only client reads the run's fetch cache only: a miss and an html read are Asks, with no request", async () => {
    const r = run();
    const url = served("ro.csv");
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-ro" });
    const { w, call } = wire(r, "readonly");
    try {
        assert.equal((await outcome(fetchCall(r.ctx(), [url]))).value?.status, 200, "positive control: the run fetched it");
        const before = requests.length;
        const hit = await call([url]);
        assert.equal(hit.value?.text, "a,b\n1,2\n");
        const miss = await call([served("ro-miss.csv")]);
        assert.equal(miss.error?.code, "Asks", JSON.stringify(miss));
        const html = await call([url, { format: "html" }]);
        assert.equal(html.error?.code, "Asks", "only the default format is cached");
        assert.deepEqual(requests.slice(before), [], "no egress from the read-only client");
    } finally { w.close(); P.removePolicy(pol.id); r.close(); }
});

test("an error reaches the cell scrubbed of the server URL, API key and model filter; a policy is named by its label alone", async () => {
    const r = run();
    Object.assign(SYNC, { chatUrl: "https://owui.secret.example", apiKey: "sk-scrubme-0123456789", modelFilter: "secret-.*-xyz" });
    const denied = `https://data.example/q?key=${SYNC.apiKey}&m=${SYNC.modelFilter}`;
    const failed = "https://owui.secret.example/api/v1/files?m=secret-.*-xyz";
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(denied)}`, label: "no-key-urls" });
    const allow = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(failed)}`, label: "allow-server" });
    const { w, call } = wire(r);
    try {
        const a = await call([denied]);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.match(a.error.message, /refused by a policy \(no-key-urls\)$/);
        assert.ok(!a.error.message.includes(String(deny.id)), "not the policy's id");
        const b = await call([failed]);
        assert.ok(b.error, JSON.stringify(b));
        for (const leak of ["owui.secret.example", SYNC.apiKey, "secret-.*-xyz"]) assert.ok(!b.error.message.includes(leak), `${leak} is scrubbed: ${b.error.message}`);
        const all = JSON.stringify(a) + JSON.stringify(b);
        for (const leak of [SYNC.apiKey, "owui.secret.example", "secret-.*-xyz"]) assert.ok(!all.includes(leak), `${leak} does not cross`);
        assert.equal(cards(r.runId), 0, "a covered or refused URL raises no card");
    } finally { w.close(); P.removePolicy(deny.id); P.removePolicy(allow.id); delete SYNC.chatUrl; delete SYNC.apiKey; delete SYNC.modelFilter; r.close(); }
});

test("a page script cannot spend the run's approval: the page's own ml.fetch is judged on the page's consents, not the run's", async () => {
    const r = run();
    const url = served("share/target");
    grantRunFetch(r.runId, url, false);
    const before = requests.length;
    try {
        const page = await fetchUrlFor({ url }, { tabId: 3, frameUrl: TAB, tabUrl: TAB, untrusted: true, disclose: true });
        assert.match(page.error ?? "", /hasn't been approved/, JSON.stringify(page));
        assert.deepEqual(requests.slice(before), []);
    } finally { r.close(); }
});

test("an approved fetch fills the run's cache under the URL asked; the answer itself carries no table, value key or negotiation", async () => {
    const r = run();
    const url = served("cross.csv", "region,total\nnorth,12\n", "text/csv");
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-cross" });
    const { w, call } = wire(r);
    try {
        const a = await call([url]);
        assert.equal(a.value?.text, "region,total\nnorth,12\n", JSON.stringify(a).slice(0, 300));
        for (const k of ["table", "valueKey", "negotiation", "live", "rendered", "bodyLines"]) assert.ok(!(k in (a.value ?? {})), `${k} does not cross`);
        assert.equal(workerFetchCached(r.runId, url)?.text, a.value.text, "cached under the URL asked");
    } finally { w.close(); P.removePolicy(pol.id); r.close(); }
});
