// redteam-run-log-text.test.mjs — secret text in the execution log's records and in what a run reads back: masked at
// the record (recordRunLog masks every string in detail at any depth, and reason, before the record's one cut at 200),
// masked first at the emitters (before speakable, quoting or cutting), and masked again when a run reads its log
// (currentLogRecords, ml.current.log, the state inspector's run.log), so a secret registered after the record is
// covered too. 200 is the only cut.
//
// Direct-module rows use the real src/sw modules under a mocked `chrome` with a real session store; the built-worker
// rows drive the built bundle in node:vm (tests/helpers.js `loadBackground` via offer-tools-harness, isolated-harness
// and helpers). Every row asserts the VALUE never crosses (the marker `[REDACTED:<NAME>]` replaces it), never a wording.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import { returnedValue, runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
async function until(fn, cap = 4000) { for (let i = 0; i < cap && !(await fn()); i++) await sleep(2); return fn(); }

// --- the mocked chrome a direct-module row runs over: a real session store, local and sync maps, a fake native host ---
const session = {};
const localStore = {};
const syncStore = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const changed = [];
let localFails = null;
let sessionSetFails = null;
let native = null;
const readArea = (m) => async (k) => {
    const keys = k == null ? Object.keys(m) : typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k);
    return structuredClone(Object.fromEntries(keys.filter((x) => x in m).map((x) => [x, m[x]])));
};
const writeArea = (m) => async (o) => { Object.assign(m, structuredClone(o)); };
const dropArea = (m) => async (k) => { for (const x of [k].flat()) delete m[x]; };
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}),
        connectNative: (name) => {
            const onMsg = [];
            let closed = false;
            const end = { send: (m) => { if (!closed) setTimeout(() => { for (const f of onMsg) f(plain(m)); }, 0); }, close: () => { closed = true; } };
            const receive = native ? native(name, end) : null;
            return { name, postMessage: (m) => receive?.(plain(m)), disconnect: () => { closed = true; }, onMessage: { addListener: (f) => onMsg.push(f) }, onDisconnect: { addListener() {} } };
        },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: {
            get: async (k) => { if (localFails?.(k)) throw new Error("storage.local unavailable"); return readArea(localStore)(k); },
            set: writeArea(localStore), remove: dropArea(localStore),
        },
        session: {
            get: readArea(session),
            set: async (o) => { if (sessionSetFails?.(o)) throw sessionSetFails(o); Object.assign(session, structuredClone(o)); },
            remove: dropArea(session),
        },
        sync: {
            get: async (d) => ({ ...structuredClone(d ?? {}), ...syncStore }),
            set: async (o) => { if (o && !("chatUrl" in o)) { Object.assign(syncStore, structuredClone(o)); return; } Object.assign(syncStore, structuredClone(o)); },
            remove: async () => {},
        },
        onChanged: { addListener: (f) => changed.push(f), removeListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {
        create: async () => ({ id: 4243 }), get: async (id) => ({ id, status: "complete", url: "https://site.example/page" }), update: async () => ({}), remove: async () => {},
        onUpdated: { addListener() {}, removeListener() {} }, onRemoved: { addListener() {} }, sendMessage: async () => {}, query: async () => [],
    },
    permissions: { contains: async () => true },
    webNavigation: { getFrame: async () => ({ documentId: "doc-7", url: "https://site.example/page" }) },
    webRequest: { onHeadersReceived: { addListener() {} } },
};
globalThis.fetch = async () => new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
globalThis.IDBKeyRange ??= {};

const REG = await import("../src/sw/sw-secret-registry.ts");
const { _setRegistryForTest } = REG;
const { runLog, recordRunLog, runLogForModel, maskedReason } = await import("../src/sw/sw-run-log.ts");
const { currentLogRecords, logText, snapshotCurrent } = await import("../src/agent/current-context.ts");
const { sanitizeRunReport } = await import("../src/log/run-log.ts");
const P = await import("../src/sw/sw-policies.ts");

const NAME = "RED_SECRET";
const mark = (n = NAME) => `[REDACTED:${n}]`;
const reg = (entries) => _setRegistryForTest(entries.map(([name, value]) => ({ name, value })));
const none = () => _setRegistryForTest([]);
let rn = 0;
const newRun = (tag = "r") => `rl-${tag}-${++rn}`;
const recsOf = async (run) => (await runLog.forRun(run)).map(plain);
const one = async (run, subsystem, kind) => { const r = (await recsOf(run)).filter((x) => x.subsystem === subsystem && x.kind === kind); assert.equal(r.length, 1, `one ${subsystem}/${kind} record, got ${r.length}`); return r[0]; };
const readOf = async (run) => plain(currentLogRecords(await runLogForModel(run)));
const noValue = (x, v, label = "") => assert.ok(!JSON.stringify(x).includes(v), `${label}: the value is in the record: ${JSON.stringify(x).slice(0, 400)}`);
/** The value a row registers: a 20-character token built from `tag`, distinct per row. */
const val = (tag) => `s3cr3t${tag}9f3k7q2x`;

const { holdSettingChange, changeSettingApproved } = await import("../src/sw/sw-change-setting.ts");
const { isoWorld, offerInPage, offerRawInPage, execIso, runToEnd } = await import("./redteam-page-tool-harness.mjs");

// --- the record itself: one mask over every string in detail at any depth and over reason ---

test("R54: recordRunLog masks a registered value in detail at any depth, in a nested object or an array, and in a cell's nested facts", async () => {
    const v = val("54"), run = newRun("54");
    reg([[NAME, v]]);
    try {
        recordRunLog(run, { subsystem: "probe", kind: "nested", detail: { a: `pre ${v} post`, flat: v, nested: { b: `x${v}y`, deep: { c: v } }, arr: [v, { d: `q${v}` }] } });
        recordRunLog(run, { subsystem: "cell", kind: "facts", detail: { seq: 1, cell: { lang: "js", ran: "not-run", why: { kind: "not-in-dialect", name: v } } } });
        recordRunLog(run, { subsystem: "cell", kind: "facts", detail: { seq: 2, cell: { lang: "js", ran: "inside", realm: "worker", lifted: [{ name: v, calls: 1, charged: 1 }], wire: [{ member: v, calls: 1 }] } } });
        const recs = await recsOf(run);
        noValue(recs, v);
        // The cell/facts record keeps its shape, the registered name replaced by the marker.
        const facts = (await recsOf(run)).filter((r) => r.subsystem === "cell" && r.kind === "facts");
        assert.equal(facts.length, 2, "both cell/facts records were kept, not dropped for holding the marker");
        assert.equal(facts[0].detail.cell.why.name, mark());
        assert.deepEqual(Object.keys(facts[0].detail.cell).sort(), ["lang", "ran", "why"]);
        assert.equal(facts[1].detail.cell.lifted[0].name, mark());
        assert.equal(facts[1].detail.cell.wire[0].member, mark());
        assert.deepEqual(Object.keys(facts[1].detail.cell).sort(), ["lang", "lifted", "ran", "realm", "wire"]);
    } finally { none(); }
});

test("R57: a secret registered AFTER the record is masked when a run reads its log (exec's ml.current and its text)", async () => {
    const v = val("57"), run = newRun("57");
    none();
    recordRunLog(run, { subsystem: "shell", kind: "run", reason: "person", detail: { program: `out ${v} tail`, seq: 1, code: 0 } });
    reg([[NAME, v]]);
    try {
        const stored = await recsOf(run);
        const read = await readOf(run);
        noValue(read, v, "read");
        assert.ok(JSON.stringify(read).includes(mark()), "the read carries the marker");
        assert.ok(!logText(read).includes(v), "logText leaks the value");
        // snapshotCurrent is what agent-loop's contextSink hands ml.current.
        const snap = snapshotCurrent({ run: { id: run }, messages: [], recorded: [], log: await runLogForModel(run), now: 1 });
        noValue(snap, v, "snapshot");
        assert.ok(stored.length === 1, "the stored record itself is untouched by a later registration");
    } finally { none(); }
});

test("R58: a secret registered after the record is masked in the worker survey's ml.current (the same read snapshotCurrent builds)", async () => {
    const v = val("58"), run = newRun("58");
    none();
    recordRunLog(run, { subsystem: "wire", kind: "fetch", reason: "a cell's ml.fetch", detail: { url: `https://h.example/?q=${v}`, status: 200 } });
    reg([[NAME, v]]);
    try {
        const snap = snapshotCurrent({ run: { id: run }, messages: [], recorded: [], log: await runLogForModel(run), now: 1 });
        const rec = plain(snap.log).find((r) => r.subsystem === "wire" && r.kind === "fetch");
        assert.ok(rec, "the record reaches ml.current.log");
        noValue(snap, v, "survey snapshot");
        assert.ok(String(rec.detail.url).includes(mark()));
        assert.ok(!String(snap.log.text).includes(v), "the snapshot's log.text leaks the value");
    } finally { none(); }
});

test("R59: a secret registered after the record is masked when the state inspector reads run.log", async () => {
    const v = val("59"), run = newRun("59");
    none();
    recordRunLog(run, { subsystem: "policy", kind: "deny", reason: "deny-slug", detail: { policy: `pol-${v}`, scope: "global", tool: "click" } });
    reg([[NAME, v]]);
    try {
        // sw-run-log's run.log state read is `currentLogRecords(await runLogForModel(runId))`.
        const read = await readOf(run);
        noValue(read, v, "state inspector");
        assert.ok(JSON.stringify(read).includes(mark()));
    } finally { none(); }
});

// guards: sw-run-log.ts recordRunLog (fixed reason words kept while the registry is unread; a label comes through saidLabel / maskedReason); sw-policies.ts saidLabel
test("R60: a fixed word of ours in reason is kept whether the registry is read or not; a policy's label never reaches reason unmasked, and unread it is dropped", async () => {
    const v = val("60"), run = newRun("60"), cold = newRun("60c");
    const slugLabel = `reads-${v}`, textLabel = `reads ${v}`;
    try {
        reg([[NAME, v]]);
        // --- the registry is read ---
        recordRunLog(run, { subsystem: "secrets", kind: "step-held", reason: "registry-unreadable", detail: { step: 1 } });
        recordRunLog(run, { subsystem: "shell", kind: "run", reason: "person", detail: { program: "p1" } });
        // A policy's label comes to the record the way its emitters hand it: saidLabel (sw-run-host.ts) or maskedReason (sw-run-log.ts).
        recordRunLog(run, { subsystem: "policy", kind: "deny", reason: P.saidLabel(textLabel), detail: { tool: "click" } });
        recordRunLog(run, { subsystem: "policy", kind: "deny", reason: P.saidLabel(slugLabel), detail: { tool: "click" } });
        recordRunLog(run, { subsystem: "policy", kind: "deny", reason: maskedReason(textLabel), detail: { tool: "click" } });
        recordRunLog(run, { subsystem: "policy", kind: "deny", reason: maskedReason(slugLabel), detail: { tool: "click" } });
        const read = await recsOf(run);
        noValue(read, v, "read");
        assert.equal(read.length, 6, "all six records kept");
        assert.deepEqual(read.map((r) => r.reason), ["registry-unreadable", "person", undefined, undefined, undefined, undefined], `read reasons: ${JSON.stringify(read.map((r) => r.reason))}`);
        // A label holding the value is masked, which leaves a non-slug text the record's own check drops; it never reaches the record.
        for (const r of read.slice(2)) assert.ok(!JSON.stringify(r).includes("reads"), `the label reached the record: ${JSON.stringify(r)}`);
        // --- the registry is unread ---
        REG._coldRegistryForTest();
        recordRunLog(cold, { subsystem: "secrets", kind: "step-held", reason: "registry-unreadable", detail: { step: 1 } });
        recordRunLog(cold, { subsystem: "shell", kind: "run", reason: "person", detail: { program: `prog ${v}` } });
        recordRunLog(cold, { subsystem: "policy", kind: "deny", reason: P.saidLabel("always-ls"), detail: { tool: "click" } });
        recordRunLog(cold, { subsystem: "policy", kind: "deny", reason: P.saidLabel(slugLabel), detail: { tool: "click" } });
        recordRunLog(cold, { subsystem: "policy", kind: "deny", reason: maskedReason(textLabel), detail: { tool: "click" } });
        recordRunLog(cold, { subsystem: "policy", kind: "deny", reason: maskedReason(slugLabel), detail: { tool: "click" } });
        const held = await recsOf(cold);
        noValue(held, v, "cold");
        assert.equal(held.length, 6, "all six records kept");
        // A fixed word of ours is not a secret and stays; a policy's label is dropped while the registry cannot tell whether it holds one.
        assert.deepEqual(held.map((r) => r.reason), ["registry-unreadable", "person", undefined, undefined, undefined, undefined], `held reasons: ${JSON.stringify(held.map((r) => r.reason))}`);
        assert.ok(/held back|not read/i.test(held[1].detail.program ?? ""), `detail is held back: ${held[1].detail.program}`);
        for (const r of held.slice(2)) assert.ok(!JSON.stringify(r).includes("always-ls") && !JSON.stringify(r).includes("reads"), `a policy's label reached the record unread: ${JSON.stringify(r)}`);
    } finally { none(); }
});

test("R60T: registry unread when a run reads its log — every string comes back held back, no value (exec, survey, state inspector)", async () => {
    const v = val("60t"), run = newRun("60t");
    none();
    recordRunLog(run, { subsystem: "shell", kind: "run", reason: "person", detail: { program: `p ${v}`, seq: 3, code: 0 } });
    reg([[NAME, v]]);
    REG._coldRegistryForTest();
    try {
        const read = await readOf(run);
        assert.ok(read.length === 1);
        noValue(read, v, "read");
        assert.ok(/held back|not read/i.test(read[0].detail.program ?? ""), `detail.program is the held-back sentence: ${read[0].detail.program}`);
        assert.ok(/held back|not read/i.test(read[0].reason ?? ""), `reason is the held-back sentence: ${read[0].reason}`);
        assert.equal(typeof read[0].detail.seq, "number", "numbers are not strings and stay");
    } finally { none(); }
});

test("R66a: a value registered after a 200-character record whose end is the value's first part is absent from what a run reads", async () => {
    const v = val("66a"), pre = val("66").slice(0, 6), run = newRun("66a");
    none();
    const cap = "x".repeat(200 - pre.length) + pre;
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: cap, to: "t" } });
    const stored = await one(run, "setting", "changed");
    assert.equal(stored.detail.from.length, 200, "the record holds the string at exactly the cap");
    assert.ok(stored.detail.from.endsWith(pre), "the control: the value's first part is at the record's end");
    reg([[NAME, v]]);
    try {
        const read = await readOf(run);
        const got = read[0].detail.from;
        assert.equal(got, "x".repeat(200 - pre.length), "the ending that begins the registered value is dropped at the read");
        noValue(read, v, "read");
        assert.ok(!got.endsWith(pre));
    } finally { none(); }
});

test("R66b: control — a shorter string ending in the same letters is unchanged by the read", async () => {
    const v = val("66b"), pre = val("66").slice(0, 6), run = newRun("66b");
    none();
    const s = "x".repeat(120) + pre;
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: s, to: "t" } });
    reg([[NAME, v]]);
    try {
        const read = await readOf(run);
        assert.equal(read[0].detail.from, s, "under the cap, the string is unchanged");
    } finally { none(); }
});

test("R66c: pin — a string of exactly 200 that was never cut and ends in letters that begin a value loses that ending at the read", async () => {
    const v = val("66c"), pre = v.slice(0, 5), run = newRun("66c");
    none();
    const s = "y".repeat(200 - pre.length) + pre;
    recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: s, to: "t" } });
    const stored = await one(run, "setting", "changed");
    assert.equal(stored.detail.from, s, "stored whole: 200 characters, nothing cut");
    reg([[NAME, v]]);
    try {
        const read = await readOf(run);
        assert.equal(read[0].detail.from, "y".repeat(200 - pre.length), "a string at the cap may lose an ending");
    } finally { none(); }
});

test("R55: a FILES_LOST path already masked stays masked through the record and the read, not double-marked", async () => {
    const v = val("55"), run = newRun("55");
    reg([[NAME, v]]);
    try {
        const { filesLost } = await import("../src/sw/sw-python.ts");
        const OFF = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
        await filesLost({ type: "FILES_LOST", session: run, path: `agent/${v}.npy`, at: 1, reason: "channel-ended" }, OFF);
        await flush();
        const rec = await one(run, "files", "discarded");
        assert.equal(rec.detail.path, `agent/${mark()}.npy`);
        assert.equal((rec.detail.path.match(/\[REDACTED:/g) ?? []).length, 1, "not double-marked");
        const read = await readOf(run);
        assert.equal(read[0].detail.path, `agent/${mark()}.npy`);
        noValue(rec, v);
    } finally { none(); }
});

test("R56: an already-masked marker inside a detail string or a label is unchanged by a second mask", async () => {
    const v = val("56"), run = newRun("56");
    reg([[NAME, v]]);
    try {
        const already = `agent/${mark()}.npy`;
        recordRunLog(run, { subsystem: "shell", kind: "put", reason: "person", detail: { path: already, size: 1 } });
        recordRunLog(run, { subsystem: "policy", kind: "deny", detail: { policy: `the policy "${mark()}" refuses`, tool: "sh" } });
        const recs = await recsOf(run);
        assert.equal(recs[0].detail.path, already);
        assert.equal((recs[0].detail.path.match(/\[REDACTED:/g) ?? []).length, 1);
        assert.ok(recs[1].detail.policy.includes(mark()), "the marker in a label is unchanged");
        assert.equal((recs[1].detail.policy.match(/\[REDACTED:/g) ?? []).length, 1);
        const read = await readOf(run);
        assert.equal(read[0].detail.path, already);
    } finally { none(); }
});

// --- direct-module rows: settings, tasks, files, delegate-send ---

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const ctxOf = (runId, seq = 1) => ({ runId, seq, local: { step: 1, seq }, signal: new AbortController().signal });

test("R34: setting/changed masks a registered value in detail.from and detail.to", async () => {
    const v = val("34"), run = newRun("34");
    reg([[NAME, v]]);
    const to = `m ${v}`;
    try {
        holdSettingChange(run, { key: "model", from: "default-model", to, class: "ordinary", widens: false }, "person");
        await changeSettingApproved(run, { key: "model", value: to });
        const rec = await one(run, "setting", "changed");
        noValue(rec, v);
        assert.equal(rec.detail.from, JSON.stringify("default-model"));
        assert.ok(String(rec.detail.to).includes(mark()), `detail.to: ${rec.detail.to}`);
        assert.ok(String(rec.detail.to).includes('"m '), "the rest of the value is unchanged");
    } finally { syncStore.model = "default-model"; none(); }
});

test("R35: setting/not-changed masks a registered value in detail.key", async () => {
    const v = val("35"), run = newRun("35");
    reg([[NAME, v]]);
    try {
        const key = `k_${v}`;
        await changeSettingApproved(run, { key, value: 1 });
        const rec = await one(run, "setting", "not-changed");
        noValue(rec, v);
        assert.ok(String(rec.detail.key).includes(mark()), `detail.key: ${rec.detail.key}`);
    } finally { none(); }
});

test("R42: setting/changed masks a registered value inside JSON quoting — plain and quote-holding", async () => {
    const plainV = val("42"), quoteV = `s3cr3t42"q9f3k7q2x`, run = newRun("42");
    reg([[NAME, plainV], ["RED_Q", quoteV]]);
    try {
        for (const [i, v] of [plainV, quoteV].entries()) {
            const to = `m ${v}`;
            syncStore.model = "default-model";
            holdSettingChange(run, { key: "model", from: "default-model", to, class: "ordinary", widens: false }, "person");
            await changeSettingApproved(run, { key: "model", value: to });
            const recs = (await recsOf(run)).filter((r) => r.subsystem === "setting" && r.kind === "changed");
            const rec = recs.at(-1);
            noValue(rec, v, `plain ${i}`);
            assert.ok(!JSON.stringify(rec).includes(JSON.stringify(v).slice(1, -1)), `escaped ${i}: the JSON-escaped spelling is in the record`);
            assert.ok(String(rec.detail.to).includes("[REDACTED:"), `detail.to ${i}: ${rec.detail.to}`);
        }
    } finally { syncStore.model = "default-model"; none(); }
});

test("R44: cut at 200 (setting/not-changed detail.key) — a registered value straddling the cut leaves no first part; the marker is present", async () => {
    const v = val("44"), run = newRun("44"), pre = v.slice(0, 6);
    reg([[NAME, v]]);
    try {
        const key = "k".repeat(190) + v;
        await changeSettingApproved(run, { key, value: 1 });
        const rec = await one(run, "setting", "not-changed");
        assert.equal(typeof rec.detail.key, "string");
        assert.ok(!String(rec.detail.key).includes(pre), `a first part of the value leaked: ${rec.detail.key}`);
        assert.ok(String(rec.detail.key).startsWith("k".repeat(190) + "[REDACTED"), `detail.key: ${rec.detail.key}`);
        assert.equal(String(rec.detail.key).length, 200, "the record's one cut is 200");
        noValue(rec, v);
    } finally { none(); }
});

test("R45: cut at 200 (wire/page-tool detail.fn) — a registered value straddling the cut leaves no first part; the marker is present", T, async () => {
    const v = val("45"), pre = v.slice(0, 6);
    // 22 zero-width spaces (each shown as ⟨U+200B⟩, 8 chars) + 12 a's put the value across the 200-char cut of the
    // JSON-quoted, unprinted-shown detail.fn (name.slice(0, 64) holds all 50 chars): the raw form is 206 chars long,
    // the value starting at 189. defineTool refuses such a name, so the offer goes through ml.offerTools.
    const name = "\u200b".repeat(22) + "a".repeat(12) + v;
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: NAME, value: v }] },
        script: [execIso(`(async () => { try { return JSON.stringify(await ml.dynamicTools["@page"][${JSON.stringify(name)}]({})); } catch (e) { return JSON.stringify({ message: e.message }); } })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    const offer = await offerRawInPage(page, [{ name, description: "d", capabilities: [] }]);
    assert.ok(offer.ok && offer.value?.offered === 1, `control: the page offered one tool: ${JSON.stringify(offer)}`);
    const { hash } = await runToEnd(w);
    const rec = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").at(-1);
    assert.ok(rec, "a wire/page-tool record");
    const fn = String(rec.detail.fn);
    assert.ok(!fn.includes(pre), `a first part of the value leaked: ${fn}`);
    assert.ok(fn.includes("[REDACTED"), `detail.fn: ${fn}`);
    assert.equal(fn.length, 200, `detail.fn is cut at 200: ${fn.length}`);
    noValue(rec, v);
});

test("R46: cut at 200 (task/persist-failed detail.error) — a registered value straddling the cut leaves no first part; the marker is present", async () => {
    const v = val("46"), run = newRun("46"), pre = v.slice(0, 6);
    reg([[NAME, v]]);
    const T2 = await import("../src/sw/sw-tasks.ts");
    const ex = { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "gone" }), tail: () => null, tailAbsent: "no tail", settled: new Promise(() => {}) };
    sessionSetFails = (o) => (Object.keys(o).some((k) => k.startsWith("ml_tasks:")) ? new Error("e".repeat(190) + v) : null);
    try {
        T2.detachTask(run, { tool: "exec", startedMs: Date.now(), leaseMs: 60000, expectMs: null, exec: ex });
        await flush();
        const rec = (await recsOf(run)).filter((r) => r.subsystem === "task" && r.kind === "persist-failed").at(-1);
        assert.ok(rec, "a task/persist-failed record");
        const err = String(rec.detail.error);
        assert.ok(!err.includes(pre), `a first part of the value leaked: ${err}`);
        assert.ok(err.includes("[REDACTED"), `detail.error: ${err}`);
        assert.equal(err.length, 200, "the record's one cut is 200");
        noValue(rec, v);
    } finally { sessionSetFails = null; T2.dropAllTaskMemory(); none(); }
});

test("R47: cut at 200 (task/dropped detail.v) — a registered value straddling the cut leaves no first part; the marker is present", async () => {
    const v = val("47"), run = newRun("47"), pre = v.slice(0, 6);
    reg([[NAME, v]]);
    const T2 = await import("../src/sw/sw-tasks.ts");
    session[`ml_tasks:${run}`] = [{ v: "v".repeat(190) + v, id: "x" }];
    try {
        await T2.hydrateTasks(run);
        await flush();
        const rec = (await recsOf(run)).filter((r) => r.subsystem === "task" && r.kind === "dropped").at(-1);
        assert.ok(rec, "a task/dropped record");
        const got = String(rec.detail.v);
        assert.ok(!got.includes(pre), `a first part of the value leaked: ${got}`);
        assert.ok(got.includes("[REDACTED"), `detail.v: ${got}`);
        assert.equal(got.length, 200, "the record's one cut is 200");
        noValue(rec, v);
    } finally { delete session[`ml_tasks:${run}`]; T2.dropAllTaskMemory(); none(); }
});

test("R19: secret/write-refused, secret/write-restored and files/discarded mask a registered value in detail.path (maskName first)", async () => {
    const v = val("19"), run = newRun("19");
    reg([[NAME, v]]);
    try {
        const { filesSpliced, filesLost } = await import("../src/sw/sw-python.ts");
        await filesSpliced({ type: "FILES_SPLICED", session: run, path: `agent/${v}.npy`, refused: "changed", restored: {}, literal: 0 }, OFFSCREEN);
        await filesSpliced({ type: "FILES_SPLICED", session: run, path: `agent/${v}.npy`, restored: {}, literal: 0 }, OFFSCREEN);
        await filesLost({ type: "FILES_LOST", session: run, path: `agent/${v}.npy`, at: 1, reason: "channel-ended" }, OFFSCREEN);
        await flush();
        const recs = (await recsOf(run)).filter((r) => ["secret/write-refused", "secret/write-restored", "files/discarded"].includes(`${r.subsystem}/${r.kind}`));
        assert.equal(recs.length, 3, "three records");
        for (const r of recs) {
            noValue(r, v);
            assert.equal(r.detail.path, `agent/${mark()}.npy`, `${r.subsystem}/${r.kind} detail.path`);
        }
    } finally { none(); }
});

test("R20: secret/write-restored masks a registered value in a restored file's name (detail.names [extra])", async () => {
    const v = val("20"), run = newRun("20");
    reg([[NAME, v]]);
    try {
        const { filesSpliced } = await import("../src/sw/sw-python.ts");
        await filesSpliced({ type: "FILES_SPLICED", session: run, path: "agent/out.npy", restored: { [`agent/${v}.npy`]: 5 }, literal: 0 }, OFFSCREEN);
        const rec = await one(run, "secret", "write-restored");
        noValue(rec, v);
        assert.ok(String(rec.detail.names).includes(mark()), `detail.names: ${rec.detail.names}`);
        assert.ok(String(rec.detail.names).endsWith(":5"));
    } finally { none(); }
});

test("R48: cut at 200 (secret/write-refused, secret/write-restored, files/discarded detail.path) — value straddling the cut leaves no first part; marker present", async () => {
    const v = val("48"), run = newRun("48"), pre = v.slice(0, 6);
    reg([[NAME, v]]);
    try {
        const { filesSpliced, filesLost } = await import("../src/sw/sw-python.ts");
        const path = "p".repeat(190) + v + "q".repeat(30);
        await filesSpliced({ type: "FILES_SPLICED", session: run, path, refused: "changed", restored: {}, literal: 0 }, OFFSCREEN);
        await filesSpliced({ type: "FILES_SPLICED", session: run, path, restored: {}, literal: 0 }, OFFSCREEN);
        await filesLost({ type: "FILES_LOST", session: run, path, at: 1, reason: "channel-ended" }, OFFSCREEN);
        await flush();
        const recs = (await recsOf(run)).filter((r) => ["secret/write-refused", "secret/write-restored", "files/discarded"].includes(`${r.subsystem}/${r.kind}`));
        assert.equal(recs.length, 3, "three records");
        for (const r of recs) {
            const got = String(r.detail.path);
            noValue(r, v);
            assert.ok(!got.includes(pre), `${r.subsystem}/${r.kind}: a first part of the value leaked: ${got}`);
            assert.ok(got.includes("[REDACTED"), `${r.subsystem}/${r.kind}: detail.path: ${got}`);
            assert.equal(got.length, 200, `${r.subsystem}/${r.kind}: the record's one cut is 200`);
        }
    } finally { none(); }
});

test("R49: cut at 200 (secret/write-restored detail.names) — a registered value straddling the cut leaves no first part; the marker is present", async () => {
    const v = val("49"), run = newRun("49"), pre = v.slice(0, 6);
    reg([[NAME, v]]);
    try {
        const { filesSpliced } = await import("../src/sw/sw-python.ts");
        const restored = {
            ["a".repeat(50)]: 1, ["b".repeat(50)]: 1, ["c".repeat(50)]: 1, ["d".repeat(30) + v]: 1,
        };
        await filesSpliced({ type: "FILES_SPLICED", session: run, path: "agent/out.npy", restored, literal: 0 }, OFFSCREEN);
        const rec = await one(run, "secret", "write-restored");
        const got = String(rec.detail.names);
        noValue(rec, v);
        assert.ok(!got.includes(pre), `a first part of the value leaked: ${got}`);
        assert.ok(got.includes("[REDACTED"), `detail.names: ${got}`);
        assert.equal(got.length, 200, "the record's one cut is 200");
    } finally { none(); }
});

test("R27: page/unreachable from delegate-send masks a registered value in detail.tool", async () => {
    const v = val("27"), run = newRun("27"), tabId = 981;
    reg([[NAME, v]]);
    const { activeRuns } = await import("../src/sw/sw-runs.ts");
    const { refuseIfCrashed } = await import("../src/sw/delegate-send.ts");
    const realGet = chrome.tabs.get;
    chrome.tabs.get = async (id) => ({ id, status: "unloaded", discarded: false });
    activeRuns.set(tabId, new Set([run]));
    try {
        await assert.rejects(() => refuseIfCrashed(tabId, { payload: { name: v } }));
        const rec = (await recsOf(run)).filter((r) => r.subsystem === "page" && r.kind === "unreachable").at(-1);
        assert.ok(rec, "a page/unreachable record");
        noValue(rec, v);
        assert.equal(rec.detail.tool, mark());
        assert.equal(rec.detail.tab, tabId);
    } finally { chrome.tabs.get = realGet; activeRuns.delete(tabId); none(); }
});

// --- shell rows: the built worker's ml.sh emitters, the refusal text reaching the model, and the wire ---

const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const NO_FETCH = { fetches: [] };
const LS = '(c) => c.argv[0] === "ls"';
const MYTOOL = { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: { effects: ["read"], paths: "operands", flags: {} } };
const ENVELOPE = { write: "none", exec: "program-only" };
/** A shell policy as the settings store one. */
const pol = (id, effect, source, label) => ({ id, scope: "global", consumer: "sh", effect, source, label, origin: "person", created: 1 });
/** A script that runs `argv` through ml.sh and returns what it got, or what it threw. */
const runs = (argv, opts) => () => `(async () => { try { return JSON.stringify(await ml.sh.run(${JSON.stringify(argv)}${opts ? `, ${JSON.stringify(opts)}` : ""})); } catch (e) { return JSON.stringify({ threw: e.message, code: e.code }); } })()`;
/** Answer every nested ask this way (the harness's `onStep`). */
function answering(decision) {
    const asked = [];
    return {
        asked,
        onStep: async (bg, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || asked.some((x) => x.id === a.id)) continue;
                asked.push(a);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision } });
            }
        },
    };
}
const valueOf = (result) => {
    const whole = returnedValue(result);
    if (whole !== undefined) return JSON.parse(whole);
    const m = /^value: (.*)$/m.exec(result) ?? /^(\{.*\})$/m.exec(result);
    assert.ok(m, `no value in: ${result}`);
    return JSON.parse(m[1]);
};
const recsIn = async (bg, hash, subsystem, kind) => (await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === subsystem && r.kind === kind).map(plain);
const recIn = async (bg, hash, subsystem, kind) => {
    const r = await recsIn(bg, hash, subsystem, kind);
    assert.equal(r.length, 1, `one ${subsystem}/${kind} record, got ${r.length}`);
    return r[0];
};
/** The whole run log of `hash`. */
const logOf = async (bg, hash) => plain(await bg.context.__mlRunLog.all()).filter((r) => r.run === hash);

test("R9: shell policy deny — the shell consumer writes one policy/deny record naming the call, with the label masked, and no log record holds the registered value of the refusing policy's label", T, async () => {
    // #2902 made the shell consumer write a policy/deny record on purpose ({ policy, label, scope, tool }): the label
    // is masked before it is stored (saidLabel), the record names the call and the policy, and the whole log still
    // holds no registered value.
    const v = val("9");
    const host = fakeNativeHost();
    const deny = pol("p9", "deny", LS, `reads ${v}`);
    const { bg, hash, results } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, localExtra: { ml_secret_registry: [{ name: NAME, value: v }], ml_policies_global: [deny] } });
    assert.equal(valueOf(results[0]).code, "Denied");
    const rec = await recIn(bg, hash, "policy", "deny");
    assert.equal(rec.detail.policy, "p9", "the record names the refusing policy");
    assert.equal(rec.detail.scope, "global", "the record names the policy's scope");
    assert.equal(rec.detail.tool, "ml.sh", "the record names the call");
    assert.equal(rec.detail.label, `reads ${mark()}`, `the label is masked: ${rec.detail.label}`);
    noValue(rec, v, "record");
    noValue(await logOf(bg, hash), v, "whole log");
});

test("R13: shell policy ask, lapsed, broken-policy, undescribed and reveals records mask a registered value in detail.policy", T, async () => {
    const v = val("13");
    const local = (extra) => ({ ml_secret_registry: [{ name: NAME, value: v }], ...extra });
    // ask
    {
        const ask = answering(true);
        const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: ask.onStep, localExtra: local({ ml_policies_global: [pol("p13-ask", "ask", LS, `reads ${v}`)] }) });
        assert.equal(ask.asked.length, 1);
        const rec = await recIn(bg, hash, "policy", "ask");
        noValue(rec, v, "ask");
        assert.ok(String(rec.detail.policy).includes(mark()), `ask detail.policy: ${rec.detail.policy}`);
        assert.equal(rec.detail.tool, "sh");
    }
    // lapsed
    {
        const ask = answering(false);
        const { bg, hash } = await runOn("userScripts", [runs(["python3", "x.py"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: ask.onStep, localExtra: local({ ml_policies_lapsed: { "*": [{ id: "g13", scope: "global", consumer: "sh", source: '(c) => c.argv[0] === "python3"', label: `reads ${v}`, cause: "removed", at: 1 }] } }) });
        assert.equal(ask.asked.length, 1);
        const rec = await recIn(bg, hash, "policy", "lapsed");
        noValue(rec, v, "lapsed");
        assert.ok(String(rec.detail.policy).includes(mark()), `lapsed detail.policy: ${rec.detail.policy}`);
        assert.equal(rec.reason, "removed");
    }
    // broken-policy
    {
        const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: answering(true).onStep, localExtra: local({ ml_policies_global: [pol("p13-broken", "deny", "(c) => c.smell", `reads ${v}`)] }) });
        const rec = await recIn(bg, hash, "policy", "broken-policy");
        noValue(rec, v, "broken");
        assert.ok(String(rec.detail.policy).includes(mark()), `broken detail.policy: ${rec.detail.policy}`);
        assert.equal(rec.reason, "broken-policy");
    }
    // undescribed
    {
        const ask = answering(false);
        const proposed = { id: "p13-undescribed", scope: "global", consumer: "sh", effect: "allow", source: "(c) => true", label: `reads ${v}`, origin: "proposed", created: 1 };
        const { bg, hash } = await runOn("userScripts", [runs(["git", "status"])], { ...NO_FETCH, onNative: fakeNativeHost({ sandbox: false }).onNative, configExtra: ON, onStep: ask.onStep, localExtra: local({ ml_policies_global: [proposed] }) });
        assert.equal(ask.asked.length, 1);
        const rec = await recIn(bg, hash, "policy", "undescribed");
        noValue(rec, v, "undescribed");
        assert.ok(String(rec.detail.policy).includes(mark()), `undescribed detail.policy: ${rec.detail.policy}`);
        assert.equal(rec.reason, "undescribed");
    }
    // reveals: the record's detail.policy is empty (revealsAskWhy carries no policy field), and the log holds no value
    {
        const ask = answering(false);
        const ps = { ml_manifests_global: [{ id: "man-ps", scope: "global", origin: "person", created: 1,
            manifest: { program: "ps", version: { range: "*", args: [], pattern: "" }, reveals: "processes", command: { effects: [], paths: "none", flags: { "-e": {} } } },
            pin: { path: "/usr/bin/ps", fingerprint: "1:2:3:4", inRoot: false } }] };
        const { bg, hash } = await runOn("userScripts", [runs(["ps", "-e"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: ask.onStep, localExtra: local(ps) });
        assert.equal(ask.asked.length, 1);
        const rec = await recIn(bg, hash, "policy", "reveals");
        assert.equal(rec.detail.policy, "", "the reveals record carries no policy label");
        noValue(await logOf(bg, hash), v, "reveals log");
    }
});

test("R15: shell/pin-changed masks a registered value in the script path (detail.path)", T, async () => {
    const v = val("15"), A = "a".repeat(64), B = "b".repeat(64);
    const facts = (args) => {
        if (!args.owner) return null;
        return {
            argv: args.argv, program: { path: "/usr/bin/python3", inRoot: false, fingerprint: "1:2:3:4" }, cwd: { path: args.cwd, inRoot: true },
            env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: null,
            paths: [{ arg: 1, given: "x.py", path: `${args.cwd}/${v}.py`, inRoot: true, secret: false, exists: true, sha256: (args.owner && (facts.n = (facts.n ?? 0) + 1), facts.n === 1 ? A : B) }],
            effects: "unknown", mode: "host", sandboxed: true, placement: "host-sandbox",
        };
    };
    const host = fakeNativeHost({ facts, startError: () => "PinChanged" });
    const ask = answering(true);
    const { bg, hash, results } = await runOn("userScripts", [runs(["python3", "x.py"])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, onStep: ask.onStep, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    assert.equal(valueOf(results[0]).code, "Denied");
    assert.equal(ask.asked.length, 1, "the one card the person answered");
    const rec = await recIn(bg, hash, "shell", "pin-changed");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.path).includes(mark()), `detail.path: ${rec.detail.path}`);
    assert.deepEqual([rec.detail.approved, rec.detail.now], [A, B]);
});

// The `ml.sh.put` harness (tests/redteam-sh-put.test.mjs): a fake host that answers put, write and commit.
const { fileId } = await import("../src/pointers/file-pointer.ts");
const { IDBFactory } = require("fake-indexeddb");
const PDF = { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7 PUT-ROWS").toString("base64") };

function putHostOf(rel) {
    const host = fakeNativeHost();
    const inner = host.onNative;
    host.onNative = (name, e) => {
        const recv = inner(name, {
            send: (m) => e.send(m?.value?.host === "window-ml-host" ? { ...m, value: { ...m.value, put: { max: 256 * 1024 } } } : m),
            close: (why) => e.close(why),
        });
        if (!recv) return null;
        return (m) => {
            const seq = m.seq, a = m.args ?? {};
            if (m.call === "put") { host.calls.push(m); return e.send({ seq, value: { id: "p1", path: `/w/proj/${a.path}`, root: "/w/proj", rel: String(a.path ?? ""), exists: false, existingSize: 0, size: Number(a.size ?? 0), tilde: false, expiresInMs: 600000 } }); }
            if (m.call === "write") { host.calls.push(m); const b64 = String(a.bytes?.$bytes ?? ""); return e.send({ seq, value: { id: a.id, received: Number(a.offset ?? 0) + Math.floor((b64.length * 3) / 4) } }); }
            if (m.call === "commit") { host.calls.push(m); return e.send({ seq, value: { id: a.id, path: rel, rel, size: 12, sha256: "0".repeat(64) } }); }
            if (m.call === "discard") { host.calls.push(m); return e.send({ seq, value: {} }); }
            return recv(m);
        };
    };
    return host;
}

/** One exec script of a worker-built run that holds `files`, against `host` (as tests/redteam-sh-put.test.mjs `runPut`). */
async function putRun(host, script, local = {}) {
    let bg, release;
    const ready = new Promise((r) => (release = r));
    const steps = [];
    let n = 0;
    const worlds = new Map();
    const SITE_URL = "https://site.example/page";
    const userScripts = {
        available: true,
        execute: async (inj) => {
            const ctx = worlds.get(inj.worldId) ?? vm.createContext({
                console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
                chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" }) } },
            });
            worlds.set(inj.worldId, ctx);
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
        },
    };
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(), userScripts, onNative: host.onNative,
        onPdfRead: () => ({ ok: true, doc: { pageCount: 1, pages: [{ n: 1, text: "Annual report", kind: "text", measure: {} }] } }),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", ...ON },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!call.body?.tools) return jsonResponse({ choices: [{ message: { content: "a page's own call" } }] });
            await ready;
            const step = steps[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "value: RAN IN THE PAGE'S WORLD" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "put the report on disk", surface: "hud", maxSteps: 8, files: [PDF] });
    const ptr = `@file:${fileId(hash, 1)}`;
    steps.push({ name: "exec", args: { js: script({ hash, ptr }), world: "isolated" } });
    release();
    for (let i = 0; i < 4000 && n <= steps.length; i++) await tick();
    await flush(40);
    return { bg, hash, ptr };
}

test("R16: shell/put masks a registered value in the written path (detail.path)", T, async () => {
    const v = val("16");
    const host = putHostOf(`inbox/${v}.pdf`);
    const { bg, hash } = await putRun(host, ({ ptr }) => `(async () => { try { return JSON.stringify(await ml.sh.put(${JSON.stringify(ptr)}, ${JSON.stringify(`inbox/${v}.pdf`)})); } catch (e) { return JSON.stringify({ threw: e.message, code: e.code }); } })()`, { ml_secret_registry: [{ name: NAME, value: v }] });
    assert.ok(host.calls.some((c) => c.call === "commit"), "the put reached its commit");
    const rec = await recIn(bg, hash, "shell", "put");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.path).includes(mark()), `detail.path: ${rec.detail.path}`);
    assert.equal(rec.reason, "builtin");
});

test("R17: shell/protected-changed masks a registered value in a changed protected name (detail.changes)", T, async () => {
    const v = val("17");
    const host = fakeNativeHost({ landlockAbi: null, done: () => ({ out: "", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [{ root: "/w/proj", name: `hooks/${v}`, change: "modified" }] }) });
    const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = await recIn(bg, hash, "shell", "protected-changed");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.changes).includes(mark()), `detail.changes: ${rec.detail.changes}`);
    assert.match(rec.detail.changes, /^changed during this call in \/w\/proj: hooks\//);
    assert.equal(rec.detail.count, 1);
});

test("R18: shell/version-probe masks a registered value in the probed program's path (detail.program)", T, async () => {
    const v = val("18");
    const man = { ml_manifests_global: [{ id: "man-18", scope: "global", origin: "person", created: 1,
        manifest: { program: v, version: { range: ">=3", args: ["--version"], pattern: "^ps (\\d+)$" }, command: { effects: [], paths: "none", flags: {} } },
        pin: { path: `/usr/bin/${v}`, fingerprint: "1:2:3:4", inRoot: false } }] };
    const host = fakeNativeHost({ done: (_id, spawn) => spawn?.argv?.[1] === "--version" ? { out: "ps 4\n", err: "", code: 0 } : { out: "", err: "", code: 0 } });
    const { bg, hash } = await runOn("userScripts", [runs([v])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, onStep: answering(true).onStep, localExtra: { ml_secret_registry: [{ name: NAME, value: v }], ...man } });
    assert.equal(host.calls.filter((c) => c.call === "spawn" && c.args.argv[1] === "--version").length, 1, "the probe was resolved");
    const rec = await recIn(bg, hash, "shell", "version-probe");
    assert.equal(rec.reason, "ran");
    noValue(rec, v, "record");
    assert.equal(rec.detail.program, `/usr/bin/${mark()}`);
    assert.equal(rec.detail.version, "4");
});

test("R21/R22: shell/detached and shell/run mask a registered value in the program (detail.program)", T, async () => {
    for (const [tag, opts, hostOpts, kind, reason] of [
        ["21", { expectMs: 40 }, { doneDelayMs: 300 }, "detached", "expected"],
        ["22", undefined, {}, "run", "person"],
    ]) {
        const v = val(tag);
        const host = fakeNativeHost(hostOpts);
        const { bg, hash } = await runOn("userScripts", [runs([v], opts)], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, onStep: answering(true).onStep, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
        const rec = await recIn(bg, hash, "shell", kind);
        assert.equal(rec.reason, reason, kind);
        noValue(rec, v, kind);
        assert.equal(rec.detail.program, mark(), `${kind}: detail.program ${rec.detail.program}`);
    }
});

test("R23: shell/protected-changed masks a registered value in the program (detail.program)", T, async () => {
    const v = val("23");
    const host = fakeNativeHost({ landlockAbi: null, done: () => ({ out: "", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [{ root: "/w/proj", name: "hooks/pre-commit", change: "created" }] }) });
    const { bg, hash } = await runOn("userScripts", [runs([v])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, onStep: answering(true).onStep, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = await recIn(bg, hash, "shell", "protected-changed");
    noValue(rec, v, "record");
    assert.equal(rec.detail.program, mark());
});

/** A run that proposes `manifest` for the person's approval; every card is approved (tests/redteam-propose-manifest.test.mjs). */
async function manifestRun(steps, { hostOpts = {}, localExtra = {} } = {}) {
    const host = fakeNativeHost({ landlockAbi: null, ...hostOpts });
    const onStep = async (bg, ev) => { for (const a of ev.asks ?? []) if (a.state === "pending") void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } }); };
    const onApproval = () => true;
    const r = await runOn("userScripts", steps, { ...NO_FETCH, onNative: host.onNative, configExtra: ON, localExtra, onStep, onApproval });
    return { ...r, host };
}
const propose = (manifest, scope = "global") => ({ name: "propose_manifest", args: { manifest, scope } });

test("R24: shell/manifest-added masks a registered value in the manifest's program (detail.program)", T, async () => {
    const v = val("24");
    const { bg, hash } = await manifestRun([runs([v, "a.txt"]), propose({ ...MYTOOL, program: v }, "global")], {
        hostOpts: { done: () => ({ out: "ok\n", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [] }) },
        localExtra: { ml_secret_registry: [{ name: NAME, value: v }] },
    });
    const rec = await recIn(bg, hash, "shell", "manifest-added");
    noValue(rec, v, "record");
    assert.equal(rec.detail.program, mark());
    assert.equal(rec.reason, "global");
});

test("R25: shell/manifest-evidence masks a registered value in the program and in the failure reason (detail.program, detail.why)", T, async () => {
    const v = val("25");
    let starts = 0;
    const done = () => {
        starts++;
        return starts === 1
            ? { out: "ok\n", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [] }
            : { out: "", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [{ root: "/w/proj", name: v, change: "modified" }] };
    };
    const { bg, hash } = await manifestRun([runs([v, "a.txt"]), propose({ ...MYTOOL, program: v }, "global")], {
        hostOpts: { done },
        localExtra: { ml_secret_registry: [{ name: NAME, value: v }] },
    });
    assert.equal(starts, 2, "the call, then the evidence run");
    const rec = await recIn(bg, hash, "shell", "manifest-evidence");
    assert.equal(rec.reason, "failed");
    noValue(rec, v, "record");
    assert.equal(rec.detail.program, mark(), "the manifest's program name, not a full path");
    assert.ok(String(rec.detail.why).includes(mark()), `detail.why: ${rec.detail.why}`);
    assert.ok(String(rec.detail.why).includes("it changed"));
});

test("R40: a policy label holding a registered value with a double quote is masked before speakable rewrites the quote", T, async () => {
    const quoteV = `s3cr3t40"q9f3k7q2x`;
    const ask = answering(true);
    const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: ask.onStep,
        localExtra: { ml_secret_registry: [{ name: "RED_Q", value: quoteV }], ml_policies_global: [pol("p40", "ask", LS, `reads ${quoteV}`)] } });
    assert.equal(ask.asked.length, 1);
    const rec = await recIn(bg, hash, "policy", "ask");
    noValue(rec, quoteV, "record");
    assert.ok(!JSON.stringify(rec).includes("s3cr3t40"), "the quote-rewritten value is in the record");
    assert.ok(!JSON.stringify(rec).includes(`s3cr3t40'q9f3k7q2x`), "the single-quoted rewrite is in the record");
    assert.ok(String(rec.detail.policy).includes(mark("RED_Q")), `detail.policy: ${rec.detail.policy}`);
});

test("R41: a plain detail string holding a registered value with a double quote is masked (shell/run detail.program)", T, async () => {
    const quoteV = `s3cr3t41"q9f3k7q2x`;
    const { bg, hash } = await runOn("userScripts", [runs([quoteV])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: answering(true).onStep, localExtra: { ml_secret_registry: [{ name: "RED_Q", value: quoteV }] } });
    const rec = await recIn(bg, hash, "shell", "run");
    noValue(rec, quoteV, "record");
    assert.ok(!JSON.stringify(rec).includes("s3cr3t41"), "the quote-holding value or its first part is in the record");
    assert.equal(rec.detail.program, mark("RED_Q"));
});

test("R50: shell/protected-changed (pin) — a protected name too long for the 200-character list is left unlisted whole: no part of the registered value reaches the record", T, async () => {
    // protectedChangesText (sh-call.ts) cuts the LIST (an item past the cap is dropped and counted), never mid-name: with
    // one 166-character name and a 200 cap not even one item fits, so the record carries the count alone. R17 is the
    // same record with a name the list can show.
    const v = val("50"), pre = v.slice(0, 6);
    const host = fakeNativeHost({ landlockAbi: null, done: () => ({ out: "", err: "", code: 0, envelope: ENVELOPE, protectedChanged: [{ root: "/w/proj", name: "other.txt", change: "modified" }, { root: "/w/proj", name: "n".repeat(150) + v, change: "modified" }] }) });
    const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: host.onNative, configExtra: ON, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = await recIn(bg, hash, "shell", "protected-changed");
    const got = String(rec.detail.changes);
    noValue(rec, v, "record");
    assert.ok(!got.includes(pre), `a first part of the value leaked: ${got}`);
    assert.ok(!got.includes("n".repeat(20)), `the long name is left out whole: ${got}`);
    assert.ok(got.includes("other.txt"), `the item that fits is listed: ${got}`);
    assert.ok(got.length <= 200, `detail.changes is at most 200: ${got.length}`);
});

test("R51: cut at 200 (speakable's label cut) — a registered value straddling the cut leaves no first part; the marker is present", T, async () => {
    const v = val("51"), pre = v.slice(0, 6);
    const ask = answering(true);
    const { bg, hash } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON, onStep: ask.onStep,
        localExtra: { ml_secret_registry: [{ name: NAME, value: v }], ml_policies_global: [pol("p51", "ask", LS, "l".repeat(195) + v)] } });
    assert.equal(ask.asked.length, 1);
    const rec = await recIn(bg, hash, "policy", "ask");
    const got = String(rec.detail.policy);
    noValue(rec, v, "record");
    assert.ok(!got.includes(pre), `a first part of the value leaked: ${got}`);
    assert.ok(got.startsWith("l".repeat(195) + "[RED"), `the label is masked before the cut: ${got.slice(190)}`);
    assert.ok(got.length <= 200, `detail.policy is longer than 200: ${got.length}`);
});

test("R52: cut at 200 (detail-string cut on the record path) — a registered value straddling the cut leaves no first part; the marker is present", async () => {
    const v = val("52"), pre = v.slice(0, 6), run = newRun("52");
    reg([[NAME, v]]);
    try {
        recordRunLog(run, { subsystem: "setting", kind: "changed", reason: "person", detail: { key: "k", from: "x".repeat(190) + v, to: "t" } });
        const rec = await one(run, "setting", "changed");
        const got = String(rec.detail.from);
        noValue(rec, v, "record");
        assert.ok(!got.includes(pre), `a first part of the value leaked: ${got}`);
        assert.ok(got.startsWith("x".repeat(190) + "[REDACTED"), `detail.from: ${got}`);
        assert.equal(got.length, 200, "the record's one cut is 200");
    } finally { none(); }
});

test("R61/R62: read-only survey — a policy refusal holding a registered value with a double quote, and one past the label cut, reach the script and the model masked", T, async () => {
    const quoteV = `s3cr3t61"q9f3k7q2x`, longV = val("62");
    for (const [label, name, pre, assertMark] of [
        [quoteV, "RED_Q", "s3cr3t61", (t) => t.includes("[REDACTED")],
        ["l".repeat(195) + longV, NAME, "s3cr3t", (t) => t.includes("[RED")],
    ]) {
        const deny = pol(`p61-${name}`, "deny", LS, `reads ${label}`);
        const { bg, hash, results } = await runOn("readonly", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON,
            localExtra: { ml_secret_registry: [{ name, value: label }], ml_policies_global: [deny] } });
        const out = valueOf(results[0]);
        assert.equal(out.code, "Denied", name);
        assert.ok(!results[0].includes(label), `${name}: the value reached the model: ${results[0]}`);
        assert.ok(!results[0].includes(pre), `${name}: the rewritten or cut first part reached the model: ${results[0]}`);
        assert.ok(assertMark(String(out.threw)), `${name}: no marker in the model's text: ${out.threw}`);
        const rec = await recIn(bg, hash, "policy", "deny");
        noValue(rec, label, "record");
        assert.ok(String(rec.detail.label).includes("[REDACTED"), `${name}: record detail.label: ${rec.detail.label}`);
    }
});

test("R63/R64: isolated exec — a policy refusal holding a registered value with a double quote, and one past the label cut, reach the script and the model masked", T, async () => {
    const quoteV = `s3cr3t63"q9f3k7q2x`, longV = val("64");
    for (const [label, name, pre, assertMark] of [
        [quoteV, "RED_Q", "s3cr3t63", (t) => t.includes("[REDACTED")],
        ["l".repeat(195) + longV, NAME, "s3cr3t", (t) => t.includes("[RED")],
    ]) {
        const deny = pol(`p63-${name}`, "deny", LS, `reads ${label}`);
        const { bg, hash, results } = await runOn("userScripts", [runs(["ls"])], { ...NO_FETCH, onNative: fakeNativeHost().onNative, configExtra: ON,
            localExtra: { ml_secret_registry: [{ name, value: label }], ml_policies_global: [deny] } });
        const out = valueOf(results[0]);
        assert.equal(out.code, "Denied", name);
        assert.ok(!results[0].includes(label), `${name}: the value reached the model: ${results[0]}`);
        assert.ok(!results[0].includes(pre), `${name}: the rewritten or cut first part reached the model: ${results[0]}`);
        assert.ok(assertMark(String(out.threw)), `${name}: no marker in the model's text: ${out.threw}`);
        const rec = await recIn(bg, hash, "policy", "deny");
        noValue(rec, label, "record");
        assert.ok(String(rec.detail.label).includes("[REDACTED"), `${name}: record detail.label: ${rec.detail.label}`);
    }
});

const { wireRun, wireCall } = await import("./ml-wire-harness.mjs");

test("R65/R66: python_exec (wire) — a policy refusal holding a registered value with a double quote, and one past the label cut, is masked in the error the cell catches and the text the model reads", T, async () => {
    const quoteV = `s3cr3t65"q9f3k7q2x`, longV = val("66");
    for (const [label, name, pre, assertMark] of [
        [quoteV, "RED_Q", "s3cr3t65", (t) => t.includes("[REDACTED")],
        ["l".repeat(195) + longV, NAME, "s3cr3t", (t) => t.includes("[RED")],
    ]) {
        const deny = pol(`p65-${name}`, "deny", LS, `reads ${label}`);
        let seen;
        const w = await wireRun(async (wire, bg) => { seen = await wireCall(bg, wire, "sh.run", [["ls"]]); },
            { calls: [{ name: "python_exec", args: { code: "await ml.sh.run(['ls'])" } }], configExtra: ON, onNative: fakeNativeHost().onNative,
              local: { ml_secret_registry: [{ name, value: label }], ml_policies_global: [deny] },
              pyAnswer: () => ({ ok: true, value: JSON.stringify(seen?.error ?? null), stdout: "" }) });
        assert.equal(seen?.error?.code, "Denied", `${name}: ${JSON.stringify(seen)}`);
        const errText = JSON.stringify(seen);
        assert.ok(!errText.includes(label), `${name}: the value reached the cell: ${errText}`);
        assert.ok(!errText.includes(pre), `${name}: the rewritten or cut first part reached the cell: ${errText}`);
        assert.ok(assertMark(String(seen.error.message)), `${name}: no marker in the cell's error: ${seen.error.message}`);
        const modelText = w.toolResults.join("\n");
        assert.ok(!modelText.includes(label), `${name}: the value reached the model: ${modelText}`);
        assert.ok(!modelText.includes(pre), `${name}: the rewritten or cut first part reached the model: ${modelText}`);
        assert.ok(assertMark(modelText), `${name}: no marker in the model's text: ${modelText}`);
        const recs = plain(await w.bg.context.__mlRunLog.all()).filter((r) => r.run === w.hash && r.subsystem === "policy" && r.kind === "deny");
        assert.equal(recs.length, 1, `${name}: a policy/deny record`);
        noValue(recs[0], label, "record");
        assert.ok(String(recs[0].detail.label).includes("[REDACTED"), `${name}: record detail.label: ${recs[0].detail.label}`);
    }
});

// --- wire rows: the built worker's python wire (ml.fetch) and the page's offered tools from an isolated exec ---


test("R2: wire/fetch masks a registered value in the fetched URL (detail.url)", T, async () => {
    const v = val("2");
    const url = `https://data.example/report.csv?k=${v}`;
    const w = await wireRun(async (wire, bg) => { await wireCall(bg, wire, "fetch", [url]); }, {
        url,
        calls: [{ name: "fetch_url", args: { url } }, { name: "python_exec", args: { code: "await ml.fetch(url)" } }],
        local: { ml_secret_registry: [{ name: NAME, value: v }] },
    });
    const rec = await recIn(w.bg, w.hash, "wire", "fetch");
    noValue(rec, v, "record");
    assert.equal(rec.detail.url, `https://data.example/report.csv?k=${mark()}`, `detail.url: ${rec.detail.url}`);
    assert.equal(rec.detail.status, 200);
});

test("R28: wire/page-tool masks a registered value in the page tool's name (detail.fn)", T, async () => {
    const v = val("28");
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: NAME, value: v }] },
        script: [execIso(`(async () => { try { return JSON.stringify(await ml.dynamicTools["@page"][${JSON.stringify(v)}]({})); } catch (e) { return JSON.stringify({ message: e.message }); } })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name: v, description: "d", body: "return \"ok\";" }]);
    const { hash } = await runToEnd(w);
    const rec = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").at(-1);
    assert.ok(rec, "a wire/page-tool record");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.fn).includes(mark()), `detail.fn: ${rec.detail.fn}`);
});

test("R43: wire/page-tool masks a registered value (plain and quote-holding) inside the JSON-quoted, unprinted-character-shown name (detail.fn)", T, async () => {
    for (const [tag, v] of [["43a", val("43")], ["43b", "s3cr3t43b\"q9f3k7q2x"]]) {
        const name = `page ${v}`;
        const w = isoWorld({
            local: { ml_secret_registry: [{ name: NAME, value: v }] },
            script: [execIso(`(async () => { try { return JSON.stringify(await ml.dynamicTools["@page"][${JSON.stringify(name)}]({})); } catch (e) { return JSON.stringify({ message: e.message }); } })()`)],
            decide: () => true,
        });
        const page = w.join(7);
        // defineTool refuses a name with a space, so the offer goes through ml.offerTools (a plain offer).
        const offer = await offerRawInPage(page, [{ name, description: "d", capabilities: [] }]);
        assert.ok(offer.ok && offer.value?.offered === 1, `${tag}: control, the page offered one tool: ${JSON.stringify(offer)}`);
        const { hash } = await runToEnd(w);
        const rec = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").at(-1);
        assert.ok(rec, `${tag}: a wire/page-tool record`);
        noValue(rec, v, tag);
        // In the JSON-quoted form the quote-holding value is written with a backslash before its quote, so its first
        // part is what the raw value check cannot see.
        const pre = v.split('"')[0];
        assert.ok(!String(rec.detail.fn).includes(pre), `${tag}: a first part of the value leaked: ${rec.detail.fn}`);
        assert.ok(String(rec.detail.fn).includes(mark()), `${tag}: detail.fn: ${rec.detail.fn}`);
        assert.ok(String(rec.detail.fn).includes("page "), `${tag}: detail.fn keeps the rest: ${rec.detail.fn}`);
    }
});

// --- the built worker's host-run policy emitters: a run on tab 7 whose driver calls tools in turn ---

const HOST_CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const H_START = "https://site.example/page";
const H_ADMIN = "https://b.example/admin/users";
const H_OTHER = "https://b.example/docs";
/** A saved global policy over fetch, as the policy page stores one. */
const hPolicy = (id, effect, source, label) => ({ id, scope: "global", consumer: "fetch", effect, source, label, origin: "person", created: 1760000000000 });
const DENY_ADMIN = hPolicy("p-deny", "deny", '(c) => c.kind === "fetch" && c.url.startsWith("https://b.example/admin/")', "No admin pages");
const ASK_B = hPolicy("p-ask", "ask", '(c) => c.host === "b.example"', "Check with me on b.example");
const ALLOW_B = hPolicy("p-allow", "allow", '(c) => c.host === "b.example"', "b.example is fine");
const actPolicy = (id, effect, source, label) => ({ ...hPolicy(id, effect, source, label), consumer: "act" });

/**
 * A run the worker built on tab 7, started on `start`, whose model calls `calls` in turn then answers "done". `card(tool)`
 * answers a call's card, `ask(kind, ref)` a nested ask; `clickTo` moves the tab to its value on a click; `precheck(payload)`
 * plays the page's precheck. Returns the worker, the run's hash and its policy records.
 */
async function hostRun(calls, { start = H_START, local: extraLocal = {}, policies = [], clickTo = {}, precheck = () => undefined, card = () => true, ask = () => true, localFails: localFail } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: start, title: "Site" };
    let turns = 0, docN = 1, bg, hash;
    const seen = [], cards = [], asks = [], answered = new Set();
    const sender = () => ({ tab: { id: 7, url: tab.url }, url: tab.url, origin: new URL(tab.url).origin, frameId: 0, documentId: `doc-${docN}` });
    const commit = (url) => { tab.url = url; docN++; bg.commit(7, { documentId: `doc-${docN}`, url }); };
    const ready = async (url) => {
        const r = plain(await bg.send({ type: "CONTENT_READY" }, sender()));
        for (const a of r?.adopt ?? []) void bg.send({ type: "RUN_READOPTED", payload: { runId: a.runId, pageInfo: `You are on ${url}` } }, sender());
    };
    bg = loadBackground({
        config: HOST_CONFIG, openTabs: [tab], siteGate: true, local: { ml_policies_global: policies, ml_site_always: ["https://site.example", "https://b.example"], ...extraLocal }, localFails: localFail,
        onFetch: async (call) => {
            if (call.url.startsWith("https://b.example/") || call.url.startsWith("https://site.example/api")) return { ok: true, status: 200, url: call.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/html; charset=utf-8" : null) }, text: async () => "<h1>B</h1>", arrayBuffer: async () => new TextEncoder().encode("<h1>B</h1>").buffer, body: null };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const next = calls[turns++];
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval && !answered.has(`${e.id}:${e.seq}`)) {
                    answered.add(`${e.id}:${e.seq}`);
                    cards.push(e.tool);
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: !!card(e.tool) } });
                }
                for (const a of e?.asks ?? []) {
                    if (a.state !== "pending" || answered.has(a.id)) continue;
                    answered.add(a.id);
                    asks.push({ kind: a.kind, line: a.why?.line });
                    const d = ask(a.kind, { runId: e.id, seq: e.seq, id: a.id });
                    if (d === undefined) continue;
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision: d === true, ...(typeof d === "string" ? { feedback: d } : {}) } });
                }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.precheck) return precheck(p) ?? { result: "", precheckFailed: false };
            if (p.renderOnly || p.readonlyTry || p.geometry) return { result: "" };
            if (p.name === "navigate") {
                const to = p.args.url;
                commit(to);
                setTimeout(() => void ready(to), 5);
                return { result: `Navigating to ${to}` };
            }
            if (p.name === "click" && clickTo[p.args.selector]) { const to = clickTo[p.args.selector]; commit(to); setTimeout(() => void ready(to), 5); return { result: `Clicked ${p.args.selector}.` }; }
            return { result: `ran ${p.name}` };
        },
    });
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "work on the site", surface: "hud" }));
    for (let i = 0; i < 800 && turns <= calls.length; i++) await sleep(1);
    await sleep(60);
    const recs = async () => plain(await bg.context.__mlRunLog.all()).filter((r) => r.run === hash);
    const pol = async () => (await recs()).filter((r) => r.subsystem === "policy");
    return { bg, hash, tab, cards, asks, recs, pol };
}

test("R3: policy/arrival-denied and policy/arrival-asks mask a registered value in the arrival URL (detail.url)", T, async () => {
    const v = val("3");
    // denied
    {
        const r = await hostRun([{ name: "click", args: { selector: "#admin" } }], { policies: [DENY_ADMIN], clickTo: { "#admin": `${H_ADMIN}?k=${v}` }, ask: () => undefined, local: { ml_secret_registry: [{ name: NAME, value: v }] } });
        const rec = (await r.pol()).find((x) => x.kind === "arrival-denied");
        assert.ok(rec, `an arrival-denied record: ${JSON.stringify(await r.pol())}`);
        noValue(rec, v, "denied");
        assert.equal(rec.detail.url, `${H_ADMIN}?k=${mark()}`, `denied detail.url: ${rec.detail.url}`);
        assert.equal(rec.detail.tool, "arrival");
    }
    // asks
    {
        const r = await hostRun([{ name: "click", args: { selector: "#docs" } }, { name: "scroll", args: {} }], { policies: [ASK_B], clickTo: { "#docs": `${H_OTHER}?k=${v}` }, ask: () => true, local: { ml_secret_registry: [{ name: NAME, value: v }] } });
        const rec = (await r.pol()).find((x) => x.kind === "arrival-asks");
        assert.ok(rec, `an arrival-asks record: ${JSON.stringify(await r.pol())}`);
        noValue(rec, v, "asks");
        assert.equal(rec.detail.url, `${H_OTHER}?k=${mark()}`, `asks detail.url: ${rec.detail.url}`);
        assert.equal(rec.detail.tool, "arrival");
    }
});

test("R4: policy/deny for a click on a denied link masks a registered value in the link URL (detail.url)", T, async () => {
    const v = val("4");
    const hrefs = { "#admin-link": `${H_ADMIN}?k=${v}` };
    const r = await hostRun([{ name: "click", args: { selector: "#admin-link" } }], { policies: [DENY_ADMIN], precheck: (p) => (hrefs[p.args.selector] ? { result: "", precheckFailed: false, href: hrefs[p.args.selector] } : undefined), local: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = (await r.pol()).find((x) => x.kind === "deny" && x.detail?.tool === "click");
    assert.ok(rec, `a policy/deny click record: ${JSON.stringify(await r.pol())}`);
    noValue(rec, v, "record");
    assert.equal(rec.detail.url, `${H_ADMIN}?k=${mark()}`, `detail.url: ${rec.detail.url}`);
});

test("R5: policy/<decision> for a click or type masks a registered value in the tab URL and the element name (detail.url, detail.element)", T, async () => {
    const v = val("5");
    const START_V = `https://site.example/page?k=${v}`;
    const elements = (map) => (p) => (map[p.args.selector] ? { result: "", precheckFailed: false, element: map[p.args.selector] } : undefined);
    const DENY_CLICK = actPolicy("a-deny-click", "deny", '(c) => c.action === "click" && c.element.name !== "Approve This Draft"', "Only Approve This Draft");
    const DENY_TYPE = actPolicy("a-deny-type", "deny", '(c) => c.action === "type"', "No typing");
    const ALLOW_CLICK = actPolicy("a-allow-click", "allow", '(c) => c.action === "click" && c.url.startsWith("https://site.example/")', "Click on site.example");
    {
        const r = await hostRun([{ name: "click", args: { selector: "#delete" } }, { name: "type", args: { selector: "#field", text: "x" } }], {
            start: START_V, policies: [DENY_CLICK, DENY_TYPE],
            precheck: elements({ "#delete": { tag: "button", href: null, name: `Delete ${v}` }, "#field": { tag: "input", href: null, name: `Search ${v}` } }),
            local: { ml_secret_registry: [{ name: NAME, value: v }] },
        });
        const deny = (await r.pol()).filter((x) => x.kind === "deny");
        assert.deepEqual(deny.map((x) => x.detail.tool), ["click", "type"], JSON.stringify(await r.pol()));
        for (const rec of deny) {
            noValue(rec, v, `deny ${rec.detail.tool}`);
            assert.equal(rec.detail.url, `https://site.example/page?k=${mark()}`, `${rec.detail.tool} detail.url: ${rec.detail.url}`);
            assert.ok(String(rec.detail.element).includes(mark()), `${rec.detail.tool} detail.element: ${rec.detail.element}`);
        }
    }
    {
        const r = await hostRun([{ name: "click", args: { selector: "#delete" } }], {
            start: START_V, policies: [ALLOW_CLICK],
            precheck: elements({ "#delete": { tag: "button", href: null, name: `Delete ${v}` } }),
            local: { ml_secret_registry: [{ name: NAME, value: v }] },
        });
        const rec = (await r.pol()).find((x) => x.kind === "allow" && x.detail?.tool === "click");
        assert.ok(rec, `a policy/allow click record: ${JSON.stringify(await r.pol())}`);
        noValue(rec, v, "allow");
        assert.equal(rec.detail.url, `https://site.example/page?k=${mark()}`, `allow detail.url: ${rec.detail.url}`);
        assert.ok(String(rec.detail.element).includes(mark()), `allow detail.element: ${rec.detail.element}`);
    }
});

test("R6: policy/lapsed masks a registered value in the fetch_url URL and in the lapsed policy's label (detail.url, detail.policy)", T, async () => {
    const v = val("6");
    const url = `https://b.example/q?k=${v}`;
    const r = await hostRun([{ name: "fetch_url", args: { url } }], {
        local: { ml_policies_lapsed: { "*": [{ id: "g6", scope: "global", consumer: "fetch", source: '(c) => c.host === "b.example"', label: `reads ${v}`, cause: "removed", at: 1 }] }, ml_secret_registry: [{ name: NAME, value: v }] },
    });
    const rec = (await r.pol()).find((x) => x.kind === "lapsed");
    assert.ok(rec, `a policy/lapsed record: ${JSON.stringify(await r.pol())}`);
    assert.equal(rec.reason, "removed");
    assert.equal(rec.detail.tool, "fetch_url");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.policy).includes(mark()), `detail.policy: ${rec.detail.policy}`);
    assert.equal(rec.detail.url, `https://b.example/q?k=${mark()}`, `detail.url: ${rec.detail.url}`);
});

test("R7: policy/<decision> for navigate and fetch_url masks a registered value in the destination and fetch URL (detail.url)", T, async () => {
    const v = val("7");
    const r = await hostRun([
        { name: "navigate", args: { url: `https://b.example/docs?k=${v}` } },
        { name: "fetch_url", args: { url: `https://b.example/data?k=${v}` } },
    ], { policies: [ALLOW_B], local: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const allow = (await r.pol()).filter((x) => x.kind === "allow");
    const nav = allow.find((x) => x.detail.tool === "navigate");
    const fet = allow.find((x) => x.detail.tool === "fetch_url");
    assert.ok(nav, `a policy/allow navigate record: ${JSON.stringify(await r.pol())}`);
    assert.ok(fet, `a policy/allow fetch_url record: ${JSON.stringify(await r.pol())}`);
    noValue(nav, v, "navigate");
    noValue(fet, v, "fetch_url");
    assert.equal(nav.detail.url, `https://b.example/docs?k=${mark()}`, `navigate detail.url: ${nav.detail.url}`);
    assert.equal(fet.detail.url, `https://b.example/data?k=${mark()}`, `fetch_url detail.url: ${fet.detail.url}`);
});

test("R14: run-host policy/broken-policy masks a registered value in the broken policy's label (detail.policy); policy/broken holds only the policy id", T, async () => {
    const v = val("14");
    const broken = { id: "p-b", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => c.smell", label: `reads ${v}`, origin: "person", created: 1 };
    const r = await hostRun([{ name: "fetch_url", args: { url: "https://b.example/data" } }], { policies: [broken], card: () => true, local: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const recs = await r.pol();
    const ask = recs.find((x) => x.kind === "broken-policy");
    assert.ok(ask, `a policy/broken-policy record: ${JSON.stringify(recs)}`);
    noValue(ask, v, "broken-policy");
    assert.ok(String(ask.detail.policy).includes(mark()), `broken-policy detail.policy: ${ask.detail.policy}`);
    assert.equal(ask.detail.id, "p-b");
    const brk = recs.find((x) => x.kind === "broken");
    assert.ok(brk, `a policy/broken record: ${JSON.stringify(recs)}`);
    assert.equal(brk.detail.policy, "p-b", "the broken record names the policy by its id");
    assert.ok(!JSON.stringify(recs).includes(v), "no policy record holds the value");
});

test("R26: run-host policy records name the policy by its id in detail.policy and its label in detail.label, keep no reason, and write an unregistered label as it is (pin)", T, async () => {
    const v = val("26");
    const DENY_CLICK = actPolicy("a-deny-26", "deny", '(c) => c.action === "click"', `reads ${v}`);
    const r = await hostRun([{ name: "click", args: { selector: "#delete" } }], { policies: [DENY_CLICK], precheck: (p) => (p.args.selector === "#delete" ? { result: "", precheckFailed: false, element: { tag: "button", href: null, name: "Delete" } } : undefined) });
    const rec = (await r.pol()).find((x) => x.kind === "deny");
    assert.ok(rec, `a policy/deny record: ${JSON.stringify(await r.pol())}`);
    assert.equal(rec.detail.tool, "click", "the builtin tool name is unchanged");
    assert.equal(rec.detail.policy, "a-deny-26", "the policy is named by its id, never its label");
    assert.equal(rec.detail.label, `reads ${v}`, "the label is said into detail.label; no registered value is in it, so it is written as it is");
    assert.ok(!("reason" in rec), `the record keeps no reason: ${JSON.stringify(rec.reason)}`);
    assert.equal(JSON.stringify(rec.detail).split(v).length - 1, 1, "the unregistered label text is in detail.label only");
});

test("R39: a registered value in slug form used as a policy label is absent from the stored record and the whole log; detail.label is the marker and no reason is kept", T, async () => {
    const v = "s3cr3t39-9f3k7q2x";
    assert.match(v, /^[a-z0-9][a-z0-9-]{0,31}$/);
    const DENY_SLUG = actPolicy("a-deny-slug", "deny", '(c) => c.action === "click"', v);
    const r = await hostRun([{ name: "click", args: { selector: "#delete" } }], { policies: [DENY_SLUG], precheck: (p) => (p.args.selector === "#delete" ? { result: "", precheckFailed: false, element: { tag: "button", href: null, name: "Delete" } } : undefined), local: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = (await r.pol()).find((x) => x.kind === "deny");
    assert.ok(rec, `a policy/deny record: ${JSON.stringify(await r.pol())}`);
    assert.ok(!("reason" in rec), `the record keeps no reason: ${JSON.stringify(rec.reason)}`);
    assert.equal(rec.detail.label, mark(), `detail.label: ${rec.detail.label}`);
    noValue(rec, v, "record");
    assert.ok(!JSON.stringify(await r.recs()).includes(v), "a log record holds the value");
});

test("R39B: arrival records hold the policy's label in detail.label with a registered value masked, the quote-holding one included, and keep no reason", T, async () => {
    const v = val("39b");
    const DENY_L = hPolicy("p-deny-39b", "deny", '(c) => c.kind === "fetch" && c.url.startsWith("https://b.example/admin/")', `reads ${v}`);
    {
        const r = await hostRun([{ name: "click", args: { selector: "#go" } }], { policies: [DENY_L], clickTo: { "#go": H_ADMIN }, ask: () => undefined, local: { ml_secret_registry: [{ name: NAME, value: v }] } });
        const rec = (await r.pol()).find((x) => x.kind === "arrival-denied");
        assert.ok(rec, `an arrival-denied record: ${JSON.stringify(await r.pol())}`);
        assert.equal(rec.detail.label, `reads ${mark()}`, `arrival-denied detail.label: ${rec.detail.label}`);
        assert.equal(rec.detail.tool, "arrival");
        assert.equal(rec.detail.url, H_ADMIN, `arrival-denied detail.url: ${rec.detail.url}`);
        assert.ok(!("reason" in rec), `arrival-denied keeps no reason: ${JSON.stringify(rec.reason)}`);
        noValue(rec, v, "denied");
        assert.ok(!JSON.stringify(await r.recs()).includes(v), "a log record holds the value");
    }
    const qv = `s3cr3t39b"q9f3k7q2x`;
    const ASK_Q = hPolicy("p-ask-39b", "ask", '(c) => c.host === "b.example"', `reads ${qv}`);
    {
        const r = await hostRun([{ name: "click", args: { selector: "#docs" } }, { name: "scroll", args: {} }], { policies: [ASK_Q], clickTo: { "#docs": H_OTHER }, ask: () => true, local: { ml_secret_registry: [{ name: NAME, value: qv }] } });
        const rec = (await r.pol()).find((x) => x.kind === "arrival-asks");
        assert.ok(rec, `an arrival-asks record: ${JSON.stringify(await r.pol())}`);
        assert.equal(rec.detail.label, `reads ${mark()}`, `arrival-asks detail.label: ${rec.detail.label}`);
        assert.equal(rec.detail.tool, "arrival");
        assert.equal(rec.detail.url, H_OTHER, `arrival-asks detail.url: ${rec.detail.url}`);
        assert.ok(!("reason" in rec), `arrival-asks keeps no reason: ${JSON.stringify(rec.reason)}`);
        noValue(rec, qv, "asks");
        assert.ok(!JSON.stringify(await r.recs()).includes("s3cr3t39b"), "a first part of the quote-holding value is in the log");
    }
});

test("R39C: an arrival whose saved policies could not be read records reason unread and no detail.label", T, async () => {
    const r = await hostRun([{ name: "click", args: { selector: "#go" } }], { clickTo: { "#go": H_OTHER }, ask: () => undefined, localFails: (key) => Array.isArray(key) && key.includes("ml_policies_global") });
    const recs = (await r.pol()).filter((x) => x.kind === "arrival-asks");
    assert.equal(recs.length, 1, `one arrival-asks record: ${JSON.stringify(await r.pol())}`);
    const rec = recs[0];
    assert.equal(rec.reason, "unread", `reason: ${JSON.stringify(rec.reason)}`);
    assert.ok(!("label" in rec.detail), `detail.label: ${JSON.stringify(rec.detail.label)}`);
    assert.equal(rec.detail.tool, "arrival");
    assert.equal(rec.detail.url, H_OTHER, `detail.url: ${rec.detail.url}`);
});

test("R39D: an approved files rule's record holds the pattern in detail.rule with a registered value masked, the quote-holding one included, and keeps no reason", async () => {
    const F = await import("../src/sw/sw-files-proposal.ts");
    const { filesRuleCard } = await import("../src/sw/files-rule-proposal.ts");
    const v = val("39d"), qv = `s3cr3t39d"q9f3k7q2x`;
    const run = newRun("39d");
    reg([[NAME, v], ["RED_Q", qv]]);
    try {
        for (const value of [v, qv]) {
            const p = { effect: "hide", pattern: `/files/agent/${value}/.env`, reason: "r" };
            F.approveFilesRule(run, filesRuleCard(p, { reason: "r", globalFull: false, preview: { paths: [], more: 0, stopped: false } }), p, false);
        }
        const recs = (await recsOf(run)).filter((x) => x.kind === "added");
        assert.equal(recs.length, 2, JSON.stringify(await recsOf(run)));
        const [plainRec, quoteRec] = recs;
        assert.equal(plainRec.detail.rule, `/files/agent/${mark()}/.env`, `plain detail.rule: ${plainRec.detail.rule}`);
        assert.equal(plainRec.detail.effect, "hide");
        assert.equal(plainRec.detail.tool, "propose_files_rule");
        assert.equal(plainRec.detail.scope, "session");
        assert.ok(!("reason" in plainRec), `plain keeps no reason: ${JSON.stringify(plainRec.reason)}`);
        noValue(plainRec, v, "plain");
        assert.equal(quoteRec.detail.rule, `/files/agent/${mark("RED_Q")}/.env`, `quote detail.rule: ${quoteRec.detail.rule}`);
        assert.ok(!("reason" in quoteRec), `quote keeps no reason: ${JSON.stringify(quoteRec.reason)}`);
        noValue(quoteRec, qv, "quote");
        assert.ok(!JSON.stringify(await recsOf(run)).includes("s3cr3t39d"), "a first part of the quote-holding value is in the stored records");
    } finally { none(); }
});

test("R39E: a value registered after the record is masked on read for a policy record's detail.label and detail.rule", async () => {
    const v = val("39e"), run = newRun("39e");
    none();
    recordRunLog(run, { level: "warn", subsystem: "policy", kind: "arrival-asks", detail: { label: `reads ${v}`, tool: "arrival", url: "https://b.example/docs" } });
    recordRunLog(run, { subsystem: "policy", kind: "added", detail: { policy: "r1", rule: `/files/agent/${v}/.env`, effect: "hide", tool: "propose_files_rule", scope: "session" } });
    const stored = await recsOf(run);
    assert.equal(stored.length, 2, JSON.stringify(stored));
    assert.equal(stored[0].detail.label, `reads ${v}`, "control: with the registry empty the record holds the text as written");
    assert.equal(stored[1].detail.rule, `/files/agent/${v}/.env`, "control: with the registry empty the record holds the pattern as written");
    reg([[NAME, v]]);
    try {
        const read = await readOf(run);
        noValue(read, v, "read");
        assert.equal(read[0].detail.label, `reads ${mark()}`, `read detail.label: ${read[0].detail.label}`);
        assert.equal(read[1].detail.rule, `/files/agent/${mark()}/.env`, `read detail.rule: ${read[1].detail.rule}`);
        assert.ok(!logText(read).includes(v), "logText leaks the value");
    } finally { none(); }
});

test("R40b: run-host policy/broken-policy with a double quote in the label masks the registered value before speakable rewrites the quote", T, async () => {
    const qv = `s3cr3t40"q9f3k7q2x`;
    const broken = { id: "p-q", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => c.smell", label: `reads ${qv}`, origin: "person", created: 1 };
    const r = await hostRun([{ name: "fetch_url", args: { url: "https://b.example/data" } }], { policies: [broken], card: () => true, local: { ml_secret_registry: [{ name: NAME, value: qv }] } });
    const recs = await r.pol();
    const ask = recs.find((x) => x.kind === "broken-policy");
    assert.ok(ask, `a policy/broken-policy record: ${JSON.stringify(recs)}`);
    assert.ok(!JSON.stringify(recs).includes(qv), "the quote-holding value is in the log");
    assert.ok(!JSON.stringify(recs).includes("s3cr3t40"), "a part of the value is in the log");
    assert.ok(String(ask.detail.policy).includes(mark()), `detail.policy: ${ask.detail.policy}`);
});

// --- python_install: the index URL it reads, the package name and the wheel filename it logs ---

const fs = await import("node:fs");
const path = await import("node:path");
const ROOT = path.resolve(import.meta.dirname, "..");
const { wheel: wheelZip } = await import("./fixtures/wheel-zip.mjs");
const { createHash } = await import("node:crypto");
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const LOCK_URL = "chrome-extension://test/pyodide/pyodide-lock.json";
const NOT_FOUND = { ok: false, status: 404, headers: { get: () => null }, body: null, text: async () => "", json: async () => { throw new Error("404"); } };
const jsonBody = (obj) => { const t = JSON.stringify(obj); return { ok: true, status: 200, headers: { get: () => "application/json" }, body: new Response(t).body, text: async () => t, json: async () => obj, arrayBuffer: async () => new TextEncoder().encode(t).buffer }; };
const lockText = fs.readFileSync(path.join(ROOT, "pyodide-core/pyodide-lock.json"), "utf8");
function serveLock(bg, pypi, wheels) {
    const real = bg.context.fetch;
    bg.context.fetch = async (url, ...rest) => {
        const u = String(url);
        if (u === LOCK_URL) return { ok: true, status: 200, url: u, headers: { get: () => "application/json" }, text: async () => lockText, json: async () => JSON.parse(lockText) };
        if (u.startsWith("https://pypi.org/")) { const v = pypi.get(u); return v === undefined || v === null ? NOT_FOUND : jsonBody(v); }
        if (u.startsWith("https://files.pythonhosted.org/")) { const b = wheels.get(u); return b ? new Response(b) : NOT_FOUND; }
        return real(url, ...rest);
    };
}
/** A run whose model calls `calls` in turn; `answer(card, send)` is the person (default: deny). */
async function pkgRun(calls, { answer = (_ev, send) => send(false), index = new Map(), files = new Map(), localExtra = {}, onPyInstallTest } = {}) {
    const cards = [];
    let n = 0, bg;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(), ...(onPyInstallTest ? { onPyInstallTest: (msg) => onPyInstallTest(msg, bg) } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_always: ["https://site.example"], ...localExtra },
        openTabs: [{ id: 7, url: "https://site.example/page", title: "Site" }],
        onFetch: async (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const step = calls[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            const ev = msg.type === "ML_DEBUG_TO_PAGE" ? msg.event : undefined;
            if (ev?.awaitingApproval) {
                const card = JSON.parse(JSON.stringify(ev));
                cards.push(card);
                const send = (decision, files) => bg.send({ type: "SET_APPROVAL", payload: { runId: card.id, seq: card.seq, decision, ...(files !== undefined ? { files: vm.runInContext("JSON.parse", bg.context)(JSON.stringify(files)) } : {}) } });
                void Promise.resolve(answer(card, send));
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.finish) return { result: "" };
            if (msg.payload?.renderOnly || msg.payload?.precheck || msg.payload?.readonlyTry) return {};
            return { result: "" };
        },
    });
    serveLock(bg, index, files);
    bg.commit?.(7, { documentId: "doc-1", url: "https://site.example/page" });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 20 });
    for (let i = 0; i < 4000 && n <= calls.length; i++) await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 60; i++) await new Promise((r) => setTimeout(r, 0));
    const recs = async () => plain(await bg.context.__mlRunLog.all()).filter((r) => r.run === hash);
    return { bg, hash, cards, recs };
}
const pkgIndex = (name, wheelBytes, version = "0.9.0", corrupt = false) => {
    const fn = `${name}-${version}-py3-none-any.whl`;
    const url = `https://files.pythonhosted.org/packages/ab/cd/${fn}`;
    const bytes = corrupt ? wheelBytes : wheelBytes;
    const file = { filename: fn, size: bytes.byteLength, digests: { sha256: sha256(bytes) }, url, yanked: false };
    const meta = { info: { name, version, requires_python: null, requires_dist: null }, urls: [file], releases: { [version]: [file] } };
    return { fn, url, bytes, index: new Map([[`https://pypi.org/pypi/${name}/json`, meta]]), files: new Map([[url, bytes]]) };
};

test("R8: python/pkg-index masks a registered value in the index URL (detail.url)", T, async () => {
    const v = val("8");
    const p = pkgIndex(v, wheelZip([[`${v}.py`, "def x(): return 1\n"]], { dist: `${v}-0.9.0.dist-info` }));
    const r = await pkgRun([{ name: "python_install", args: { name: v } }], { index: p.index, files: p.files, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    assert.ok(r.cards.length >= 1, "control: the card was raised");
    const rec = (await r.recs()).find((x) => x.subsystem === "python" && x.kind === "pkg-index");
    assert.ok(rec, `a python/pkg-index record: ${JSON.stringify(await r.recs())}`);
    noValue(rec, v, "record");
    assert.equal(rec.detail.url, `https://pypi.org/pypi/${mark()}/json`, `detail.url: ${rec.detail.url}`);
});

/**
 * The rows the worker froze for a synthetic PyPI package: the answer judgeAnswer accepts. The card shown to the person
 * carries these rows masked (`forStored` at sw-run-host.ts:2727, before the card is emitted), so answering with the card
 * as shown is refused as `files-differ`. R30 and R31 answer with the frozen rows, the answer that reaches the install
 * and its pkg-install record.
 */
const frozenRows = (v, p) => [{ name: v, version: "0.9.0", filename: p.fn, source: "pypi", size: p.bytes.byteLength, sha256: sha256(p.bytes) }];
const OK_INSTALL = () => ({ ok: true });

test("R30: python/pkg-install masks a registered value in the package name (detail.name)", T, async () => {
    const v = val("30");
    const p = pkgIndex(v, wheelZip([[`${v}.py`, "def x(): return 1\n"]], { dist: `${v}-0.9.0.dist-info` }));
    const r = await pkgRun([{ name: "python_install", args: { name: v } }], { index: p.index, files: p.files, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] }, onPyInstallTest: OK_INSTALL, answer: (card, send) => send(true, frozenRows(v, p)) });
    const rec = (await r.recs()).find((x) => x.subsystem === "python" && x.kind === "pkg-install");
    assert.ok(rec, `a python/pkg-install record: ${JSON.stringify(await r.recs())}`);
    assert.equal(rec.reason, "ok", `reason: ${rec.reason}`);
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.name).includes(mark()), `detail.name: ${rec.detail.name}`);
});

test("R31: python/pkg-install masks a registered value in the wheel filename (detail.filename)", T, async () => {
    const v = val("31");
    const p = pkgIndex(v, Buffer.from("not a zip"), "0.9.0", true);
    const r = await pkgRun([{ name: "python_install", args: { name: v } }], { index: p.index, files: p.files, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] }, answer: (card, send) => send(true, frozenRows(v, p)) });
    const rec = (await r.recs()).find((x) => x.subsystem === "python" && x.kind === "pkg-install");
    assert.ok(rec, `a python/pkg-install record: ${JSON.stringify(await r.recs())}`);
    assert.notEqual(rec.reason, "ok");
    noValue(rec, v, "record");
    assert.ok(String(rec.detail.filename).includes(mark()), `detail.filename: ${rec.detail.filename}`);
    assert.ok(String(rec.detail.name).includes(mark()), `detail.name: ${rec.detail.name}`);
});

test("R53: a registered value carried percent-encoded in a fetch_url URL is absent from policy/<decision> detail.url, the marker present", T, async () => {
    const raw = "s3cr3t53/ok9f3k7q2x";
    const enc = encodeURIComponent(raw);
    assert.ok(enc !== raw && enc.includes("%2F"), `control: the URL carries the encoded form ${enc}`);
    const url = `https://b.example/data?k=${enc}`;
    const r = await hostRun([{ name: "fetch_url", args: { url } }], { policies: [ALLOW_B], local: { ml_secret_registry: [{ name: NAME, value: raw }] } });
    const rec = (await r.pol()).find((x) => x.kind === "allow" && x.detail?.tool === "fetch_url");
    assert.ok(rec, `a policy/allow fetch_url record: ${JSON.stringify(await r.pol())}`);
    noValue(rec, enc, "encoded");
    noValue(rec, raw, "raw");
    assert.ok(String(rec.detail.url).includes(mark()), `detail.url: ${rec.detail.url}`);
});

// --- propose_manifest with a library: the module name, the load's reason, the stored library id ---

const LIB_SOURCE = `"""Stats."""\ndef total(xs, start=0):\n    return sum(xs) + start\nSCALE = 2\n`;
const LIB_FILE = "/w/proj/lib/stats.py";
const LIB_ADMITTED = { why: "", defs: [{ name: "total", signature: "xs, start=0" }], constants: ["SCALE"] };
async function libraryRun(steps, { files = { [LIB_FILE]: LIB_SOURCE }, shape = LIB_ADMITTED, load = { why: "" }, localExtra = {} } = {}) {
    const host = fakeNativeHost({
        landlockAbi: null,
        fs: Object.fromEntries(Object.entries(files).map(([p, t]) => [p, sha256(Buffer.from(t))])),
        done: (_id, spawned) => spawned?.argv?.[0] === "cat" ? { out: files[`${spawned.cwd}/${spawned.argv[1]}`] ?? files[spawned.argv[1]] ?? "", err: "", code: 0 } : { out: "", err: "", code: 0 },
    });
    const onPyRun = (msg) => {
        if (!msg.library) return { ok: true, value: null, stdout: "" };
        const probe = msg.library.op === "shape" && msg.library.lib.source === "";
        const answer = typeof shape === "function" ? shape(msg.library.lib) : probe ? { why: "" } : shape;
        return { ok: true, stdout: "", library: msg.library.op === "shape" ? answer : load };
    };
    const onStep = async (bg, ev) => { for (const a of ev.asks ?? []) if (a.state === "pending") void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } }); };
    const onApproval = (ev) => (ev.tool !== "propose_manifest" ? true : true);
    let bg;
    const r = await runOn("userScripts", steps, { ...NO_FETCH, onNative: host.onNative, onPyRun, configExtra: ON, onStep, onApproval, localExtra, onBg: (b) => { bg = b; } });
    return { ...r, stored: () => bg.localStore.ml_libraries_global ?? [], bg };
}
const proposeLib = (library) => ({ name: "propose_manifest", args: { library, scope: "global" } });

test("R32: python/library-disagreed masks a registered value in the module name and in the load's reason (detail.module, detail.why)", T, async () => {
    const v = val("32");
    const r = await libraryRun([proposeLib({ path: "lib/stats.py", module: v })], { load: { why: `refused ${v}` }, localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const rec = (await r.bg.context.__mlRunLog.all()).map(plain).find((x) => x.subsystem === "python" && x.kind === "library-disagreed");
    assert.ok(rec, `a python/library-disagreed record: ${JSON.stringify((await r.bg.context.__mlRunLog.all()).map(plain).filter((x) => x.subsystem === "python"))}`);
    noValue(rec, v, "record");
    assert.equal(rec.detail.module, mark(), `detail.module: ${rec.detail.module}`);
    assert.ok(String(rec.detail.why).includes(mark()), `detail.why: ${rec.detail.why}`);
});

test("R33: python/library-added masks a registered value in the module name (detail.module) and the library id is the stored one, no value", T, async () => {
    const v = val("33");
    const r = await libraryRun([proposeLib({ path: "lib/stats.py", module: v })], { localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    const stored = plain(r.stored());
    assert.equal(stored.length, 1, `control: the library was stored: ${JSON.stringify(stored)}`);
    const rec = (await r.bg.context.__mlRunLog.all()).map(plain).find((x) => x.subsystem === "python" && x.kind === "library-added");
    assert.ok(rec, "a python/library-added record");
    assert.equal(rec.reason, "proposed");
    noValue(rec, v, "record");
    assert.equal(rec.detail.module, mark(), `detail.module: ${rec.detail.module}`);
    assert.equal(rec.detail.library, stored[0].id, "the library id is the stored one (a generated id, not caller text)");
    assert.notEqual(rec.detail.library, v);
});

// --- cell/facts: a registered value a cell's facts stored ---

const CF_SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
async function cfRun(tool, args, { localExtra = {} } = {}) {
    let turns = 0;
    const sent = [];
    const calls = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, autoApproveReadonly: true },
        siteGate: true, openTabs: [CF_SITE], local: { ...localExtra },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            sent.push(JSON.stringify(c.body.messages));
            calls.push(plain(c.body.messages));
            return ++turns === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => msg.type !== "PY_RUN" ? { ok: true, prewarm: "started" } : { ok: true, value: "FULL PATH", stdout: "" },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "PAGE RAN" };
            return undefined;
        },
    });
    await bg.context.__mlStartUserRunForTest(CF_SITE.id, { task: "compute", surface: "hud" });
    for (let i = 0; i < 3000 && turns < 2; i++) await tick();
    await new Promise((r) => setTimeout(r, 20));
    const done = bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.tool === tool && !m.event.pending && m.event.result !== undefined).map(([, m]) => plain(m.event)).at(-1);
    const records = (await bg.context.__mlRunLog.all()).filter((r) => r.subsystem === "cell" && r.kind === "facts").map(plain);
    return { bg, done, records, sent: sent.join("\n"), calls };
}

test("R38: cell/facts masks a registered value a cell's facts stored (detail.cell): the name is the marker, shape unchanged, the model reads nothing of it", T, async () => {
    const v = val("38");
    const r = await cfRun("exec", { js: `return ${v}` }, { localExtra: { ml_secret_registry: [{ name: NAME, value: v }] } });
    assert.ok(r.done, "control: the step ended");
    assert.equal(r.records.length, 1, `one cell/facts record: ${JSON.stringify(r.records)}`);
    const rec = r.records[0];
    noValue(rec, v, "record");
    assert.equal(rec.detail.cell.lang, "js");
    assert.equal(rec.detail.cell.ran, "outside");
    assert.equal(rec.detail.cell.realm, "worker");
    // `return <identifier>` is refused by the evaluator as Denied (`'<name>' is not available`), so the kind is "denied".
    assert.deepEqual(rec.detail.cell.why, { kind: "denied", name: mark() }, `detail.cell.why: ${JSON.stringify(rec.detail.cell.why)}`);
    // The second chat call carries the transcript back: the model's OWN assistant message repeats the cell it wrote
    // (`return <v>` is the model's code, not a leak). What the model is TOLD back is the tool message(s).
    const toolText = r.calls.at(-1).filter((m) => m.role === "tool")
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
    assert.ok(toolText.length > 0, "control: the model got a tool result to read");
    assert.ok(!toolText.includes(v), `the tool result the model read carries the value: ${toolText}`);
});

// --- a run with no tab whose navigate opens one: tab/nav-opened, the plain record and the person-moves one ---

const NT_PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const ntNav = (url) => ({ name: "navigate", args: { url } });
const NT_OTHER = "https://other.example/landing";

async function noTabRun({ first, local = {}, onTabsGet }) {
    const script = [...first];
    const holder = {};
    let bg;
    bg = loadBackground({
        openCreated: true, openTabs: [{ id: 8, windowId: 3, active: false, url: NT_OTHER, title: "Other" }], local,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval && msg.event.tool !== "navigate" && msg.event.tool !== "fetch_url") {
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, { tab: { id: t, url: msg.event.url ?? NT_OTHER }, url: "chrome-extension://test/sidebar.html", frameId: 1 });
            }
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: `ran on ${t}` };
        },
        ...(onTabsGet ? { onTabsGet: (id, answer) => onTabsGet(id, answer, holder) } : {}),
    });
    bg.commit?.(8, { documentId: "doc-8", url: NT_OTHER });
    const port = bg.connect("ml-sessions", NT_PAGE);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 900, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 6, target: { kind: "detached" } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 900)), "agent.start with no tab starts");
    const answer = port.messages.find((m) => m.type === "result" && m.id === 900).result;
    assert.equal(answer.ok, true, `a detached run starts: ${JSON.stringify(answer)}`);
    const hash = answer.data.session.hash;
    holder.hash = hash;
    port.send({ type: "events", sub: 1, hash });
    const events = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const cards = (tool = "navigate") => {
        const seen = new Map();
        for (const e of [...events(), ...bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event)]) if (e?.awaitingApproval && e.tool === tool && !seen.has(e.seq)) seen.set(e.seq, e);
        return [...seen.values()];
    };
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const answerCard = async (decision, id = 50) => {
        assert.ok(await until(() => cards().length > 0), "the navigate card is shown");
        const card = cards().at(-1);
        port.send({ type: "cmd", id, command: { type: "approval.answer", session: { runtime: "local", hash }, seq: card.seq, decision } });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), "the answer is taken");
        return card;
    };
    const tabLog = async () => (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.subsystem === "tab").map(plain);
    return { bg, hash, port, cards, answerCard, live, tabLog };
}

test("R1: tab/nav-opened masks a registered value in the opened URL (detail.url), in the plain record and the person-moves one", T, async () => {
    const v = val("1");
    const url = `https://news.example/today?s=${v}`;
    // plain
    {
        const r = await noTabRun({ first: [ntNav(url)], local: { ml_secret_registry: [{ name: NAME, value: v }] } });
        const card = await r.answerCard("approve");
        assert.equal(card.renderIn?.target, `https://news.example/today?s=${mark()}`, "the card shows the target masked");
        assert.ok(await until(() => !r.live()), "the turn ends");
        const rec = (await r.tabLog()).find((x) => x.kind === "nav-opened");
        assert.ok(rec, `a tab/nav-opened record: ${JSON.stringify(await r.tabLog())}`);
        assert.equal(rec.reason, undefined, "the plain record carries no reason");
        noValue(rec, v, "plain");
        assert.equal(rec.detail.url, `https://news.example/today?s=${mark()}`, `detail.url: ${rec.detail.url}`);
    }
    // person-moves: the person moves the run to tab 8 while the opened tab is loading, so queueNavMove declines
    {
        const sender8 = { tab: { id: 8, url: NT_OTHER }, url: "chrome-extension://test/sidebar.html", frameId: 1 };
        let moved;
        const r = await noTabRun({
            first: [ntNav(url)], local: { ml_secret_registry: [{ name: NAME, value: v }] },
            onTabsGet: async (id, _answer, holder) => { if (id === 4243 && holder.hash && moved === undefined) moved = await r.bg.send({ type: "MOVE_RUN", payload: { runId: holder.hash } }, sender8); },
        });
        const card = await r.answerCard("approve");
        assert.equal(card.renderIn?.target, `https://news.example/today?s=${mark()}`, "the card shows the target masked");
        assert.ok(await until(() => !r.live()), "the turn ends");
        assert.ok(moved !== undefined, "control: the person's move was sent while the tab loaded");
        const rec = (await r.tabLog()).find((x) => x.kind === "nav-opened" && x.reason === "person-moves");
        assert.ok(rec, `a person-moves tab/nav-opened record: ${JSON.stringify(await r.tabLog())} (move: ${JSON.stringify(moved)})`);
        noValue(rec, v, "person-moves");
        assert.equal(rec.detail.url, `https://news.example/today?s=${mark()}`, `detail.url: ${rec.detail.url}`);
    }
});

// --- R29: wire/server — the run's own server bundle called from a cell's ml.dynamicTools ---

test("R29: wire/server masks a registered value in the bundle id and the function name (detail.bundle, detail.fn)", T, async () => {
    const v = val("29");
    const bundleId = `b-${v}`, fnName = `fn-${v}`;
    const BUNDLES = [{ id: bundleId, name: "B", description: "", functions: [{ name: fnName, description: "F.", parameters: { type: "object", properties: {} } }] }];
    const TAB = "https://site.example/report";
    const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
    const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
    const { workerMl } = await import("../src/sw/worker-ml.ts");
    const { dynamicToolCall } = await import("../src/sw/sw-ml-dynamic.ts");
    const { hostAsks } = await import("../src/sw/sw-asks.ts");
    const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
    const runs = await import("../src/sw/sw-runs.ts");
    const runId = newRun("29");
    const ctl = new AbortController();
    runs.runControllers.set(runId, ctl);
    runs.turnByRun.set(runId, () => ({ origin: {} }));
    runs.workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl(TAB), BUNDLES, [bundleId], []), { model: null, driverSees: false, visionModel: null });
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => true, waitMs: 5000 });
    const savedFetch = globalThis.fetch;
    const executed = [];
    globalThis.fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.url;
        const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
        if (m) {
            const body = JSON.parse(String(init?.body ?? "null"));
            executed.push({ bundle: decodeURIComponent(m[1]), name: body.name });
            return new Response(JSON.stringify({ tool_id: decodeURIComponent(m[1]), name: body.name, result: "R" }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
    };
    try {
        reg([[NAME, v]]);
        const p = dynamicToolCall({ runId, step: { seq: 4 }, charge: () => {} }, [bundleId, fnName, {}]);
        assert.ok(await until(() => [...pendingApprovals.keys()].some((k) => k.startsWith(`${runId}:`))), "the card is raised");
        await resolveApproval([...pendingApprovals.keys()].find((k) => k.startsWith(`${runId}:`)), { approved: true, source: "user" });
        assert.equal(await p, "R");
        assert.equal(executed.length, 1, "control: the bundle's function ran");
        const rec = await one(runId, "wire", "server");
        noValue(rec, v, "record");
        assert.equal(rec.detail.bundle, `b-${mark()}`, `detail.bundle: ${rec.detail.bundle}`);
        assert.equal(rec.detail.fn, `fn-${mark()}`, `detail.fn: ${rec.detail.fn}`);
        assert.equal(rec.detail.seq, 4);
    } finally {
        globalThis.fetch = savedFetch;
        unhost(); ctl.abort();
        runs.runControllers.delete(runId); runs.turnByRun.delete(runId); runs.workerRunsStarting.delete(runId); runs.bgRuns.delete(runId);
        dropLocalTools(runId);
    }
});

// --- R10: routing/handed-to-worker — a page-built run handed to the worker when its tab commits an unapproved origin ---

test("R10: routing/handed-to-worker masks a registered value in the destination origin (detail.origin)", T, async () => {
    const v = val("10");
    const runs = await import("../src/sw/sw-runs.ts");
    const { handOverOnCommit } = await import("../src/sw/nav-handover.ts");
    reg([[NAME, v]]);
    const runId = newRun("10");
    runs.activeRuns.set(771, new Set([runId]));
    try {
        const handed = await handOverOnCommit(771, `https://${v}.example/landing`);
        assert.deepEqual(handed, [runId], "the page-built run is handed over");
        const rec = await one(runId, "routing", "handed-to-worker");
        noValue(rec, v, "record");
        assert.equal(rec.detail.origin, `https://${mark()}.example`, `detail.origin: ${rec.detail.origin}`);
        assert.equal(rec.reason, "navigated-to-unapproved-site");
    } finally {
        runs.activeRuns.delete(771);
    }
});

// --- R11/R12: page-tools/dropped and page-tools/offered — the origin is a value-holding hostname ---

const PT_URL = (v) => `https://${v}.example/page`;

test("R12: page-tools/offered masks a registered value in the origin (detail.origin)", T, async () => {
    const v = val("12");
    const origin = `https://${v}.example`;
    const tabs = [{ id: 7, windowId: 3, active: true, url: PT_URL(v), title: "V" }];
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: NAME, value: v }], ml_site_always: [origin], ml_site_agents: { [origin]: "always" } },
        openTabs: tabs, script: [], decide: () => true,
    });
    const page = w.join(7, { origin, tabUrl: PT_URL(v) });
    const offered = await offerInPage(page, [{ name: "ptool12", description: "d", body: 'return "ok";' }]);
    assert.equal(offered?.offered, 1, `control: the page offered one tool: ${JSON.stringify(offered)}`);
    const { hash } = await runToEnd(w);
    const recs = (await w.log()).filter((r) => r.run === hash && r.subsystem === "page-tools" && r.kind === "offered").map(plain);
    assert.equal(recs.length, 1, `one page-tools/offered record: ${JSON.stringify(await w.log())}`);
    const rec = recs[0];
    noValue(rec, v, "record");
    assert.equal(rec.detail.origin, `https://${mark()}.example`, `detail.origin: ${rec.detail.origin}`);
    assert.equal(rec.detail.count, 1);
});

test("R11: page-tools/dropped masks a registered value in the held origin (detail.origin) when the tab moves to another approved origin", T, async () => {
    const v = val("11");
    const origin = `https://${v}.example`;
    const tabs = [{ id: 7, windowId: 3, active: true, url: PT_URL(v), title: "V" }];
    const name = "ptool11";
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: NAME, value: v }], ml_site_always: [origin], ml_site_agents: { [origin]: "always" } },
        openTabs: tabs,
        script: [execIso(`(async () => { try { return JSON.stringify(await ml.dynamicTools["@page"][${JSON.stringify(name)}]({})); } catch (e) { return JSON.stringify({ message: e.message }); } })()`)],
        decide: () => true,
    });
    const page = w.join(7, { origin, tabUrl: PT_URL(v) });
    assert.equal((await offerInPage(page, [{ name, description: "d", body: 'return "ok";' }]))?.offered, 1, "control: the page offered one tool");
    const hash = await w.startHeld();
    const frame = w.bg.context.chrome.webNavigation.getFrame;
    let moved = false;
    w.bg.context.chrome.webNavigation.getFrame = async (q) => {
        if (!moved && q?.frameId === 0) {
            moved = true;
            w.bg.commit(7, { documentId: "doc-7b", url: "https://other.example/page" });
            w.join(7, { origin: "https://other.example", documentId: "doc-7b", tabUrl: "https://other.example/page" });
        }
        return frame(q);
    };
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash)), "the run ends");
    await flush(12);
    assert.equal(moved, true, "control: the tab committed another document during the call");
    const recs = (await w.log()).filter((r) => r.run === hash && r.subsystem === "page-tools" && r.kind === "dropped").map(plain);
    assert.equal(recs.length, 1, `one page-tools/dropped record: ${JSON.stringify((await w.log()).filter((r) => r.run === hash))}`);
    const rec = recs[0];
    noValue(rec, v, "record");
    assert.equal(rec.detail.origin, `https://${mark()}.example`, `detail.origin: ${rec.detail.origin}`);
    assert.equal(rec.reason, "origin");
});

// --- R67–R70: sentences that quote a policy's label — a label holding a registered value reads as its marker ---

test("R67: a policy label holding a registered value reads masked in every why-this-asks sentence (sw-policies.ts)", T, async () => {
    const v = val("67");
    const label = `reads ${v}`, LM = `reads ${mark()}`;
    const pol = (effect) => ({ id: "p-67", scope: "global", consumer: "fetch", effect, source: "(c) => true", label, origin: "person", created: 0 });
    const judged = (over) => ({ broken: [], ...over });
    try {
        reg([[NAME, v]]);
        assert.deepEqual(plain(P.askWhyOf(judged({ decision: "ask", by: pol("ask") }))), {
            line: `Asking because the policy "${LM}" asks about calls like this.`,
            detail: `This call needed approval because the policy "${LM}" asks the person about calls like it; the call itself did not change.`,
            cause: "ask-policy", policy: LM,
        });
        const at = 1_700_000_000_000, iso = new Date(at).toISOString();
        const lapsed = { id: "p-67", scope: "global", label, cause: "removed", at };
        const lapsedLine = `Asking because the policy "${LM}" was removed by the person.`;
        const lapsedSentence = `This call needed approval because the policy "${LM}", which allowed calls like it, was removed by the person (${iso}); the call itself did not change.`;
        assert.equal(P.lapsedLine(lapsed), lapsedLine, "lapsedLine");
        assert.equal(P.lapsedSentence(lapsed), lapsedSentence, "lapsedSentence");
        assert.deepEqual(plain(P.askWhyOf(judged({ decision: undefined, lapsed }))), { line: lapsedLine, detail: lapsedSentence, cause: "removed", policy: LM });
        const reason = "returned 3";
        const broken = P.brokenPolicyWhy(pol("deny"), reason);
        assert.deepEqual(plain(broken), {
            line: `Asking because the policy "${LM}" is broken: it returned something that is not true or false. It may have been meant to refuse calls like this. Edit it to fix it.`,
            detail: `Asked the person because the policy "${LM}" is broken (it returned something that is not true or false) and could not be checked. Nothing is wrong with the call.`,
            cause: "broken-policy", policy: LM, policyId: "p-67",
        });
        assert.deepEqual(plain(P.askWhyOf(judged({ decision: "ask", by: pol("deny"), brokenAsk: { policy: pol("deny"), reason } }))), plain(broken), "askWhyOf on a broken policy");
    } finally { none(); }
});

test("R68: a policy label holding a registered value reads masked in the archived-session note (sw-policies.ts takeArchiveNotice)", T, async () => {
    const v = val("68");
    const runId = newRun("68");
    const label = `reads ${v}`, LM = `reads ${mark()}`;
    try {
        await P.policiesReady;
        reg([[NAME, v]]);
        P.addRunPolicy(runId, { consumer: "fetch", effect: "allow", source: '(c) => c.host === "arch-68.example"', label, origin: "person" });
        P.forgetRunPolicies(runId, "archived");
        const at = P.archivedPolicyLoss(runId)?.at;
        assert.equal(typeof at, "number", "control: the archive recorded the loss");
        assert.equal(P.takeArchiveNotice(runId),
            `window.ml note (from the extension, not from the person): this session was archived on ${new Date(at).toISOString()} and its run policies were removed then (${LM}). Calls those policies allowed without asking will ask the person again.`);
    } finally { none(); }
});

test("R69: the policy note on a re-judged card masks a label holding a registered value (sw-consent.ts rejudgeApproval)", T, async () => {
    const { pendingApprovals, rejudgeApproval } = await import("../src/sw/sw-consent.ts");
    const v = val("69");
    const label = `reads ${v}`, LM = `reads ${mark()}`;
    const keys = [], made = [];
    const openCard = (slug) => {
        const runId = newRun(slug);
        const key = `${runId}:1`;
        let got;
        pendingApprovals.set(key, {
            resolve: (d) => { got = plain(d); },
            descriptor: { key, runId, seq: 1, step: 1, tool: "fetch_url", arguments: {}, ts: Date.now(), routing: "ui", consumer: "fetch", facts: P.fetchFacts(`https://${slug}.example/x`) },
        });
        keys.push(key);
        return { key, got: () => got };
    };
    try {
        await P.policiesReady;
        reg([[NAME, v]]);
        // The policy is added before its card opens: adding one fires rejudgePending on every card already waiting.
        made.push(P.addGlobalPolicy({ consumer: "fetch", effect: "deny", source: '(c) => c.host === "rejudge-deny-69.example"', label }));
        const denyCard = openCard("rejudge-deny-69");
        assert.equal(rejudgeApproval(denyCard.key), true, "control: the deny policy answered the card");
        assert.deepEqual(denyCard.got(), { approved: false, source: "policy", feedback: `the policy "${LM}" refuses it`, policy: LM });
        made.push(P.addGlobalPolicy({ consumer: "fetch", effect: "allow", source: '(c) => c.host === "rejudge-allow-69.example"', label }));
        const allowCard = openCard("rejudge-allow-69");
        assert.equal(rejudgeApproval(allowCard.key), true, "control: the allow policy answered the card");
        assert.deepEqual(allowCard.got(), { approved: true, source: "policy", policy: LM });
    } finally {
        for (const p of made) P.removePolicy(p.id);
        for (const k of keys) pendingApprovals.delete(k);
        none();
    }
});

test("R70: an arrival label holding a registered value reads masked in the verdict and its texts (nav-arrival.ts)", T, async () => {
    const A = await import("../src/sw/nav-arrival.ts");
    const v = val("70");
    const label = `reads ${v}`, LM = `reads ${mark()}`;
    const url = "https://arrive-70.example/admin?q=1", href = new URL(url).href, origin = new URL(url).origin;
    const pol = (effect) => ({ id: "p-70", scope: "global", consumer: "fetch", effect, source: "(c) => true", label, origin: "person", created: 0 });
    const judged = (over) => ({ broken: [], ...over });
    try {
        reg([[NAME, v]]);
        const deny = A.arrivalVerdict(url, judged({ decision: "deny", by: pol("deny") }));
        assert.deepEqual(plain(deny), { kind: "deny", url: href, label: LM });
        assert.equal(A.arrivalLine(deny), `The run arrived on ${href}, which the policy "${LM}" denies. Nothing of the run runs on this page.`);
        assert.equal(A.arrivalDeniedText(deny), `The tab is now on ${href}, which the policy "${LM}" denies: no tool runs on this page. The person was asked to go back or end the run.`);
        const ask = A.arrivalVerdict(url, judged({ decision: "ask", by: pol("ask") }));
        assert.deepEqual(plain(ask), { kind: "ask", url: href, origin, label: LM });
        assert.equal(A.arrivalLine(ask), `The run arrived on ${origin}, a page it did not open by name. Asking because the policy "${LM}" asks about pages like this.`);
    } finally { none(); }
});

// --- R71–R73: structured fields and views that carry a registered value (card-made label, reveals program, ml.current.policies) ---

test("R71: a card-made fetch policy masks a registered value in its label BEFORE the label is cut (sw-policies.ts rememberFetchUrls)", T, async () => {
    const runId = newRun("71");
    // A 36-char value (longer than its 21-char marker) at offset 170 of the label: the raw 200-char cut would keep its
    // first 29 chars (a first part with no marker), while the masked marker still fits before the cut.
    const v = val("71" + "a".repeat(20));
    const head = "https://card71.example/";
    const pad = "p".repeat(170 - (`fetch ${head}`).length);
    const url = `${head}${pad}${v}/tail`;
    assert.equal((`fetch ${url}`).indexOf(v), 170, "control: the raw value starts at offset 170 of the label");
    assert.ok(`fetch ${url}`.length > 200, "control: the raw label is past the 200-char cap, so an unmasked cut would run through the value");
    const LM = `fetch ${head}${pad}${mark()}/tail`;
    let made;
    try {
        await P.policiesReady;
        reg([[NAME, v]]);
        made = await P.rememberFetchUrls(runId, [url]);
        const stored = P.runPolicies(runId).find((p) => p.consumer === "fetch");
        assert.ok(stored, "control: the card's policy is stored");
        assert.equal(made.length, 1);
        assert.equal(made[0].label, stored.label, "the returned policy carries the stored label");
        const list = (await P.withPolicies({}, runId)).policies ?? [];
        const listed = list.find((p) => p.source.includes("card71.example"));
        assert.ok(listed, `control: the policy is in ml.current.policies: ${JSON.stringify(list)}`);
        for (const [what, label] of [["stored label", stored.label], ["listed label", listed.label]]) {
            assert.equal(label, LM, `${what}: ${label}`);
            assert.ok(label.includes(mark()), `${what} holds the marker: ${label}`);
            assert.ok(!label.includes(v), `${what} holds the value: ${label}`);
            assert.ok(!label.includes(v.slice(0, 10)), `${what} holds a first part of the value: ${label}`);
        }
    } finally {
        for (const p of made ?? []) P.removePolicy(p.id);
        none();
    }
});

test("R72: the reveals ask reason masks a registered value in the program's path as a name is (sw-policies.ts revealsAskWhy)", T, async () => {
    const runId = newRun("72");
    const v = val("72");
    const program = `/usr/local/bin/${v}`;
    const facts = { argv: [program, "-ef"], credential: null, reveals: { what: "processes", program, allowed: false }, effects: [] };
    const MP = `/usr/local/bin/${mark()}`;
    try {
        reg([[NAME, v]]);
        const j = P.judgeCall(runId, "sh", facts, "host-sandbox");
        assert.equal(j.decision, undefined, "control: the call asks because its program reveals other processes");
        const why = await P.revealsAskWhy(j, runId, "sh", facts, "host-sandbox");
        assert.ok(why, "control: the reveals reason is given");
        assert.equal(why.cause, "reveals");
        assert.ok(String(why.line).includes(MP), `line: ${why.line}`);
        assert.ok(String(why.detail).includes(MP), `detail: ${why.detail}`);
        assert.ok(!String(why.line).includes(v), `line holds the value: ${why.line}`);
        assert.ok(!String(why.detail).includes(v), `detail holds the value: ${why.detail}`);
        assert.ok(!String(why.line).includes(v.slice(0, 10)), `line holds a first part of the value: ${why.line}`);
        assert.ok(!String(why.detail).includes(v.slice(0, 10)), `detail holds a first part of the value: ${why.detail}`);
        // The returned reason names the real path in `program`. The card does not read this copy: sw-asks.ts keeps its
        // ask through `forStored` (sw-asks.ts:811), so `alwaysOf` reads the masked path, "Always allow" stores a path
        // that matches no program, and the next call asks again. That fails closed; the row pins the returned copy.
        assert.equal(why.program, program, "the returned reason's program is the real path (the card's copy is the stored scrub)");
    } finally { none(); }
});

test("R73: a run's policy as a script reads it (ml.current.policies) masks a registered value in its label and in its source's URL", T, async () => {
    const runId = newRun("73");
    const vLabel = val("73a"), vSrc = val("73b");
    const label = `reads ${vLabel}`;
    const url = `https://p73.example/k?token=${vSrc}`;
    const source = `(c) => c.kind === "fetch" && c.url === ${JSON.stringify(url)}`;
    let made;
    try {
        await P.policiesReady;
        reg([["RED_L", vLabel], ["RED_S", vSrc]]);
        made = P.addRunPolicy(runId, { consumer: "fetch", effect: "allow", source, label, origin: "person" });
        const snap = await P.withPolicies({}, runId);
        const row = (snap.policies ?? []).find((p) => p.source.includes("p73.example"));
        assert.ok(row, `control: the policy is in the snapshot a script reads: ${JSON.stringify(snap.policies)}`);
        assert.equal(row.label, "reads [REDACTED:RED_L]", `label: ${row.label}`);
        assert.ok(row.source.includes(`"https://p73.example/k?token=[REDACTED:RED_S]"`), `source: ${row.source}`);
        for (const v of [vLabel, vSrc]) {
            assert.ok(!JSON.stringify(row).includes(v), `the value is in the row: ${JSON.stringify(row)}`);
            assert.ok(!JSON.stringify(row).includes(v.slice(0, 10)), `a first part of the value is in the row: ${JSON.stringify(row)}`);
        }
        const listed = P.policiesForModel(runId).find((p) => p.source.includes("p73.example"));
        assert.deepEqual(plain(listed), plain(row), "policiesForModel and withPolicies hand the script the same masked row");
    } finally {
        if (made) P.removePolicy(made.id);
        none();
    }
});
// --- what a page's script reads when a policy refuses its call ---

// guards: sw-shell-call.ts decide / policyRefusal / saidLabel; sw-run-host.ts the script's served ml.sh answer wrapped in forPage; sw-scrub.ts forPage
test("R74: a policy refusal a page's script reads carries neither the value nor the secret's name; the marker is the bare one", async () => {
    const v = val("74"), run = newRun("74"), label = `reads ${v}`;
    const { decide } = await import("../src/sw/sw-shell-call.ts");
    const { forPage } = await import("../src/sw/sw-scrub.ts");
    let made;
    try {
        await P.policiesReady;
        reg([[NAME, v]]);
        made = P.addRunPolicy(run, { consumer: "sh", effect: "deny", source: '(c) => c.argv[0] === "cat"', label, origin: "person" });
        const facts = { argv: ["cat", "/etc/hosts"], effects: [], placement: "host-sandbox", tilde: [], hiddenSecrets: [], files: [] };
        const d = await decide({ runId: run, seq: 1 }, facts);
        assert.ok("refused" in d, `control: the policy refuses the call: ${JSON.stringify(d)}`);
        // sw-run-host.ts hands the script's served ml.sh error through forPage, as the router does every page's answer.
        const seen = await forPage({ error: d.refused });
        const text = String(seen.error ?? "");
        assert.ok(/^ml\.sh: the policy "/.test(text) && text.includes("refuses it"), `control: the refusal is the policy's sentence: ${text}`);
        assert.ok(text.includes("[REDACTED]"), `the refusal carries the bare marker: ${text}`);
        assert.ok(!text.includes(v), `the value reaches the page: ${text}`);
        assert.ok(!text.includes(NAME), `the secret's name reaches the page: ${text}`);
        assert.ok(!text.includes(`[REDACTED:${NAME}]`), `the refusal carries a named marker: ${text}`);
    } finally {
        if (made) P.removePolicy(made.id);
        none();
    }
});
