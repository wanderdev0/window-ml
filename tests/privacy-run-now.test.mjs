// privacy-run-now.test.mjs — the run's cover judged with no wait (src/sw/run-covered.ts `runCoveredNow`, `shownUrl`,
// `warmRunCover`) against the one that waits (`runCovered`), over every state of the switch, of the run's records and of the
// answers filled so far; what an answer survives; and what a privacy switch that is off costs.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

let L = {}, S = {}, reads = 0;
const listeners = [];
const area = (get, set) => ({
    get: async (k) => { reads++; const o = get(); return typeof k === "string" ? (k in o ? { [k]: o[k] } : {}) : { ...o }; },
    set: async (o) => { const was = { ...get() }; set({ ...was, ...o }); if (get() === L) for (const f of listeners) f(Object.fromEntries(Object.keys(o).map((k) => [k, { oldValue: was[k], newValue: o[k] }])), "local"); },
    remove: async () => {},
});
const quiet = { addListener() {}, removeListener() {} };
/** A tab event the worker listens to, which a test fires with the browser's own arguments. */
const tabEvent = () => { const fns = []; return { addListener: (f) => fns.push(f), removeListener() {}, fire: (...a) => { for (const f of fns) f(...a); } }; };
const onCreated = tabEvent(), onUpdated = tabEvent();
/** What each open tab shows ("" for one with no address yet); a tab absent here is not open. */
let open = {};
globalThis.chrome = {
    storage: { local: area(() => L, (o) => { L = o; }), session: area(() => S, (o) => { S = o; }), sync: area(() => ({}), () => {}), onChanged: { addListener: (f) => listeners.push(f), removeListener() {} } },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: quiet, id: "x", getURL: (p) => `chrome-extension://x/${p}` },
    tabs: { get: async (id) => { if (!(id in open)) throw new Error("no tab"); return { id, url: open[id] }; }, query: async () => [], sendMessage: async () => {}, onRemoved: quiet, onReplaced: quiet, onCreated, onUpdated },
};

const P = await import("../src/sw/sw-privacy.ts");
const { bindRunRows, runCovered, runCoveredNow, shownUrl, warmRunCover, whileUncovered } = await import("../src/sw/run-covered.ts");
const { bgRuns, tabPageUrl } = await import("../src/sw/sw-runs.ts");
const { NO_TAB } = await import("../src/sw/no-tab.ts");

const SALT = "0123456789abcdef0123456789abcdef0123";
const X = "https://vault.test/secret?token=T0K3N", Y = "https://other.example/doc";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const RUN = "run00001";
const OFF = { all: false, tabs: [], urls: {}, pending: [] };
const never = new Promise(() => {});
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** The person's switch as the panel writes it, with the worker told. */
const flip = async (state) => { await chrome.storage.local.set({ [P.PRIVACY_KEY]: state }); };
/** A worker that has just started on `state`. */
const start = (state) => { L = { [P.PRIVACY_KEY]: state, [P.PRIVACY_SALT_KEY]: SALT }; P.__resetPrivacyCopy(); };
/** The run's session row, and whether the worker has its rows back. */
const rows = async (urls, loaded = Promise.resolve()) => { bindRunRows({ index: { recordedUrls: () => urls } }, loaded); await settle(2); };

beforeEach(async () => {
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true }; open = {};
    bgRuns.clear(); tabPageUrl.clear();
    P.__resetPrivacyCopy();
    await rows([]);
});

// --- the check with no wait against the one that waits: every state, and each cell where they differ has its reason ---

const SWITCHES = [
    ["not read", OFF],
    ["off", OFF],
    ["this tab", { ...OFF, tabs: [7], urls: { 7: hashOf(X) } }],
    ["another tab, its page known", { ...OFF, tabs: [9], urls: { 9: hashOf(X) } }],
    ["another tab, its page not known", { ...OFF, tabs: [9] }],
    ["another tab, which is not open", { ...OFF, tabs: [10] }],
    ["a page pending", { ...OFF, pending: [hashOf(X)] }],
    ["all tabs", { ...OFF, all: true }],
];
const RECORDS = [
    ["none", () => {}],
    ["the tab's URL", (u) => { tabPageUrl.set(7, u); }],
    ["the row", (u) => rows([u])],
    ["the run's stored page", (u) => { bgRuns.set(RUN, { p: { pageUrl: u }, tabId: 7, messages: [] }); }],
];

test("runCoveredNow over every switch, record, tab, restore and fill: never uncovered where runCovered says covered, and covered alone only where something is not known yet", async () => {
    const why = {};
    let both = 0, neither = 0;
    for (const [sw, state] of SWITCHES) for (const [rec, put] of RECORDS) for (const url of [X, Y]) for (const tab of [7, NO_TAB]) for (const restored of [true, false]) for (const warm of [true, false]) {
        bgRuns.clear(); tabPageUrl.clear(); open = { 9: "" };
        await rows([], restored ? undefined : never);
        if (rec === "the row") await rows([url], restored ? undefined : never); else put(url);
        start(state);
        if (sw !== "not read") await P.privacyState();
        if (warm && sw !== "not read") await warmRunCover(RUN, tab);
        const now = runCoveredNow(RUN, tab), waited = await runCovered(RUN, tab);
        const cell = `${sw}; ${rec}${rec === "none" ? "" : url === X ? " held" : " not held"}; tab ${tab}; ${restored ? "" : "not "}restored; ${warm ? "" : "not "}filled`;
        assert.ok(now || !waited, `${cell}: uncovered with no wait, covered with one`);
        if (now === waited) { now ? both++ : neither++; continue; }
        const holds = !["not read", "off"].includes(sw);
        const reason = sw === "not read" ? "the switch is not read yet" : holds && !restored ? "the runs are not restored yet" : holds && !warm && rec !== "none" ? "the URL has no answer yet" : null;
        assert.ok(reason, `${cell}: covered only with no wait, for no stated reason`);
        why[reason] = (why[reason] ?? 0) + 1;
    }
    assert.ok(both && neither, `both answers are reached: ${both}, ${neither}`);
    assert.deepEqual(Object.keys(why).sort(), ["the runs are not restored yet", "the switch is not read yet", "the URL has no answer yet"].sort());
});

// --- what an answer survives ---

test("a URL with no answer reads as covered, and the same call answers right once its fill has landed", async () => {
    start({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await P.privacyState();
    assert.equal(shownUrl(RUN, 7, Y), "");
    await settle();
    assert.equal(shownUrl(RUN, 7, Y), Y);
    assert.equal(shownUrl(RUN, 7, X), "");
});

test("an answer `not held` does not survive the person adding that URL: read right after the change, with no fill running", async () => {
    start({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await warmRunCover(RUN, 7, [Y]); await P.privacyState(); await warmRunCover(RUN, 7, [Y]);
    await settle();
    assert.equal(shownUrl(RUN, 7, Y), Y, "control: judged, and not held");
    await flip({ ...OFF, tabs: [9, 10], urls: { 9: hashOf(X), 10: hashOf(Y) } });
    assert.equal(shownUrl(RUN, 7, Y), "", "at once");
    await settle();
    assert.equal(shownUrl(RUN, 7, Y), "", "and once judged again");
});

test("a fill begun before the person covers its URL writes no answer", async () => {
    start({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await P.privacyState();
    const fill = warmRunCover(RUN, 7, [Y]);
    await flip({ ...OFF, tabs: [9, 10], urls: { 9: hashOf(X), 10: hashOf(Y) } });
    await fill;
    assert.equal(shownUrl(RUN, 7, Y), "");
});

test("a tab covered before its page is known covers every run that is recorded at a page, until its page is known", async () => {
    await rows([Y]); open = { 9: "" };
    start(OFF); await P.privacyState();
    await flip({ ...OFF, tabs: [9] });
    await settle();
    assert.equal(runCoveredNow(RUN, 7), true);
    assert.equal(await runCovered(RUN, 7), true, "the check that waits says the same");
    await flip({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await warmRunCover(RUN, 7);
    assert.equal(runCoveredNow(RUN, 7), false);
    assert.equal(await runCovered(RUN, 7), false);
});

// --- a cover that begins while a result is made, its page not known yet ---

test("whileUncovered: a tab covered before its page is known drops the result of a run recorded at that page, or at any page when the cover ends first, and of no other run", async () => {
    const during = async (covers, url, recorded) => {
        await rows(recorded ? [recorded] : []);
        open = url === null ? {} : { 9: url };
        start(OFF); await P.privacyState();
        const got = await whileUncovered([RUN], 7, async () => { for (const s of covers) void flip(s); return "picture"; });
        await settle();
        return "ok" in got ? got.ok : "covered" in got ? "covered" : got;
    };
    const A = { ...OFF, tabs: [9] };
    assert.equal(await during([A, OFF], X, null), "picture", "control: a run recorded at no page");
    assert.equal(await during([A], Y, X), "picture", "control: the page, once known, is not the run's");
    assert.equal(await during([A], X, X), "covered", "the page, once known, is the run's");
    assert.equal(await during([A, OFF], Y, X), "covered", "the cover ended with its page never known");
    assert.equal(await during([A], "", X), "covered", "a covered tab that shows no address");
    assert.equal(await during([A], null, X), "picture", "a tab that is not open is on no page");
});

// --- what it costs, and what it does not take away ---

test("a listed tab that is not open covers no run but its own, whatever pages the run is recorded at", async () => {
    await rows([X, Y]);
    start({ ...OFF, tabs: [9] });
    await P.privacyState();
    await warmRunCover(RUN, 7);
    assert.deepEqual([await runCovered(RUN, 7), runCoveredNow(RUN, 7)], [false, false]);
    assert.deepEqual([await runCovered(RUN, 9), runCoveredNow(RUN, 9)], [true, true], "its own tab's");
    open = { 9: "" };
    start({ ...OFF, tabs: [9] });
    assert.equal(await runCovered(RUN, 7), true, "control: the same tab, open");
});

for (const [how, opens] of [
    ["is created", () => onCreated.fire({ id: 9 })],
    ["is updated", () => onUpdated.fire(9, { status: "loading" })],
    ["is looked up", (s) => P.fillHashes(s)],
]) test(`a listed tab, not open when the answers were filled, ${how} and shows no URL yet: it may be on any page a run is recorded at, until its page is known`, async () => {
    // guards: src/sw/sw-privacy.ts tabIsOpen
    await rows([Y]);
    const s = { ...OFF, tabs: [9] };
    start(s);
    await P.privacyState();
    await warmRunCover(RUN, 7);
    assert.deepEqual([runCoveredNow(RUN, 7), await runCovered(RUN, 7)], [false, false], "control: on no page");
    open = { 9: "" };
    await opens(s);
    for (const when of ["at once", "asked again", "after a wait"]) {
        assert.deepEqual([runCoveredNow(RUN, 7), await runCovered(RUN, 7)], [true, true], when);
        await settle(2);
    }
    open = { 9: X };
    onUpdated.fire(9, { url: X });
    await P.privacyState();
    await warmRunCover(RUN, 7);
    assert.deepEqual([runCoveredNow(RUN, 7), await runCovered(RUN, 7)], [false, false], "its page is known, and is not the run's");
});

test("one awaited fill answers for a covered tab whose page that fill itself looks up", async () => {
    await rows([Y]);
    start({ ...OFF, tabs: [9] });
    open = { 9: X };
    await P.privacyState();
    await warmRunCover(RUN, 7);
    assert.deepEqual([runCoveredNow(RUN, 7), await runCovered(RUN, 7)], [false, false]);
});

test("with privacy off nothing is hashed, no storage is read, and no caller is made to wait", async () => {
    await rows([X, Y]);
    start(OFF); await P.privacyState();
    const digest = crypto.subtle.digest, before = reads;
    let hashed = 0;
    crypto.subtle.digest = function (...a) { hashed++; return digest.apply(this, a); };
    try {
        assert.equal(warmRunCover(RUN, 7, [X]), undefined);
        assert.equal(shownUrl(RUN, 7, X), X);
        await settle();
    } finally { crypto.subtle.digest = digest; }
    assert.deepEqual([hashed, reads - before], [0, 0]);
});

test("a run with no record yet, on an uncovered tab, has its page while another tab is covered", async () => {
    start({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await P.privacyState();
    await warmRunCover("run00002", 7, [Y]);
    assert.equal(shownUrl("run00002", 7, Y), Y);
});

test("a record that cannot be read is covered", async () => {
    start({ ...OFF, pending: [hashOf(X)] });
    await P.privacyState();
    bindRunRows({ index: { recordedUrls: () => { throw new Error("unavailable"); } } }, Promise.resolve());
    await settle();
    await warmRunCover(RUN, 7);
    assert.equal(runCoveredNow(RUN, 7), true);
});

// --- state stored before this check existed ---

test("UPGRADE: a switch and a run as stored earlier, read by a worker that has just started", async () => {
    start({ all: false, tabs: [9], urls: { 9: hashOf(X) }, pending: [] });
    bgRuns.set(RUN, { p: { task: "t", pageUrl: X }, tabId: 7, messages: [] });
    bgRuns.set("run00002", { p: { task: "t", pageUrl: Y }, tabId: NO_TAB, messages: [] });
    await P.privacyState();
    await Promise.all([warmRunCover(RUN, 7), warmRunCover("run00002", NO_TAB)]);
    assert.equal(shownUrl(RUN, 7, Y), "", "its tab has moved on; the page it is stored at is held");
    assert.equal(shownUrl("run00002", NO_TAB, Y), Y);
});
