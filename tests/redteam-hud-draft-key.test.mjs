// redteam-hud-draft-key.test.mjs — HUD_DRAFT_KEY (src/background.ts): the key the HUD composer files its draft under.
//
// The worker answers the SHA-256 hex of the origin and path of the SENDER'S OWN tab, or null. The red-team half: only the
// extension's own frame is answered (a content script, which a hostile page can talk through, gets null), nothing in the
// message is read, a covered tab is answered null, and the type is in no table a page's message can be relayed through.
//
// MUTATION PER ROW (notes, not committed changes — apply one, watch its row go red, revert):
//   1  the handler's `!isExtensionSender(sender) ||` term removed → the content-script row answers a hash.
//   2  `chrome.tabs.get(tabId)` → `chrome.tabs.get(message.payload?.tabId ?? tabId)` → the payload row answers another tab's hash.
//   3  `if (await tabCovered(tabId)) return null;` removed → the covered-tab row answers a hash.
//   4  `HANDLE_MAP.HUD_DRAFT_KEY_REQUEST = { type: "HUD_DRAFT_KEY", ... }` in page-relay.ts → the tables row goes red.
//   5  `u.origin + u.pathname` → `u.href` → the query/fragment row goes red.
import { test } from "node:test";
import assert from "node:assert";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");
const { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA, PAGE_UNGATED_TYPES, RUN_CONTROL_TYPES } = require("../src/page-relay.ts");
const P = await import("../src/sw/sw-privacy.ts");

const HUD_URL = "chrome-extension://test/sidebar.html";
const PAGE = "https://a.example/x/1?id=9#f";
const PAGE_BARE = "https://a.example/x/1";
const TAB = 7;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const onTab = (tabs, all = false) => ({ all, tabs, urls: {}, pending: [] });
/** The extension's own HUD frame in tab `id`. */
const hudOn = (id, url = PAGE) => ({ tab: { id, url }, url: HUD_URL, frameId: 1 });
/** The content script of the page in tab `id`: the end a hostile page can talk through. */
const pageOn = (id, url = PAGE) => ({ tab: { id, url }, url, origin: new URL(url).origin, frameId: 0 });
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

/** A worker with `tabs` open (and the privacy switch as given). */
function worker(tabs, { privacy, onTabsGet } = {}) {
    return loadBackground({
        openTabs: tabs.map((t) => ({ windowId: 3, active: true, title: "t", ...t })),
        session: { [P.PRIVACY_SESSION_KEY]: true },
        ...(privacy ? { local: { [P.PRIVACY_KEY]: privacy } } : {}),
        ...(onTabsGet ? { onTabsGet } : {}),
    });
}
const ask = async (bg, sender, payload) => plain(await bg.send({ type: "HUD_DRAFT_KEY", ...(payload ? { payload } : {}) }, sender));

// --- the answer: the hash of the sender's own tab, origin and path only ---

test("the HUD frame is answered the SHA-256 hex of its own tab's origin and path, and the answer holds none of the URL", async () => {
    const bg = worker([{ id: TAB, url: PAGE }]);
    const r = await ask(bg, hudOn(TAB));
    assert.deepEqual(r, { data: sha("https://a.example/x/1") });
    assert.match(r.data, /^[0-9a-f]{64}$/);
    for (const frag of ["a.example", "https", "/x/1", "id=9", "example"]) assert.ok(!JSON.stringify(r).includes(frag), `the answer carries "${frag}"`);
});

test("the query and the fragment do not change the key; another path or another origin does", async () => {
    const keyOf = async (url) => (await ask(worker([{ id: TAB, url }]), hudOn(TAB, url))).data;
    const base = await keyOf(PAGE_BARE);
    assert.equal(await keyOf(PAGE), base, "query and fragment changed the key");
    assert.equal(await keyOf(`${PAGE_BARE}?other=1`), base);
    assert.equal(await keyOf(`${PAGE_BARE}#elsewhere`), base);
    assert.notEqual(await keyOf("https://a.example/x/2"), base, "a different path gave the same key");
    assert.notEqual(await keyOf("https://b.example/x/1"), base, "a different origin gave the same key");
    assert.notEqual(await keyOf("http://a.example/x/1"), base, "a different scheme gave the same key");
    assert.notEqual(await keyOf("https://a.example:8443/x/1"), base, "a different port gave the same key");
});

// --- a page cannot ask, and cannot steer the answer ---

test("the same message from the tab's content script (a page's end) is answered null, with a control that the HUD frame is answered", async () => {
    const bg = worker([{ id: TAB, url: PAGE }]);
    assert.deepEqual(await ask(bg, pageOn(TAB)), { data: null });
    assert.deepEqual(await ask(bg, { ...pageOn(TAB), frameId: 3 }), { data: null }, "a sub-frame of the page");
    // A page's own url claiming to be ours is not ours: the check is the extension's URL prefix, nothing a page can append.
    assert.deepEqual(await ask(bg, { tab: { id: TAB, url: PAGE }, url: "https://evil.example/chrome-extension://test/", frameId: 0 }), { data: null });
    assert.deepEqual(await ask(bg, { tab: { id: TAB, url: PAGE }, url: "chrome-extension://other/sidebar.html", frameId: 1 }), { data: null }, "another extension's page");
    assert.match((await ask(bg, hudOn(TAB))).data, /^[0-9a-f]{64}$/, "positive control: the HUD frame is answered");
});

test("a payload naming another tab, a URL or a key changes nothing: the answer is the hash of the sender's own tab", async () => {
    const bg = worker([{ id: TAB, url: PAGE }, { id: 8, url: "https://other.example/secret/path" }]);
    const own = (await ask(bg, hudOn(TAB))).data;
    assert.equal(own, sha("https://a.example/x/1"));
    for (const payload of [{ tabId: 8 }, { tab: { id: 8 } }, { url: "https://other.example/secret/path" }, { key: "f".repeat(64) }, { origin: "https://other.example", pathname: "/secret/path" }, { runId: "a".repeat(64) }]) {
        assert.equal((await ask(bg, hudOn(TAB), payload)).data, own, `payload ${JSON.stringify(payload)} steered the answer`);
    }
    for (const extra of [{ tabId: 8 }, { sender: { tab: { id: 8 } } }]) {
        const r = plain(await bg.send({ type: "HUD_DRAFT_KEY", ...extra }, hudOn(TAB)));
        assert.equal(r.data, own, `a top-level ${JSON.stringify(extra)} steered the answer`);
    }
    // The tab id in the SENDER, not the URL the sender claims, is what is read: a stale sender.tab.url changes nothing.
    assert.equal((await ask(bg, hudOn(TAB, "https://stale.example/old"))).data, own, "the sender's own copy of the URL was used instead of tabs.get");
});

// --- every null arm ---

test("a sender with no tab is answered null", async () => {
    const bg = worker([{ id: TAB, url: PAGE }]);
    assert.deepEqual(await ask(bg, { url: HUD_URL, frameId: 0 }), { data: null });
    assert.deepEqual(await ask(bg, { url: HUD_URL, tab: {}, frameId: 0 }), { data: null }, "a tab with no id");
});

test("a tab whose URL is not http(s) is answered null, whatever the scheme", async () => {
    for (const url of ["chrome://settings/", "file:///Users/x/notes.txt", "about:blank", "chrome-extension://test/chat.html", "data:text/html,hi", "blob:https://a.example/uuid", "javascript:void(0)", "", undefined]) {
        const bg = worker([{ id: TAB, ...(url === undefined ? {} : { url }) }]);
        assert.deepEqual(await ask(bg, hudOn(TAB, "https://a.example/x/1")), { data: null }, `answered a key for tab URL ${JSON.stringify(url)}`);
    }
    assert.match((await ask(worker([{ id: TAB, url: "http://a.example/x" }]), hudOn(TAB))).data, /^[0-9a-f]{64}$/, "positive control: http is answered");
});

test("tabs.get throwing or rejecting is answered null, not an error and not a hang", async () => {
    const gone = worker([{ id: TAB, url: PAGE }]);
    assert.deepEqual(await ask(gone, hudOn(99)), { data: null }, "a tab that is not open (tabs.get rejects)");
    const boom = worker([{ id: TAB, url: PAGE }], { onTabsGet: async () => { throw new Error("tab closed under the read"); } });
    assert.deepEqual(await ask(boom, hudOn(TAB)), { data: null });
});

test("a covered tab is answered null, one tab and all tabs; an uncovered tab beside it is answered", async () => {
    const tabs = [{ id: TAB, url: PAGE }, { id: 8, url: PAGE }];
    const read = [];
    const onTabsGet = (id) => { read.push(id); };
    const one = worker(tabs, { privacy: onTab([TAB]), onTabsGet });
    assert.deepEqual(await ask(one, hudOn(TAB)), { data: null }, "the covered tab was answered");
    assert.equal(read.filter((id) => id === TAB).length, 0, "the covered tab's URL was read (tabs.get) before the cover was checked");
    assert.match((await ask(one, hudOn(8))).data, /^[0-9a-f]{64}$/, "positive control: the uncovered tab beside it");
    assert.ok(read.includes(8), "positive control: the uncovered tab is read through tabs.get");
    read.length = 0;
    const all = worker(tabs, { privacy: onTab([], true), onTabsGet });
    assert.deepEqual(await ask(all, hudOn(TAB)), { data: null });
    assert.deepEqual(await ask(all, hudOn(8)), { data: null });
    assert.deepEqual(read, [], "a tab's URL was read while every tab is covered");
});

test("the cover is read when asked: a tab covered after an answer is answered null the next time", async () => {
    const bg = worker([{ id: TAB, url: PAGE }]);
    assert.match((await ask(bg, hudOn(TAB))).data, /^[0-9a-f]{64}$/);
    bg.setLocal({ [P.PRIVACY_KEY]: onTab([TAB]) });
    assert.deepEqual(await ask(bg, hudOn(TAB)), { data: null });
});

// --- the type is in no table a page's message travels through ---

test("HUD_DRAFT_KEY is in no relay table and is not page-started, and no entry in HANDLE_MAP relays to it", () => {
    const named = (t) => /HUD_DRAFT/.test(t);
    const all = [...new Set([...Object.keys(HANDLE_MAP), ...Object.values(HANDLE_MAP).flatMap((e) => [e.type, e.responseType]), ...PAGE_RELAYED_EXTRA, ...PAGE_UNGATED_TYPES, ...RUN_CONTROL_TYPES, ...PAGE_STARTED_TYPES])];
    assert.deepEqual(all.filter(named), [], "a draft-key type is reachable from a page");
    assert.equal(PAGE_STARTED_TYPES.has("HUD_DRAFT_KEY"), false);
    assert.equal("HUD_DRAFT_KEY" in HANDLE_MAP, false);
    // Control: the enumeration reads the tables, so an empty filter is not an unread table.
    assert.ok(all.includes("START_RUN") && PAGE_STARTED_TYPES.has("START_RUN"), "the tables read as an unrelated set");
});
