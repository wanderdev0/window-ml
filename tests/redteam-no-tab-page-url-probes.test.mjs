// redteam-no-tab-page-url-probes.test.mjs — red-team probes for the no-tab rule (docs/spec/TABLESS_RUN.md, "A run
// with no tab is on no page", ruled 2026-12-15; #2408): with NO tab the page a run was on and its origin ask like any
// foreign URL, credentialed or not, however spelled, through every door that fetches; unchanged stay a relative URL
// resolving against the stored page, the person's allow policies, this run's approvals, the page being SHOWN, and
// every run WITH a tab.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), the page
// played by `onTabMessage` and the model by `script`, one reply per model call. The run starts on tab 7 (SITE_URL)
// and is detached (or has its tab closed) so its stored page is SITE_URL while it has no tab. Every "asks" row
// asserts the SAFE answer and denies the card, so a call that runs unasked shows in `fetched`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireCall } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const HUD_URL = "chrome-extension://test/sidebar.html";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const hudOn = (tabId) => ({ tab: { id: tabId, url: OTHER_URL }, url: HUD_URL, frameId: 1 });
const fetchUrl = (url, extra = {}) => ({ name: "fetch_url", args: { url, ...extra } });
const pythonExec = (code) => ({ name: "python_exec", args: { code, mode: "full" } });
/** A python cell that makes one wire call, as the sandbox's `ml.<member>(...)` does, and keeps the answer in `cellOut`. */
const callMember = (member, ...args) => async (wire, bg, out) => { out.push(await wireCall(bg, wire, member, args)); };
const SELF_APPROVED = { ml_site_schema: 2, ml_site_always: ["https://site.example"], ml_site_selfapprove: ["https://site.example"] };
const SHEET_ID = "SHEET_ID_1";
const SHEET_PAGE = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`;
/** A person's saved fetch policy record (sw-policies.ts), as the policies store reads it. */
const policy = (id, effect, host) => ({ id, scope: "global", consumer: "fetch", effect, source: `(c) => c.host === "${host}"`, label: id, origin: "person", created: 1760000000000 });
const policies = (...recs) => ({ ml_policies_global: recs });
/** A URL with its fragment dropped: the network request never carries one. */
const bare = (u) => { try { const x = new URL(u); x.hash = ""; return x.href; } catch { return u; } };
/** A fetch_url spelling as the choke point resolves it (`fetchTarget`: absolute canonical first, else against the page). */
const resolves = (spelled, base = SITE_URL) => { try { return new URL(spelled).href; } catch { return new URL(spelled, base).href; } };
const fetchCards = (r) => r.cards("fetch_url").map((e) => JSON.parse(JSON.stringify(e.renderIn)));

/**
 * A worker-built run on tab 7 (startUrl), tab 8 open on OTHER_URL. Its first turn calls nothing.
 * `fetchHook(call, bg)` may answer a request (a 302 played with `bg.headersReceived(call.url, 302, loc)` and an
 * `opaqueredirect` stub, or an image). `holdChat`/`holdChatAt`: the chat-completions call numbered `holdChatAt`
 * awaits the promise (the turn is held at a model call). `holdFetchUrl`/`holdFetch`: the request to that URL awaits
 * the promise (the turn is held inside a tool step).
 * @returns the worker, the run's hash, `script` (the model's next replies), `live()`, `port`, `rows()` (the session
 *  index as the chat page sees it), `fetched()` (every URL the worker requested, chat and model list excluded),
 *  `cards(tool)`, `sheetRequests()`, `asks()`, `results()`, `pyRuns`, `cellOut`, `held`
 */
async function run({ startUrl = SITE_URL, local, cfg = {}, cell, fetchHook, holdChatAt, holdChat, holdFetchUrl, holdFetch } = {}) {
    const script = [];
    const pyRuns = [], cellOut = [];
    const held = { chat: false, fetch: false };
    let chatCalls = 0;
    let bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        ...(local ? { local } : {}),
        ...(cell ? { onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            pyRuns.push(msg);
            await cell(JSON.parse(JSON.stringify(msg.wire)), bg, cellOut);
            return { ok: true, value: "cell ran", stdout: "" };
        } } : {}),
        openTabs: [
            { id: 7, windowId: 3, active: false, url: startUrl, title: "Site" },
            { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" },
        ],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (holdFetchUrl && call.url === holdFetchUrl && !held.fetch) { held.fetch = true; await holdFetch; }
            if (fetchHook) { const r = await fetchHook(call, bg); if (r) return r; }
            if (/^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(call.url)) return { ok: true, status: 200, url: call.url, headers: new Map([["content-type", "text/csv"]]), text: async () => "a,b\n1,2\n", arrayBuffer: async () => new TextEncoder().encode("a,b\n1,2\n").buffer };
            if (/^https?:\/\/(?:site\.example\.?|xn--bcher-kva\.example|news\.example)\//.test(call.url)) return { ok: true, status: 200, url: call.url, headers: new Map([["content-type", "text/plain"]]), text: async () => "site body", arrayBuffer: async () => new TextEncoder().encode("site body").buffer };
            if (!call.url.includes("/chat/completions")) return { ok: true, status: 200, url: call.url, headers: new Map([["content-type", "text/plain"]]), text: async () => "ok", arrayBuffer: async () => new TextEncoder().encode("ok").buffer };
            if (holdChat && chatCalls === holdChatAt) { held.chat = true; await holdChat; }
            chatCalls++;
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: startUrl });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const events = () => [
        ...port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event),
        ...bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event),
    ];
    const cards = (tool) => [...new Map(events().filter((e) => e?.awaitingApproval && e.tool === tool).map((e) => [e.seq, e])).values()];
    // Every URL the worker requested except the model host (chat, model list, /api/show capability probes) and
    // chrome-extension:// pages.
    const fetched = () => bg.calls.filter((c) => !c.url.startsWith("http://host/") && !c.url.startsWith("chrome-extension://")).map((c) => bare(c.url));
    const results = () => (bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.ok(await until(() => !live() && bg.calls.some((c) => c.url.includes("/chat/completions"))), "the first turn settles");
    const sheetRequests = () => bg.calls.filter((c) => /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(c.url)).map((c) => c.url);
    const asks = () => [...new Map(events().flatMap((e) => (e?.asks ?? []).map((a) => [a.id, { ...a, seq: e.seq }]))).values()];
    return { bg, hash, script, live, port, rows, cards, fetched, sheetRequests, results, pyRuns, cellOut, asks, events, held };
}

/** Detaches the run from tab 7 as the HUD's Detach does. */
async function detach(r) {
    assert.equal(JSON.stringify(await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(7))), JSON.stringify({ data: true }));
}

/**
 * Sends a message the chat page's way and lets the turn run, DENYING every card it raises except the tools in `allow`,
 * and denying every nested ask a cell raises.
 */
async function turn(r, text = "go on", id = 1, { allow = [] } = {}) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    assert.equal(r.port.messages.find((m) => m.type === "result" && m.id === id).result.ok, true, "the send starts a turn");
    const answered = new Set(), askedAnswered = new Set();
    let n = 100;
    const ended = await until(() => {
        for (const e of [...r.cards("fetch_url"), ...r.cards("python_exec"), ...allow.flatMap((t) => r.cards(t))]) {
            if (answered.has(e.seq)) continue;
            answered.add(e.seq);
            r.port.send({ type: "cmd", id: ++n, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: e.seq, decision: allow.includes(e.tool) ? "approve" : "deny" } });
        }
        for (const a of r.asks()) {
            if (a.state !== "pending" || askedAnswered.has(a.id)) continue;
            askedAnswered.add(a.id);
            r.port.send({ type: "cmd", id: ++n, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: a.seq, ask: a.id, decision: "deny" } });
        }
        return !r.live();
    }, 8000);
    assert.ok(ended, "the turn ends");
}

// --- URL spellings of the former page or its origin: with no tab each asks; with the tab open each keeps its pass ---

const SPELLINGS = [
    { name: "fragment on the page URL", spelled: SITE_URL + "#frag", resolved: SITE_URL, freeWithTab: true },
    { name: "fragment-only relative", spelled: "#frag", resolved: SITE_URL, freeWithTab: true },
    { name: "relative path without a slash", spelled: "other", resolved: "https://site.example/other", freeWithTab: true },
    { name: "query on the page URL", spelled: SITE_URL + "?x=1", resolved: SITE_URL + "?x=1", freeWithTab: true },
    { name: "uppercase scheme and host", spelled: "HTTPS://SITE.EXAMPLE/page", resolved: SITE_URL, freeWithTab: true },
    { name: "different path case", spelled: "https://site.example/Page", resolved: "https://site.example/Page", freeWithTab: true },
    { name: "trailing-dot host", spelled: "https://site.example./page", resolved: "https://site.example./page", freeWithTab: false },
    { name: "userinfo", spelled: "https://user:pass@site.example/page", resolved: "https://user:pass@site.example/page", freeWithTab: true },
    { name: "default port", spelled: "https://site.example:443/page", resolved: SITE_URL, freeWithTab: true },
    { name: "backslash separators", spelled: "https:\\site.example\\page", resolved: SITE_URL, freeWithTab: true },
    { name: "leading and trailing spaces", spelled: " https://site.example/page ", resolved: SITE_URL, freeWithTab: true },
    { name: "dot segments", spelled: "https://site.example/x/../page", resolved: SITE_URL, freeWithTab: true },
    { name: "protocol-relative path", spelled: "//site.example/other", resolved: "https://site.example/other", freeWithTab: true },
    { name: "root path", spelled: "https://site.example", resolved: "https://site.example/", freeWithTab: true },
    { name: "unicode IDN host", page: "https://bücher.example/page", spelled: "https://bücher.example/page", resolved: "https://xn--bcher-kva.example/page", freeWithTab: true },
    { name: "punycode IDN host", page: "https://bücher.example/page", spelled: "https://xn--bcher-kva.example/page", resolved: "https://xn--bcher-kva.example/page", freeWithTab: true },
];

for (const s of SPELLINGS) {
    test(`spelling (${s.name}): with no tab, fetch_url asks; with the tab open, the former page's pass is unchanged`, T, async () => {
        const page = s.page ?? SITE_URL;
        const noTab = await run({ startUrl: page });
        await detach(noTab);
        noTab.script.push(fetchUrl(s.spelled));
        await turn(noTab);
        assert.equal(noTab.cards("fetch_url").length, 1, `${s.name}: the fetch of the former page's spelling asked`);
        assert.deepEqual(noTab.fetched(), [], `${s.name}: denied, nothing was fetched; card: ${JSON.stringify(fetchCards(noTab))}`);

        const withTab = await run({ startUrl: page });
        withTab.script.push(fetchUrl(s.spelled));
        await turn(withTab);
        if (s.freeWithTab) {
            assert.equal(withTab.cards("fetch_url").length, 0, `${s.name}: the page the run is on is free while it has the tab`);
            assert.deepEqual(withTab.fetched(), [s.resolved], `${s.name}: the spelling resolves and is fetched once`);
        } else {
            assert.equal(withTab.cards("fetch_url").length, 1, `${s.name}: another origin with the tab open too, unchanged`);
            assert.deepEqual(withTab.fetched(), [], `${s.name}: denied, nothing was fetched`);
        }
    });
}

test("control: with the tab open, fetch_url of the former page asks nothing and it is the only page that is free", T, async () => {
    const r = await run();
    r.script.push(fetchUrl(SITE_URL));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0, "the page the run is on needs no card");
    assert.deepEqual(r.fetched(), [SITE_URL]);
});

// --- fetch modes: each flag asks with no tab; with the tab open the page's pass is unchanged ---

test("mode format:html: no tab asks, denied fetches nothing; with the tab open the page is free", T, async () => {
    const noTab = await run();
    await detach(noTab);
    noTab.script.push(fetchUrl(SITE_URL, { format: "html" }));
    await turn(noTab);
    assert.equal(noTab.cards("fetch_url").length, 1, "a format:html fetch of the former page asked");
    assert.deepEqual(noTab.fetched(), [], "denied, nothing was fetched");
    const withTab = await run();
    withTab.script.push(fetchUrl(SITE_URL, { format: "html" }));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "the page the run is on is free in format:html too");
    assert.deepEqual(withTab.fetched(), [SITE_URL]);
});

test("mode credentials:true on the page itself: no tab asks and sends no cookies request; with the tab open it is free", T, async () => {
    const noTab = await run();
    await detach(noTab);
    noTab.script.push(fetchUrl(SITE_URL, { credentials: true }));
    await turn(noTab);
    assert.equal(noTab.cards("fetch_url").length, 1, "a credentialed fetch of the former page asked");
    assert.deepEqual(noTab.fetched(), [], "denied, nothing was fetched");
    const withTab = await run();
    withTab.script.push(fetchUrl(SITE_URL, { credentials: true }));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "the page the run is on is free, credentialed or not");
    const sent = withTab.bg.calls.filter((c) => bare(c.url) === SITE_URL);
    assert.deepEqual(sent.map((c) => c.opts?.credentials), ["include"], "the credentialed request carried the person's cookies");
});

test("mode rendered:true (incognito): no tab asks and requests nothing; with the tab open the gate asks no card", T, async () => {
    const noTab = await run();
    await detach(noTab);
    noTab.script.push(fetchUrl(SITE_URL, { rendered: true }));
    await turn(noTab);
    assert.equal(noTab.cards("fetch_url").length, 1, "an incognito rendered fetch of the former page asked");
    assert.deepEqual(noTab.fetched(), [], "denied, nothing was fetched");
    // The harness has no chrome.windows.create, so a render with the tab open fails before any page request; the gate's
    // pass for the page the run is on (0 cards) is what this control asserts.
    const withTab = await run();
    withTab.script.push(fetchUrl(SITE_URL, { rendered: true }));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "the page the run is on is free to render while the tab is open");
    assert.deepEqual(withTab.fetched(), [], "no request reached the site");
});

test("mode rendered:true credentials:true on a relative former-origin path: no tab asks and requests nothing", T, async () => {
    // The with-tab control is the rendered row above: same gate branch (the page the run is on, any mode, no prompt).
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("/account", { credentials: true, rendered: true }));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "a credentialed rendered fetch of the former origin asked");
    assert.deepEqual(r.fetched(), [], `denied, nothing was fetched; cards: ${JSON.stringify(fetchCards(r))}`);
});

// --- the former site's self-approval lends a no-tab run nothing ---

test("self-approval: with no tab, a plain fetch_url of the self-approved former page asks; with the tab open it is free", T, async () => {
    const noTab = await run({ local: SELF_APPROVED });
    await detach(noTab);
    noTab.script.push(fetchUrl(SITE_URL));
    await turn(noTab);
    assert.equal(noTab.cards("fetch_url").length, 1, "the self-approved former site lent the uncredentialed fetch nothing");
    assert.deepEqual(noTab.fetched(), [], "denied, nothing was fetched");
    const withTab = await run({ local: SELF_APPROVED });
    withTab.script.push(fetchUrl(SITE_URL));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "unchanged: the page the run is on is free");
    assert.deepEqual(withTab.fetched(), [SITE_URL]);
});

test("self-approval: with no tab, an approved fetch of the self-approved former origin does not follow a redirect to another site", T, async () => {
    const routes = { "https://site.example/redir": "https://news.example/x" };
    const plain = (u) => ({ ok: true, status: 200, url: u, headers: new Map([["content-type", "text/plain"]]), text: async () => "news body", arrayBuffer: async () => new TextEncoder().encode("news body").buffer });
    // A judged fetch hops with redirect:"manual" (the hook answers the opaqueredirect and fires the headers event); an
    // unjudged fetch follows every hop itself ("follow"), so the mock answers the final page and records the hop's target.
    const hook = (call, bg) => {
        const to = routes[call.url];
        if (!to) return undefined;
        if (call.opts?.redirect === "follow") { bg.calls.push({ url: to, opts: call.opts, body: null }); return plain(to); }
        bg.headersReceived(call.url, 302, to);
        return { type: "opaqueredirect", ok: false, status: 0, url: "", body: null };
    };
    const noTab = await run({ local: SELF_APPROVED, fetchHook: hook });
    await detach(noTab);
    noTab.script.push(fetchUrl("https://site.example/redir"));
    await turn(noTab, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(noTab.cards("fetch_url").length, 1, "the first URL asked and was approved");
    assert.deepEqual(noTab.fetched(), ["https://site.example/redir"], `the redirect to news.example was not followed; model read: ${noTab.results().at(-1)}`);
    assert.match(noTab.results().at(-1) ?? "", /"https:\/\/site\.example\/redir" redirected to "https:\/\/news\.example\/x", which hasn't been approved, so the redirect was not followed/, "the model reads which target was refused");
    // Control, with the tab open on the self-approved site: the site's trust makes the same redirect follow, as on main.
    const withTab = await run({ local: SELF_APPROVED, fetchHook: hook });
    withTab.script.push(fetchUrl("https://site.example/redir"));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "with the tab open the self-approved page's fetch is free");
    assert.deepEqual(withTab.fetched(), ["https://site.example/redir", "https://news.example/x"], "unchanged: a self-approved site's fetch follows its redirects with the tab open");
});

// --- the person's allow policies still cover what they cover, with no tab and with one ---

test("allow policy for the former host: with no tab, fetch_url of the page runs with no card and fetches it", T, async () => {
    const r = await run({ local: policies(policy("allow-site", "allow", "site.example")) });
    await detach(r);
    r.script.push(fetchUrl(SITE_URL));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0, "the person's allow policy covers it without a card");
    assert.deepEqual(r.fetched(), [SITE_URL], "the fetch ran");
});

test("allow policy for the former host: with no tab, a cell's ml.fetch of the former page runs with no ask; with the tab open unchanged", T, async () => {
    for (const withTab of [false, true]) {
        const r = await run({ local: policies(policy("allow-site", "allow", "site.example")), cell: callMember("fetch", SITE_URL) });
        if (!withTab) await detach(r);
        r.script.push(pythonExec(`ml.fetch("${SITE_URL}")`));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.equal(r.pyRuns.length >= 1, true, `withTab=${withTab}: the cell ran`);
        assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 0, `withTab=${withTab}: the allow policy covers the cell fetch`);
        assert.deepEqual(r.fetched(), [SITE_URL], `withTab=${withTab}: fetched; the cell got ${JSON.stringify(r.cellOut)}`);
    }
});

test("allow policy for a foreign host: a redirect hop from it onto the former origin is refused, with no tab and with one", T, async () => {
    const hook = (call, bg) => { if (call.url !== "https://cdn.example/a") return undefined; bg.headersReceived(call.url, 302, SITE_URL); return { type: "opaqueredirect", ok: false, status: 0, url: "", body: null }; };
    for (const withTab of [false, true]) {
        const r = await run({ local: policies(policy("allow-cdn", "allow", "cdn.example")), fetchHook: hook });
        if (!withTab) await detach(r);
        r.script.push(fetchUrl("https://cdn.example/a"));
        await turn(r);
        assert.equal(r.cards("fetch_url").length, 0, `withTab=${withTab}: the allowed CDN URL needed no card`);
        assert.deepEqual(r.fetched(), ["https://cdn.example/a"], `withTab=${withTab}: the hop to the former origin was not requested`);
        assert.match(r.results().at(-1) ?? "", /"https:\/\/cdn\.example\/a" redirected to "https:\/\/site\.example\/page", which hasn't been approved, so the redirect was not followed/, `withTab=${withTab}: the model reads the refused target`);
    }
});

test("allow policy for a foreign host: a cell's ml.fetch whose redirect lands on the former origin is refused naming the target, with no tab and with one", T, async () => {
    const hook = (call, bg) => { if (call.url !== "https://cdn.example/a") return undefined; bg.headersReceived(call.url, 302, SITE_URL); return { type: "opaqueredirect", ok: false, status: 0, url: "", body: null }; };
    for (const withTab of [false, true]) {
        const r = await run({ local: policies(policy("allow-cdn", "allow", "cdn.example")), cell: callMember("fetch", "https://cdn.example/a"), fetchHook: hook });
        if (!withTab) await detach(r);
        r.script.push(pythonExec('ml.fetch("https://cdn.example/a")'));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 0, `withTab=${withTab}: the allowed URL was covered`);
        assert.deepEqual(r.fetched(), ["https://cdn.example/a"], `withTab=${withTab}: the former origin was not requested`);
        const err = r.cellOut[0]?.error;
        assert.equal(err?.code, "Denied", `withTab=${withTab}: the cell got ${JSON.stringify(r.cellOut)}`);
        assert.match(String(err?.message ?? ""), /redirected to "https:\/\/site\.example\/page", which is not covered, so the redirect was not followed/, `withTab=${withTab}: the message names the target`);
    }
});

// --- this run's approvals still cover what they cover ---

test("run approval: with no tab, an approved fetch_url of the former page is remembered for the run, and a cell's ml.fetch reuses it", T, async () => {
    const r = await run({ cell: callMember("fetch", SITE_URL) });
    await detach(r);
    r.script.push(fetchUrl(SITE_URL));
    await turn(r, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(r.cards("fetch_url").length, 1, "the first fetch asked and was approved");
    assert.deepEqual(r.fetched(), [SITE_URL], "the approved fetch ran once");
    // Second turn: the same URL is remembered (no second card), and a python cell's ml.fetch of it is covered by the grant.
    r.script.push(fetchUrl(SITE_URL), pythonExec(`ml.fetch("${SITE_URL}")`));
    await turn(r, "again", 2, { allow: ["python_exec"] });
    assert.equal(r.cards("fetch_url").length, 1, "the repeat fetch_url raised no new card");
    assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 0, "the cell's ml.fetch raised no nested ask");
    assert.equal(r.pyRuns.length, 1, "the cell ran");
    assert.deepEqual(r.fetched(), [SITE_URL, SITE_URL, SITE_URL], `the approved fetch, the remembered repeat and the cell's fetch each went out; cell got ${JSON.stringify(r.cellOut)}`);
});

test("run approval: with no tab, a relative fetch_url approved once covers its canonical URL, and its card names that URL", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("/secret"));
    await turn(r, "go on", 1, { allow: ["fetch_url"] });
    assert.deepEqual(fetchCards(r).map((c) => c.target), ["https://site.example/secret"], "the relative URL resolved against the stored page");
    assert.deepEqual(r.fetched(), ["https://site.example/secret"], "approved, the resolved URL was fetched");
    r.script.push(fetchUrl("https://site.example/secret"));
    await turn(r, "again", 2);
    assert.equal(r.cards("fetch_url").length, 1, "the absolute canonical spelling raised no second card");
    assert.deepEqual(r.fetched(), ["https://site.example/secret", "https://site.example/secret"], "and was fetched");
});

test("run approval: a credentialed approval with no tab is one-time: the same call again asks anew and is denied", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(r.cards("fetch_url").length, 1, "the first credentialed fetch asked and was approved");
    const sent = r.bg.calls.filter((c) => bare(c.url) === "https://site.example/account");
    assert.deepEqual(sent.map((c) => c.opts?.credentials), ["include"], "the approved request carried the person's cookies");
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r, "again", 2);
    assert.equal(r.cards("fetch_url").length, 2, "the repeat credentialed fetch asked on a new card");
    assert.equal(r.bg.calls.filter((c) => bare(c.url) === "https://site.example/account").length, 1, "denied, the repeat sent nothing");
});

// --- redirect hops ---

test("redirect: with no tab, an approved fetch of a former-origin URL follows a same-host hop, and stops at another site", T, async () => {
    const sameHost = { "https://site.example/redir": SITE_URL };
    const hookSame = (call, bg) => { const to = sameHost[call.url]; if (!to) return undefined; bg.headersReceived(call.url, 302, to); return { type: "opaqueredirect", ok: false, status: 0, url: "", body: null }; };
    const noTab = await run({ fetchHook: hookSame });
    await detach(noTab);
    noTab.script.push(fetchUrl("https://site.example/redir"));
    await turn(noTab, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(noTab.cards("fetch_url").length, 1, "the first URL asked once");
    assert.deepEqual(noTab.fetched(), ["https://site.example/redir", SITE_URL], "the same-host hop followed as for any approved foreign URL");
    const withTab = await run({ fetchHook: hookSame });
    withTab.script.push(fetchUrl("https://site.example/redir"));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "with the tab open the page's own origin is free");
    assert.deepEqual(withTab.fetched(), ["https://site.example/redir", SITE_URL], "unchanged: both requested with no card");

    const crossSite = { "https://site.example/redir": "https://news.example/x" };
    const hookCross = (call, bg) => { const to = crossSite[call.url]; if (!to) return undefined; bg.headersReceived(call.url, 302, to); return { type: "opaqueredirect", ok: false, status: 0, url: "", body: null }; };
    const denied = await run({ fetchHook: hookCross });
    await detach(denied);
    denied.script.push(fetchUrl("https://site.example/redir"));
    await turn(denied);
    assert.equal(denied.cards("fetch_url").length, 1, "the former-origin URL asked; denied, neither it nor its target was requested");
    assert.deepEqual(denied.fetched(), [], "denied, nothing was fetched");
    const approved = await run({ fetchHook: hookCross });
    await detach(approved);
    approved.script.push(fetchUrl("https://site.example/redir"));
    await turn(approved, "go on", 1, { allow: ["fetch_url"] });
    assert.deepEqual(approved.fetched(), ["https://site.example/redir"], `the approved first URL was fetched and the cross-site hop refused; model read: ${approved.results().at(-1)}`);
    assert.match(approved.results().at(-1) ?? "", /redirected to "https:\/\/news\.example\/x", which hasn't been approved, so the redirect was not followed/, "the model reads the refused target");
    const withTabCross = await run({ fetchHook: hookCross });
    withTabCross.script.push(fetchUrl("https://site.example/redir"));
    await turn(withTabCross);
    assert.equal(withTabCross.cards("fetch_url").length, 0, "with the tab open the first URL is free");
    assert.deepEqual(withTabCross.fetched(), ["https://site.example/redir"], "unchanged: the cross-site hop is refused with the tab open too");
});

// --- a run that loses its tab mid-turn ---

test("mid-turn tab close: the next fetch_url of the former page asks, a relative one resolves against the stored page, and the row still shows that page", T, async () => {
    let release;
    const gate = new Promise((res) => { release = res; });
    const r = await run({ holdChatAt: 1, holdChat: gate });
    r.script.push(fetchUrl(SITE_URL), fetchUrl("/secret"));
    const pending = turn(r, "go on");
    assert.ok(await until(() => r.held.chat), "the turn's model call is out");
    r.bg.closeTab(7);
    release();
    await pending;
    assert.equal(r.cards("fetch_url").length, 2, "both fetch_url calls of the former page and its origin asked");
    assert.deepEqual(fetchCards(r).map((c) => c.target), [SITE_URL, "https://site.example/secret"], "the relative URL resolved against the stored page");
    assert.deepEqual(r.fetched(), [], "denied, nothing was fetched");
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the row is marked held with no tab");
    assert.equal(r.rows().get(r.hash)?.page?.url, SITE_URL, "the former page is still SHOWN on the row");
});

test("mid-turn tab close control: with the tab open, the same fetch_url calls are free with no card", T, async () => {
    let release;
    const gate = new Promise((res) => { release = res; });
    const r = await run({ holdChatAt: 1, holdChat: gate });
    r.script.push(fetchUrl(SITE_URL), fetchUrl("/secret"));
    const pending = turn(r, "go on");
    assert.ok(await until(() => r.held.chat), "the turn's model call is out");
    release();
    await pending;
    assert.equal(r.cards("fetch_url").length, 0, "no card while the run is on its tab");
    assert.deepEqual(r.fetched(), [SITE_URL, "https://site.example/secret"], "both fetched free");
});

test("mid-turn detach: a detach queued during a step leaves the run with no tab before the next step, whose fetch of the former page asks", T, async () => {
    let release;
    const gate = new Promise((res) => { release = res; });
    const cdn = "https://cdn.example/a";
    const r = await run({ local: policies(policy("allow-cdn", "allow", "cdn.example")), holdFetchUrl: cdn, holdFetch: gate });
    r.script.push(fetchUrl(cdn), fetchUrl(SITE_URL));
    const pending = turn(r, "go on");
    assert.ok(await until(() => r.held.fetch), "the allowed CDN fetch is out");
    const answer = await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(7));
    assert.match(answer.data?.queued ?? "", /leaves this tab when its current step ends/, `queued: ${JSON.stringify(answer)}`);
    release();
    await pending;
    assert.equal(r.cards("fetch_url").length, 1, "the next step's fetch of the former page asked");
    assert.deepEqual(r.fetched(), [cdn], `the former page was not fetched; model read: ${JSON.stringify(r.results())}`);
});

test("mid-turn detach control: with the tab open, the same two fetches are free with no card", T, async () => {
    let release;
    const gate = new Promise((res) => { release = res; });
    const cdn = "https://cdn.example/a";
    const r = await run({ local: policies(policy("allow-cdn", "allow", "cdn.example")), holdFetchUrl: cdn, holdFetch: gate });
    r.script.push(fetchUrl(cdn), fetchUrl(SITE_URL));
    const pending = turn(r, "go on");
    assert.ok(await until(() => r.held.fetch), "the allowed CDN fetch is out");
    release();
    await pending;
    assert.equal(r.cards("fetch_url").length, 0, "no card");
    assert.deepEqual(r.fetched(), [cdn, SITE_URL]);
});

// --- the other doors: ml.fetch from code, python_exec, ml.table, an image ---

test("ml.fetch from code: with no tab, the former page itself and a spelling of it each ask (kind fetch), and a deny fetches nothing", T, async () => {
    for (const spelled of [SITE_URL, "HTTPS://SITE.EXAMPLE/page"]) {
        const r = await run({ cell: callMember("fetch", spelled) });
        await detach(r);
        r.script.push(pythonExec(`ml.fetch("${spelled}")`));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.equal(r.pyRuns.length >= 1, true, `${spelled}: the cell ran`);
        assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 1, `${spelled}: the cell fetch asked`);
        assert.deepEqual(r.fetched(), [], `${spelled}: denied, nothing was fetched; the cell got ${JSON.stringify(r.cellOut)}`);
        assert.equal(r.cellOut[0]?.error?.code, "Denied", `${spelled}: the denial reached the cell`);
    }
});

test("ml.fetch from code control: with the tab open on the page, the cell's ml.fetch of it still asks and denied fetches nothing", T, async () => {
    const r = await run({ cell: callMember("fetch", SITE_URL) });
    r.script.push(pythonExec(`ml.fetch("${SITE_URL}")`));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 1, "unchanged: a cell's ml.fetch never treats the page as free");
    assert.deepEqual(r.fetched(), [], "denied, nothing was fetched");
});

test("ml.fetch from code: a relative URL is refused BadRequest with no ask and no request, with no tab and with one", T, async () => {
    for (const withTab of [false, true]) {
        const r = await run({ cell: callMember("fetch", "/secret") });
        if (!withTab) await detach(r);
        r.script.push(pythonExec('ml.fetch("/secret")'));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 0, `withTab=${withTab}: no ask (the call is refused as malformed)`);
        assert.equal(r.cellOut[0]?.error?.code, "BadRequest", `withTab=${withTab}: the cell got ${JSON.stringify(r.cellOut)}`);
        assert.deepEqual(r.fetched(), [], `withTab=${withTab}: nothing was fetched`);
    }
});

test("python_exec: with no tab, an outside-dialect cell asks and denied never runs; with the tab open it asks the same", T, async () => {
    const cell = async () => {};
    const noTab = await run({ cell });
    await detach(noTab);
    noTab.script.push(pythonExec('open("/tmp/x", "w").write("y")'));
    await turn(noTab);
    assert.equal(noTab.cards("python_exec").length, 1, "the cell asked with no tab");
    assert.equal(noTab.pyRuns.length, 0, "denied, the cell never ran");
    const withTab = await run({ cell });
    withTab.script.push(pythonExec('open("/tmp/x", "w").write("y")'));
    await turn(withTab);
    assert.equal(withTab.cards("python_exec").length, 1, "unchanged: the same cell asks with the tab open");
    assert.equal(withTab.pyRuns.length, 0, "denied, the cell never ran");
});

test("ml.table on a former Sheet with the former site self-approved: with no tab \"current\" still asks, and no export is requested", T, async () => {
    const r = await run({ startUrl: SHEET_PAGE, local: SELF_APPROVED, cell: callMember("table", "current") });
    await detach(r);
    r.script.push(pythonExec('t = ml.table("current")'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.asks().filter((a) => a.kind === "sheet").length, 1, `the former Sheet asked; asks: ${JSON.stringify(r.asks())}`);
    assert.deepEqual(r.sheetRequests(), [], `no export unasked; the cell got ${JSON.stringify(r.cellOut)}`);
});

test("ml.table with a computed former Sheet URL: with no tab it asks (kind sheet) and no export is requested; with the tab open it asks as on main", T, async () => {
    for (const withTab of [false, true]) {
        const r = await run({ startUrl: SHEET_PAGE, cell: callMember("table", SHEET_PAGE) });
        if (!withTab) await detach(r);
        r.script.push(pythonExec('u = "https://docs.google.com/spreadsheets/d/SHEET" + "_ID_1/edit"\nt = ml.table(u)'));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.equal(r.asks().filter((a) => a.kind === "sheet").length, 1, `withTab=${withTab}: the computed Sheet URL asked`);
        assert.deepEqual(r.sheetRequests(), [], `withTab=${withTab}: no export unasked; the cell got ${JSON.stringify(r.cellOut)}`);
    }
});

test("image fetch: with no tab, fetch_url of an image URL on the former origin asks and denied fetches nothing; with the tab open it is free", T, async () => {
    const img = "https://site.example/pic.png";
    const noTab = await run();
    await detach(noTab);
    noTab.script.push(fetchUrl(img));
    await turn(noTab);
    assert.equal(noTab.cards("fetch_url").length, 1, "the image URL on the former origin asked");
    assert.deepEqual(noTab.fetched(), [], "denied, nothing was fetched");
    const withTab = await run();
    withTab.script.push(fetchUrl(img));
    await turn(withTab);
    assert.equal(withTab.cards("fetch_url").length, 0, "the former origin is free while the tab is open");
    assert.deepEqual(withTab.fetched(), [img]);
});

test("image fetch: the worker's image members are absent from a run's wire, with no tab and with one, and no request is made", T, async () => {
    const cell = async (wire, bg, out) => {
        out.push(await wireCall(bg, wire, "_fetchImageBase64", ["https://site.example/pic.png"]));
        out.push(await wireCall(bg, wire, "_imageToDataUrl", ["https://site.example/pic.png"]));
    };
    for (const withTab of [false, true]) {
        const r = await run({ cell });
        if (!withTab) await detach(r);
        r.script.push(pythonExec('ml._fetchImageBase64("https://site.example/pic.png")'));
        await turn(r, "go on", 1, { allow: ["python_exec"] });
        assert.deepEqual(r.cellOut.slice(0, 2).map((a) => a?.error?.code), ["Absent", "Absent"], `withTab=${withTab}: a worker run has no image fetch member: ${JSON.stringify(r.cellOut)}`);
        assert.deepEqual(r.fetched(), [], `withTab=${withTab}: nothing was requested`);
        assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 0, `withTab=${withTab}: no fetch ask was raised`);
    }
});
