// redteam-privacy-edit.test.mjs — RED TEAM: a change to privacy mode is never lost to another change made at the same
// moment. A second tab covered, the switch turned off, "all tabs" turned on, a cover ended or a tab closed, landing
// while the worker awaits a tab lookup or a URL digest: the stored switch holds it once the worker's writes settle.
// Two changes inside one wait, in either order, leave the last; an end crossing a begin leaves the cover ended. The match
// at the start of a browser session holds to the same rule through its tab query and its URL digest, is made again over
// a switch the person wrote while it ran, and a change during that match runs stays stored. It gives up after five tries,
// leaving the person's latest switch stored and the asker covered until the next ask; a change heard first by a cold
// worker or landing inside its first read is matched, not lost; an entry whose tab id is still open stays covered on
// its id and takes no part in the match, as does a tab listed by a change in this session. Every writer of the
// privacyMode key in src is enumerated from the source: zero writers, or a writer outside sw-privacy.ts, fails here.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// --- a scripted chrome: two storage areas that keep every write, tab events the tests fire, a gate for a wait ---
let L, S, writes, getGate, openTabs, calls;
const listeners = { changed: [], removed: [], replaced: [], created: [], updated: [] };
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (name, get) => ({
    get: async (k) => get(k, () => pick(name === "local" ? L : S, k)),
    set: async (o) => { writes.push(JSON.stringify(o)); Object.assign(name === "local" ? L : S, structuredClone(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete (name === "local" ? L : S)[x]; },
});
const ev = (list) => ({ addListener: (f) => list.push(f) });
const quiet = { addListener() {}, removeListener() {} };
globalThis.chrome = {
    storage: {
        local: area("local", async (k, read) => { if (getGate) await getGate; return read(); }),
        session: area("session", async (k, read) => read()),
        sync: area("sync", async (k, read) => ({})),
        onChanged: ev(listeners.changed),
    },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: quiet, id: "x", getURL: (p) => `chrome-extension://x/${p}` },
    permissions: { contains: async () => true },
    debugger: { attach: async (...a) => { calls.attach.push(a); }, detach: async (...a) => { calls.detach.push(a); }, onDetach: ev([]), onEvent: ev([]) },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: openTabs.map((t) => ({ active: true, ...t })) }) },
    tabs: {
        query: async () => openTabs.map((t) => ({ ...t })),
        get: (id) => {
            calls.tabsGet.push(id);
            const t = openTabs.find((x) => x.id === id);
            return t ? Promise.resolve({ status: "complete", ...t }) : Promise.reject(new Error("No tab with id"));
        },
        sendMessage: async (...a) => { calls.send.push(a); return { ok: true }; },
        reload: async () => {},
        captureVisibleTab: async () => "data:image/png;base64,AAAA",
        onRemoved: ev(listeners.removed), onReplaced: ev(listeners.replaced), onCreated: ev(listeners.created), onUpdated: ev(listeners.updated),
    },
};

const { ensureDebuggerAttached } = await import("../src/sw/sw-cdp.ts");
const P = await import("../src/sw/sw-privacy.ts");
void ensureDebuggerAttached;

const KEY = P.PRIVACY_KEY, MARK = P.PRIVACY_SESSION_KEY;
const BANK = "https://bank.example/account?id=123";
const HASH = /^[0-9a-f]{64}$/;
/** A few turns of the event loop, for a test that holds a wait open (flush would wait on it forever). */
const turns = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const flush = async () => { await P.privacyState(); for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); await P.privacyState(); };
const settle = async () => { await turns(); await flush(); await turns(); };
const fire = (name, ...a) => { for (const f of listeners[name]) f(...a); };
/** The person's own write, as another extension surface makes it: storage first, its event after. */
const person = (v) => { const old = L[KEY]; L[KEY] = structuredClone(v); fire("changed", { [KEY]: { oldValue: old, newValue: structuredClone(v) } }, "local"); };
const on = (tabs, extra = {}) => ({ all: false, tabs, urls: {}, pending: [], ...extra });
const stored = () => P.parsePrivacy(L[KEY]);
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

beforeEach(async () => {
    getGate = null;
    await P.privacyState().catch(() => undefined);
    L = {}; S = { [MARK]: true }; writes = []; getGate = null; openTabs = [];
    calls = { attach: [], detach: [], tabsGet: [], send: [] };
    P.__resetPrivacyCopy();
});

/** The switch covers 3 with no hash; its hash fill waits on the tab lookup; the person acts inside the wait. */
const heldFill = async (then) => {
    openTabs = [{ id: 3, url: BANK }, { id: 4, url: "https://b.example/" }];
    await P.privacyState();
    const g = gate(), get = chrome.tabs.get;
    chrome.tabs.get = async (id) => { const t = await get(id); await g.p; return t; };
    try { person(on([3])); await turns(); then(); await turns(); g.open(); await settle(); } finally { chrome.tabs.get = get; }
};

/** The switch covers `tabs` with their hashes stored; a navigation of tab 3 waits on its URL digest; the person acts inside the wait. */
const heldDigest = async (tabs, then) => {
    openTabs = [{ id: 3, url: BANK }, { id: 4, url: "https://b.example/" }];
    await P.privacyState(); person(on(tabs)); await settle();
    const g = gate(), s = crypto.subtle, d = s.digest;
    Object.defineProperty(s, "digest", { configurable: true, value: async (...a) => { await g.p; return d.apply(s, a); } });
    try { fire("updated", 3, { url: "https://bank.example/next" }, { id: 3 }); await turns(); then(); await turns(); g.open(); await settle(); } finally { delete s.digest; }
};

// --- a change landing inside a tab lookup's wait ---
// guards: a change to privacy mode is never lost to another change made at the same moment

test("RED TEAM: a second tab covered inside a tab lookup's wait stays covered, and the first tab's hash still lands", { timeout: 20000 }, async () => {
    await heldFill(() => person(on([3, 4])));
    const s = stored();
    assert.deepEqual(s.tabs, [3, 4]);
    assert.match(s.urls[3] ?? "", HASH);
});

test("RED TEAM: the switch turned off inside a tab lookup's wait stays off", { timeout: 20000 }, async () => {
    await heldFill(() => person(on([])));
    const s = stored();
    assert.equal(s.all, false);
    assert.deepEqual(s.tabs, []);
});

test("RED TEAM: all tabs turned on inside a tab lookup's wait stays on", { timeout: 20000 }, async () => {
    await heldFill(() => person({ all: true, tabs: [], urls: {}, pending: [] }));
    assert.equal(stored().all, true);
});

test("RED TEAM: two changes inside a tab lookup's wait, in either order, leave the last one made", { timeout: 20000 }, async () => {
    // A tab added, then "all tabs" turned on.
    await heldFill(() => { person(on([3, 4])); person({ all: true, tabs: [], urls: {}, pending: [] }); });
    assert.equal(stored().all, true);
    // "All tabs" turned on, then replaced by two tabs.
    await heldFill(() => { person({ all: true, tabs: [], urls: {}, pending: [] }); person(on([3, 4])); });
    let s = stored();
    assert.equal(s.all, false);
    assert.deepEqual(s.tabs, [3, 4]);
    // Two covers: the later tab list holds both.
    await heldFill(() => { person(on([3, 4])); person(on([3, 4, 5])); });
    assert.deepEqual(stored().tabs, [3, 4, 5]);
    // Turned off, then turned back on: the later cover holds.
    await heldFill(() => { person(on([])); person(on([3])); });
    assert.deepEqual(stored().tabs, [3]);
});

test("RED TEAM: a cover ended inside a tab lookup's wait stays ended, by the person or by the tab closing", { timeout: 20000 }, async () => {
    // A tab covered, then left out again while its hash fill waits.
    await heldFill(() => person(on([4])));
    assert.deepEqual(stored().tabs, [4]);
    // The covered tab closed while its hash fill waits.
    await heldFill(() => fire("removed", 3));
    const s = stored();
    assert.deepEqual(s.tabs, []);
    assert.equal(s.urls[3], undefined);
});

// --- a change landing inside a navigation's digest wait ---

test("RED TEAM: a second tab covered while a navigation's digest runs stays covered", { timeout: 20000 }, async () => {
    await heldDigest([3], () => person(on([3, 4], { urls: stored().urls })));
    assert.deepEqual(stored().tabs, [3, 4]);
});

test("RED TEAM: the switch turned off, or all tabs turned on, while a navigation's digest runs stays so", { timeout: 20000 }, async () => {
    await heldDigest([3], () => person(on([])));
    let s = stored();
    assert.equal(s.all, false);
    assert.deepEqual(s.tabs, []);
    await heldDigest([3], () => person({ all: true, tabs: [], urls: {}, pending: [] }));
    assert.equal(stored().all, true);
});

test("RED TEAM: an end of a cover crossing a navigation's digest leaves the cover ended", { timeout: 20000 }, async () => {
    // Tab 3 left out while its own navigation's hash is still being worked out.
    await heldDigest([3, 4], () => person(on([4], { urls: stored().urls })));
    assert.deepEqual(stored().tabs, [4]);
    // Tab 3 closed while its navigation's hash is still being worked out.
    await heldDigest([3, 4], () => fire("removed", 3));
    assert.deepEqual(stored().tabs, [4]);
});

test("RED TEAM: two changes inside a navigation's digest wait, in either order, leave the last one made", { timeout: 20000 }, async () => {
    await heldDigest([3], () => { person(on([3, 4], { urls: stored().urls })); person({ all: true, tabs: [], urls: {}, pending: [] }); });
    assert.equal(stored().all, true);
    await heldDigest([3], () => { person(on([3, 4], { urls: stored().urls })); person(on([4], { urls: stored().urls })); });
    assert.deepEqual(stored().tabs, [4]);
});

test("RED TEAM: control — a change made after the wait settles stays stored", { timeout: 20000 }, async () => {
    await heldFill(() => {});
    person(on([3, 4], { urls: stored().urls }));
    await settle();
    assert.deepEqual(stored().tabs, [3, 4]);
    await heldDigest([3], () => {});
    person(on([3, 4], { urls: stored().urls }));
    await settle();
    assert.deepEqual(stored().tabs, [3, 4]);
});

// --- the match at the start of a browser session: a change made while the match awaits ---

/** A switch holding tab 5 covered with the hash of BANK, and the salt that hash was made with. */
const heldSwitch = async () => { const h = await P.urlHash(BANK); return { [KEY]: on([5], { urls: { 5: h } }), [P.PRIVACY_SALT_KEY]: L[P.PRIVACY_SALT_KEY] }; };

/** A new browser session: the match's tab query is held while the person acts. */
const heldMatch = async (was, tabsOpen, then) => {
    L = structuredClone(was); S = {}; P.__resetPrivacyCopy(); openTabs = tabsOpen;
    const g = gate(), q = chrome.tabs.query;
    chrome.tabs.query = async () => { const t = openTabs.map((x) => ({ ...x })); await g.p; return t; };
    try { const first = P.privacyState(); await turns(); then(); await turns(); g.open(); await first; await settle(); } finally { chrome.tabs.query = q; }
};

/** A new browser session: the digest the match makes of the open tabs is held while the person acts. */
const heldMatchDigest = async (was, tabsOpen, then) => {
    L = structuredClone(was); S = {}; P.__resetPrivacyCopy(); openTabs = tabsOpen;
    const g = gate(), s = crypto.subtle, d = s.digest;
    Object.defineProperty(s, "digest", { configurable: true, value: async (...a) => { await g.p; return d.apply(s, a); } });
    try { const first = P.privacyState(); await turns(); then(); await turns(); g.open(); await first; await settle(); } finally { delete s.digest; }
};
const asc = (a, b) => a - b;

test("RED TEAM: the match at the start of a browser session keeps a second open tab covered during its tab query", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    await heldMatch(w, [{ id: 8, url: BANK }, { id: 9, url: "https://b.example/" }], () => person(on([5, 9], { urls: w[KEY].urls })));
    assert.deepEqual(stored().tabs.sort(asc), [8, 9]);
});

test("RED TEAM: the match at the start of a browser session keeps a tab opened and covered during the match covered", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    await heldMatch(w, [{ id: 8, url: BANK }], () => { openTabs = [...openTabs, { id: 9, url: "https://b.example/" }]; person(on([5, 9], { urls: w[KEY].urls })); });
    assert.deepEqual(stored().tabs.sort(asc), [8, 9]);
});

test("RED TEAM: the switch turned off during the match at the start of a browser session stays off", { timeout: 20000 }, async () => {
    await heldMatch(await heldSwitch(), [{ id: 8, url: BANK }], () => person(on([])));
    const s = stored();
    assert.equal(s.all, false);
    assert.deepEqual(s.tabs, []);
    assert.deepEqual(s.pending, []);
    assert.equal(await P.tabCovered(8), false);
});

test("RED TEAM: all tabs turned on during the match at the start of a browser session stays on", { timeout: 20000 }, async () => {
    await heldMatch(await heldSwitch(), [{ id: 8, url: BANK }], () => person({ all: true, tabs: [], urls: {}, pending: [] }));
    assert.equal(stored().all, true);
});

test("RED TEAM: the switch turned off, or all tabs turned on, while the match's digest runs stays so", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    await heldMatchDigest(w, [{ id: 8, url: BANK }], () => person(on([])));
    let s = stored();
    assert.equal(s.all, false);
    assert.deepEqual(s.tabs, []);
    assert.deepEqual(s.pending, []);
    await heldMatchDigest(w, [{ id: 8, url: BANK }], () => person({ all: true, tabs: [], urls: {}, pending: [] }));
    s = stored();
    assert.equal(s.all, true);
});

test("RED TEAM: the match runs again over the switch the person wrote while it ran, and a change during that match runs stays stored", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    L = structuredClone(w); S = {}; P.__resetPrivacyCopy(); openTabs = [{ id: 8, url: BANK }];
    const g1 = gate(), g2 = gate(), q = chrome.tabs.query;
    let queries = 0;
    chrome.tabs.query = async () => { const t = openTabs.map((x) => ({ ...x })); queries++; if (queries === 1) await g1.p; else if (queries === 2) await g2.p; return t; };
    try {
        const first = P.privacyState();
        await turns();
        person(on([5, 9], { urls: w[KEY].urls }));
        await turns();
        assert.equal(queries, 1);
        g1.open();
        for (const end = Date.now() + 5000; queries < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 1));
        assert.ok(queries >= 2, "the match is made again over the switch the person wrote while it ran");
        assert.deepEqual(stored().tabs.sort(asc), [5, 9]);
        person(on([]));
        await turns();
        g2.open(); await first; await settle();
        const s = stored();
        assert.equal(s.all, false);
        assert.deepEqual(s.tabs, []);
        assert.deepEqual(s.pending, []);
    } finally { chrome.tabs.query = q; }
});

test("RED TEAM: control — the match alone covers the restored tab", { timeout: 20000 }, async () => {
    await heldMatch(await heldSwitch(), [{ id: 8, url: BANK }], () => {});
    assert.deepEqual(stored().tabs, [8]);
});

// --- the match's limit, a change the cold worker hears, and the tabs the match keeps ---

test("RED TEAM: a switch changed during every match is matched five times, nothing is stored, the asker is covered, and the next ask matches fresh", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    L = structuredClone(w); S = {}; P.__resetPrivacyCopy(); openTabs = [{ id: 8, url: BANK }, { id: 9, url: "https://b.example/" }, { id: 10, url: "https://c.example/" }];
    const q = chrome.tabs.query;
    let n = 0;
    chrome.tabs.query = async () => {
        n++;
        if (n <= 12) L[KEY] = on(n % 2 ? [5, 9] : [5, 10], { urls: w[KEY].urls });
        return openTabs.map((x) => ({ ...x }));
    };
    let covered;
    try { covered = await P.tabCovered(77); } finally { chrome.tabs.query = q; }
    assert.equal(covered, true, "the one who asked is answered covered");
    assert.equal(n, 5, "one ask matches the switch at most five times");
    assert.deepEqual(stored().tabs, [5, 9], "storage holds the person's latest value");
    assert.equal(S[MARK], undefined, "the session marker is removed");
    assert.equal(await P.tabCovered(77), false);
    assert.deepEqual(stored().tabs.sort(asc), [8, 9], "once the changes stop the next ask gives the normal match");
});

test("RED TEAM: a change that is the first thing a cold worker hears is matched from, not taken as the switch", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    L = structuredClone(w); S = {}; P.__resetPrivacyCopy(); openTabs = [{ id: 8, url: BANK }, { id: 9, url: "https://b.example/" }];
    person(on([5, 9], { urls: w[KEY].urls }));
    assert.equal(P.coveredNow(8), true, "covered at once, while no copy is held yet");
    await settle();
    assert.deepEqual(stored().tabs.sort(asc), [8, 9]);
    assert.equal(P.coveredNow(8), true);
    assert.equal(await P.tabCovered(8), true);
});

test("RED TEAM: a change landing while the cold worker's first switch read is in flight is not missed, even when that read finds the switch off", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    L = { [KEY]: on([]), [P.PRIVACY_SALT_KEY]: w[P.PRIVACY_SALT_KEY] }; S = {}; P.__resetPrivacyCopy(); openTabs = [{ id: 8, url: BANK }, { id: 9, url: "https://b.example/" }];
    const g = gate(), get = chrome.storage.local.get;
    chrome.storage.local.get = async (k) => { const v = await get(k); await g.p; return v; };
    try {
        const first = P.privacyState();
        await turns();
        person(on([5], { urls: w[KEY].urls }));
        await turns();
        g.open();
        await first;
        await settle();
    } finally { chrome.storage.local.get = get; }
    assert.equal(stored().all, false);
    assert.deepEqual(stored().tabs, [8], "the switch the person wrote was matched, not dropped as off");
    assert.equal(P.coveredNow(8), true);
});

test("RED TEAM: a listed tab that is open and shows no address yet stays covered", { timeout: 20000 }, async () => {
    await heldMatch({ [KEY]: on([9]) }, [{ id: 9, url: "" }], () => {});
    assert.deepEqual(stored().tabs, [9]);
});

test("RED TEAM: an entry whose tab id is still open with no address yet stays covered on its id and takes no part in the match", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    await heldMatch(w, [{ id: 5, url: "" }, { id: 8, url: BANK }], () => {});
    assert.deepEqual(stored().tabs, [5]);
    assert.equal(await P.tabCovered(8), false, "a tab kept on its id takes no part in the match");
});

test("RED TEAM: a tab listed by a change made during the match stays covered even when the tab query does not name it", { timeout: 20000 }, async () => {
    const w = await heldSwitch();
    await heldMatch(w, [{ id: 8, url: BANK }], () => person(on([5, 9], { urls: w[KEY].urls })));
    assert.deepEqual(stored().tabs.sort(asc), [8, 9]);
});

test("RED TEAM: control — an entry of the session before with no hash and no live tab is dropped", { timeout: 20000 }, async () => {
    await heldMatch({ [KEY]: on([5]) }, [{ id: 8, url: BANK }], () => {});
    assert.deepEqual(stored().tabs, []);
});

// --- every writer of the key in src is sw-privacy.ts ---

test("RED TEAM: the privacyMode key is named by one file in src, sw-privacy.ts, and that file writes it", () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : /\.(ts|tsx)$/.test(d.name) ? [path.join(dir, d.name)] : []);
    // pin: the file holds the checkout's uncommitted diff as text, not product code.
    const SKIP = new Set(["src/build-diff.gen.ts"]);
    const files = walk(path.join(ROOT, "src")).filter((f) => !SKIP.has(path.relative(ROOT, f)));
    assert.ok(files.length > 0, "src holds no source files to scan");
    const naming = files.filter((f) => /(?:PRIVACY_KEY|\bprivacyMode\b)/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(ROOT, f));
    assert.ok(naming.length > 0, "no file in src names the privacyMode key");
    assert.deepEqual(naming.filter((f) => f !== "src/sw/sw-privacy.ts"), [], "a file outside sw-privacy.ts names the privacyMode key");
    const text = fs.readFileSync(path.join(ROOT, "src/sw/sw-privacy.ts"), "utf8");
    const writers = [...text.matchAll(/\[PRIVACY_KEY\]\s*:/g)].length;
    assert.ok(writers > 0, "sw-privacy.ts holds no write of the privacyMode key");
});
