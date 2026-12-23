// sw-prices.test.mjs — price snapshots for spend: fetched only when the setting is on, each body stored once after its
// hash is checked, the reference stamped on a call, the exact bytes read back for the bench, and a refresh logged as a
// background job's pass.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { resetJobRegistry, readJobs } from "../src/job-registry.ts";
import { housekeeping } from "../src/sw/sw-housekeeping.ts";

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
// Not clean UTF-8 on purpose: a decode and re-encode would change the hash.
const HTML = Buffer.from([0x3c, 0x70, 0x3e, 0xe9, 0xff, 0x3c, 0x2f, 0x70, 0x3e]);
const JSONB = Buffer.from('{"data":[{"id":"x","pricing":{"prompt":"0.000001"}}]}');

/** A price service: `/latest` names each source's hash, `/raw/<hash>` serves `bodies[hash]`; records every URL asked. */
function service({ bodies, sources, fetchedAt = "2026-10-10T09:07:00Z" }) {
    const asked = [];
    const fetch = async (url) => {
        asked.push(String(url));
        const u = new URL(url);
        if (u.pathname === "/latest") return new Response(JSON.stringify({ fetched_at: fetchedAt, sources }), { status: 200 });
        const m = u.pathname.match(/^\/raw\/([0-9a-f]{64})$/);
        if (m && bodies[m[1]]) return new Response(bodies[m[1]], { status: 200, headers: { "content-type": "text/html" } });
        return new Response("no", { status: 404 });
    };
    return { fetch, asked };
}

/** A fresh module over a fresh database, with `fetch` replaced. */
async function fresh(fetchImpl) {
    resetJobRegistry(); // each fresh module declares its job again
    globalThis.indexedDB = new IDBFactory();
    globalThis.fetch = fetchImpl;
    return import(`../src/sw/sw-prices.ts?t=${Math.random()}`);
}

// --- off by default ---

test("with the setting empty nothing is fetched and a call names no prices", async () => {
    const svc = service({ bodies: {}, sources: {} });
    const { pricesForCall } = await fresh(svc.fetch);
    for (const setting of ["", "   ", undefined, "not a url"]) assert.equal(await pricesForCall(setting), null);
    assert.deepEqual(svc.asked, [], "no request when spend tracking is off");
});

// --- a snapshot, by reference ---

test("a call names each source by its hash, and each body is fetched once and read back as the exact bytes", async () => {
    const h1 = sha(HTML), h2 = sha(JSONB);
    const svc = service({ bodies: { [h1]: HTML, [h2]: JSONB }, sources: { deepseek_pricing_page: { sha256: h1, content_type: "text/html" }, openrouter: { sha256: h2 } } });
    const { pricesForCall, priceBody } = await fresh(svc.fetch);
    const ref = await pricesForCall("http://box:3002/latest");
    assert.deepEqual(ref, { fetchedAt: "2026-10-10T09:07:00Z", sources: { deepseek_pricing_page: h1, openrouter: h2 } });
    assert.deepEqual(svc.asked.sort(), ["http://box:3002/latest", `http://box:3002/raw/${h1}`, `http://box:3002/raw/${h2}`].sort());
    const body = await priceBody(h1);
    assert.equal(body.source, "deepseek_pricing_page");
    assert.equal(sha(Buffer.from(body.base64, "base64")), h1, "the bytes the hash names, not a re-encoded string");
    assert.equal(await priceBody("0".repeat(64)), null, "an unknown hash is null, never a throw");
    assert.equal(await priceBody("../etc"), null);
    // Fresh within the hour: the next call asks nothing.
    const before = svc.asked.length;
    assert.deepEqual(await pricesForCall("http://box:3002"), ref);
    assert.equal(svc.asked.length, before);
});

test("a fresh profile: a call gives up on a slow first refresh, and pricesReady waits it out for the bench", async (t) => {
    // panel-policy-sh, 2026-10-21: each cell is a fresh profile, its first two calls each waited out FIRST_WAIT_MS
    // and ran unpriced, and only the third named a snapshot. The bench now awaits pricesReady before the first turn.
    const h1 = sha(JSONB);
    const svc = service({ bodies: { [h1]: JSONB }, sources: { openrouter: { sha256: h1 } } });
    let release;
    const slow = new Promise((r) => { release = r; });
    const { pricesForCall, pricesReady } = await fresh(async (url) => { if (new URL(url).pathname === "/latest") await slow; return svc.fetch(url); });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const call = pricesForCall("http://box:3002");
    const ready = pricesReady("http://box:3002");
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(15_000);
    assert.equal(await call, null, "the call ran on without prices");
    release();
    const want = { fetchedAt: "2026-10-10T09:07:00Z", sources: { openrouter: h1 } };
    assert.deepEqual(await ready, want);
    assert.deepEqual(await pricesForCall("http://box:3002"), want, "and every call after it names the snapshot");
    assert.equal(await pricesReady(""), null, "spend tracking off: nothing to wait for");
});

test("a body that does not match its hash is not stored and not named", async () => {
    const h1 = sha(HTML);
    const svc = service({ bodies: { [h1]: JSONB }, sources: { moonshot_pricing_page: { sha256: h1 } } });
    const { pricesForCall, priceBody } = await fresh(svc.fetch);
    assert.deepEqual(await pricesForCall("http://box:3002"), { fetchedAt: "2026-10-10T09:07:00Z", sources: {} });
    assert.equal(await priceBody(h1), null);
});

test("a source whose /latest hash is not 64 hex digits is skipped: no /raw request is made with it", async () => {
    const h1 = sha(JSONB);
    const svc = service({ bodies: { [h1]: JSONB }, sources: { a: { sha256: "../x" }, b: { sha256: "?q=1" }, c: { sha256: "/etc" }, d: { sha256: "g".repeat(64) }, e: { sha256: h1.slice(1) }, openrouter: { sha256: h1.toUpperCase() } } });
    const { pricesForCall } = await fresh(svc.fetch);
    assert.deepEqual(await pricesForCall("http://box:3002"), { fetchedAt: "2026-10-10T09:07:00Z", sources: { openrouter: h1 } }, "an upper-case hash is read as lower case");
    assert.deepEqual(svc.asked.sort(), ["http://box:3002/latest", `http://box:3002/raw/${h1}`].sort());
});

test("a price service that is down never fails the call: it runs with no prices named", async () => {
    const { pricesForCall } = await fresh(async () => { throw new TypeError("fetch failed"); });
    assert.equal(await pricesForCall("http://box:3002"), null);
});

// --- what a call records ---

test("a call records the electricity price only when one is set, and the price snapshot only when the service is", async () => {
    const svc = service({ bodies: {}, sources: {} });
    const { spendForCall } = await fresh(svc.fetch);
    assert.deepEqual(await spendForCall({ priceSnapshotUrl: "", electricityPerKwh: 0, electricityCurrency: "EUR" }), {});
    assert.deepEqual(await spendForCall({ priceSnapshotUrl: "", electricityPerKwh: 0.31, electricityCurrency: "eur " }), { electricity: { perKwh: 0.31, currency: "EUR" } });
    assert.deepEqual(svc.asked, [], "no price service set: nothing fetched");
});

// --- a two-rate tariff ---

test("off-peak: the hours wrap past midnight, weekends count all day when set, and unparsable hours mean none", async () => {
    const { isOffPeak } = await import("../src/spend/electricity-price.ts");
    const at = (day, hour) => new Date(2026, 9, 5 + day, hour, 30);   // 2026-10-05 is a Monday (day 0 here)
    for (const [h, want] of [[22, false], [23, true], [3, true], [6, true], [7, false], [12, false]]) assert.equal(isOffPeak(at(0, h), "23-7", true), want, `Monday ${h}:30`);
    assert.equal(isOffPeak(at(5, 12), "23-7", true), true, "Saturday noon, weekends on");
    assert.equal(isOffPeak(at(5, 12), "23-7", false), false, "Saturday noon, weekends off");
    assert.equal(isOffPeak(at(0, 10), "9-17", false), true, "a daytime window that does not wrap");
    for (const bad of ["", "night", "23", "5-5"]) assert.equal(isOffPeak(at(0, 3), bad, false), false, JSON.stringify(bad));
});

test("off-peak on the tariff's own clock: the zone it recorded decides the hour and the day, an unknown zone falls back to the device's", async () => {
    const { isOffPeak } = await import("../src/spend/electricity-price.ts");
    const utc = new Date(Date.UTC(2026, 9, 5, 22, 30));   // Monday 22:30 UTC: Tuesday 07:30 in Tokyo, Monday 23:30 in London (BST)
    assert.equal(isOffPeak(utc, "23-7", false, "UTC"), false);
    assert.equal(isOffPeak(utc, "23-7", false, "Europe/London"), true);
    assert.equal(isOffPeak(utc, "23-7", false, "Asia/Tokyo"), false, "07:30 is past the window");
    assert.equal(isOffPeak(new Date(Date.UTC(2026, 9, 9, 23, 30)), "23-7", true, "Asia/Tokyo"), true, "Friday 23:30 UTC is Saturday in Tokyo: the weekend");
    const local = new Date(2026, 9, 5, 3, 30);
    assert.equal(isOffPeak(local, "23-7", false, "Not/AZone"), isOffPeak(local, "23-7", false));
});

test("a call records the rate in effect when it ran; with no off-peak price set it records the single rate as before", async () => {
    const { spendForCall } = await fresh(async () => new Response("", { status: 404 }));
    const cfg = { electricityPerKwh: 0.26216, electricityCurrency: "EUR", electricityOffPeakPerKwh: 0.22113, electricityOffPeakHours: "23-7", electricityOffPeakWeekends: true };
    const tariff = { normalPerKwh: 0.26216, offPeakPerKwh: 0.22113, offPeakHours: "23-7", offPeakWeekends: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
    assert.deepEqual(await spendForCall(cfg, new Date(2026, 9, 5, 14)), { electricity: { perKwh: 0.26216, currency: "EUR", rate: "normal", tariff } });
    assert.deepEqual(await spendForCall(cfg, new Date(2026, 9, 5, 23, 30)), { electricity: { perKwh: 0.22113, currency: "EUR", rate: "off-peak", tariff } }, "the whole tariff rides along, so a stretch crossing 23:00 can be split later");
    assert.deepEqual(await spendForCall({ ...cfg, electricityOffPeakPerKwh: 0 }, new Date(2026, 9, 5, 23, 30)), { electricity: { perKwh: 0.26216, currency: "EUR" } });
});

// --- priced on read, for the panel ---

/** A snapshot with a model list (one local model, one external) and OpenRouter's prices for the external one. */
const OWUI = Buffer.from(JSON.stringify({ data: [{ id: "qwen3:8b", ollama: {} }, { id: "or.acme/m1", connection_type: "external" }] }));
const OR = Buffer.from(JSON.stringify({ data: [{ id: "acme/m1", pricing: { prompt: "0.000002", completion: "0.00001" } }] }));

test("each call is priced against the snapshot it ran under: priced, local, reported, or unpriced with the reason", async () => {
    const svc = service({ bodies: { [sha(OWUI)]: OWUI, [sha(OR)]: OR }, sources: { owui_models: { sha256: sha(OWUI) }, openrouter: { sha256: sha(OR) } } });
    const { pricesForCall, costCalls } = await fresh(svc.fetch);
    const prices = await pricesForCall("http://box:3002");
    const [ext, local, reported, none, gone] = await costCalls([
        { usage: { promptTokens: 1000, completionTokens: 100, prices }, model: "or.acme/m1" },
        { usage: { promptTokens: 1000, completionTokens: 100, prices }, model: "qwen3:8b" },
        { usage: { promptTokens: 10, completionTokens: 1, raw: { cost: 0.5 } }, model: "anything" },
        { usage: { promptTokens: 10, completionTokens: 1 }, model: "or.acme/m1" },
        { usage: { promptTokens: 10, completionTokens: 1, prices: { fetchedAt: "x", sources: { owui_models: "0".repeat(64) } } }, model: "or.acme/m1" },
    ]);
    assert.ok(Math.abs(ext.computed - (1000 * 0.000002 + 100 * 0.00001)) < 1e-12);
    assert.equal(ext.basis, "openrouter");
    assert.equal(local.local, true);
    assert.equal(local.computed, null, "a local model is never priced in tokens");
    assert.equal(reported.reported, 0.5, "the provider's own figure needs no snapshot");
    assert.equal(none.computed, null);
    assert.equal(none.why, "no price snapshot recorded");
    assert.equal(gone.computed, null, "a snapshot this browser no longer holds prices nothing");
    assert.equal(gone.why, "no price snapshot recorded");
    assert.deepEqual(await costCalls("not a list"), []);
    assert.deepEqual((await costCalls([null])).map((c) => c.why), ["no price snapshot recorded"], "a malformed call is unpriced, never a throw");
});

test("PRICE_CALLS answers an extension page and refuses a web page", async () => {
    const { createRequire } = await import("node:module");
    const { loadBackground } = createRequire(import.meta.url)("./helpers");
    const bg = loadBackground({});
    const calls = [{ usage: { promptTokens: 1, completionTokens: 1, raw: { cost: 0.25 } }, model: "m" }];
    const refused = await bg.send({ type: "PRICE_CALLS", payload: { calls } }, { tab: { id: 7, url: "https://evil.example/" }, url: "https://evil.example/" });
    assert.match(refused.error, /Refused/);
    assert.equal(refused.data, undefined);
    const reply = await bg.send({ type: "PRICE_CALLS", payload: { calls } }, { url: "chrome-extension://test/sidebar.html", tab: { id: 7, url: "https://evil.example/" } });
    assert.equal(reply.data[0].reported, 0.25, "the overlay is an extension frame inside a page tab, and is answered");
});

// --- a refresh as a background job: logged as a pass, its errors kept ---

/** The housekeeping records written since `from`, and the price job's status against the whole log. */
async function since(from) {
    const all = await housekeeping.all();
    return { recs: all.slice(from).filter((e) => e.subsystem === "prices"), job: (await readJobs(all)).find((j) => j.id === "prices.refresh") };
}

test("a refresh is a pass: refresh, then refresh-done with what it fetched, and the job's last run says so", async () => {
    const h1 = sha(HTML), h2 = sha(JSONB);
    const svc = service({ bodies: { [h1]: HTML, [h2]: JSONB }, sources: { a: { sha256: h1 }, b: { sha256: h2 } } });
    const { pricesForCall } = await fresh(svc.fetch);
    const from = (await housekeeping.all()).length;
    await pricesForCall("http://box:3002");
    const { recs, job } = await since(from);
    assert.deepEqual(recs.map((r) => r.kind), ["refresh", "refresh-done"]);
    assert.deepEqual(recs[1].detail, { sources: 2, fetched: 2 });
    assert.deepEqual([job.state, job.lastRun.ok, job.lastRun.kind], ["idle", true, "refresh-done"]);
});

test("a failed refresh keeps its error: it rides detail, since the log drops a reason that is not a slug", async () => {
    const { pricesForCall } = await fresh(async () => new Response("down", { status: 503 }));
    const from = (await housekeeping.all()).length;
    await pricesForCall("http://box:3002");
    const { recs, job } = await since(from);
    assert.deepEqual(recs.map((r) => [r.kind, r.level ?? "info"]), [["refresh", "info"], ["refresh-failed", "warn"]]);
    assert.equal(recs[1].detail.error, "price service answered 503");
    assert.deepEqual([job.state, job.lastRun.detail.error], ["failed", "price service answered 503"]);
});

test("a body that fails its hash is logged with why, not silently stripped of it", async () => {
    const h1 = sha(HTML);
    const { pricesForCall } = await fresh(service({ bodies: { [h1]: JSONB }, sources: { moonshot_pricing_page: { sha256: h1 } } }).fetch);
    const from = (await housekeeping.all()).length;
    await pricesForCall("http://box:3002");
    const bad = (await since(from)).recs.find((r) => r.kind === "hash-mismatch");
    assert.equal(bad.key, "moonshot_pricing_page");
    assert.match(bad.detail.why, /did not match the hash/);
});

// --- the spot source's size cap (docs/spec/DYNAMIC_ELECTRICITY.md, section 10) ---

const { MAX_SPOT_BODY_BYTES: CAP, parseSpot, dynamicPerKwh } = await import("../src/spend/electricity-price.ts");
const SPOT = "energy_charts_dayahead";

/** Store rows in the price database as an earlier worker left them, before the module opens it; `named`, when given,
 *  is the snapshot that worker made current, checked long enough ago that the next call refreshes. */
async function seed(rows, named) {
    const d = await new Promise((res, rej) => {
        const req = indexedDB.open("ml-prices", 1);
        req.onupgradeneeded = () => { req.result.createObjectStore("bodies", { keyPath: "sha256" }); req.result.createObjectStore("meta"); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    });
    await new Promise((res, rej) => {
        const tx = d.transaction(["bodies", "meta"], "readwrite");
        for (const r of rows) tx.objectStore("bodies").put(r);
        if (named) tx.objectStore("meta").put({ ref: { fetchedAt: "2026-12-07T10:00:00Z", sources: named }, checkedAt: 0 }, "current");
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
    });
    d.close();
}
const row = (source, bytes) => ({ sha256: sha(bytes), source, contentType: "application/json", bytes: new Uint8Array(bytes).buffer, lastSeen: Date.now() });

/** A body served as a stream of `chunk`-byte pieces with any stated length; counts the bytes the reader pulled. */
function streamed(bytes, { chunk = 16 * 1024, length } = {}) {
    let at = 0;
    const stats = { pulled: 0 };
    const body = new ReadableStream({
        pull(c) {
            if (at >= bytes.length) return c.close();
            const piece = bytes.subarray(at, at + chunk);
            at += piece.length;
            stats.pulled += piece.length;
            c.enqueue(piece);
        },
    });
    const headers = length == null ? {} : { "content-length": String(length) };
    return { response: () => new Response(body, { status: 200, headers }), stats };
}

// One invented hour of quarters at 10:00 UTC on 2026-12-07, in the feed's shape.
const HOUR = Date.UTC(2026, 11, 7, 10);
const BEFORE = Buffer.from(JSON.stringify({ license_info: "invented", unix_seconds: [0, 1, 2, 3].map((i) => (HOUR + i * 900_000) / 1000), price: [80, 100, 120, 100], unit: "EUR / MWh" }));

test("a spot body over the cap is not stored, whatever length it states; the read stops past the cap; the snapshot keeps naming the body before it", async () => {
    for (const length of [undefined, 100, CAP + 1]) {
        const big = Buffer.alloc(4 * CAP, 0x20);
        const h = sha(big), served = streamed(big, { length });
        const { pricesReady, priceBody } = await fresh(async (url) => new URL(url).pathname === "/latest"
            ? new Response(JSON.stringify({ fetched_at: "2026-12-08T10:00:00Z", sources: { [SPOT]: { sha256: h } } }), { status: 200 })
            : served.response());
        await seed([row(SPOT, BEFORE)], { [SPOT]: sha(BEFORE) });
        const from = (await housekeeping.all()).length;
        assert.deepEqual(await pricesReady("http://box:3002"), { fetchedAt: "2026-12-08T10:00:00Z", sources: { [SPOT]: sha(BEFORE) } }, `stated length ${length}`);
        assert.equal(await priceBody(h), null, "not stored");
        // The chunk that crosses the cap, plus the one the stream queues ahead of the read: never the whole body.
        assert.ok(served.stats.pulled <= CAP + 2 * 16 * 1024, `read ${served.stats.pulled} bytes of ${big.length}`);
        const kept = parseSpot(Buffer.from((await priceBody(sha(BEFORE))).base64, "base64"), "UTC");
        assert.ok(dynamicPerKwh(kept, HOUR, 0, 0) > 0, "the hour the earlier body holds keeps its price");
        assert.equal(dynamicPerKwh(kept, HOUR + 3_600_000, 0, 0), null, "an hour it does not hold is priced nothing, never the last known value");
        const line = (await since(from)).recs.find((r) => r.kind === "too-large");
        assert.deepEqual([line.key, line.level], [SPOT, "warn"]);
        assert.equal(line.detail.why, `the spot price body was over the ${CAP}-byte cap, so it was not stored; the one stored before it is kept`, "the figure follows the cap constant");
    }
});

test("a held spot body the snapshot keeps naming outlives the 30-day sweep while every newer body is over the cap", async () => {
    const KEEP = 30 * 24 * 3_600_000, t0 = Date.now(), realNow = Date.now;
    const big = Buffer.alloc(CAP + 1, 0x20), h = sha(big);
    const { pricesReady, priceBody } = await fresh(service({ bodies: { [h]: big }, sources: { [SPOT]: { sha256: h } } }).fetch);
    await seed([{ ...row(SPOT, BEFORE), lastSeen: t0 }], { [SPOT]: sha(BEFORE) });
    try {
        for (const k of [1, 2, 3, 4]) {   // refreshes a third of the keep apart, the last past it
            Date.now = () => t0 + (k * KEEP) / 3 + 1;
            assert.deepEqual((await pricesReady("http://box:3002")).sources, { [SPOT]: sha(BEFORE) }, `refresh ${k}`);
        }
    } finally { Date.now = realNow; }
    const kept = await priceBody(sha(BEFORE));
    assert.notEqual(kept, null, "still stored past the keep");
    assert.ok(dynamicPerKwh(parseSpot(Buffer.from(kept.base64, "base64"), "UTC"), HOUR, 0, 0) > 0, "and still prices its hour");
});

test("an earlier spot body exactly at the cap is carried when the new one is over it", async () => {
    const at = Buffer.alloc(CAP, 0x61), big = Buffer.alloc(CAP + 1, 0x20), h = sha(big);
    const { pricesReady } = await fresh(service({ bodies: { [h]: big }, sources: { [SPOT]: { sha256: h } } }).fetch);
    await seed([row(SPOT, at)], { [SPOT]: sha(at) });
    assert.deepEqual((await pricesReady("http://box:3002")).sources, { [SPOT]: sha(at) });
});

test("a spot body over the cap with no earlier body held leaves the source unnamed", async () => {
    const big = Buffer.alloc(CAP + 1, 0x20), h = sha(big);
    const { pricesReady } = await fresh(service({ bodies: { [h]: big }, sources: { [SPOT]: { sha256: h } } }).fetch);
    await seed([], { [SPOT]: "f".repeat(64) });
    assert.deepEqual((await pricesReady("http://box:3002")).sources, {}, "the earlier snapshot named a body no longer held");
});

test("an earlier spot body over the cap is not named again when the new one is over the cap too", async () => {
    const old = Buffer.alloc(CAP + 1, 0x61), big = Buffer.alloc(CAP + 1, 0x20), h = sha(big);
    const { pricesReady } = await fresh(service({ bodies: { [h]: big }, sources: { [SPOT]: { sha256: h } } }).fetch);
    await seed([row(SPOT, old)], { [SPOT]: sha(old) });
    assert.deepEqual((await pricesReady("http://box:3002")).sources, {});
});

test("the cap counts BYTES: a body of fewer characters than the cap but more bytes is over it", async () => {
    const big = Buffer.from("é".repeat(CAP / 2 + 1)), h = sha(big);   // CAP / 2 + 1 characters, CAP + 2 bytes
    const { pricesForCall, priceBody } = await fresh(service({ bodies: { [h]: big }, sources: { [SPOT]: { sha256: h } } }).fetch);
    assert.deepEqual((await pricesForCall("http://box:3002")).sources, {});
    assert.equal(await priceBody(h), null);
    const at = Buffer.from("é".repeat(CAP / 2)), h2 = sha(at);   // exactly CAP bytes
    const m2 = await fresh(service({ bodies: { [h2]: at }, sources: { [SPOT]: { sha256: h2 } } }).fetch);
    assert.deepEqual((await m2.pricesForCall("http://box:3002")).sources, { [SPOT]: h2 });
});

test("a spot body of exactly the cap is stored and named", async () => {
    const at = Buffer.alloc(CAP, 0x20), h = sha(at);
    const { pricesForCall, priceBody } = await fresh(service({ bodies: { [h]: at }, sources: { [SPOT]: { sha256: h } } }).fetch);
    assert.deepEqual((await pricesForCall("http://box:3002")).sources, { [SPOT]: h });
    assert.notEqual(await priceBody(h), null);
});

test("another source's body over the spot cap is stored as before: 1 MiB, four times the cap", async () => {
    const big = Buffer.alloc(1024 * 1024, 0x20), h = sha(big);
    const { pricesForCall, priceBody } = await fresh(service({ bodies: { [h]: big }, sources: { openrouter: { sha256: h } } }).fetch);
    assert.deepEqual((await pricesForCall("http://box:3002")).sources, { openrouter: h });
    assert.equal(Buffer.from((await priceBody(h)).base64, "base64").length, 1024 * 1024);
});

test("UPGRADE: a spot body over the cap that the old code stored is evicted on the next refresh, with no error and a line", async () => {
    const old = Buffer.alloc(CAP + 1, 0x20), h = sha(old);
    const svc = service({ bodies: { [h]: old }, sources: { [SPOT]: { sha256: h } } });
    const { pricesForCall, priceBody } = await fresh(svc.fetch);
    await seed([row(SPOT, old)]);
    const from = (await housekeeping.all()).length;
    assert.deepEqual((await pricesForCall("http://box:3002")).sources, {});
    assert.equal(await priceBody(h), null);
    assert.ok(!svc.asked.includes(`http://box:3002/raw/${h}`), "evicted, not fetched again in the same refresh");
    const { recs } = await since(from);
    const ev = recs.find((r) => r.kind === "evict");
    assert.deepEqual([ev.reason, ev.key, ev.bytes], ["too-large", SPOT, CAP + 1]);
    assert.equal(ev.detail.why, `a spot price body over the ${CAP}-byte cap, stored before the cap existed`, "the figure follows the cap constant");
    assert.deepEqual(recs.map((r) => r.kind).filter((k) => k.startsWith("refresh")), ["refresh", "refresh-done"], "the refresh did not fail");
});

test("eviction is for the spot source over the cap only: another source's stored body over it, and a spot body exactly at it, survive a refresh", async () => {
    const other = Buffer.alloc(CAP + 1, 0x20), at = Buffer.alloc(CAP, 0x61);
    const svc = service({ bodies: {}, sources: { openrouter: { sha256: sha(other) }, [SPOT]: { sha256: sha(at) } } });
    const { pricesForCall, priceBody } = await fresh(svc.fetch);
    await seed([row("openrouter", other), row(SPOT, at)]);
    const from = (await housekeeping.all()).length;
    assert.deepEqual((await pricesForCall("http://box:3002")).sources, { openrouter: sha(other), [SPOT]: sha(at) });
    assert.notEqual(await priceBody(sha(other)), null);
    assert.notEqual(await priceBody(sha(at)), null);
    assert.ok(!(await since(from)).recs.some((r) => r.kind === "evict"), "nothing evicted");
});

// --- a dynamic price: what a call records, and the spot reader (docs/spec/DYNAMIC_ELECTRICITY.md, sections 3, 6, 10) ---

const DYN_CFG = { electricityMode: "dynamic", electricityZone: "ZZ", electricityTz: "UTC", electricityAddersPerKwh: 0.1, electricityVat: 0.2, electricityCurrency: "EUR", electricityPerKwh: 0 };

test("mode: an explicit flat ignores an off-peak price; an explicit two-rate with none is the single rate; auto is as before", async () => {
    const { electricityForCall } = await fresh(async () => new Response("", { status: 404 }));
    const cfg = { electricityPerKwh: 0.26, electricityCurrency: "EUR", electricityOffPeakPerKwh: 0.22, electricityOffPeakHours: "23-7", electricityOffPeakWeekends: true };
    const night = new Date(2026, 9, 5, 23, 30);
    assert.deepEqual(electricityForCall({ ...cfg, electricityMode: "flat" }, night), { perKwh: 0.26, currency: "EUR" });
    assert.deepEqual(electricityForCall({ ...cfg, electricityMode: "two-rate", electricityOffPeakPerKwh: 0 }, night), { perKwh: 0.26, currency: "EUR" });
    assert.deepEqual(electricityForCall({ ...cfg, electricityMode: "auto" }, night), electricityForCall(cfg, night), "auto and a config without the key record the same");
    assert.equal(electricityForCall(cfg, night).rate, "off-peak");
});

test("dynamic: a call records the parameters, the spot body its snapshot named and its own hour's price from that body", async () => {
    const h = sha(BEFORE);
    const svc = service({ bodies: { [h]: BEFORE }, sources: { [SPOT]: { sha256: h } } });
    const { spendForCall } = await fresh(svc.fetch);
    const got = await spendForCall({ ...DYN_CFG, priceSnapshotUrl: "http://box:3002" }, new Date(HOUR + 20 * 60_000));
    assert.deepEqual(got.prices.sources, { [SPOT]: h });
    const e = got.electricity;
    assert.deepEqual(e.dynamic, { zone: "ZZ", tz: "UTC", granularity: "1h", addersPerKwh: 0.1, vat: 0.2, spot: h });
    assert.ok(Math.abs(e.perKwh - 1.2 * (0.1 + 0.1)) < 1e-12, `P of 10:00 UTC, got ${e.perKwh}`);
    assert.equal(e.currency, "EUR");
    const outside = await spendForCall({ ...DYN_CFG, priceSnapshotUrl: "http://box:3002" }, new Date(HOUR + 3 * 3_600_000));
    assert.equal(outside.electricity.perKwh, null, "an hour the body does not hold: null, never a neighbour's price");
});

test("dynamic with spend tracking off: the parameters are recorded with no spot body, and no request is made", async () => {
    const svc = service({ bodies: {}, sources: {} });
    const { spendForCall } = await fresh(svc.fetch);
    const got = await spendForCall({ ...DYN_CFG, priceSnapshotUrl: "" });
    assert.deepEqual(Object.keys(got), ["electricity"]);
    assert.equal(got.electricity.dynamic.spot, null);
    assert.equal(got.electricity.perKwh, null);
    assert.deepEqual(svc.asked, []);
    assert.deepEqual(await spendForCall({ ...DYN_CFG, electricityZone: "", priceSnapshotUrl: "" }), {}, "no zone: no price is set");
});

test("VAT out of range: the call records it as stored, prices nothing, and ONE housekeeping line is written per value", async () => {
    const { electricityForCall } = await fresh(async () => new Response("", { status: 404 }));
    const { parseSpot: parse } = await import("../src/spend/electricity-price.ts");
    const series = parse(BEFORE, "UTC");
    const at = new Date(HOUR + 60_000);
    const from = (await housekeeping.all()).length;
    for (const vat of [0, 0.99]) assert.notEqual(electricityForCall({ ...DYN_CFG, electricityVat: vat }, at, { sha: "x", series }).perKwh, null, `vat ${vat} prices`);
    for (const vat of [1, 37, -0.2, NaN, 37, 37]) {
        const e = electricityForCall({ ...DYN_CFG, electricityVat: vat }, at, { sha: "x", series });
        assert.equal(e.perKwh, null, `vat ${vat} prices nothing`);
        assert.ok(Object.is(e.dynamic.vat, vat), "recorded as stored");
    }
    const lines = (await since(from)).recs.filter((r) => r.kind === "bad-vat");
    assert.deepEqual(lines.map((r) => r.detail.vat), ["1", "37", "-0.2", "NaN"], "one line per refused value, not per call");
    assert.ok(lines.every((r) => r.level === "warn" && r.key === "electricityVat"));
});

test("the spot reader: a body the parser refuses prices nothing and writes ONE housekeeping line with the refusal", async () => {
    const bad = Buffer.from(JSON.stringify({ license_info: "x", unix_seconds: [HOUR / 1000], price: [80], unit: "EUR / kWh" }));
    const hb = sha(bad);
    const svc = service({ bodies: { [hb]: bad }, sources: { [SPOT]: { sha256: hb } } });
    const { spendForCall, spotSeries } = await fresh(svc.fetch);
    const from = (await housekeeping.all()).length;
    const cfg = { ...DYN_CFG, priceSnapshotUrl: "http://box:3002" };
    const a = await spendForCall(cfg, new Date(HOUR));
    await spendForCall(cfg, new Date(HOUR + 60_000));
    assert.equal(a.electricity.perKwh, null);
    assert.equal(a.electricity.dynamic.spot, hb, "the body is still named: the record says what it was priced from");
    assert.equal(await spotSeries(hb, "UTC"), null);
    const lines = (await since(from)).recs.filter((r) => r.kind === "spot-refused");
    assert.equal(lines.length, 1, "once per body, clock and reason");
    assert.deepEqual([lines[0].reason, lines[0].key, lines[0].level], ["bad-unit", SPOT, "warn"]);
});

test("the spot reader: an unknown contract zone is refused as bad-zone, never priced on the device's clock", async () => {
    const h = sha(BEFORE);
    const svc = service({ bodies: { [h]: BEFORE }, sources: { [SPOT]: { sha256: h } } });
    const { spendForCall } = await fresh(svc.fetch);
    const from = (await housekeeping.all()).length;
    const got = await spendForCall({ ...DYN_CFG, electricityTz: "Not/AZone", priceSnapshotUrl: "http://box:3002" }, new Date(HOUR + 60_000));
    assert.equal(got.electricity.perKwh, null);
    assert.equal(got.electricity.dynamic.tz, "Not/AZone");
    assert.deepEqual((await since(from)).recs.filter((r) => r.kind === "spot-refused").map((r) => r.reason), ["bad-zone"]);
});

test("a refresh naming a new spot body tells its listeners the hash; one naming the same body does not", async () => {
    const h1 = sha(BEFORE), b2 = Buffer.from(BEFORE.toString().replace("invented", "invented 2")), h2 = sha(b2);
    let sources = { [SPOT]: { sha256: h1 } };
    const bodies = { [h1]: BEFORE, [h2]: b2 };
    const { pricesReady, onSpotChange, currentSpotSha } = await fresh(async (url) => service({ bodies, sources }).fetch(url));
    const heard = [];
    onSpotChange((s) => heard.push(s));
    const t0 = Date.now();
    await pricesReady("http://box:3002");
    assert.equal(currentSpotSha(), h1);
    const now = Date.now;
    try {
        Date.now = () => t0 + 2 * 3_600_000;
        await pricesReady("http://box:3002");
        sources = { [SPOT]: { sha256: h2 } };
        Date.now = () => t0 + 4 * 3_600_000;
        await pricesReady("http://box:3002");
    } finally { Date.now = now; }
    assert.deepEqual(heard, [h1, h2]);
    assert.equal(currentSpotSha(), h2);
});
