// fetched-body-end.test.mjs — the end of a body longer than a fetch reads: where a run's own fetch leaves it, when it is kept for the run, and what a page's own fetch gets.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");

globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p, sendMessage: async () => undefined },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
    tabs: { onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
};
const { ensureRunState, settleCellFetch, workerFetchCached, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
const { _setRegistryForTest, _coldRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");

const VALUE = "tok-9f8e7d6c5b4a3210";
const URL_ = "https://data.example/long.txt";
const body = (text, truncated = true) => ({ url: URL_, status: 200, ok: true, type: "text", text, contentType: "text/plain", ...(truncated ? { truncated: true } : {}) });
let n = 0;
/** One body settled for a fresh run: what the run's code gets, and what its cache then holds. */
async function settled(t, data) {
    const runId = `body-end-${++n}`;
    ensureRunState(runId, 3, () => "https://site.example/");
    t.after(() => dropWorkerTools(runId));
    const got = await settleCellFetch(runId, data, URL_, "markdown", () => false);
    return { text: got.text, kept: workerFetchCached(runId, URL_)?.text };
}

// --- a run's fetch: the end divides no value ---

test("ENUMERATED: a capped body ends before a value its cap divides, and is kept so; one read whole is as it came", async (t) => {
    _setRegistryForTest([{ name: "API_TOKEN", value: VALUE }]);
    for (let k = 1; k < VALUE.length; k++) {
        assert.deepEqual(await settled(t, body(`XX\nYY ${VALUE.slice(0, k)}`)), { text: "XX\nYY ", kept: "XX\nYY " }, `${k} characters kept`);
        const whole = `XX\nYY ${VALUE.slice(0, k)}`;
        assert.deepEqual(await settled(t, body(whole, false)), { text: whole, kept: whole }, "read whole");
    }
});

// --- secrets that cannot be read as the body arrives ---

test("a capped body whose cut could not be placed is not kept for the run; a whole one is", async (t) => {
    const real = chrome.storage.local.get;
    chrome.storage.local.get = async () => { throw new Error("gone"); };
    _coldRegistryForTest();
    try {
        assert.equal((await settled(t, body("XX YY"))).kept, undefined);
        assert.equal((await settled(t, body("XX YY", false))).kept, "XX YY", "control: a body read whole is kept");
    } finally { chrome.storage.local.get = real; _setRegistryForTest([]); }
});

// --- a page's own fetch ---

test("a page's own fetch of a capped body gets the read cap's length, whatever its end holds", { timeout: 60000 }, async () => {
    const CAP = 8_000_000, page = "https://site.example/page";
    const lengths = [];
    for (const end of [VALUE.slice(0, 9), "nothing!!"]) {
        const text = `${"X".repeat(CAP - 9)}${end}${"X".repeat(50)}`;
        const bg = loadBackground({
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai" }, local: { ml_secret_registry: [{ name: "API_TOKEN", value: VALUE }] },
            onFetch: (call) => ({ url: call.url, status: 200, ok: true, redirected: false, type: "basic", headers: { get: (h) => (/content-type/i.test(h) ? "text/plain" : null) }, text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer, body: null }),
        });
        const r = await bg.send({ type: "FETCH_URL", payload: { url: "https://site.example/long.txt" } }, { tab: { id: 9, url: page }, url: page });
        assert.ok(r.data?.truncated, `control: the body was cut at the read cap (${r.error})`);
        lengths.push(r.data.text.length);
    }
    assert.deepEqual(lengths, [CAP, CAP]);
});
