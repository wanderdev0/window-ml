// fetch-lease.test.mjs — mode 1 of docs/spec/ASYNC_CALLS.md on fetch_url: a worker-built run's fetch that outruns its lease
// detaches into a task that ends with its turn (sw-fetch-task.ts `leaseFetch`, worker-tools.ts `leasedFetchTool`). The lease
// and `expect_ms`, a Stop while attached, the judgement made at the call and at each hop, the late result's scrub, labels
// and pointer, the cancel, the 5 min cap and the turn's end (each aborting the request and closing a rendered tab), a tab
// that is covered or lost while the fetch is detached, and a page-built run's fetch_url, which is not leased.
//
// The real worker modules under a mocked `chrome` and a held `fetch`: a test releases (or never releases) each request, and
// the mock records the signal each request was given. The lease is shortened with the `__FETCH_LEASE_MS__` define, as a
// bench build does (set on globalThis before the module loads); the 150 s clamp and the 5 min cap run on mocked timers.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

globalThis.__FETCH_LEASE_MS__ = 150;
const LEASE = 150;
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const EXT_ORIGIN = "chrome-extension://test";
const SYNC = { chatUrl: "https://owui.secret.example/api/chat/completions", apiKey: "sk-scrubme-0123456789" };
/** What `chrome.storage.local` holds beyond nothing: the privacy switch. */
const LOCAL = {};
const session = {};
const hopListeners = [];
const removed = { tabs: [], windows: [], rules: [] };
const flush = () => new Promise((r) => setImmediate(r));
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `${EXT_ORIGIN}/${p}`,
        sendMessage: async (m) => (m?.type === "HTML_TO_MD" ? { markdown: `md:${String(m.html).replace(/<[^>]+>/g, "").trim()}` } : undefined),
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    permissions: { contains: async () => true },
    webRequest: {
        onHeadersReceived: { addListener: (fn) => hopListeners.push(fn) },
        onBeforeRedirect: { addListener() {}, removeListener() {} }, onCompleted: { addListener() {}, removeListener() {} }, onErrorOccurred: { addListener() {}, removeListener() {} },
    },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async (o) => { for (const id of o?.removeRuleIds ?? []) removed.rules.push(id); } },
    extension: { isAllowedIncognitoAccess: (cb) => cb(true) },
    storage: {
        local: { get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? LOCAL); return Object.fromEntries(keys.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]])); }, set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {
        create: async () => ({ id: 7 }), get: async () => ({ id: 7, status: "loading" }), update: async () => ({}), query: async () => [],
        remove: async (id) => { removed.tabs.push(id); },
        onUpdated: { addListener() {}, removeListener() {} },
    },
    windows: { create: async () => ({ id: 3, tabs: [{ id: 7 }] }), remove: async (id) => { removed.windows.push(id); } },
    scripting: { executeScript: async () => [{ result: 0 }] },
};

/** Every request the worker made: { url, signal }. */
const requests = [];
/** URL → what answers it: a function of the request's init, giving a Response (or a promise of one). */
const sites = new Map();
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    requests.push({ url, signal: init?.signal });
    const h = sites.get(url);
    if (!h) return Object.defineProperty(new Response("not here", { status: 404, headers: { "content-type": "text/plain" } }), "url", { value: url });
    return h(init, url);
};
/** A response with a body and a type, its `url` as the request's. */
const reply = (url, body, type = "text/plain") => Object.defineProperty(new Response(body, { status: 200, headers: { "content-type": type } }), "url", { value: url });
/** A request that stays in flight until the test releases it, and rejects with an AbortError when its signal aborts. */
function hold(url) {
    const h = { released: false, aborted: false, signal: undefined };
    let res, rej;
    const p = new Promise((a, b) => { res = a; rej = b; });
    h.release = (body = "ok", type) => { h.released = true; res(reply(url, body, type)); };
    h.redirect = (to) => {
        h.released = true;
        const d = { tabId: -1, statusCode: 302, url, initiator: new URL(`${EXT_ORIGIN}/`).origin, responseHeaders: [{ name: "Location", value: to }] };
        for (const fn of hopListeners) fn(d);
        res({ type: "opaqueredirect", ok: false, status: 0, url, headers: new Headers(), body: { cancel: async () => {} } });
    };
    sites.set(url, (init) => {
        h.signal = init?.signal;
        const stop = () => { h.aborted = true; rej(new DOMException("Aborted", "AbortError")); };
        if (init?.signal?.aborted) stop(); else init?.signal?.addEventListener("abort", stop, { once: true });
        return p;
    });
    return h;
}

const { buildWorkerTools, ensureRunState, grantRunFetch, dropWorkerTools, retabWorkerRun, noteRunFetchSeq, workerToolTexts } = await import("../src/sw/worker-tools.ts");
const { taskAction, endTurnTasks, closeTurnTasks, openTasks, endTasks, dropAllTaskMemory } = await import("../src/sw/sw-tasks.ts");
const { leaseFetch } = await import("../src/sw/sw-fetch-task.ts");
const { runInboxes, runControllers } = await import("../src/sw/sw-runs.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const FL = await import("../src/agent/fetch-lease.ts");
const { fetchTool } = await import("../src/ml/ml-tool-factories.ts");
const { forModel } = await import("../src/sw/sw-scrub.ts");
const { shownUrl } = await import("../src/sw/run-covered.ts");
const { __resetPrivacyCopy, privacyState } = await import("../src/sw/sw-privacy.ts");
const { NO_TAB } = await import("../src/sw/no-tab.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const P = await import("../src/sw/sw-policies.ts");
(await import("../src/sw/sw-redirects.ts")).watchRedirects();
await P.policiesReady;

const TAB = "https://site.example/report";
const TAB_ID = 3;
const TASK_ID = /^t[0-9a-f]{6}$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await wait(10); } };
const textOf = (r) => (typeof r === "string" ? r : r.content);
let n = 0;

/** A worker-built run on tab 3 with its fetch_url tool, a live turn's inbox and controller. `url(name)` is a fresh URL. */
function run(over = {}) {
    n++;
    const runId = `run-fl-${n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: TAB_ID, queue: [] });
    const tabUrl = over.tabUrl ?? (() => TAB);
    ensureRunState(runId, over.tabId ?? TAB_ID, tabUrl);
    openTasks(runId, () => {});
    const tool = buildWorkerTools(runId, over.tabId ?? TAB_ID, tabUrl, ["fetch_url"]).find((t) => t.name === "fetch_url");
    const policies = [];
    const r = {
        runId, ctl, tool,
        inbox: () => runInboxes.get(runId)?.queue ?? [],
        url: (name) => `https://data${n}.example/${name}`,
        /** Approve a URL as the host's gate would have: this run's own grant. */
        approve: (u, credentials = false) => grantRunFetch(runId, u, credentials),
        /** A person's allow policy for exactly `u`. */
        allow: (u) => { const p = P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: `(c) => c.url === ${JSON.stringify(u)}`, label: `allow-${n}` }); policies.push(p.id); return p; },
        log: () => runLog.forRun(runId),
        /** Tear the run down as a turn's end and a release do. */
        close: async () => { for (const id of policies) P.removePolicy(id); runControllers.delete(runId); await endTasks(runId); runInboxes.delete(runId); dropWorkerTools(runId); },
    };
    return r;
}
/** A held, approved fetch of a fresh URL, started: its in-flight promise too. */
function started(r, name, args = {}, how = "approve") {
    const u = r.url(name);
    const h = hold(u);
    if (how === "approve") r.approve(u, !!args.credentials);
    const p = r.tool.run({ url: u, ...args });
    return { u, h, p };
}
/** The task id a detached answer names. */
const idOf = (text) => /task (t[0-9a-f]{6})/.exec(text)?.[1];
/** The inbox's one task line, once it has arrived. */
async function arrived(r) { await until(() => r.inbox().length > 0); return r.inbox()[0]; }

// --- the lease: attached until it ends, detached past it ---

test("a fetch that finishes inside its lease returns its result: no task, no detached record", T, async () => {
    const r = run();
    const { h, p } = started(r, "fast");
    await wait(20);
    h.release("hello world");
    const out = await p;
    assert.match(textOf(out), /^Fetched https:\/\/data\d+\.example\/fast — HTTP 200, type: text\b/);
    assert.match(textOf(out), /hello world/);
    await wait(LEASE + 50);
    assert.deepEqual(r.inbox(), []);
    assert.ok(!(await r.log()).some((e) => e.subsystem === "fetch"), "no fetch record: it never detached");
    assert.equal(h.aborted, false);
    await r.close();
});

test("it detaches at the lease and not before; the answer names the task, and the result arrives later as a [task …] message", T, async () => {
    const r = run();
    const t0 = Date.now();
    const { h, p } = started(r, "slow");
    let early = null;
    void p.then((v) => { early = v; });
    await wait(LEASE / 2);
    assert.equal(early, null, "attached before the lease");
    const out = await p;
    const took = Date.now() - t0;
    assert.ok(took >= LEASE - 10, `detached after ${took} ms, the lease is ${LEASE}`);
    const id = idOf(out);
    assert.match(id, TASK_ID);
    assert.match(out, new RegExp(`^Detached: fetch_url detached as task ${id} after 0 s\\. It is cancelled when you answer.* No expect_ms was given, so the 0 s default applied and it is still running`));
    assert.match(out, new RegExp(`Its result arrives as a \\[task ${id} …\\] message\\.`));
    assert.match(out, /It is cancelled when you answer, or at 5 min if that comes first/);
    assert.equal(h.aborted, false, "detaching does not abort the request");
    h.release("late body");
    const item = await arrived(r);
    assert.equal(item.task, id);
    assert.match(item.text, new RegExp(`^\\[task ${id} done after \\d+ s: Fetched https://data\\d+\\.example/slow — HTTP 200, type: text`));
    assert.match(item.text, /late body/);
    await r.close();
});

test("a detached fetch_url task ends with the answer (turnBound), the clause the task tool's description gives it", T, async () => {
    const { turnTasksRunning } = await import("../src/sw/sw-tasks.ts");
    const r = run();
    const s = started(r, "bound", { expect_ms: 40 });
    assert.match(await s.p, /^Detached: fetch_url detached as task/);
    assert.ok(turnTasksRunning(r.runId), "a fetch_url task outlives the turn");
    assert.ok((await import("../src/tools/task-tool.ts")).taskTool((d) => d).description.includes("; an exec or fetch_url task ends with your answer."));
    s.h.release("x");
    await r.close();
});

test("expect_ms replaces the lease: a longer one holds the call attached past it, a shorter one detaches sooner", T, async () => {
    const r = run();
    const long = started(r, "long", { expect_ms: LEASE * 4 });
    let early = null;
    void long.p.then((v) => { early = v; });
    await wait(LEASE * 2);
    assert.equal(early, null, "still attached at twice the default lease");
    const out = await long.p;
    assert.match(out, /^Detached: .*You expected ~\d+ s and it is still running/);
    const short = started(r, "short", { expect_ms: 40 });
    const t0 = Date.now();
    const out2 = await short.p;
    assert.ok(Date.now() - t0 < LEASE, `detached after ${Date.now() - t0} ms, before the default lease`);
    assert.match(out2, /^Detached: fetch_url detached as task/);
    long.h.release("a"); short.h.release("b");
    await r.close();
});

test("expect_ms is clamped at 150 s: attached at 149 999 ms, detached at 150 000, and the text says what the clamp was", T, async () => {
    const r = run();
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
    try {
        const { h, p } = started(r, "clamp", { expect_ms: 10_000_000 });
        let out = null;
        void p.then((v) => { out = v; });
        mock.timers.tick(149_999);
        await flush(); await flush();
        assert.equal(out, null, "still attached 1 ms before the cap on a lease");
        mock.timers.tick(1);
        await flush(); await flush();
        assert.ok(typeof out === "string" && out.startsWith("Detached:"), `detached at 150 s: ${out}`);
        assert.match(out, /You expected ~10000 s, and a fetch runs attached for at most 150 s, so it is running as expected/);
        assert.match(out, /after 150 s\./);
        h.release("x");
    } finally { mock.timers.reset(); }
    await r.close();
});

test("a non-positive or non-numeric expect_ms is no estimate: the default lease applies", T, async () => {
    const r = run();
    for (const bad of [0, -5, "soon", null, NaN]) {
        const { h, p } = started(r, `bad${String(bad).replace(/\W/g, "")}`, { expect_ms: bad });
        const t0 = Date.now();
        const out = await p;
        assert.match(out, /No expect_ms was given/, `expect_ms ${String(bad)}`);
        assert.ok(Date.now() - t0 >= LEASE - 10);
        h.release("x");
    }
    await r.close();
});

test("a Stop while the fetch runs attached aborts the request and makes no task", T, async () => {
    const r = run();
    const { h, p } = started(r, "stop");
    await wait(20);
    r.ctl.abort();
    runControllers.delete(r.runId);
    runInboxes.delete(r.runId);
    const out = await p;
    assert.match(String(out), /^Error: /, "the aborted call answers as a failed fetch");
    assert.equal(h.aborted, true, "the request was aborted");
    await wait(LEASE + 60);
    assert.ok(!(await r.log()).some((e) => e.subsystem === "fetch" && e.kind === "detached"), "never detached");
    assert.doesNotMatch(String(await taskAction(r.runId, { op: "await", id: "t000000" })), /running/);
    await r.close();
});

test("a fetch that fails past its lease arrives as a failed task, its Error: text unchanged", T, async () => {
    const r = run();
    const u = r.url("boom");
    let rej;
    sites.set(u, () => new Promise((_, b) => { rej = b; }));
    r.approve(u);
    const id = idOf(await r.tool.run({ url: u }));
    rej(new TypeError("connect failed"));
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} failed after \\d+ s: Error: .*connect failed`));
    await r.close();
});

test("a fetch that gets an HTTP error past its lease is a DONE task, not a failed one: the server answered", T, async () => {
    const r = run();
    const u = r.url("missing");
    let res;
    sites.set(u, () => new Promise((a) => { res = a; }));
    r.approve(u);
    const id = idOf(await r.tool.run({ url: u }));
    res(Object.defineProperty(new Response("not here", { status: 404, headers: { "content-type": "text/plain" } }), "url", { value: u }));
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} done after \\d+ s: [\\s\\S]*HTTP 404`));
    await r.close();
});

// --- the records the task leaves ---

test("the run log has fetch/detached with the step seq, and fetch/cancelled on a cancel; the stored task row carries the step", T, async () => {
    const r = run();
    noteRunFetchSeq(r.runId, 17);
    const { p } = started(r, "logged");
    const out = await p;
    noteRunFetchSeq(r.runId, undefined);
    const id = idOf(out);
    const det = (await r.log()).find((e) => e.subsystem === "fetch" && e.kind === "detached");
    assert.ok(det, "fetch/detached recorded");
    assert.equal(det.reason, "default");
    assert.deepEqual({ seq: det.detail.seq, id: det.detail.id, leaseMs: det.detail.leaseMs }, { seq: 17, id, leaseMs: LEASE });
    await until(() => session[`ml_tasks:${r.runId}`]?.[0]?.step === 17);
    assert.equal(session[`ml_tasks:${r.runId}`][0].tool, "fetch_url");
    assert.equal(session[`ml_tasks:${r.runId}`][0].stopCost, "aborts-request");
    assert.match(String(await taskAction(r.runId, { op: "cancel", id })), new RegExp(`^task ${id}: ${FL.fetchCancelText()}`));
    const can = (await r.log()).find((e) => e.subsystem === "fetch" && e.kind === "cancelled");
    assert.ok(can, "fetch/cancelled recorded");
    assert.equal(can.reason, "asked");
    assert.equal(can.detail.id, id);
    await r.close();
});

test("an expect_ms detach is recorded as 'expected', with the figure", T, async () => {
    const r = run();
    const { p } = started(r, "expected", { expect_ms: 30 });
    await p;
    const det = (await r.log()).find((e) => e.subsystem === "fetch" && e.kind === "detached");
    assert.equal(det.reason, "expected");
    assert.equal(det.detail.expectMs, 30);
    assert.equal(det.detail.leaseMs, 30);
    await r.close();
});

// --- the judgement is made at the call ---

test("a URL no one approved is refused attached: no request, no task, whatever the lease", T, async () => {
    const r = run();
    const u = r.url("unapproved");
    const before = requests.length;
    const h = hold(u);
    const out = await r.tool.run({ url: u, expect_ms: 5 });
    assert.match(textOf(out), /^Error: Refused: ".*" hasn't been approved for fetching on this page/);
    assert.equal(requests.length, before, "nothing was requested");
    assert.equal(h.signal, undefined);
    await wait(LEASE + 50);
    assert.deepEqual(r.inbox(), []);
    assert.ok(!(await r.log()).some((e) => e.subsystem === "fetch"), "no task: the refusal came before any lease");
    await r.close();
});

test("a URL a deny policy covers is refused attached by that policy, with no request and no task", T, async () => {
    const r = run();
    const u = r.url("denied");
    hold(u);
    const pol = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(u)}`, label: "deny-lease-row" });
    // No grant: the host's gate withholds one from a denied URL, and the choke point refuses what nothing approved.
    const before = requests.length;
    try {
        const out = await r.tool.run({ url: u });
        assert.match(textOf(out), /^Error: Refused: ".*" hasn't been approved for fetching/, textOf(out));
        assert.equal(requests.length, before);
        await wait(LEASE + 50);
        assert.deepEqual(r.inbox(), []);
    } finally { P.removePolicy(pol.id); await r.close(); }
});

test("a policy-judged fetch is judged at the call: withdrawing the policy while it is detached neither aborts it nor re-judges it", T, async () => {
    const r = run();
    const u = r.url("policy");
    const h = hold(u);
    const pol = r.allow(u);
    const out = await r.tool.run({ url: u });
    const id = idOf(out);
    assert.match(id, TASK_ID, "detached: the policy allowed it at the call");
    assert.equal(P.removePolicy(pol.id), true);
    await wait(30);
    assert.equal(h.aborted, false, "removing the policy did not touch the request");
    h.release("policy body");
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} done after \\d+ s: Fetched ${u.replace(/[.]/g, "\\.")} — HTTP 200`));
    await r.close();
});

test("a deny policy added while the fetch is detached does not reach it either: the judgement was the call's", T, async () => {
    const r = run();
    const u = r.url("late-deny");
    const h = hold(u);
    r.allow(u);
    const out = await r.tool.run({ url: u });
    const id = idOf(out);
    const deny = P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: `(c) => c.url === ${JSON.stringify(u)}`, label: "deny-too-late" });
    try {
        h.release("delivered as an attached one would be");
        const item = await arrived(r);
        assert.match(item.text, new RegExp(`^\\[task ${id} done after`));
        assert.match(item.text, /delivered as an attached one would be/);
    } finally { P.removePolicy(deny.id); await r.close(); }
});

// --- a redirect hop that lands while detached is judged as it would be attached ---

test("a redirect to a URL the run may not fetch, landing while detached, is refused: the target is never requested", T, async () => {
    const r = run();
    const u = r.url("hop");
    const to = "https://elsewhere.example/loot";
    const h = hold(u);
    hold(to);
    r.approve(u);
    const out = await r.tool.run({ url: u });
    const id = idOf(out);
    assert.match(id, TASK_ID);
    const before = requests.length;
    h.redirect(to);
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} failed after \\d+ s: Error: Refused: ".*" redirected to "${to}", which hasn't been approved, so the redirect was not followed`));
    assert.ok(!requests.slice(before).some((q) => q.url === to), "the refused hop's target was never requested");
    await r.close();
});

test("the same hop to a URL the run may fetch is followed while detached, and its body is delivered", T, async () => {
    const r = run();
    const u = r.url("hop-ok");
    const to = r.url("hop-ok-target");
    const h = hold(u);
    sites.set(to, () => reply(to, "the landing body"));
    r.approve(u); r.approve(to);
    const out = await r.tool.run({ url: u });
    const id = idOf(out);
    h.redirect(to);
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} done after`));
    assert.match(item.text, /the landing body/);
    await r.close();
});

// --- the late result: the same scrub, label and pointer as an attached call's ---

test("a late result is scrubbed of the server URL and API key exactly as the attached result is scrubbed", T, async () => {
    const r = run();
    const body = `config: url=${SYNC.chatUrl} key=${SYNC.apiKey} end`;
    const u = r.url("secrets");
    const h = hold(u);
    r.approve(u);
    const out = await r.tool.run({ url: u });
    const id = idOf(out);
    h.release(body);
    const item = await arrived(r);
    assert.ok(!item.text.includes(SYNC.apiKey) && !item.text.includes("owui.secret.example"), item.text);
    // The attached call of the same URL, scrubbed as the host scrubs every result.
    sites.set(u, () => reply(u, body));
    r.approve(u);
    const attached = textOf(await r.tool.run({ url: u, expect_ms: 5000 }));
    assert.ok(attached.includes(SYNC.apiKey), "positive control: the tool's own text carries the secret until the host scrubs it");
    const scrubbed = (await forModel(attached)).text;
    assert.equal(item.text, `[task ${id} done after ${/after (\d+) s/.exec(item.text)[1]} s: ${scrubbed}]`);
    await r.close();
});

test("a late failure's text is scrubbed too", T, async () => {
    const r = run();
    const u = r.url("secret-error");
    let rej;
    sites.set(u, () => new Promise((_, b) => { rej = b; }));
    r.approve(u);
    const out = await r.tool.run({ url: u });
    rej(new TypeError(`connect failed: ${SYNC.chatUrl} (Bearer ${SYNC.apiKey})`));
    const item = await arrived(r);
    assert.match(item.text, /failed after/);
    assert.ok(!item.text.includes(SYNC.apiKey) && !item.text.includes("owui.secret.example"), item.text);
    assert.ok(idOf(out));
    await r.close();
});

const BIG_JSON = JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, name: `row ${i}` })));

test("a JSON body past its preview, arriving late, carries its whole and the json kind; a long text body carries its whole as text", T, async () => {
    const r = run();
    const u = r.url("big.json");
    const h = hold(u);
    r.approve(u);
    await r.tool.run({ url: u });
    h.release(BIG_JSON, "application/json");
    const item = await arrived(r);
    assert.equal(typeof item.value, "string", "the whole was kept");
    assert.ok(item.chars >= BIG_JSON.length - 50 && item.chars > item.text.length, `chars ${item.chars}`);
    assert.equal(item.kind, "json");
    const t = r.url("long.txt");
    const h2 = hold(t);
    r.approve(t);
    await r.tool.run({ url: t });
    h2.release("line of prose\n".repeat(600));
    await until(() => r.inbox().length > 1);
    const text = r.inbox()[1];
    assert.equal(typeof text.value, "string");
    assert.equal(text.kind, undefined, "a text body is a text pointer");
    await r.close();
});

/** One loop whose inbox yields `items`, and the token store it minted into; and the same for an attached fetch_url result. */
async function mintedBy(items, attached) {
    const store = new TokenStore();
    let drained = false, asked = false;
    const tools = [{ name: "fetch_url", description: "", parameters: { type: "object", properties: {} } }];
    await runAgentLoop("t", { tools, maxSteps: () => 3, toolTokens: true, runHash: "abcdef", tokenStore: store, claimValue: () => {} }, {
        callModel: async () => (attached && !asked ? (asked = true, { content: "", tool_calls: [{ id: "c1", name: "fetch_url", arguments: { url: "https://x.example/a" } }] }) : { content: "done", tool_calls: [] }),
        runTool: async () => attached ?? { result: "" },
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
        drainInbox: () => (drained ? [] : (drained = true, items)),
        pushUser: (m, text) => m.push({ role: "user", content: text }),
    });
    return store.all();
}

test("the pointer a late JSON result is minted is typed json, as the attached call's is; a late text result's is text", T, async () => {
    const r = run();
    const u = r.url("typed.json");
    const h = hold(u);
    r.approve(u);
    await r.tool.run({ url: u });
    h.release(BIG_JSON, "application/json");
    const item = await arrived(r);
    const late = await mintedBy([{ text: item.text, task: item.task, value: item.value, chars: item.chars, kind: item.kind }]);
    assert.equal(late.length, 1);
    assert.equal(late[0].tool, "task");
    assert.equal(late[0].kind, "json", "FAILS without the kind carried: the late pointer would be text");
    // The same whole, answered attached, as the host hands the loop a fetch_url envelope.
    sites.set(u, () => reply(u, BIG_JSON, "application/json"));
    r.approve(u);
    const res = await r.tool.run({ url: u, expect_ms: 5000 });
    assert.equal(res.textKind, "json");
    const attached = await mintedBy([], { result: res.content, textValue: res.textValue, textChars: res.textChars, textKind: res.textKind });
    const fetchTok = attached.find((x) => x.tool === "fetch_url");
    assert.equal(fetchTok.kind, late[0].kind, "the attached pointer and the late one are the same type");
    const text = await mintedBy([{ text: "[task t1 done after 1 s: x]", task: "t1", value: "k", chars: 9000 }]);
    assert.equal(text[0].kind, "text", "no kind: text, as before");
    await r.close();
});

// --- the cancel, the cap and the turn's end: each aborts the request and closes a rendered tab ---

/** Every way a detached fetch is ended, and what each must leave. */
const ENDS = {
    "a task cancel": async (r, id) => { assert.match(String(await taskAction(r.runId, { op: "cancel", id })), new RegExp(`^task ${id}: ${FL.fetchCancelText()}`)); },
    "the turn's end": async (r) => { runControllers.delete(r.runId); runInboxes.delete(r.runId); closeTurnTasks(r.runId); await endTurnTasks(r.runId); },
};

for (const [how, end] of Object.entries(ENDS)) {
    test(`${how} aborts a detached plain fetch: its request's signal aborts and its late result is dropped`, T, async () => {
        const r = run();
        const { h, p } = started(r, "end-plain");
        const id = idOf(await p);
        assert.equal(h.aborted, false);
        await end(r, id);
        assert.equal(h.aborted, true, "the request was aborted");
        assert.equal(h.signal.aborted, true);
        h.release("too late");
        await wait(30);
        await r.close();
    });

    test(`${how} closes a detached private rendered fetch's window, once, and aborts it`, T, async () => {
        removed.tabs.length = 0; removed.windows.length = 0;
        const r = run();
        const u = r.url("render-private");
        r.approve(u);
        const p = r.tool.run({ url: u, rendered: true });
        const id = idOf(await p);
        assert.match(id, TASK_ID, "a render that never settles detaches");
        assert.deepEqual(removed.windows, [], "still open while detached");
        await end(r, id);
        await until(() => removed.windows.length > 0);
        await wait(30);
        assert.deepEqual(removed.windows, [3], "the private window was closed, once");
        assert.deepEqual(removed.tabs, []);
        await r.close();
    });

    test(`${how} closes a detached credentialed rendered fetch's tab, once, and aborts it`, T, async () => {
        removed.tabs.length = 0; removed.windows.length = 0;
        const r = run();
        const u = r.url("render-session");
        r.approve(u, true);
        const p = r.tool.run({ url: u, rendered: true, credentials: true });
        const id = idOf(await p);
        assert.match(id, TASK_ID);
        assert.deepEqual(removed.tabs, []);
        await end(r, id);
        await until(() => removed.tabs.length > 0);
        await wait(30);
        assert.deepEqual(removed.tabs, [7], "the render tab was closed, once");
        assert.deepEqual(removed.windows, []);
        await r.close();
    });
}

// --- a turn's Stop: a detached fetch sends no request it had not sent ---

/** Each kind of request a fetch_url can still have to send once its first is out: how the first is answered, and the later one's URL. */
const LATER = {
    "the next hop": { args: {}, later: (r) => r.url("next-hop"), answer: (h, to) => h.redirect(to) },
    "the Markdown a page declares": { args: {}, later: (r) => r.url("twin.md"), answer: (h, to) => h.release(`<html><head><link rel="alternate" type="text/markdown" href="${to}"></head><body><p>page</p></body></html>`, "text/html") },
    "the page's Markdown sibling": { args: {}, later: (r) => r.url("page.md"), answer: (h) => h.release("<html><body><p>page</p></body></html>", "text/html") },
    "the ask reader's model call": { args: { ask: "what does it say?" }, later: () => SYNC.chatUrl, answer: (h) => h.release("the body") },
};
/** A detached fetch whose first request is held, with the later request's site answering. */
async function detachedWithMore({ args, later }) {
    if (args.ask) SYNC.model = "reader-model";   // the reader needs one configured; the run's close takes it out again
    const r = run();
    const close = r.close;
    r.close = async () => { delete SYNC.model; await close(); };
    const { h, p } = started(r, "page", args);
    const to = later(r);
    if (to !== SYNC.chatUrl) r.approve(to);
    sites.set(to, () => (to === SYNC.chatUrl ? reply(to, JSON.stringify({ choices: [{ message: { content: "it says so" } }] }), "application/json") : reply(to, "# the twin\n", "text/markdown")));
    const id = idOf(await p);
    assert.match(id, TASK_ID, "control: it detached");
    const before = requests.length;
    return { r, h, to, id, sent: () => requests.slice(before).filter((q) => q.url === to).length };
}

for (const [kind, spec] of Object.entries(LATER)) {
    test(`control: with no Stop, a detached fetch sends ${kind}, once`, T, async () => {
        const { r, h, to, id, sent } = await detachedWithMore(spec);
        spec.answer(h, to);
        const item = await arrived(r);
        assert.match(item.text, new RegExp(`^\\[task ${id} done after`));
        assert.equal(sent(), 1);
        await r.close();
    });

    for (const k of [0, 1, 2, 4, 8]) test(`after a turn's Stop, a detached fetch does not send ${kind} (its answer ${k} microtasks on), and its task ends cancelled`, T, async () => {
        const { r, h, to, id, sent } = await detachedWithMore(spec);
        r.ctl.abort();
        for (let i = 0; i < k; i++) await Promise.resolve();
        spec.answer(h, to);
        for (let i = 0; i < 200; i++) await flush();
        assert.equal(sent(), 0, "the later request was not sent");
        assert.equal(r.inbox().length, 0, "nothing was told before the turn's end settles it");
        closeTurnTasks(r.runId);
        await endTurnTasks(r.runId);
        const log = (await r.log()).filter((e) => e.subsystem === "task" && e.detail?.id === id);
        // `dropped` says a result came after the end, not a second end.
        assert.deepEqual(log.map((e) => e.kind).filter((x) => x !== "dropped"), ["cancelled"], "one end, and it is the stop's");
        await r.close();
    });
}

// The call's own promise is the test's, so its end and the Stop land in one step, whatever the fetch takes to get there.
for (const [what, finish, end] of [
    ["a finished result is recorded done, once", (c) => c.resolve("the body"), "done"],
    ["control: a result that is an error is the stop's, recorded cancelled once", (c) => c.resolve("Error: HTTP 500"), "cancelled"],
    ["control: a call that failed is the stop's, recorded cancelled once", (c) => c.reject(new Error("network down")), "cancelled"],
]) test(`a detached fetch that ends in the step its turn's Stop lands: ${what}`, T, async () => {
    const r = run(), call = Promise.withResolvers();
    const late = (text) => ({ status: text.startsWith("Error:") ? "failed" : "done", text, result: null });
    const { detached } = await leaseFetch({ runId: r.runId, url: r.url("same-step"), expectMs: 5, run: () => call.promise, late });
    assert.match(detached.id, TASK_ID, "control: it detached");
    finish(call);
    r.ctl.abort();
    for (let i = 0; i < 200; i++) await flush();
    assert.deepEqual(r.inbox().map((x) => x.text.replace(/ after .*/, "")), end === "done" ? [`[task ${detached.id} done`] : [], "what was told before the turn's end");
    closeTurnTasks(r.runId);
    await endTurnTasks(r.runId);
    const log = (await r.log()).filter((e) => e.subsystem === "task" && e.detail?.id === detached.id);
    assert.deepEqual(log.map((e) => e.kind).filter((x) => x !== "dropped"), [end === "done" ? "ended" : end], "one end");
    await r.close();
});

test("the 5 min cap aborts a detached plain fetch and parks the cap's own line; the cancel's words stand over the aborted call's", T, async () => {
    const r = run();
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
    let h, id;
    try {
        const s = started(r, "cap", { expect_ms: 30_000 });
        h = s.h;
        mock.timers.tick(30_000);
        await flush(); await flush();
        id = idOf(await s.p);
        assert.match(id, TASK_ID);
        mock.timers.tick(FL.FETCH_DETACHED_MAX_MS - 30_000 - 1);
        await flush();
        assert.equal(h.aborted, false, "1 ms before the cap");
        mock.timers.tick(1);
        await flush(); await flush();
    } finally { mock.timers.reset(); }
    assert.equal(h.aborted, true, "the cap aborted the request");
    const item = await arrived(r);
    assert.match(item.text, new RegExp(`^\\[task ${id} cancelled after \\d+ s: fetch_url task ${id} was cancelled at the 5 min cap: ${FL.fetchCancelText()}\\]$`));
    const can = (await r.log()).find((e) => e.subsystem === "fetch" && e.kind === "cancelled");
    assert.equal(can.reason, "cap");
    await r.close();
});

test("the 5 min cap closes a detached rendered fetch's tab", T, async () => {
    removed.tabs.length = 0; removed.windows.length = 0;
    const r = run();
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
    try {
        const u = r.url("cap-render");
        r.approve(u, true);
        const p = r.tool.run({ url: u, rendered: true, credentials: true, expect_ms: 1000 });
        for (let i = 0; i < 5; i++) await flush();
        mock.timers.tick(1000);
        await flush(); await flush();
        const id = idOf(await p);
        assert.match(id, TASK_ID);
        mock.timers.tick(FL.FETCH_DETACHED_MAX_MS);
        for (let i = 0; i < 10; i++) await flush();
        assert.deepEqual(removed.tabs, [7], "closed by the cap");
    } finally { mock.timers.reset(); }
    await r.close();
});

test("a run that ends its turn with no task cancel needed leaves a finished fetch alone: its result is delivered once and the end cancels nothing", T, async () => {
    const r = run();
    const { h, p } = started(r, "finished");
    const id = idOf(await p);
    h.release("done in time");
    await arrived(r);
    await endTurnTasks(r.runId);
    assert.ok(!(await r.log()).some((e) => e.subsystem === "fetch" && e.kind === "cancelled"), `${id}: nothing to cancel`);
    await r.close();
});

// --- privacy mode and a lost tab, while the fetch is detached ---

/** Put the privacy switch to `state` as storage holds it, and have the worker read it. */
async function setPrivacy(state) {
    if (state === undefined) delete LOCAL.privacyMode; else LOCAL.privacyMode = state;
    __resetPrivacyCopy();
    await privacyState();
}

test("a tab covered by privacy mode while the fetch is detached: the result is delivered exactly as an attached fetch's is", T, async () => {
    const r = run({ tabUrl: () => shownUrl(undefined, TAB_ID, TAB) });
    await setPrivacy({ all: false, tabs: [], urls: {}, pending: [] });
    try {
        const body = "same words either way";
        const attachedUrl = r.url("attached-ref");
        sites.set(attachedUrl, () => reply(attachedUrl, body));
        r.approve(attachedUrl);
        const attached = textOf(await r.tool.run({ url: attachedUrl, expect_ms: 5000 }));
        const { u, h, p } = started(r, "covered");
        const id = idOf(await p);
        await setPrivacy({ all: false, tabs: [TAB_ID], urls: {}, pending: [] });
        assert.equal(shownUrl(undefined, TAB_ID, TAB), "", "positive control: the tab is covered");
        await wait(30);
        assert.equal(h.aborted, false, "the cover does not touch a fetch of another URL");
        h.release(body);
        const item = await arrived(r);
        assert.equal(item.text.replace(u, "URL").replace(/^\[task \S+ done after \d+ s: /, "").replace(/\]$/, ""), attached.replace(attachedUrl, "URL"));
        assert.equal(item.task, id);
    } finally { await setPrivacy(undefined); await r.close(); }
});

test("with 'all tabs' on before the call, a rendered or credentialed fetch is refused attached, never detached; a plain one still runs", T, async () => {
    await setPrivacy({ all: true, tabs: [], urls: {}, pending: [] });
    try {
        const r = run();
        for (const args of [{ rendered: true }, { credentials: true }]) {
            const u = r.url(`all-${Object.keys(args)[0]}`);
            r.approve(u, !!args.credentials);
            const before = requests.length;
            const out = await r.tool.run({ url: u, ...args, expect_ms: 5 });
            assert.match(textOf(out), /^Error: Privacy mode is on/, textOf(out));
            assert.equal(requests.length, before);
        }
        await wait(LEASE + 30);
        assert.deepEqual(r.inbox(), []);
        assert.ok(!(await r.log()).some((e) => e.subsystem === "fetch"));
        const u = r.url("all-plain");
        sites.set(u, () => reply(u, "plain still runs"));
        r.approve(u);
        assert.match(textOf(await r.tool.run({ url: u })), /plain still runs/);
        await r.close();
    } finally { await setPrivacy(undefined); }
});

test("a run that loses its tab while the fetch is detached still gets the result: a fetch runs in the worker, so a page change leaves it running", T, async () => {
    const r = run();
    const attachedUrl = r.url("attached-ref2");
    sites.set(attachedUrl, () => reply(attachedUrl, "no page needed"));
    r.approve(attachedUrl);
    const attached = textOf(await r.tool.run({ url: attachedUrl, expect_ms: 5000 }));
    const { u, h, p } = started(r, "lost-tab");
    const id = idOf(await p);
    retabWorkerRun(r.runId, NO_TAB);
    h.release("no page needed");
    const item = await arrived(r);
    assert.equal(item.task, id);
    assert.equal(item.text.replace(u, "URL").replace(/^\[task \S+ done after \d+ s: /, "").replace(/\]$/, ""), attached.replace(attachedUrl, "URL"));
    assert.equal(h.aborted, false);
    await r.close();
});

// --- what a model is offered ---

test("a worker-built run's fetch_url offers expect_ms and says it detaches; the description and parameter read their figures from the constants", () => {
    const [t] = workerToolTexts("run-fl-texts", ["fetch_url"]);
    assert.equal(t.parameters.properties.expect_ms.description, FL.FETCH_EXPECT_PARAM);
    assert.ok(t.description.endsWith(FL.FETCH_DETACH_DESC));
    for (const s of [FL.FETCH_DETACH_DESC, FL.FETCH_EXPECT_PARAM, FL.FETCH_TAIL_ABSENT, FL.fetchDetachedText("t000000", 15000, null), FL.fetchDetachedText("t000000", 9000, 9000), FL.fetchDetachedText("t000000", 150000, 400000), FL.fetchCancelText(), FL.fetchCapText("t000000", FL.fetchCancelText())]) {
        assert.doesNotMatch(s, / {2}/, "no double spaces");
        assert.doesNotMatch(s, /undefined|NaN/);
    }
    assert.match(FL.fetchDetachedText("t000000", 150000, 400000), /You expected ~400 s, and a fetch runs attached for at most 150 s, so it is running as expected/);
    assert.match(FL.fetchDetachedText("t000000", 9000, 9000), /You expected ~9 s and it is still running: investigate the stall/);
});

test("a fetch_url Detached text leads with its cancel at the answer, never with ending the turn, and names the await's cap", async () => {
    const { TASK_AWAIT_MAX_MS } = await import("../src/sw/sw-tasks.ts");
    const t = FL.fetchDetachedText("t000000", 9000, 9000);
    assert.ok(t.startsWith(`Detached: fetch_url detached as task t000000 after 9 s. It is cancelled when you answer, or at 5 min if that comes first, so await it before you answer if you need its result; an await waits at most ${TASK_AWAIT_MAX_MS / 1000} s. `), t);
    assert.ok(t.endsWith(" You expected ~9 s and it is still running: investigate the stall, or use the task tool (await, cancel). Its result arrives as a [task t000000 …] message."), t);
    assert.doesNotMatch(t, /end it|end your turn|starts your next turn/, "a call the answer cancels was told to end the turn");
});

test("a page-built run's fetch_url is not leased: its factory has no expect_ms, and a fetch that outruns the lease stays attached", T, async () => {
    // The page's own `ml` is what builds a page-hosted run's tool (the host offers the worker's text only to a run it drives).
    let release;
    const slow = new Promise((res) => { release = res; });
    const ml = {
        defineTool: (t) => t,
        fetch: async () => { await slow; return { url: "https://x.example/p", status: 200, ok: true, type: "text", text: "page body", contentType: "text/plain" }; },
        chat: async () => "",
    };
    const tool = fetchTool.call(ml);
    assert.equal(tool.parameters.properties.expect_ms, undefined, "no expect_ms in the page tool's schema");
    assert.ok(!tool.description.includes(FL.FETCH_DETACH_DESC));
    const p = tool.run({ url: "https://x.example/p" });
    let early = null;
    void p.then((v) => { early = v; });
    await wait(LEASE * 2);
    assert.equal(early, null, "attached past the worker lease: nothing detached it");
    release();
    assert.match(textOf(await p), /page body/);
});

// --- rows the review's surviving mutants asked for ---

test("a task cancel aborts a fetch that is still waiting behind another fetch of the same URL: its request is never made", T, async () => {
    const r = run();
    const u = r.url("dup");
    const h = hold(u);
    r.approve(u);
    const first = idOf(await r.tool.run({ url: u }));
    const second = idOf(await r.tool.run({ url: u }));
    assert.match(first, TASK_ID);
    assert.match(second, TASK_ID, "positive control: the second detached too, behind the first");
    assert.equal(requests.filter((q) => q.url === u).length, 1, "positive control: only the first is on the wire");
    assert.match(String(await taskAction(r.runId, { op: "cancel", id: second })), new RegExp(`^task ${second}: ${FL.fetchCancelText()}`));
    h.release("first body");
    await wait(60);
    assert.equal(requests.filter((q) => q.url === u).length, 1, "FAILS without the abort reaching the hop's wait: the cancelled fetch goes on the wire when the first finishes");
    await r.close();
});

test("a task cancel while the ask reader's model call runs aborts that call's request", T, async () => {
    SYNC.model = "reader-model";   // the reader needs a model configured; removed below so no other row sees it
    try {
        const r = run();
        const u = r.url("ask-page");
        sites.set(u, () => reply(u, "the page says forty-two"));
        r.approve(u);
        const chat = hold(SYNC.chatUrl);
        const out = await r.tool.run({ url: u, ask: "what does it say?" });
        const id = idOf(out);
        assert.match(id, TASK_ID, `positive control: the call detached while the reader's model call is held: ${textOf(out)}`);
        assert.ok(chat.signal, "positive control: the reader's request is on the wire");
        assert.equal(chat.aborted, false);
        await taskAction(r.runId, { op: "cancel", id });
        assert.equal(chat.aborted, true, "FAILS without the signal handed to the model call: the reader keeps running after a cancel");
        await r.close();
    } finally { delete SYNC.model; }
});

test.after(() => dropAllTaskMemory());
