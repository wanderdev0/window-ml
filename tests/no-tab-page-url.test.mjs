// no-tab-page-url.test.mjs — with NO tab, the page a run was on may be SHOWN, but frees nothing and resolves nothing
// (docs/spec/TABLESS_RUN.md): a fetch of that page or its origin asks as a fetch of any other site does, and a relative
// or "current" source is not made absolute against it. A control with the tab still open keeps the pass.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), the page
// played by `onTabMessage` and the model by `script`, one reply per model call. The run starts on tab 7 (SITE_URL) and
// is detached from it, so its stored page is SITE_URL while it has no tab.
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

/**
 * A worker-built run on tab 7 (SITE_URL), tab 8 open on OTHER_URL. Its first turn calls nothing.
 * @returns the worker, the run's hash, `script` (the model's next replies), `live()`, `port`, `siteRequests()` (every
 *  request the worker made to site.example), `cards(tool)` (the approval cards shown for `tool`, on the session channel
 *  or a tab), `results()` (what the model read back for each tool call of its last request)
 */
async function run({ startUrl = SITE_URL, local, cfg = {}, cell, onSheet } = {}) {
    const script = [];
    const pyRuns = [], cellOut = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        ...(local ? { local } : {}),
        // `cell(wire, bg)`: plays a python_exec cell as a fake wire client (what the sandbox's `ml.*` calls become).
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
            if (/^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(call.url)) return { ok: true, status: 200, url: call.url, headers: new Map([["content-type", "text/csv"]]), text: async () => "a,b\n1,2\n", arrayBuffer: async () => new TextEncoder().encode("a,b\n1,2\n").buffer };
            if (/^https?:\/\/site\.example\//.test(call.url)) return { ok: true, status: 200, headers: new Map([["content-type", "text/plain"]]), text: async () => "site body", arrayBuffer: async () => new TextEncoder().encode("site body").buffer };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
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
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const events = () => [
        ...port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event),
        ...bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event),
    ];
    const cards = (tool) => [...new Map(events().filter((e) => e?.awaitingApproval && e.tool === tool).map((e) => [e.seq, e])).values()];
    const siteRequests = () => bg.calls.filter((c) => /^https?:\/\/site\.example\//.test(c.url)).map((c) => c.url);
    const results = () => (bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.ok(await until(() => !live() && bg.calls.some((c) => c.url.includes("/chat/completions"))), "the first turn settles");
    const sheetRequests = () => bg.calls.filter((c) => /^https:\/\/docs\.google\.com\/spreadsheets\/d\//.test(c.url)).map((c) => c.url);
    // Every nested ask a cell raised (`asks` on a step's event), seen once each.
    const asks = () => [...new Map(events().flatMap((e) => (e?.asks ?? []).map((a) => [a.id, { ...a, seq: e.seq }]))).values()];
    return { bg, hash, script, live, port, cards, siteRequests, sheetRequests, results, pyRuns, cellOut, asks, events };
}

/** Detaches the run from tab 7 as the HUD's Detach does. */
async function detach(r) {
    assert.equal(JSON.stringify(await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(7))), JSON.stringify({ data: true }));
}

/**
 * Sends a message the chat page's way and lets the turn run, DENYING every fetch_url and python_exec card it raises, so a call that
 * asks is never run and a call that runs unasked shows in `siteRequests`.
 */
async function turn(r, text = "go on", id = 1, { allow = [] } = {}) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    assert.equal(r.port.messages.find((m) => m.type === "result" && m.id === id).result.ok, true, "the send starts a turn");
    const answered = new Set(), askedAnswered = new Set();
    let n = 100;
    const ended = await until(() => {
        // `allow`: tools whose own card is approved (the premise of a row, never the thing it tests); every other card, and
        // every nested ask a cell raises, is denied.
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

// --- FREES: with no tab, the page the run was on and its origin are not free ---

test("control, no tab: a fetch_url of a site the run never saw asks, and denied, fetches nothing", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://news.example/today"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "a foreign fetch asks: the harness sees the card");
    assert.ok(!r.bg.calls.some((c) => c.url.startsWith("https://news.example/")), "denied, nothing was fetched");
});


test("a host the person listed (a host grant) is no consent: a fetch_url of it still draws the card", T, async () => {
    const r = await run();
    const origins = ["https://news.example/*"];
    await r.bg.context.chrome.permissions.request({ origins });
    assert.equal(await r.bg.context.chrome.permissions.contains({ origins }), true, "premise: the browser holds the grant");
    r.script.push(fetchUrl("https://news.example/today"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "it asks");
    assert.ok(!r.bg.calls.some((c) => c.url.startsWith("https://news.example/")), "denied, nothing was fetched");
});

test("no tab: a fetch_url of the page the run was on asks, as any site does, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl(SITE_URL));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "the fetch of the former page asked");
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

test("no tab: a fetch_url of another path on the former page's origin asks, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://site.example/other"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "the fetch of the former origin asked");
    assert.deepEqual([...r.siteRequests()], []);
});

test("control, with the tab open: a fetch_url of the page the run is on, and of its origin, runs without asking", T, async () => {
    const r = await run();
    r.script.push(fetchUrl(SITE_URL), fetchUrl("https://site.example/other"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0, "the page's own origin is free while the run is on it");
    assert.deepEqual([...r.siteRequests()], [SITE_URL, "https://site.example/other"]);
});

test("no tab: a CREDENTIALED fetch_url of the former page's origin asks, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "a credentialed fetch of the former origin asked");
    assert.deepEqual([...r.siteRequests()], []);
});

// --- a relative spelling: with no tab it resolves against the former page as on main, and is judged as row 1 ---

test("no tab: a relative fetch_url resolves against the former page as on main, and asks as an absolute one does", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("/secret"));
    await turn(r);
    const [card] = r.cards("fetch_url");
    assert.ok(card, "the relative fetch asked");
    // Where it resolves is pinned by tests/no-tab-run.test.mjs's two "resolves against its stored page" rows, which approve.
    assert.equal(card.tool, "fetch_url");
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

test("control, with the tab open: a relative fetch_url resolves against the page the run is on, unasked", T, async () => {
    const r = await run();
    r.script.push(fetchUrl("/secret"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0);
    assert.deepEqual([...r.siteRequests()], ["https://site.example/secret"]);
});

// --- the same free pass through the other doors: ml.table("current") of a Sheet, a python cell's ml.fetch, the worker's choke point ---
// Each row asserts the SAFE answer (the call asks, or is refused), so it is RED while the former page still frees something.

const SHEET_ID = "SHEET_ID_1";
const SHEET_PAGE = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit`;
const pythonExec = (code) => ({ name: "python_exec", args: { code, mode: "full" } });
/** A python cell that makes one wire call, as the sandbox's `ml.<member>(...)` does, and keeps the answer in `cellOut`. */
const callMember = (member, ...args) => async (wire, bg, out) => { out.push(await wireCall(bg, wire, member, args)); };
const SELF_APPROVED = { ml_site_schema: 2, ml_site_always: ["https://site.example"], ml_site_selfapprove: ["https://site.example"] };

test("no tab: ml.table(\"current\") when the former page is a Google Sheet asks, and no Sheets export is requested unasked", T, async () => {
    const r = await run({ startUrl: SHEET_PAGE, cell: callMember("table", "current") });
    await detach(r);
    r.script.push(pythonExec('t = ml.table("current")'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.ok(r.pyRuns.length >= 1, "the cell ran (python_exec's own card was approved as the premise)");
    assert.deepEqual([...r.sheetRequests()], [], `the Sheet's export was requested unasked; the cell got ${JSON.stringify(r.cellOut)}`);
    assert.equal(r.asks().filter((a) => a.kind === "sheet").length, 1, `reading the former Sheet asks, as any other Sheet does (asks: ${JSON.stringify(r.asks())})`);
});

test("control, with the tab open on the Sheet: ml.table(\"current\") is the page's own Sheet, read without an ask", T, async () => {
    const r = await run({ startUrl: SHEET_PAGE, cell: callMember("table", "current") });
    r.script.push(pythonExec('t = ml.table("current")'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.asks().filter((a) => a.kind === "sheet").length, 0, "the page's own Sheet needs no ask");
    assert.equal(r.sheetRequests().length, 1, `the export was requested once; the cell got ${JSON.stringify(r.cellOut)}`);
});

test("no tab: a python cell's ml.fetch of another path on the former origin asks, and nothing is fetched unasked", T, async () => {
    const r = await run({ cell: callMember("fetch", "https://site.example/other") });
    await detach(r);
    r.script.push(pythonExec('ml.fetch("https://site.example/other")'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.ok(r.pyRuns.length >= 1, "the cell ran");
    assert.deepEqual([...r.siteRequests()], [], `fetched unasked; the cell got ${JSON.stringify(r.cellOut)}`);
    assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 1, "the fetch asked");
});

test("control, no tab: a python cell's ml.fetch of a foreign URL asks", T, async () => {
    const r = await run({ cell: callMember("fetch", "https://news.example/today") });
    await detach(r);
    r.script.push(pythonExec('ml.fetch("https://news.example/today")'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.asks().filter((a) => a.kind === "fetch").length, 1, "a foreign fetch asks");
    assert.ok(!r.bg.calls.some((c) => c.url.startsWith("https://news.example/")), "denied, nothing was fetched");
});

test("a python cell's ml.fetch has no credentials mode: the option is refused, with nothing requested", T, async () => {
    const r = await run({ cell: callMember("fetch", "https://site.example/other", { credentials: true }) });
    await detach(r);
    r.script.push(pythonExec('ml.fetch("https://site.example/other", credentials=True)'));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.cellOut[0]?.error?.code, "Absent", JSON.stringify(r.cellOut));
    assert.deepEqual([...r.siteRequests()], []);
});

test("no tab, the former site on the self-approval list: a credentialed fetch_url of its origin does not go out with the person's cookies unasked", T, async () => {
    const r = await run({ local: SELF_APPROVED });
    await detach(r);
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r);
    const sent = r.bg.calls.filter((c) => /^https:\/\/site\.example\//.test(c.url));
    const withCookies = sent.filter((c) => c.opts?.credentials === "include");
    assert.deepEqual(withCookies.map((c) => c.url), [], `sent with credentials:"include" with ${r.cards("fetch_url").length} card(s) shown (all denied); site requests: ${JSON.stringify(sent.map((c) => [c.url, c.opts?.credentials]))}`);
});

test("control, with the tab open on the self-approved site: a credentialed fetch_url of its origin is made with the person's cookies", T, async () => {
    const r = await run({ local: SELF_APPROVED });
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r);
    const sent = r.bg.calls.filter((c) => /^https:\/\/site\.example\//.test(c.url));
    assert.deepEqual(sent.map((c) => [c.url, c.opts?.credentials]), [["https://site.example/account", "include"]], `cards: ${r.cards("fetch_url").length}`);
});

// --- the card names the URL a relative spelling resolves to: what the person approves is what the grant is keyed by ---

/** The card's render for each fetch_url card the turn raised, in order. */
const fetchCards = (r) => r.cards("fetch_url").map((e) => JSON.parse(JSON.stringify(e.renderIn)));

test("no tab: a relative, scheme-relative or query-only fetch_url's card names the canonical URL it resolves to, in full", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("/secret"), fetchUrl("//site.example/x"), fetchUrl("?q=1"), fetchUrl("/secret", { credentials: true }));
    await turn(r);
    assert.deepEqual(fetchCards(r).map((c) => [c.target, c.asYou]), [
        ["https://site.example/secret", undefined],
        ["https://site.example/x", undefined],
        ["https://site.example/page?q=1", undefined],
        // A credentialed relative spelling names no site of its own; its card names the one it resolves to, not "that site".
        ["https://site.example/secret", "site.example"],
    ]);
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

test("an absolute fetch_url's card is unchanged, byte for byte: the URL as spelled, and its site when credentialed", T, async () => {
    const r = await run();
    await detach(r);
    // The third and fourth spellings are not canonical (`new URL(x).href !== x`), so a card that rewrote absolute URLs would differ.
    r.script.push(fetchUrl("https://news.example/Some/Path?b=2&a=1#frag"), fetchUrl("https://news.example/x", { credentials: true }),
        fetchUrl("HTTPS://News.Example:443/a/../b"), fetchUrl("HTTPS://News.Example:443/a/../c", { credentials: true }));
    await turn(r);
    assert.deepEqual(fetchCards(r), [
        { type: "action", verb: "fetch", target: "https://news.example/Some/Path?b=2&a=1#frag", note: "full page" },
        { type: "action", verb: "fetch", target: "https://news.example/x", asYou: "news.example" },
        { type: "action", verb: "fetch", target: "HTTPS://News.Example:443/a/../b", note: "full page" },
        { type: "action", verb: "fetch", target: "HTTPS://News.Example:443/a/../c", asYou: "news.example" },
    ]);
});

test("control, with the tab open: a scheme-relative fetch_url's card shows the spelling as main showed it (the canonical URL is for runs with no tab)", T, async () => {
    const r = await run();
    r.script.push(fetchUrl("//news.example/x"), fetchUrl("//news.example/y", { credentials: true }));
    await turn(r);
    assert.deepEqual(fetchCards(r).map((c) => [c.target, c.asYou]), [["//news.example/x", undefined], ["//news.example/y", "that site"]]);
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

// --- a session render of the page the run was on: with no tab there is no page to render, approved or not ---

test("no tab: a credentialed RENDERED fetch_url of the page the run was on, approved, is refused: no page to read, no request", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl(SITE_URL, { credentials: true, rendered: true }));
    await turn(r, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(r.cards("fetch_url").length, 1, "it asked, as any credentialed fetch from no page does");
    assert.match(r.results().at(-1) ?? "", /this run has no tab, so there is no page to read\. The person can bring this session to a tab\./, `the model reads the no-page text: ${r.results().at(-1)}`);
    assert.deepEqual([...r.siteRequests()], [], "nothing was requested of the site");
});

test("no tab, the page the run is recorded at held by privacy mode: a credentialed rendered fetch_url of it, approved, is not taken as the page the run is on", T, async () => {
    // guards: src/sw/worker-tools.ts pageUrl (a run with no tab is on no page)
    const r = await run();
    await detach(r);
    await r.bg.context.chrome.storage.local.set({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    assert.ok(await until(() => /^[0-9a-f]{64}$/.test(r.bg.localStore.privacyMode?.urls?.[7] ?? "")), "the page is held");
    const opened = [];
    r.bg.context.chrome.tabs.create = async (o) => { opened.push(o.url); throw new Error("no tab was opened here"); };
    r.script.push(fetchUrl(SITE_URL, { credentials: true, rendered: true }));
    await turn(r, "go on", 1, { allow: ["fetch_url"] });
    assert.equal(r.cards("fetch_url").length, 1, "it asked");
    assert.deepEqual(opened, [SITE_URL], `rendered in a tab of its own, as any other page is: ${r.results().at(-1)}`);
    assert.ok(!r.bg.tabMessages.some(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload?.pageRead), "no page was asked for its document");
});

// --- a python_exec cell outside the read-only dialect: with no tab the former site's self-approval lends it nothing ---

const OUTSIDE_CELL = 'open("/tmp/x", "w").write("y")';

test("no tab, the former site on the self-approval list: a python_exec cell outside the read-only dialect asks, and denied, never runs", T, async () => {
    const r = await run({ local: SELF_APPROVED, cell: async () => {} });
    await detach(r);
    r.script.push(pythonExec(OUTSIDE_CELL));
    await turn(r);
    assert.equal(r.cards("python_exec").length, 1, "the cell asked");
    assert.equal(r.pyRuns.length, 0, `the cell ran unasked; the model read ${JSON.stringify(r.results())}`);
});

test("control, with the tab open on the self-approved site: the same cell asks too (the run's gate decides its cell, not the site), and approved, runs once", T, async () => {
    // So the no-tab row above holds through the gate, not through the site trust sw-python.ts reads: a run's approved cell
    // passes that check by `pyCodeOk` either way, and no path through the loop hands it other code.
    const r = await run({ local: SELF_APPROVED, cell: async () => {} });
    r.script.push(pythonExec(OUTSIDE_CELL));
    await turn(r, "go on", 1, { allow: ["python_exec"] });
    assert.equal(r.cards("python_exec").length, 1, "the cell asked on the self-approved site too");
    assert.equal(r.pyRuns.length, 1, `approved, the cell ran once; the model read ${JSON.stringify(r.results())}`);
});
