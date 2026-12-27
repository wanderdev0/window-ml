// redteam-run-log-text-cap.test.mjs — a run reading its log at the record's cap: no part of a registered value is in
// what a run reads, including when the value is registered after the record and another registered value overlaps its
// end at the cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

// --- the mocked chrome a direct-module row runs over: a real session store, local and sync maps ---
const session = {};
const localStore = {};
const syncStore = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const readArea = (m) => async (k) => {
    const keys = k == null ? Object.keys(m) : typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k);
    return structuredClone(Object.fromEntries(keys.filter((x) => x in m).map((x) => [x, m[x]])));
};
const writeArea = (m) => async (o) => { Object.assign(m, structuredClone(o)); };
const dropArea = (m) => async (k) => { for (const x of [k].flat()) delete m[x]; };
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}),
        connectNative: () => ({ postMessage() {}, disconnect() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } }),
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: readArea(localStore), set: writeArea(localStore), remove: dropArea(localStore) },
        session: { get: readArea(session), set: writeArea(session), remove: dropArea(session) },
        sync: { get: async (d) => ({ ...structuredClone(d ?? {}), ...syncStore }), set: writeArea(syncStore), remove: async () => {} },
        onChanged: { addListener() {}, removeListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: { create: async () => ({ id: 1 }), get: async () => ({ id: 1 }), update: async () => ({}), remove: async () => {}, onUpdated: { addListener() {}, removeListener() {} }, onRemoved: { addListener() {} }, sendMessage: async () => {}, query: async () => [] },
    permissions: { contains: async () => true },
    webNavigation: { getFrame: async () => ({ documentId: "doc-1", url: "https://site.example/page" }) },
    webRequest: { onHeadersReceived: { addListener() {} } },
};
globalThis.fetch = async () => new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
globalThis.IDBKeyRange ??= {};

const REG = await import("../src/sw/sw-secret-registry.ts");
const { _setRegistryForTest } = REG;
const { runLog, recordRunLog, runLogForModel } = await import("../src/sw/sw-run-log.ts");
const { currentLogRecords } = await import("../src/agent/current-context.ts");

const MAX = 200;
// Values are lowercase letters only; the filler and every marker are uppercase, so any lowercase character in a read
// is a part of a registered value. B is inside A and ends where A ends.
const A = "qzvmwkptlrhjdbfgxnyu";
const B = A.slice(5, 15);
const NAME_A = "RLCAP_A", NAME_B = "RLCAP_B";
const reg = (entries) => _setRegistryForTest(entries.map(([name, value]) => ({ name, value })));
const none = () => _setRegistryForTest([]);
let rn = 0;
const newRun = (tag) => `rlcap-${tag}-${++rn}`;
const noPart = (text, label, values = [A, B]) => {
    for (const v of values) for (const ch of new Set(v)) assert.ok(!text.includes(ch), `${label}: a part of a registered value is in what the run reads: ${JSON.stringify(text).slice(0, 400)}`);
};
const readString = async (run) => {
    const read = plain(currentLogRecords(await runLogForModel(run)));
    assert.equal(read.length, 1, "one record read back");
    return String(read[0].detail.from);
};

// --- the record's cap: a value registered later, and two registered values overlapping at the string's end ---

// guards: a run reading its log never sees a part of a registered value at the record's cap, even when another value registered later masks the value's overlapping end first.
test("a run reading its log at the cap sees no part of either value registered after the record, overlapping at the string's end", T, async () => {
    const run = newRun("main");
    none();
    const tail = A.slice(0, 15);
    const stored = "X".repeat(MAX - tail.length) + tail;
    assert.equal(stored.length, MAX);
    assert.ok(stored.endsWith(B), "the overlapping value ends the string");
    assert.ok(stored.includes(A.slice(0, 5)), "the longer value's first part ends the string before the cap");
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: stored, to: "t" } });
    const recs = plain(await runLog.forRun(run));
    assert.equal(recs.length, 1);
    assert.equal(recs[0].detail.from, stored, "the record holds the string whole at exactly the cap before the values are registered");
    reg([[NAME_A, A], [NAME_B, B]]);
    try {
        const got = await readString(run);
        noPart(got, "cap read");
    } finally { none(); }
});

// pin: below the cap, two overlapping values registered after the record are masked whole in what a run reads.
test("control: below the cap, two overlapping values registered after the record leave no part of either in what a run reads", T, async () => {
    const run = newRun("below");
    none();
    const bEnd = A.slice(10);
    const stored = "X".repeat(150) + A;
    assert.ok(stored.length < MAX);
    assert.ok(stored.endsWith(bEnd), "the overlapping value ends the string");
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: stored, to: "t" } });
    const recs = plain(await runLog.forRun(run));
    assert.equal(recs.length, 1);
    assert.equal(recs[0].detail.from, stored, "below the cap, the record holds the string whole");
    reg([[NAME_A, A], [NAME_B, bEnd]]);
    try {
        const got = await readString(run);
        noPart(got, "below-cap read", [A, bEnd]);
        assert.ok(got.includes("[REDACTED:"), "the mask replaces the value");
    } finally { none(); }
});

// pin: values registered before the record are masked before the record's cut at the cap, so neither the stored record nor what a run reads holds a part of either.
test("control: two overlapping values registered before the record leave no part of either in the stored record or what a run reads at the cap", T, async () => {
    const run = newRun("before");
    reg([[NAME_A, A], [NAME_B, B]]);
    try {
        recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: "X".repeat(190) + A, to: "t" } });
        const recs = plain(await runLog.forRun(run));
        assert.equal(recs.length, 1);
        assert.equal(recs[0].detail.from.length, MAX, "the record holds the string at exactly the cap");
        noPart(String(recs[0].detail.from), "stored record");
        const got = await readString(run);
        noPart(got, "before-record read");
    } finally { none(); }
});

// guards: a run reading its log at the record's cap reads no part of a value registered after the record that ends the string whole, nor of another value registered after the record whose first part is that value's last characters.
test("a run reading its log at the cap sees no part of a registered value that ends the string whole or of a later value that begins inside its end", T, async () => {
    const run = newRun("straddle");
    none();
    const C = "qzvmwkptlrhjdbfg";
    const D = C.slice(-3) + "nyuaeiosc";
    const stored = "X".repeat(MAX - C.length) + C;
    assert.equal(stored.length, MAX);
    assert.ok(stored.endsWith(C), "the value ends the string whole");
    assert.ok(stored.endsWith(D.slice(0, 3)), "the later value's first part ends the string");
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: stored, to: "t" } });
    const recs = plain(await runLog.forRun(run));
    assert.equal(recs.length, 1);
    assert.equal(recs[0].detail.from, stored, "the record holds the string whole at exactly the cap before the values are registered");
    reg([[NAME_A, C], [NAME_B, D]]);
    try {
        const got = await readString(run);
        noPart(got, "straddle read", [C, D]);
    } finally { none(); }
});

// guards: a run reading its log at the record's cap reads no part of a value registered after the record that is held whole inside the string.
test("a run reading its log at the cap sees no part of a value registered after the record that is held whole inside the string", T, async () => {
    const run = newRun("whole");
    none();
    const stored = "X".repeat(50) + A + "X".repeat(MAX - 50 - A.length);
    assert.equal(stored.length, MAX);
    assert.ok(stored.includes(A), "the value is held whole inside the string");
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: stored, to: "t" } });
    const recs = plain(await runLog.forRun(run));
    assert.equal(recs.length, 1);
    assert.equal(recs[0].detail.from, stored, "the record holds the string whole at exactly the cap before the value is registered");
    reg([[NAME_A, A]]);
    try {
        const got = await readString(run);
        noPart(got, "whole-value read", [A]);
        assert.ok(got.includes("[REDACTED:"), "the mask replaces the value");
    } finally { none(); }
});
