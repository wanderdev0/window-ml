// ml-fetch-wire.test.mjs — `ml.fetch` from code (src/sw/sw-ml-fetch.ts; docs/spec/ML_TABLE.md, "The member"): who has
// the member, what covers a URL with no ask (PF-1's narrow rule), what asks on the step, what is refused, and what crosses.
//
// The worker's modules under a mocked `chrome` and a mocked `fetch`: the core `fetchCall` called as the wire member calls
// it, and the member reached through `onMlCall` as the offscreen document reaches it. What a hostile page or value must not
// get from it is e4's red-team file.

import { test } from "node:test";
import assert from "node:assert/strict";

/** The stored settings `chrome.storage.sync` answers over the defaults: the scrub row sets a server URL and key. */
const SYNC = {};
/** A value the person registered as a secret (sw-secret-registry.ts): what a served body holds must reach code faked. */
const SECRET = "hunter2-correct-horse";
/** What `chrome.storage.local` holds: the secret registry, read once by the worker. */
const LOCAL = { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] };
/** The webRequest headers listeners `watchRedirects` registers: a redirect is played as Chrome reports it (sw-redirects.test.mjs). */
const hopListeners = [];
/** Redirects by URL: the URL's `Location`. */
const redirects = new Map();
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`,
        // The offscreen document's HTML-to-Markdown answer, as it gives one.
        sendMessage: async (m) => (m?.type === "HTML_TO_MD" ? { markdown: `md:${String(m.html).replace(/<[^>]+>/g, "").trim()}` } : undefined),
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    webRequest: { onHeadersReceived: { addListener: (fn) => hopListeners.push(fn) } },
    storage: {
        local: {
            get: async (k) => {
                if (typeof k === "string") return k in LOCAL ? { [k]: LOCAL[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in LOCAL ? LOCAL[x] : d]));
            },
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
/** Every request the worker made, by URL; `bodies` answers them. */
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
    const b = bodies.get(url);
    if (b === undefined) return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
    // A real response names the URL it came from; a constructed one has none.
    const res = new Response(b.body, { status: 200, headers: { ...(b.headers ?? {}), "content-type": b.type ?? "text/plain" } });
    return Object.defineProperty(res, "url", { value: url });
};

const { fetchCall, fetchMemberFor, CELL_FETCH_URL_MAX } = await import("../src/sw/sw-ml-fetch.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { ensureRunState, grantRunOrigin, workerFetchCached, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
const P = await import("../src/sw/sw-policies.ts");
(await import("../src/sw/sw-redirects.ts")).watchRedirects();
await P.policiesReady;

const SEQ = 4;
const TAB = "https://site.example/report";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let n = 0;

/**
 * A run the worker built, with asks hosted and worker-tool state on a tab at {@link TAB}. `ctx(over)` is a caller as the
 * wire member builds it; `charged` holds what each answer was charged.
 */
function run({ running = () => true } = {}) {
    const runId = `fetch-run-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    workerRunsStarting.add(runId);
    ensureRunState(runId, 3, () => TAB);
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running, waitMs: 5000 });
    const charged = [];
    const ctx = (over = {}) => ({ runId, realm: "full", step: { seq: SEQ }, charge: (c) => charged.push(c), ...over });
    const close = () => { unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); dropWorkerTools(runId); };
    return { runId, ctx, charged, close };
}

/** Answer the next card this run raises: `approved`, or declined. Throws when none comes. */
async function answerCard(runId, approved) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved, source: "user" });
        await tick(5);
    }
    throw new Error("no card was raised");
}
/** The cards this run has raised on its step. */
const cards = (runId) => (stepAsks(runId, SEQ) ?? []).length;
/** Call and capture the WireError as `{ code, message }`. */
const outcome = (p) => p.then((value) => ({ value }), (e) => ({ code: e.code, message: e.message }));
/** A URL with a body, unique to the test. */
const served = (path, body = "a,b\n1,2\n", type) => { const url = `https://data.example/${path}`; bodies.set(url, { body, type }); return url; };

// --- an approved cell: a URL not covered asks once on the step, and the approval is the run's ---

test("an uncovered URL raises one card on the step; approved, it is fetched, and a second call fetches with no card", async () => {
    const r = run();
    try {
        const url = served("once.csv");
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, true);
        const a = await p;
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.equal(a.value.text, "a,b\n1,2\n");
        assert.equal(cards(r.runId), 1, "one card");
        const again = await outcome(fetchCall(r.ctx(), [url]));
        assert.equal(again.value?.status, 200);
        assert.equal(cards(r.runId), 1, "the approval covers the next call: no second card");
        assert.equal(requests.filter((u) => u === url).length, 2, "each call is a request: the approval is reused, not the body");
    } finally { r.close(); }
});

test("a declined card refuses the call with Denied, and no request is made", async () => {
    const r = run();
    try {
        const url = served("declined.csv");
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, false);
        const a = await p;
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /declined/);
        assert.ok(!requests.includes(url), "nothing was requested");
    } finally { r.close(); }
});

test("code with no step to ask on is refused, never asked, and nothing is requested", async () => {
    const r = run();
    try {
        const url = served("nostep.csv");
        const a = await outcome(fetchCall(r.ctx({ step: undefined }), [url]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /no step to ask on/);
        assert.equal(cards(r.runId), 0);
        assert.ok(!requests.includes(url));
    } finally { r.close(); }
});

test("a card approved after its step ended fetches nothing; the code is refused with the raise-time note (the shape of e3's F2)", async () => {
    let live = true;
    const r = run({ running: () => live });
    try {
        const url = served("late.csv");
        const p = outcome(fetchCall(r.ctx(), [url]));
        for (let i = 0; i < 400 && !cards(r.runId); i++) await tick(5);
        assert.equal(cards(r.runId), 1, "positive control: the card was raised while the step ran");
        live = false;
        await answerCard(r.runId, true);
        const a = await p;
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /not approved \(no step of this run is running under that seq\)$/);
        assert.ok(!requests.includes(url), "the URL was requested after its step ended");
        assert.deepEqual(stepAsks(r.runId, SEQ).map((x) => x.state), ["ended"]);
    } finally { r.close(); }
});

// --- what covers a fetch from code: the exact URL, or the person's own allow policy; nothing wider ---

test("an origin grant alone does not cover a fetch from code: it asks", async () => {
    const r = run();
    try {
        const url = served("origin-granted.csv");
        assert.equal(grantRunOrigin(r.runId, "https://data.example"), true, "positive control: the grant took");
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, false);
        assert.equal((await p).code, "Denied");
        assert.equal(cards(r.runId), 1, "a card, though the origin is granted");
        assert.ok(!requests.includes(url));
    } finally { r.close(); }
});

test("the page the run is on is not free to code: a URL on its origin asks", async () => {
    const r = run();
    const url = "https://site.example/data.csv";
    bodies.set(url, { body: "x\n1\n" });
    try {
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, false);
        assert.equal((await p).code, "Denied");
        assert.equal(cards(r.runId), 1);
        assert.ok(!requests.includes(url));
    } finally { r.close(); }
});

test("an approval for one URL covers that URL only: another path on the same origin asks", async () => {
    const r = run();
    try {
        const a = served("exact-a.csv"), b = served("exact-b.csv");
        const p = outcome(fetchCall(r.ctx(), [a]));
        await answerCard(r.runId, true);
        assert.equal((await p).value?.status, 200);
        const q = outcome(fetchCall(r.ctx(), [b]));
        await answerCard(r.runId, false);
        assert.equal((await q).code, "Denied");
        assert.equal(cards(r.runId), 2);
    } finally { r.close(); }
});

test("the person's own allow policy covers a URL with no card", async () => {
    const r = run();
    const url = served("allowed.csv");
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-one" });
    try {
        const a = await outcome(fetchCall(r.ctx(), [url]));
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.equal(cards(r.runId), 0);
    } finally { P.removePolicy(pol.id); r.close(); }
});

test("a deny policy refuses with no card and no request, even for a URL the person approved", async () => {
    const r = run();
    const url = served("denied.csv");
    const p0 = outcome(fetchCall(r.ctx(), [url]));
    await answerCard(r.runId, true);
    assert.equal((await p0).value?.status, 200, "positive control: approved and fetched");
    const before = requests.filter((u) => u === url).length;
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "no-data" });
    try {
        const a = await outcome(fetchCall(r.ctx(), [url]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /refused by a policy \(no-data\)/);
        assert.equal(cards(r.runId), 1, "no new card");
        assert.equal(requests.filter((u) => u === url).length, before, "no request");
    } finally { P.removePolicy(pol.id); r.close(); }
});

test("an ask policy asks on every call, even for a URL the person approved, and an allowed card fetches once", async () => {
    const r = run();
    const url = served("ask-policy.csv");
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "ask", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "ask-me" });
    try {
        for (let i = 1; i <= 2; i++) {
            const p = outcome(fetchCall(r.ctx(), [url]));
            await answerCard(r.runId, true);
            assert.equal((await p).value?.status, 200);
            assert.equal(cards(r.runId), i, `card ${i}`);
        }
    } finally { P.removePolicy(pol.id); r.close(); }
});

// --- what a call may name: a plain fetch of an absolute http(s) URL, and only `format` ---

test("credentials, rendered and fresh are Absent; another option, a relative URL, a non-string and an overlong URL are BadRequest; file: is Denied; none requests", async () => {
    const r = run();
    try {
        const url = served("opts.csv");
        const rows = [
            [[url, { credentials: true }], "Absent", /credentialed fetch needs its own approval/],
            [[url, { rendered: true }], "Absent", /rendered fetch/],
            [[url, { fresh: true }], "Absent", /fresh fetch/],
            [[url, { method: "POST" }], "BadRequest", /no option "method"/],
            [[url, { format: "pdf" }], "BadRequest", /format is/],
            [["/data.csv"], "BadRequest", /give the full URL/],
            [[42], "BadRequest", /a URL string/],
            [[`https://data.example/${"x".repeat(CELL_FETCH_URL_MAX)}`], "BadRequest", /longer than 4096/],
            [["file:///etc/passwd"], "Denied", /only http\(s\)/],
            [["chrome-extension://test/offscreen.html"], "Denied", /only http\(s\)/],
        ];
        for (const [args, code, re] of rows) {
            const a = await outcome(fetchCall(r.ctx(), args));
            assert.equal(a.code, code, `${JSON.stringify(args).slice(0, 80)}: ${JSON.stringify(a)}`);
            assert.match(a.message, re);
        }
        assert.equal(cards(r.runId), 0);
        assert.ok(!requests.includes(url), "nothing was requested");
    } finally { r.close(); }
});

test("the URL limit is inclusive: a URL of exactly 4,096 characters is fetched, and one of 4,097 is BadRequest", async () => {
    const r = run();
    const base = "https://data.example/";
    const at = served("x".repeat(CELL_FETCH_URL_MAX - base.length));
    const over = `${at}x`;
    assert.equal(at.length, 4096); assert.equal(over.length, 4097);
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url.length >= 4096`, label: "allow-long" });
    try {
        const a = await outcome(fetchCall(r.ctx(), [at]));
        assert.equal(a.value?.status, 200, JSON.stringify(a).slice(0, 300));
        const b = await outcome(fetchCall(r.ctx(), [over]));
        assert.equal(b.code, "BadRequest", JSON.stringify(b).slice(0, 300));
        assert.match(b.message, /longer than 4096/);
        assert.ok(!requests.includes(over), "the overlong URL is never requested");
        assert.equal(cards(r.runId), 0);
    } finally { P.removePolicy(pol.id); r.close(); }
});

// --- what crosses, what is charged, and the run's fetch cache ---

test("the answer is the result's own fields, never a table or a value key; it is charged its size and fills the run's fetch cache", async () => {
    const r = run();
    try {
        const url = served("cross.csv", "region,total\nnorth,12\n", "text/csv");
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, true);
        const a = (await p).value;
        assert.deepEqual(Object.keys(a).filter((k) => ["table", "valueKey", "negotiation", "live", "rendered", "bodyLines"].includes(k)), []);
        assert.equal(a.text, "region,total\nnorth,12\n");
        assert.equal(r.charged.at(-1), JSON.stringify(a).length, "charged the answer's size");
        assert.equal(workerFetchCached(r.runId, url)?.text, a.text, "the run's fetch cache holds it, for ml.table(url)");
    } finally { r.close(); }
});

test("only the safelisted response headers reach the cell's dict: set-cookie, www-authenticate and a custom x- header do not", async () => {
    const r = run();
    const url = "https://data.example/hdr.json";
    bodies.set(url, { body: "{\"a\":1}", type: "application/json", headers: { "set-cookie": "sid=s3cret; HttpOnly", "www-authenticate": "Bearer realm=\"x\"", "x-api-key": "k-hdr-123", authorization: "Bearer t0k", etag: "\"v1\"", link: "<https://data.example/hdr.json?p=2>; rel=\"next\"", "cache-control": "no-store" } });
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-hdr" });
    const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    try {
        const a = await new Promise((res) => onMlCall({ type: "ML_CALL", client: own.handle, run: r.runId, seq: 1, call: "fetch", args: [url] }, OFFSCREEN, res));
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.deepEqual(a.value.headers, { etag: "\"v1\"", link: "<https://data.example/hdr.json?p=2>; rel=\"next\"", cacheControl: "no-store" }, "the safelist's fields alone, as safeResponseHeaders names them");
        const all = JSON.stringify(a);
        for (const leak of ["s3cret", "realm=", "k-hdr-123", "t0k"]) assert.ok(!all.includes(leak), `${leak} does not cross`);
    } finally { own.close(); P.removePolicy(pol.id); r.close(); }
});

// --- a read-only client reads the run's fetch cache and never egresses ---

test("a read-only caller answers from the run's fetch cache, and a miss is Asks with no card and no request", async () => {
    const r = run();
    try {
        const url = served("ro.csv");
        const p = outcome(fetchCall(r.ctx(), [url]));
        await answerCard(r.runId, true);
        await p;
        const before = requests.length;
        const hit = await outcome(fetchCall(r.ctx({ realm: "readonly" }), [url]));
        assert.equal(hit.value?.text, "a,b\n1,2\n");
        const miss = await outcome(fetchCall(r.ctx({ realm: "readonly" }), [served("ro-miss.csv")]));
        assert.equal(miss.code, "Asks", JSON.stringify(miss));
        const html = await outcome(fetchCall(r.ctx({ realm: "readonly" }), [url, { format: "html" }]));
        assert.equal(html.code, "Asks", "only the default format is cached");
        assert.equal(requests.length, before, "no request");
        assert.equal(cards(r.runId), 1, "no card beyond the one that approved it");
    } finally { r.close(); }
});

// --- who has the member: a client of a run the worker built, through the wire ---

test("a wire client of a run the worker built reaches fetch; a client of a run the worker did not build finds it Absent", async () => {
    const r = run();
    const url = served("wire.csv");
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-wire" });
    const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
    const call = (w, runId) => new Promise((res) => onMlCall({ type: "ML_CALL", client: w.handle, run: runId, seq: 1, call: "fetch", args: [url] }, OFFSCREEN, res));
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    const other = openWireClient({ from: { kind: "offscreen" }, run: "not-a-worker-run", realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    try {
        const a = await call(own, r.runId);
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        const b = await call(other, "not-a-worker-run");
        assert.equal(b.error?.code, "Absent", JSON.stringify(b));
        assert.equal(fetchMemberFor({ run: null, realm: "full", budget: { left: 1 } }, () => {}), undefined, "a client with no run has none");
    } finally { own.close(); other.close(); P.removePolicy(pol.id); r.close(); }
});

test("an uncovered URL through the wire member asks on the client's step, and the client's deadline ends the card before the kill", async () => {
    const r = run();
    const url = served("wire-ask.csv");
    const { deadlineNote, ASK_DEADLINE_MARGIN_MS } = await import("../src/sw/sw-asks.ts");
    const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
    const limitMs = 30_000;
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } }, deadline: { at: Date.now() + ASK_DEADLINE_MARGIN_MS + 300, limitMs } });
    try {
        const t0 = Date.now();
        const a = await new Promise((res) => onMlCall({ type: "ML_CALL", client: own.handle, run: r.runId, seq: 1, call: "fetch", args: [url] }, OFFSCREEN, res));
        assert.equal(cards(r.runId), 1, `a card on the client's step: ${JSON.stringify(a)}`);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(a.error.message.includes(deadlineNote(limitMs, true)), `ended by the deadline, not the run's wait: ${a.error.message}`);
        assert.ok(Date.now() - t0 < 3000, "before the run's own wait would have ended it");
        assert.ok(!requests.includes(url), "nothing was requested");
    } finally { own.close(); r.close(); }
});

test("a registered value in a fetched body reaches code as the session's fake through the wire member", async () => {
    const r = run();
    const url = served("secret.txt", `user=admin\npass=${SECRET}\n`);
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-secret" });
    const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    try {
        const a = await new Promise((res) => onMlCall({ type: "ML_CALL", client: own.handle, run: r.runId, seq: 1, call: "fetch", args: [url] }, OFFSCREEN, res));
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.ok(!JSON.stringify(a).includes(SECRET), "the registered value does not cross");
        assert.match(a.value.text, new RegExp(`^user=admin\\npass=RDCT[A-Za-z0-9]{${SECRET.length - 4}}\\n$`), "the session's fake, its length, in its place");
    } finally { own.close(); P.removePolicy(pol.id); r.close(); }
});

// --- what an error carries to code: scrubbed as every wire answer is (sw-scrub.ts `forPage`) ---

test("an error naming the server URL or the API key reaches code scrubbed: a refused URL, and a failed request's message; a policy is named by its label alone", async () => {
    const r = run();
    Object.assign(SYNC, { chatUrl: "https://owui.secret.example", apiKey: "sk-scrubme-0123456789" });
    const denied = `https://data.example/q?key=${SYNC.apiKey}`;
    const failed = "https://owui.secret.example/api/v1/files";
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(denied)}`, label: "no-key-urls" });
    const allow = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(failed)}`, label: "allow-server" });
    const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    const call = (url) => new Promise((res) => onMlCall({ type: "ML_CALL", client: own.handle, run: r.runId, seq: 1, call: "fetch", args: [url] }, OFFSCREEN, res));
    try {
        const a = await call(denied);
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.ok(!a.error.message.includes(SYNC.apiKey), `the key is scrubbed: ${a.error.message}`);
        assert.match(a.error.message, /refused by a policy \(no-key-urls\)$/, "the policy's label, as fetch_url names it, and nothing else of it");
        assert.ok(!a.error.message.includes(String(deny.id)), "not the policy's id");
        const b = await call(failed);
        assert.ok(b.error, JSON.stringify(b));
        assert.ok(!b.error.message.includes("owui.secret.example"), `the server URL is scrubbed: ${b.error.message}`);
        assert.ok(!b.error.message.includes(SYNC.apiKey), `the key is scrubbed: ${b.error.message}`);
        assert.equal(cards(r.runId), 0, "a covered or refused URL raises no card");
    } finally { own.close(); P.removePolicy(deny.id); P.removePolicy(allow.id); delete SYNC.chatUrl; delete SYNC.apiKey; r.close(); }
});

test("a policy's label in a fetch refusal shows a registered value as a bare marker, with neither the value nor its name", async () => {
    const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
    const r = run(), url = "https://data.example/bare", value = "hunter2-correct-horse";
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(url)}`, label: `say "no" to ${value}` });
    const own = openWireClient({ from: { kind: "offscreen" }, run: r.runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    _setRegistryForTest([{ name: "DB_PASS", value }]);
    try {
        const a = await new Promise((res) => onMlCall({ type: "ML_CALL", client: own.handle, run: r.runId, seq: 1, call: "fetch", args: [url] }, { id: "test", url: "chrome-extension://test/offscreen.html" }, res));
        assert.equal(a.error?.code, "Denied", JSON.stringify(a));
        assert.equal(a.error.message, `ml.fetch(${JSON.stringify(url)}) is refused by a policy (say 'no' to [REDACTED])`);
    } finally { _setRegistryForTest([]); own.close(); P.removePolicy(deny.id); r.close(); }
});

// --- a redirect: every hop is judged by the cell's rule alone, with no same-site pass; an uncovered hop is refused, naming its target ---

/**
 * A covered start URL (the person's allow policy for exactly it) that redirects to `to`, fetched from code.
 * @returns the outcome, the URLs requested, and a cleanup
 */
async function hopFrom(r, name, to, more = []) {
    const start = `https://data.example/${name}/start`;
    redirects.set(start, to);
    const pols = [P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(start)}`, label: `allow-${name}` }), ...more];
    const before = requests.length;
    const o = await outcome(fetchCall(r.ctx(), [start]));
    return { start, o, asked: requests.slice(before), done: () => { for (const p of pols) P.removePolicy(p.id); redirects.delete(start); } };
}
/** The refusal a hop to `to` gets: Denied, naming the target and how to ask for it. */
function assertHopRefused(h, to) {
    assert.equal(h.o.code, "Denied", JSON.stringify(h.o));
    assert.ok(h.o.message.includes(`redirected to ${JSON.stringify(to)}, which is not covered`), h.o.message);
    assert.ok(h.o.message.includes(`Call ml.fetch(${JSON.stringify(to)}) to ask for it.`), h.o.message);
    assert.deepEqual(h.asked, [h.start], "the hop's target is never requested");
}

test("a same-site hop to a URL not approved is refused, naming it, with no card; ml.fetch on that URL then asks for it", async () => {
    const r = run();
    const to = served("hop-same/b");
    const h = await hopFrom(r, "hop-same", to);
    try {
        assertHopRefused(h, to);
        assert.equal(cards(r.runId), 0, "no ask mid-chain");
        const p = outcome(fetchCall(r.ctx(), [to]));
        await answerCard(r.runId, true);
        assert.equal((await p).value?.status, 200, "asked on its own call, then fetched");
    } finally { h.done(); r.close(); }
});

test("a hop to a URL under a deny policy is refused and never requested", async () => {
    const r = run();
    const to = served("hop-deny/secret");
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(to)}`, label: "deny-hop" });
    const h = await hopFrom(r, "hop-deny", to, [deny]);
    try { assertHopRefused(h, to); assert.equal(cards(r.runId), 0); } finally { h.done(); r.close(); }
});

test("a hop to a URL under an ask policy is refused, not asked mid-chain, even when the person approved that URL in this run", async () => {
    const r = run();
    const to = served("hop-ask/b");
    const ask = P.addGlobalPolicy({ consumer: "fetch", effect: "ask", source: `(c) => c.url === ${JSON.stringify(to)}`, label: "ask-hop" });
    const { grantRunFetch } = await import("../src/sw/worker-tools.ts");
    grantRunFetch(r.runId, to, false);
    const h = await hopFrom(r, "hop-ask", to, [ask]);
    try { assertHopRefused(h, to); assert.equal(cards(r.runId), 0); } finally { h.done(); r.close(); }
});

test("a hop to a subdomain, and a hop to another site, are refused, even when the run holds a grant for that origin", async () => {
    const r = run();
    const sub = "https://private.data.example/x";
    const other = "https://other.example/x";
    bodies.set(sub, { body: "private" }); bodies.set(other, { body: "other" });
    grantRunOrigin(r.runId, "https://private.data.example");
    const h1 = await hopFrom(r, "hop-sub", sub);
    const h2 = await hopFrom(r, "hop-other", other);
    try { assertHopRefused(h1, sub); assertHopRefused(h2, other); assert.equal(cards(r.runId), 0); } finally { h1.done(); h2.done(); r.close(); }
});

test("a hop to a covered URL is followed; the answer names the landing URL and is cached under the URL asked, not the landing one", async () => {
    const r = run();
    const to = served("hop-ok/landing", "x,y\n1,2\n", "text/csv");
    const allow = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(to)}`, label: "allow-landing" });
    const h = await hopFrom(r, "hop-ok", to, [allow]);
    try {
        assert.equal(h.o.value?.status, 200, JSON.stringify(h.o));
        assert.equal(h.o.value.url, to, "the answer's url is where the body came from");
        assert.equal(h.o.value.redirected, true);
        assert.deepEqual(h.asked, [h.start, to]);
        assert.equal(workerFetchCached(r.runId, h.start)?.text, "x,y\n1,2\n", "cached under the URL asked: ml.table(<that url>) reads it");
        assert.equal(workerFetchCached(r.runId, to), undefined, "not under the landing URL");
    } finally { h.done(); r.close(); }
});

test("a URL approved on this call's card that redirects to an uncovered URL is refused, naming it; the target is never requested", async () => {
    const r = run();
    const start = "https://data.example/hop-asked/start";
    const to = served("hop-asked/b");
    redirects.set(start, to);
    try {
        const before = requests.length;
        const p = outcome(fetchCall(r.ctx(), [start]));
        await answerCard(r.runId, true);
        const o = await p;
        assert.equal(cards(r.runId), 1, "one card, for the URL asked");
        assertHopRefused({ o, start, asked: requests.slice(before) }, to);
    } finally { redirects.delete(start); r.close(); }
});

// --- a URL written in a non-canonical spelling: judged, approved and cached as the browser requests it, and a deny or an ask written for the spelling still matches ---

/** A spelling of {@link CANON} the browser requests as CANON: `new URL` removes the dot segment. */
const SPELLED = "https://data.example/reports/./secret.csv";
const CANON = "https://data.example/reports/secret.csv";
bodies.set(CANON, { body: "k,v\n1,2\n" });

test("a deny policy written against a non-canonical spelling refuses that spelling with no card and no request", async () => {
    const r = run();
    assert.equal(new URL(SPELLED).href, CANON, "positive control: the spelling is CANON's");
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(SPELLED)}`, label: "deny-spelled" });
    const before = requests.length;
    try {
        const a = await outcome(fetchCall(r.ctx(), [SPELLED]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /refused by a policy \(deny-spelled\)/);
        assert.equal(cards(r.runId), 0, "no card");
        assert.deepEqual(requests.slice(before), [], "no request");
    } finally { P.removePolicy(deny.id); r.close(); }
});

test("an ask policy written against a non-canonical spelling asks on each call by it, though the canonical URL is approved in the run", async () => {
    const r = run();
    const { grantRunFetch } = await import("../src/sw/worker-tools.ts");
    grantRunFetch(r.runId, CANON, false);
    const ask = P.addGlobalPolicy({ consumer: "fetch", effect: "ask", source: `(c) => c.url === ${JSON.stringify(SPELLED)}`, label: "ask-spelled" });
    try {
        for (let i = 1; i <= 2; i++) {
            const p = outcome(fetchCall(r.ctx(), [SPELLED]));
            await answerCard(r.runId, true);
            assert.equal((await p).value?.status, 200);
            assert.equal(cards(r.runId), i, `card ${i}`);
        }
    } finally { P.removePolicy(ask.id); r.close(); }
});

test("a fetch by a non-canonical spelling requests the canonical URL and is cached under it, so ml.table(<canonical>) finds it", async () => {
    const r = run();
    const before = requests.length;
    try {
        const p = outcome(fetchCall(r.ctx(), [SPELLED]));
        await answerCard(r.runId, true);
        const a = await p;
        assert.equal(a.value?.status, 200, JSON.stringify(a));
        assert.deepEqual(requests.slice(before), [CANON], "the browser's spelling is what is requested");
        assert.equal(workerFetchCached(r.runId, CANON)?.text, "k,v\n1,2\n", "cached under the canonical URL");
    } finally { r.close(); }
});

// --- an HTML answer on the cell path carries its Markdown ---

test("an HTML answer carries `markdown`, distilled by the offscreen document, beside the raw `text`", async () => {
    const r = run();
    const url = served("page.html", "<html><body><h1>Title</h1></body></html>", "text/html");
    const allow = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: "allow-html" });
    try {
        const a = (await outcome(fetchCall(r.ctx(), [url]))).value;
        assert.equal(a?.type, "html", JSON.stringify(a));
        assert.equal(a.markdown, "md:Title");
        assert.ok(a.text.includes("<h1>Title</h1>"), "the raw text is kept");
    } finally { P.removePolicy(allow.id); r.close(); }
});

// --- no Markdown twin on the cell path: only the URL asked is requested, and `markdown` is its own body converted ---

/**
 * An approved HTML page fetched from code: `html` is its body; `extra` serves other URLs. Each row uses its own origin,
 * since the worker remembers an origin with no `.md` sibling for its lifetime.
 * @returns the answer and every URL requested for it
 */
async function twinCase(host, html, extra = {}) {
    const r = run();
    const url = `https://${host}/guide`;
    bodies.set(url, { body: html, type: "text/html" });
    for (const [u, b] of Object.entries(extra)) bodies.set(u, b);
    const allow = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(url)}`, label: `allow-${host}` });
    const before = requests.length;
    try {
        const o = await outcome(fetchCall(r.ctx(), [url]));
        return { url, o, asked: requests.slice(before) };
    } finally { P.removePolicy(allow.id); r.close(); }
}
/** A whole HTML document: a bare fragment can pass rung 1 as Markdown, and the later rungs would never be reached. */
const PAGE = "<!doctype html><html><head><title>Guide</title></head><body><h1>Guide</h1><p>Body text. </p></body></html>";
/** The answer is the asked page's own body converted: no Denied, no redirect, and the asked URL the only request. */
function assertOwnBody(c) {
    assert.ok(c.o.value, `answered, not refused: ${JSON.stringify(c.o)}`);
    assert.equal(c.o.value.url, c.url);
    assert.ok(!c.o.value.redirected, "no redirect is reported");
    assert.match(c.o.value.markdown ?? "", /^md:.*Guide/, "the asked body, converted by the offscreen document");
    assert.doesNotMatch(c.o.value.markdown, /twin|private|elsewhere/, "no twin's text");
    assert.deepEqual(c.asked, [c.url], "the only URL requested is the one asked");
}

test("a page with a sibling .md: the sibling is not requested, and the page's own body is converted", async () => {
    assertOwnBody(await twinCase("twin-sib.example", PAGE, { "https://twin-sib.example/guide.md": { body: "# twin", type: "text/markdown" } }));
});

test("a page declaring a same-site Markdown alternate: the alternate is not requested", async () => {
    assertOwnBody(await twinCase("twin-decl.example", "<html><head><link rel=\"alternate\" type=\"text/markdown\" href=\"/private/notes.md\"></head><body><h1>Guide</h1></body></html>",
        { "https://twin-decl.example/private/notes.md": { body: "# private", type: "text/markdown" } }));
});

test("a page declaring a Markdown alternate on another origin: it is not requested", async () => {
    assertOwnBody(await twinCase("twin-x.example", "<html><head><link rel=\"alternate\" type=\"text/markdown\" href=\"https://elsewhere.example/n.md\"></head><body><h1>Guide</h1></body></html>",
        { "https://elsewhere.example/n.md": { body: "# elsewhere", type: "text/markdown" } }));
});

test("a page with no twin: no sibling is guessed at, and the page's own body is converted", async () => {
    assertOwnBody(await twinCase("twin-none.example", PAGE));
});

test("fetch_url's path still fetches a site's .md sibling, as before: the ladder is unchanged for every other caller", async () => {
    const { fetchUrlFor } = await import("../src/sw/sw-fetch-url.ts");
    const url = "https://twin-tool.example/guide";
    bodies.set(url, { body: PAGE, type: "text/html" });
    bodies.set("https://twin-tool.example/guide.md", { body: "# twin\n", type: "text/markdown" });
    const before = requests.length;
    const r = await fetchUrlFor({ url }, { untrusted: false, disclose: false });
    assert.ok(r.data, JSON.stringify(r));
    assert.deepEqual(requests.slice(before), [url, "https://twin-tool.example/guide.md"], "the sibling is requested");
    assert.equal(r.data.negotiation?.resolvedBy, "sibling");
});
