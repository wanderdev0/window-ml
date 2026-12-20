// stale-tab-run-covered.test.mjs — src/sw/run-covered.ts `runCovered`: its one-read fast path (a switch that holds no
// URL hash answers by the tab alone) never answers "uncovered" where the full rule (the tab covered, or any recorded
// URL held) answers "covered", over every switch state, tab and URL set, enumerated rather than sampled.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

let L, S;
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (name) => ({
    get: async (k) => pick(name === "local" ? L : S, k),
    set: async (o) => { Object.assign(name === "local" ? L : S, structuredClone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete (name === "local" ? L : S)[x]; },
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    storage: { local: area("local"), session: area("session"), sync: { get: async () => ({}), set: async () => {} }, onChanged: ev() },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: ev(), id: "x", getURL: (p) => `chrome-extension://x/${p}` },
    permissions: { contains: async () => true },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: [] }) },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, sendMessage: async () => undefined, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

const P = await import("../src/sw/sw-privacy.ts");
const { runCovered, bindRunRows } = await import("../src/sw/run-covered.ts");
const { bgRuns, tabPageUrl } = await import("../src/sw/sw-runs.ts");

const SALT = "0123456789abcdef0123456789abcdef0123";
const X = "https://vault.test/secret?token=T0K3N";
const Y = "https://other.example/doc";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");

/** Every shape the switch takes, by what it holds: nothing, a tab by id alone, a tab with its URL hash, all tabs, a hash
 *  pending, a hash bound to another tab, and a hash held with no salt to judge it by (fails closed). */
const STATES = [
    ["off", { all: false, tabs: [], urls: {}, pending: [] }, SALT],
    ["this tab by id, no hash held", { all: false, tabs: [7], urls: {}, pending: [] }, SALT],
    ["another tab by id, no hash held", { all: false, tabs: [9], urls: {}, pending: [] }, SALT],
    ["this tab with its URL's hash", { all: false, tabs: [7], urls: { 7: hashOf(X) }, pending: [] }, SALT],
    ["all tabs", { all: true, tabs: [], urls: {}, pending: [] }, SALT],
    ["a hash pending (after a restart)", { all: false, tabs: [], urls: {}, pending: [hashOf(X)] }, SALT],
    ["a hash bound to another tab", { all: false, tabs: [9], urls: { 9: hashOf(X) }, pending: [hashOf(X)] }, SALT],
    ["a hash held, the salt lost", { all: false, tabs: [], urls: {}, pending: [hashOf(X)] }, null],
];
const TABS = [7, 9, null];
const URLS = [[], [X], [Y], [Y, X]];

beforeEach(() => {
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true };
    P.__resetPrivacyCopy();
});

// --- the fast path against the full rule, every switch state ---

test("runCovered equals the full rule (tab covered, or any recorded URL held) for every switch state, tab and URL set", async () => {
    const seen = { covered: 0, uncovered: 0 };
    for (const [label, state, salt] of STATES) {
        L = { [P.PRIVACY_KEY]: state, ...(salt ? { [P.PRIVACY_SALT_KEY]: salt } : {}) };
        P.__resetPrivacyCopy();
        for (const tab of TABS) for (const urls of URLS) {
            let full = await P.tabCovered(tab);
            for (const u of urls) full ||= await P.urlCovered(u);
            const fast = await runCovered(undefined, tab, urls);
            assert.equal(fast, full, `${label}, tab ${tab}, urls ${JSON.stringify(urls)}: runCovered ${fast}, the full rule ${full}`);
            seen[fast ? "covered" : "uncovered"]++;
        }
    }
    // Neither answer is vacuous: the enumeration reaches both.
    assert.ok(seen.covered > 0 && seen.uncovered > 0, JSON.stringify(seen));
});

test("named cases of the enumeration: off reads uncovered; a pending hash covers its URL on any tab; a lost salt covers", async () => {
    const at = async (state, tab, urls, salt = SALT) => {
        L = { [P.PRIVACY_KEY]: state, ...(salt ? { [P.PRIVACY_SALT_KEY]: salt } : {}) };
        P.__resetPrivacyCopy();
        return runCovered(undefined, tab, urls);
    };
    assert.equal(await at(STATES[0][1], 7, [X]), false, "off");
    assert.equal(await at(STATES[1][1], 7, []), true, "this tab by id, no URL");
    assert.equal(await at(STATES[2][1], 7, [X]), false, "another tab by id, no hash: the URL is not held");
    assert.equal(await at(STATES[5][1], 9, [X]), true, "a pending hash covers its URL whatever the tab");
    assert.equal(await at(STATES[5][1], 9, [Y]), false, "and not another URL");
    assert.equal(await at(STATES[6][1], 7, [Y, X]), true, "a hash bound to another tab covers the run that recorded the URL (the over-cover)");
    assert.equal(await at(STATES[7][1], 7, [Y], null), true, "a hash held with no salt fails closed");
});

// --- each source of a run's page URLs is read: the covered URL is held in that one source only ---

const RUN = "run00001";
/** The switch holds X by its hash, pending (so by URL alone), and lists no tab. */
const holdX = () => { L = { [P.PRIVACY_KEY]: { all: false, tabs: [], urls: {}, pending: [hashOf(X)] }, [P.PRIVACY_SALT_KEY]: SALT }; P.__resetPrivacyCopy(); };
const SOURCES = [
    ["bgRuns p.pageUrl", () => bgRuns.set(RUN, { p: { pageUrl: X }, tabId: 7, messages: [] })],
    ["the row's page.url", (rows) => { rows[RUN] = { page: { url: X } }; }],
    ["the row's currentPage.url", (rows) => { rows[RUN] = { currentPage: { url: X } }; }],
    ["tabPageUrl of the tab", () => tabPageUrl.set(7, X)],
];
function plant(set) {
    const rows = {};
    bgRuns.delete(RUN); tabPageUrl.delete(7);
    set?.(rows);
    // The fake answers as `SessionIndex.recordedUrls` does (the row's page and its current page); the
    // real one is held to it below.
    bindRunRows({ index: { recordedUrls: (h) => { const r = rows[h]; return r ? [r.page?.url, r.currentPage?.url].filter(Boolean) : []; } } });
}

for (const [name, set] of SOURCES) {
    test(`runCovered(runId, tab) is true when the covered URL is held only in ${name}`, async () => {
        holdX();
        plant(set);
        assert.equal(await runCovered(RUN, 7), true);
        plant(undefined);
        assert.equal(await runCovered(RUN, 7), false, "control: with the source empty the same run is uncovered");
    });
}

test("runCovered(runId, tab) is false when no source and no extra holds a covered URL, even with other URLs recorded", async () => {
    holdX();
    plant((rows) => { bgRuns.set(RUN, { p: { pageUrl: Y }, tabId: 7, messages: [] }); rows[RUN] = { page: { url: Y }, currentPage: { url: Y } }; tabPageUrl.set(7, Y); });
    assert.equal(await runCovered(RUN, 7), false);
    assert.equal(await runCovered(RUN, 7, [X]), true, "control: the same URL passed as extra is covered");
});

test("runCovered fails closed when anything it reads throws (the session index here), not open", async () => {
    // `privacyState()` itself never rejects (a failed read answers the CLOSED switch), so the catch is reached by a read
    // after it: the run's row. The switch holds a URL, tab 7 is not listed, and the row reader throws.
    holdX();
    bgRuns.delete(RUN); tabPageUrl.delete(7);
    bindRunRows({ index: { recordedUrls: () => { throw new Error("index unavailable"); } } });
    assert.equal(await runCovered(RUN, 7), true);
    plant(undefined);
    assert.equal(await runCovered(RUN, 7), false, "control: with a reader that answers, nothing is covered");
});

test("with the real index: a run whose row privacy mode HIDES is still covered by the page it was on (the index keeps it)", async () => {
    const { SessionIndex } = await import("../src/session/session-index.ts");
    const { RowsMask } = await import("../src/session/rows-latch.ts");
    holdX();
    bgRuns.delete(RUN); tabPageUrl.delete(7);
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1 });
    ix.ingest({ kind: "agent", id: RUN, ts: 1, save: false, session: { hash: RUN, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 7, trusted: true, page: { url: X } });
    bindRunRows({ index: ix });
    assert.equal(await runCovered(RUN, 9), true, "the row names X");
    const mask = new RowsMask();
    mask.set([RUN]);
    assert.equal(mask.shown(ix.get(RUN)).page.url, "", "the row leaves naming no page");
    assert.equal(ix.get(RUN).page.url, X, "the index keeps it");
    assert.equal(await runCovered(RUN, 9), true, "and the run is still judged by X");
});
