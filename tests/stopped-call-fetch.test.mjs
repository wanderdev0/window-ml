// stopped-call-fetch.test.mjs — what a fetch of a stopped call leaves on its run: nothing in the fetch cache, no approval.
//
// A run's fetch is kept for its later `ml.table(url)` once its body is read as Markdown (worker-tools.ts `settleFetch`), and a
// URL approved on a nested ask is remembered for the run (sw-ml-fetch.ts). Each row stops the call in the wait before the
// write. The real worker modules under a mocked `chrome` and `fetch`.
import { test } from "node:test";
import assert from "node:assert/strict";

/** Runs while a page's HTML is being read as Markdown. */
let onConvert = null;
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`,
        // The offscreen document's HTML-to-Markdown answer, as it gives one.
        sendMessage: async (m) => (m?.type === "HTML_TO_MD" && (await onConvert?.(), true) ? { markdown: `md:${String(m.html).replace(/<[^>]+>/g, "").trim()}` } : undefined),
    },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS", DOM_PARSER: "DOM_PARSER" } },
    storage: {
        local: {
            get: async () => ({}),
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const requests = [];
globalThis.fetch = async (url) => { requests.push(url); return Object.defineProperty(new Response("<h1>Rows</h1>", { headers: { "content-type": "text/html" } }), "url", { value: url }); };

const { fetchCall } = await import("../src/sw/sw-ml-fetch.ts");
const { hostAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { buildWorkerTools, dropWorkerTools, grantRunFetch, runFetchConsented, workerFetchCached } = await import("../src/sw/worker-tools.ts");
await (await import("../src/sw/sw-policies.ts")).policiesReady;

const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
let n = 0;
/** A run the worker built, in a live turn, with the real fetch_url. */
function newRun(t) {
    const runId = `stopped-fetch-${++n}`, ctl = new AbortController(), url = `https://data.example/${n}`;
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    workerRunsStarting.add(runId);
    const tool = buildWorkerTools(runId, 3, () => "https://site.example/", ["fetch_url"]).find((x) => x.name === "fetch_url");
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
    t.after(() => { onConvert = null; unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); dropWorkerTools(runId); });
    return { runId, ctl, url, tool };
}

// --- the run's fetch cache ---

for (const stop of [false, true]) test(`fetch_url ${stop ? "stopped while its page is read as Markdown leaves nothing in the run's cache" : "that is not stopped is kept in the run's cache (control)"}`, async (t) => {
    const { runId, ctl, url, tool } = newRun(t);
    grantRunFetch(runId, url, false);
    let converted = 0;
    onConvert = async () => { converted++; if (stop) ctl.abort(); };
    await Promise.resolve(tool.run({ url })).catch(() => {});
    assert.equal(converted, 1, "control: the page was fetched and read");
    assert.equal(workerFetchCached(runId, url) !== undefined, !stop);
});

for (const stop of [false, true]) test(`a cell's ml.fetch ${stop ? "stopped in the same wait leaves nothing there either" : "is kept there (control)"}`, async (t) => {
    const { runId, url } = newRun(t);
    grantRunFetch(runId, url, false);
    let stopped = false, converted = 0;
    onConvert = async () => { converted++; stopped = stop; };
    await fetchCall({ runId, realm: "full", step: { seq: 4 }, charge() {}, stopped: () => stopped }, [url, { format: "markdown" }]).catch(() => {});
    assert.equal(converted, 1, "control: the page was fetched and read");
    assert.equal(workerFetchCached(runId, url) !== undefined, !stop);
});

// --- a URL approved on a nested ask ---

for (const stop of [false, true]) test(`a URL approved on a cell's ask ${stop ? "is not remembered, nor fetched, when the call was stopped as the answer came" : "is remembered and fetched (control)"}`, async (t) => {
    const { runId, url } = newRun(t);
    let stopped = false;
    const p = fetchCall({ runId, realm: "full", step: { seq: 4 }, charge() {}, stopped: () => stopped }, [url]).then(() => "fetched", (e) => e.code);
    const key = () => [...pendingApprovals.keys()].find((x) => x.startsWith(`${runId}:`));
    await until(key);
    resolveApproval(key(), { approved: true, source: "user" });
    stopped = stop;
    assert.equal(await p, stop ? "Denied" : "fetched");
    assert.equal(runFetchConsented(runId, url), !stop);
    assert.equal(requests.includes(url), !stop);
});
