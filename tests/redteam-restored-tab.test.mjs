// redteam-restored-tab.test.mjs — RED TEAM on a message to a run on an open tab after the worker that held it was
// evicted (#2955): what a restored row is given, where it may be placed, and what it must never name. Rows run the
// shipped command handler over a real SessionIndex (as tests/session-commands.test.mjs) and the real worker bundle
// (dist/background.js in node:vm, tests/helpers.js `loadBackground`, as tests/no-tab-send.test.mjs).
//
// Rows:
//   R1  a same-site document that replaced the checked one during the placement receives nothing of the run: no
//       ADOPT_RUN_NOW, no turn, nothing placed, and the refusal is the page's own and names no URL (control: without
//       the replacement the run is placed on that document).
//   R2  privacy mode on between the first check and the adopt refuses with privacy mode's sentence, places nothing,
//       sends the tab nothing and runs no turn with no tab (control: uncovered, placed). Pure handler and real worker.
//   R3  a hub client's send and continue go back on the tab by the same rules and no wider: the local caller's exact
//       adoptSession arguments, nothing to a tab on another site (held with no tab), a covered tab refused forbidden,
//       every extra command field alone and together changing nothing.
//   R4  a page's own session (pg_) restored from disk is relayed only to a tab on the origin that made it, with the
//       page's own name for it, never placed and never held with no tab; a covered tab is refused forbidden. Pure
//       handler and real worker.
//   R5  a row whose recorded address is empty is compared only with the saved payload's web pageUrl; a non-web or
//       masked address never places anywhere, and each such row is held with no tab.
//   R6  the moved-tab note never names the page the tab went to, nor a page privacy mode covers: the model note, the
//       divider event the client stream receives, and the control where an uncovered old URL is named as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { pageSessionKey } from "../src/session/page-session-key.ts";
import { PlacementRefused } from "../src/privacy-placement.ts";
import { NO_TAB } from "../src/sw/no-tab.ts";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;

const TAB = 7;
const SITE = "https://site.example";
const SITE_URL = `${SITE}/page`;
const OTHER = "https://other.example/elsewhere";
const MOVED = "the tab this session ran on is now on another page";
const CLOSED = "the tab this session ran on is closed";
const PRIV_ALL = "Privacy mode is on for all tabs: no run can use a tab until it is turned off.";
const NO_TAB_NOTE = "[this session was resumed with no tab";
const RAW = "c1";
const PG = await pageSessionKey(SITE, RAW);

// --- the handler side: the real command handler over a real SessionIndex (tests/session-commands.test.mjs `world`) ---

const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const sid = (hash, runtime = "local") => ({ runtime, hash });
const AGENT_HISTORY = {
    kind: "agent",
    messages: [{ role: "user", content: "read the headline" }, { role: "assistant", content: "done" }],
    payload: { runId: "aaaa0001", task: "read the headline", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, rebuild: { toolNames: ["click"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 0, pierceClosed: false, cdp: false, crossOrigin: false } },
};
const historyWithPage = (pageUrl) => ({ ...AGENT_HISTORY, payload: { ...AGENT_HISTORY.payload, pageUrl } });
const HUB_FROM = { via: "hub", scopes: ["drive"], principal: "hub-dev-1" };

/** A handler over a fresh index, with every dependency recorded and scriptable. */
function world(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const calls = [];
    const heldNoTab = new Map();   // runs this fake worker holds with no tab (NO_TAB), so `workerTab` names the sentinel
    const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return typeof ret === "function" ? ret(...args) : ret; };
    const deps = {
        runtime: "local", index,
        describe: rec("describe", () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } })),
        listTabs: rec("listTabs", async () => [{ tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 }]),
        getTab: rec("getTab", async (id) => (id === TAB ? { tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 } : null)),
        focusTab: rec("focusTab", async () => true),
        toPage: rec("toPage", async () => "turn"),
        highlight: rec("highlight"), steer: rec("steer", false), cancelRun: rec("cancelRun", false), resolveApproval: rec("resolveApproval", true),
        forgetStored: rec("forgetStored", async () => {}),
        startChat: rec("startChat", async () => "beef0001"), sendChat: rec("sendChat", async () => "turn"), cancelChat: rec("cancelChat", true),
        setChatModel: rec("setChatModel", async () => true), setRunModel: rec("setRunModel", null),
        checkModel: rec("checkModel", async () => null), remodel: rec("remodel"), hostsChat: rec("hostsChat", false),
        keepSession: rec("keepSession"), listModels: rec("listModels", async () => [{ id: "m", default: true }]),
        pinSession: rec("pinSession"), renameSession: rec("renameSession"),
        startAgent: rec("startAgent", async () => ({ outcome: "started", hash: "ab120001" })),
        history: rec("history", async () => AGENT_HISTORY),
        storedEvents: rec("storedEvents", async () => []),
        adoptSession: rec("adoptSession", async () => "adopted"),
        workerTab: rec("workerTab", (hash) => heldNoTab.get(hash)),
        // The worker's noteResumed ingests the session-resumed event into the index (sw-sessions), which is what binds
        // the run to the tab it resumed on; the default does the same so a later send finds the binding.
        noteResumed: rec("noteResumed", (hash, tabId, note) => { index.ingest({ kind: "session-resumed", ts: 1, save: false, session: { hash, turn: 0 }, ...note }, { tabId, trusted: true }); }),
        openTab: rec("openTab", async () => 99),
        startPage: () => "https://start.example/",
        utilityConfigured: () => true,
        sideCall: rec("sideCall", async () => ({ content: "a title", usage: { totalTokens: 5 } })),
        now: () => 42,
    };
    // An override is recorded too, so `named(...)` sees every dependency the handler reached.
    const userHeld = over.resumeDetached;   // the worker files a run it holds with no tab under NO_TAB, as sw-sessions does
    for (const [k, v] of Object.entries(over)) if (k !== "resumeDetached") deps[k] = typeof v === "function" ? rec(k, v) : v;
    deps.resumeDetached = rec("resumeDetached", async (hash, ...rest) => {
        const out = userHeld ? await userHeld(hash, ...rest) : "held";
        if (out === "held") heldNoTab.set(hash, NO_TAB); else heldNoTab.delete(hash);
        return out;
    });
    const run = createCommandHandler(deps);
    const named = (n) => calls.filter((c) => c[0] === n);
    return { index, run, calls, named, deps };
}
const restoredOn = (w, hash, over = {}) => w.index.restore([{ count: 1, summary: { id: { runtime: "local", hash }, kind: "agent", status: "done", saved: true, task: "t", lastTs: 1, page: { url: "https://ran.example/a", tabId: TAB }, ...over } }]);
const ranTab = (url = "https://ran.example/b") => ({ tabId: TAB, url, title: "R", active: true, windowId: 1 });
const code = (r) => (r.ok ? "ok" : r.error.code);
const plain = (x) => JSON.parse(JSON.stringify(x));

// --- R3: a hub client's send and continue go back on the tab by the same rules and no wider ---

test("R3 hub: same-site send and continue adopt with the local caller's exact arguments, another site holds with no tab, a covered tab is forbidden, and extra command fields change nothing", async () => {
    const sendCmd = { type: "session.send", session: sid("feed0011"), text: "hi" };
    const argsOf = (w) => w.named("adoptSession").map((c) => plain(c.slice(1)));
    const expected = (hash) => [[TAB, hash, plain(AGENT_HISTORY), "https://ran.example", "d1"]];
    const base = (over = {}) => world({ getTab: async () => ranTab("https://ran.example/b"), documentOf: async () => "d1", tabRefusal: async () => null, resumeDetached: async () => "held", leaveTab: () => {}, ...over });

    // Same site: local caller then hub caller, each on its own world.
    const wl = base();
    restoredOn(wl, "feed0011");
    assert.deepEqual(plain(await wl.run(sendCmd)), { ok: true, data: { mode: "turn" } });
    const wh = base();
    restoredOn(wh, "feed0011");
    assert.deepEqual(plain(await wh.run(sendCmd, HUB_FROM)), { ok: true, data: { mode: "turn" } });
    assert.deepEqual(argsOf(wl), expected("feed0011"));
    assert.deepEqual(argsOf(wh), argsOf(wl), "the hub caller's adoptSession arguments are the local caller's");
    assert.deepEqual(plain(wh.named("noteResumed").map((c) => c.slice(1))), plain(wl.named("noteResumed").map((c) => c.slice(1))), "same resume divider");
    assert.deepEqual(plain(wh.named("toPage")[0].slice(1, 4)), plain(wl.named("toPage")[0].slice(1, 4)), "same relay target, action and body");
    assert.deepEqual(Object.keys(wh.named("toPage")[0][3]).sort(), ["hash", "text"], "the relayed body is the message only");

    // Continue: the same placement first, then the continue relayed.
    const cont = { type: "session.continue", session: sid("feed0012") };
    const wc = base({ toPage: async (_t, action) => (action === "continue" ? "continued" : "turn") });
    restoredOn(wc, "feed0012", { status: "capped" });
    assert.deepEqual(plain(await wc.run(cont, HUB_FROM)), { ok: true, data: {} });
    assert.deepEqual(argsOf(wc), expected("feed0012"), "continue adopts with the same arguments as send");
    assert.equal(wc.named("toPage")[0][2], "continue");

    // Another site: nothing adopted, nothing naming the run to the tab, held with no tab.
    const wo = base({ getTab: async () => ranTab("https://other.example/x") });
    restoredOn(wo, "feed0013");
    const send13 = { ...sendCmd, session: sid("feed0013") };
    assert.deepEqual(plain(await wo.run(send13, HUB_FROM)), { ok: true, data: { mode: "turn" } });
    assert.equal(wo.named("adoptSession").length, 0, "nothing is offered to a tab on another site");
    assert.equal(wo.named("resumeDetached").length, 1);
    assert.deepEqual([wo.named("resumeDetached")[0][1], wo.named("resumeDetached")[0][3], wo.named("resumeDetached")[0][5]], ["feed0013", "https://ran.example/a", true], "held with no tab, tab moved");
    assert.equal(wo.named("noteResumed")[0][3].tabMoved, true);
    assert.ok(!JSON.stringify(wo.named("noteResumed")).includes("other.example"), "the divider names no new page");
    assert.ok(!JSON.stringify(wo.named("toPage")).includes("other.example"));
    assert.equal(wo.named("toPage").length, 1, "the turn itself is the no-tab turn");

    // Covered tab: forbidden with the person's sentence; nothing adopted, held, relayed or noted.
    const wv = base({ tabRefusal: async () => PRIV_ALL });
    restoredOn(wv, "feed0014");
    const refused = plain(await wv.run({ ...sendCmd, session: sid("feed0014") }, HUB_FROM));
    assert.deepEqual(refused, { ok: false, error: { code: "forbidden", message: PRIV_ALL } });
    for (const n of ["adoptSession", "resumeDetached", "toPage", "noteResumed"]) assert.equal(wv.named(n).length, 0, n);

    // Extra fields on the command: each alone, then all together, change nothing.
    const extras = { tabId: 9, site: "https://evil.example", pageUrl: "https://evil.example/x", documentId: "dX", adopt: "https://evil.example" };
    const one = async (extra) => {
        const w = base();
        restoredOn(w, "feed0015");
        const r = plain(await w.run({ ...sendCmd, session: sid("feed0015"), ...extra }, HUB_FROM));
        assert.deepEqual(r, { ok: true, data: { mode: "turn" } }, JSON.stringify(extra));
        assert.deepEqual(argsOf(w), expected("feed0015"), `adoptSession arguments with ${JSON.stringify(extra)}`);
        assert.deepEqual(plain(w.named("getTab").map((c) => c.slice(1))), [[TAB]], `getTab reads the row's tab only with ${JSON.stringify(extra)}`);
        assert.deepEqual(Object.keys(w.named("toPage")[0][3]).sort(), ["hash", "text"]);
    };
    for (const [k, v] of Object.entries(extras)) await one({ [k]: v });
    await one(extras);
});

// --- R2 (handler): privacy mode on between the first check and the adopt ---

test("R2 handler: privacy refused by the placement mid-adopt answers forbidden with that sentence, places nothing, relays nothing and holds nothing", async () => {
    const SENTENCE = "Privacy mode is on for this tab: no run can use it until it is turned off.";
    const w = world({
        getTab: async () => ranTab("https://ran.example/b"), documentOf: async () => "d1", tabRefusal: async () => null,
        adoptSession: async () => { throw new PlacementRefused(SENTENCE); }, resumeDetached: async () => "held",
    });
    restoredOn(w, "feed0021");
    const got = await w.run({ type: "session.send", session: sid("feed0021"), text: "hi" });
    assert.deepEqual(plain(got), { ok: false, error: { code: "forbidden", message: SENTENCE } });
    assert.equal(w.named("adoptSession").length, 1, "the adopt was asked once");
    assert.equal(w.named("resumeDetached").length, 0, "never a turn with no tab");
    assert.equal(w.named("toPage").length, 0, "nothing relayed to a page");
    assert.equal(w.named("noteResumed").length, 0, "no resume divider");
});

// --- R4 (handler): a page's own session restored from disk ---

test("R4 handler: a page's own session restored from disk is asked of the tab its row names, never placed and never held with no tab", async () => {
    const cmd = { type: "session.send", session: sid(PG), text: "hi" };
    // With the tab its row names: relayed to that tab, nothing adopted or held.
    const w = world({ resumeDetached: async () => "held" });
    restoredOn(w, PG, { kind: "chat", page: { url: `${SITE}/page`, tabId: TAB } });
    const got = plain(await w.run(cmd));
    assert.deepEqual(got, { ok: true, data: { mode: "turn" } });
    assert.equal(w.named("toPage").length, 1);
    assert.deepEqual(plain(w.named("toPage")[0].slice(1, 4)), [TAB, "send", { hash: PG, text: "hi" }]);
    for (const n of ["adoptSession", "resumeDetached", "noteResumed"]) assert.equal(w.named(n).length, 0, n);
    // With no tab named: refused as closed; nothing relayed, adopted or held.
    const w2 = world({ resumeDetached: async () => "held" });
    restoredOn(w2, PG, { kind: "chat", page: { url: `${SITE}/page` } });
    const got2 = plain(await w2.run(cmd));
    assert.deepEqual(got2, { ok: false, error: { code: "unavailable", message: CLOSED } });
    for (const n of ["adoptSession", "resumeDetached", "toPage", "noteResumed"]) assert.equal(w2.named(n).length, 0, n);
});

// --- R5: a row whose recorded address is empty is compared only with the saved payload's web pageUrl ---

test("R5: an empty recorded address falls back to the payload's web pageUrl, and a non-web or masked address never places anywhere and is held with no tab", async () => {
    const say = (hash) => ({ type: "session.send", session: sid(hash), text: "x" });
    // (a) empty recorded address, payload pageUrl on ran.example, tab on ran.example: placed with that origin.
    {
        const hist = historyWithPage("https://ran.example/a");
        const w = world({ history: async () => hist, getTab: async () => ranTab("https://ran.example/b"), resumeDetached: async () => "held", leaveTab: () => {} });
        restoredOn(w, "feed0031", { page: { url: "", tabId: TAB } });
        assert.deepEqual(plain(await w.run(say("feed0031"))), { ok: true, data: { mode: "turn" } });
        assert.equal(w.named("adoptSession").length, 1);
        assert.deepEqual(plain(w.named("adoptSession")[0].slice(1)), plain([TAB, "feed0031", hist, "https://ran.example", undefined]));
        assert.equal(w.named("resumeDetached").length, 0);
    }
    // (b) same, tab on another site: nothing placed, held with no tab.
    {
        const hist = historyWithPage("https://ran.example/a");
        const w = world({ history: async () => hist, getTab: async () => ranTab("https://other.example/x"), resumeDetached: async () => "held", leaveTab: () => {} });
        restoredOn(w, "feed0032", { page: { url: "", tabId: TAB } });
        assert.deepEqual(plain(await w.run(say("feed0032"))), { ok: true, data: { mode: "turn" } });
        assert.equal(w.named("adoptSession").length, 0);
        assert.equal(w.named("resumeDetached").length, 1);
        assert.equal(w.named("resumeDetached")[0][5], true, "held with no tab, tab moved");
        assert.equal(w.named("toPage").length, 1, "the turn is the no-tab turn");
    }
    // (c) payload pageUrl non-web (each scheme) or empty: nothing placed, held with no tab, whatever tab is open.
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "chrome://settings/", "about:blank", "data:text/html,hi", "ftp://ran.example/", ""]) {
        const hist = historyWithPage(bad);
        const w = world({ history: async () => hist, getTab: async () => ranTab("https://ran.example/b"), resumeDetached: async () => "held", leaveTab: () => {} });
        restoredOn(w, "feed0033", { page: { url: "", tabId: TAB } });
        assert.deepEqual(plain(await w.run(say("feed0033"))), { ok: true, data: { mode: "turn" } }, bad);
        assert.equal(w.named("adoptSession").length, 0, `nothing placed for ${bad || "(empty)"}`);
        assert.equal(w.named("resumeDetached").length, 1, `held with no tab for ${bad || "(empty)"}`);
        assert.equal(w.named("resumeDetached")[0][5], true, bad);
        assert.equal(w.named("noteResumed")[0][3].tabMoved, true, bad);
        assert.equal(w.named("noteResumed")[0][3].fromUrl, undefined, bad);
    }
    // (d) recorded address present but non-web, or empty with no payload page: no fallback to the payload, held with no tab.
    for (const [recorded, payload] of [["chrome://settings/", "https://ran.example/a"], ["about:blank", "https://ran.example/a"], ["javascript:void(0)", "https://ran.example/a"], ["", ""], ["", undefined]]) {
        const hist = payload === undefined ? AGENT_HISTORY : historyWithPage(payload);
        const w = world({ history: async () => hist, getTab: async () => ranTab("https://ran.example/b"), resumeDetached: async () => "held", leaveTab: () => {} });
        restoredOn(w, "feed0034", { page: { url: recorded, tabId: TAB } });
        assert.deepEqual(plain(await w.run(say("feed0034"))), { ok: true, data: { mode: "turn" } }, `${recorded} / ${payload}`);
        assert.equal(w.named("adoptSession").length, 0, `nothing placed for recorded="${recorded}" payload="${payload}"`);
        assert.equal(w.named("resumeDetached").length, 1, `held with no tab for recorded="${recorded}"`);
        assert.equal(w.named("resumeDetached")[0][5], true, recorded);
        assert.equal(w.named("noteResumed")[0][3].tabMoved, true, recorded);
    }
});

// --- R6 (divider handler): the moved-tab divider names neither the new page nor a covered old one ---

test("R6 handler: the moved-tab resume divider names the old page only as the row is shown, and never the new page", async () => {
    // Covered old page: the shown row carries no address, so the divider carries none.
    const wc = world({
        getTab: async () => ranTab("https://other.example/x"), resumeDetached: async () => "held", leaveTab: () => {},
        shownRow: (row) => ({ ...row, ...(row.page ? { page: { url: "", ...(row.page.tabId != null ? { tabId: row.page.tabId } : {}) } } : {}) }),
    });
    restoredOn(wc, "feed0041");
    assert.deepEqual(plain(await wc.run({ type: "session.send", session: sid("feed0041"), text: "x" })), { ok: true, data: { mode: "turn" } });
    const covered = wc.named("noteResumed")[0][3];
    assert.equal(covered.tabMoved, true);
    assert.equal(covered.fromUrl, undefined, "the divider names no covered old page");
    assert.equal(covered.url, undefined, "and no new page");
    assert.ok(!JSON.stringify(covered).includes("ran.example") && !JSON.stringify(covered).includes("other.example"), JSON.stringify(covered));
    // Control: uncovered old page is named, the new page never.
    const wu = world({ getTab: async () => ranTab("https://other.example/x"), resumeDetached: async () => "held", leaveTab: () => {} });
    restoredOn(wu, "feed0042");
    assert.deepEqual(plain(await wu.run({ type: "session.send", session: sid("feed0042"), text: "x" })), { ok: true, data: { mode: "turn" } });
    const open = wu.named("noteResumed")[0][3];
    assert.equal(open.tabMoved, true);
    assert.equal(open.fromUrl, "https://ran.example/a");
    assert.equal(open.url, undefined);
    assert.ok(!JSON.stringify(open).includes("other.example"), JSON.stringify(open));
});

// --- the real worker bundle: one worker, its session port, the rows it lists, and a way to send it a command ---

const CHAT = { url: "chrome-extension://test/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(done, cap = 800) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const RT = { id: "local", online: true, capabilities: { detachedResume: true }, grants: [{ scope: "drive" }, { scope: "watch" }] };
const sessionOf = (hash) => ({ runtime: "local", hash });
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", taskNotifyOnly: true };

function worker({ idb, local, session, openTabs, config = {} }) {
    const toTabs = [];
    const silent = new Set();
    const script = [];
    const bg = loadBackground({
        config: { ...CONFIG, ...config },
        indexedDB: idb, openTabs, alarms: true, ...(local ? { local } : {}), ...(session ? { session } : {}),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = script.shift();
            return jsonResponse({ choices: [{ message: next ? { content: "", tool_calls: [{ id: `call-${call.url.length}-${script.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } : { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => { toTabs.push({ tabId: t, msg }); return msg.type === "ADOPT_RUN_NOW" && !silent.has(t) ? { pageInfo: "" } : undefined; },
    });
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    const rows = () => {
        const out = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { out.clear(); for (const s of u.sessions) out.set(s.id.hash, s); }
            else if (u.type === "upsert") out.set(u.session.id.hash, structuredClone(u.session));
            else if (u.type === "remove") out.delete(u.id.hash);
        }
        return out;
    };
    let ids = 100;
    const command = async (c) => {
        const id = ++ids;
        port.send({ type: "cmd", id, command: c });
        const answered = () => port.messages.find((m) => m.id === id && m.type === "result");
        assert.ok(await until(answered), `the command is answered: ${c.type}`);
        return answered().result;
    };
    const turns = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const idle = (hash) => () => { const s = bg.context.__mlRunStateForTest(); return !s.controllers.includes(hash) && !s.starting.includes(hash); };
    const dividers = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event" && m.message.event?.kind === "session-resumed").map((m) => m.message.event);
    return { bg, port, rows, command, turns, idle, script, toTabs, silent, dividers };
}

/** `session.send` as the chat page does it (host-services.ts `sendToSession`), deciding on the row `seen` it holds. */
async function sendAsClient(w, hash, seen, text = "what came back?") {
    const { resumesOnSend } = await import("../src/chat/grants.ts");
    if (resumesOnSend(RT, `local:${hash}`, seen)) {
        const back = await w.command({ type: "session.resume", session: sessionOf(hash), target: { kind: "detached" } });
        if (!back.ok) return back;
    }
    return w.command({ type: "session.send", session: sessionOf(hash), text });
}
const say = async (w, hash, text = "what came back?") => structuredClone(await sendAsClient(w, hash, w.rows().get(hash), text));
/** Did this worker hand any tab something that names the run? */
const reachedTab = (w, hash) => w.toTabs.some((m) => JSON.stringify(m.msg).includes(hash));
const adoptsTo = (w) => w.toTabs.filter((m) => m.msg?.type === "ADOPT_RUN_NOW" && !m.msg.payload?.injected);

/** A run on tab 7 whose first turn has ended, the worker then evicted and another started over the same storage. */
async function ranOnTabThenEvicted() {
    const idb = new IDBFactory();
    const openTabs = [{ id: TAB, windowId: 3, active: true, url: SITE_URL, title: "Site" }];
    const w = worker({ idb, openTabs });
    w.bg.commit?.(TAB, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await w.bg.context.__mlStartUserRunForTest(TAB, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    assert.ok(await until(() => w.turns().length >= 1 && w.idle(hash)()), "the first turn settles");
    assert.ok(await until(() => w.rows().get(hash)?.saved && w.rows().get(hash)?.status === "done"), JSON.stringify(w.rows().get(hash)));
    await new Promise((r) => setTimeout(r, 100));
    const next = worker({ idb, openTabs, local: w.bg.localStore, session: structuredClone(w.bg.sessionStore) });
    assert.ok(await until(() => next.rows().get(hash)), "the new worker lists the row");
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(next.bg.context.__mlRunStateForTest().bgRuns.length, 0, "a settled run is not read back");
    return { hash, idb, openTabs, w: next };
}

// --- R1: a same-site document that replaced the checked one during the placement ---

test("R1: a same-site document replacing the checked one during the placement gets nothing of the run and the refusal is the page's own", T, async () => {
    // Control: without the replacement the run is placed on the document and the message runs there.
    {
        const r = await ranOnTabThenEvicted();
        assert.deepEqual(await say(r.w, r.hash), { ok: true, data: { mode: "turn" } });
        assert.ok(await until(() => r.w.turns().length === 1 && r.w.idle(r.hash)), "the message started a turn");
        assert.ok(adoptsTo(r.w).length >= 1, "the run was placed on the tab");
        assert.ok(!JSON.stringify(r.w.turns()[0].body).includes(NO_TAB_NOTE), "it is on its tab, not held with no tab");
    }
    // Reload to a new document of the same origin between the document that was checked and the adopt's send.
    {
        const r = await ranOnTabThenEvicted();
        const w = r.w;
        const realFrame = w.bg.context.chrome.webNavigation.getFrame;
        let reads = 0;
        w.bg.context.chrome.webNavigation.getFrame = async (details) => {
            const frame = await realFrame(details);
            if (++reads === 1) w.bg.commit(TAB, { documentId: "doc-7b", url: SITE_URL });
            return frame;
        };
        const got = await say(w, r.hash);
        assert.ok(reads > 1, "the document was read again before the adopt's send");
        assert.equal(got.ok, false, JSON.stringify(got));
        assert.equal(got.error.code, "failed", JSON.stringify(got));
        assert.ok(!/closed|another page|Privacy mode/.test(got.error.message), `the refusal is the placement's own: ${got.error.message}`);
        assert.ok(!got.error.message.includes(SITE_URL) && !got.error.message.includes("doc-7b"), "the refusal names no URL");
        assert.equal(adoptsTo(w).length, 0, "no ADOPT_RUN_NOW was sent to the new document");
        assert.equal(reachedTab(w, r.hash), false, "nothing naming the run reached the tab");
        assert.equal(w.turns().length, 0, "no turn ran");
        await new Promise((res) => setTimeout(res, 100));
        assert.equal(w.turns().length, 0, "still no turn");
    }
});

// --- R2: privacy mode on between the first check and the adopt (real worker) ---

test("R2: privacy mode turned on between the first check and the adopt refuses with its sentence, sends the tab nothing and runs no turn with no tab", T, async () => {
    // Control: uncovered, the run is placed and the message runs on the tab.
    {
        const r = await ranOnTabThenEvicted();
        assert.deepEqual(await say(r.w, r.hash), { ok: true, data: { mode: "turn" } });
        assert.ok(await until(() => r.w.turns().length === 1 && r.w.idle(r.hash)), "the message started a turn");
        assert.ok(adoptsTo(r.w).length >= 1, "the run was placed on the tab");
    }
    {
        const r = await ranOnTabThenEvicted();
        const w = r.w;
        const realGet = w.bg.context.chrome.tabs.get;
        let calls = 0;
        w.bg.context.chrome.tabs.get = async (...a) => {
            const tab = await realGet(...a);
            if (++calls === 1) w.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
            return tab;
        };
        const got = await say(w, r.hash);
        assert.ok(calls > 0, "the tab was read after the first check");
        assert.deepEqual(plain(got), { ok: false, error: { code: "forbidden", message: PRIV_ALL } });
        assert.equal(adoptsTo(w).length, 0, "no ADOPT_RUN_NOW was sent");
        assert.equal(reachedTab(w, r.hash), false, "nothing naming the run reached the tab");
        await new Promise((res) => setTimeout(res, 200));
        assert.equal(w.turns().length, 0, "no turn ran, and none with no tab");
    }
});

// --- R4 (real worker): a page's own session restored from disk ---

async function seedPageRow(idb, { hash, origin, rawHash, url, tabId = TAB }) {
    const store = new SessionStore(indexedDbBackend(idb), { flushMs: 5 });
    await store.open();
    const now = Date.now();
    const summary = { id: { runtime: "local", hash }, kind: "chat", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, origin, rawHash, page: { url, tabId } };
    store.put(summary, { kind: "chat", id: hash, ts: now, save: true, session: { hash, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} });
    await store.flush();
}
async function restoredPageWorker(tabUrl) {
    const idb = new IDBFactory();
    await seedPageRow(idb, { hash: PG, origin: SITE, rawHash: RAW, url: SITE_URL });
    // This browser session gave the row that tab (row-tabs.ts `ml_row_tabs`) and recorded the page that built the
    // session (page-route.ts `ml_pagebuilt`), both in storage.session: the records survive the worker eviction, so the
    // restored row keeps its tab id and the page stays the one its site may relay to. The site is approved.
    const w = worker({
        idb, openTabs: [{ id: TAB, windowId: 3, active: true, url: tabUrl, title: "Site" }],
        local: { ml_site_always: [SITE] },
        session: { ml_sessions_browser_seen: true, ml_row_tabs: { [PG]: TAB }, ml_pagebuilt: { [PG]: { tabId: TAB, origin: SITE, kind: "chat", ts: 1, rawHash: RAW } } },
    });
    assert.ok(await until(() => w.rows().get(PG)), "the worker lists the restored page session");
    assert.equal(w.rows().get(PG)?.page?.tabId, TAB, "the restored row keeps the tab this browser session gave it");
    return w;
}

test("R4: a page's own session restored from disk is relayed only to a tab on the origin that made it, with the page's own name, never placed or held", T, async () => {
    const cmd = { type: "session.send", session: sessionOf(PG), text: "hi" };
    // Control: tab on the row's origin receives the relay under the page's own raw hash; the run is never placed.
    {
        const w = await restoredPageWorker(SITE_URL);
        const got = await w.command(cmd);
        assert.equal(got.ok, false, JSON.stringify(got));
        assert.equal(got.error.code, "unavailable", JSON.stringify(got));
        assert.match(got.error.message, /did not answer|not reachable/);
        const relays = w.toTabs.filter((m) => m.msg?.type === "ML_SESSION_TO_PAGE");
        assert.equal(relays.length, 1, JSON.stringify(w.toTabs));
        assert.equal(relays[0].tabId, TAB);
        assert.equal(relays[0].msg.hash, RAW, "the page is asked under its own name");
        assert.equal(relays[0].msg.action, "send");
        assert.equal(relays[0].msg.text, "hi");
        assert.equal(adoptsTo(w).length, 0, "a page's own session is never placed");
        assert.ok(!JSON.stringify(w.toTabs).includes(PG), "the origin's key never leaves the worker");
    }
    // Another origin: nothing naming the session or the page reaches that tab; refused, naming no site; no turn.
    {
        const w = await restoredPageWorker(OTHER);
        const got = await w.command(cmd);
        assert.equal(got.ok, false, JSON.stringify(got));
        assert.equal(got.error.code, "unavailable", JSON.stringify(got));
        assert.ok(!JSON.stringify(got).includes("site.example") && !JSON.stringify(got).includes("other.example"), JSON.stringify(got));
        assert.equal(w.toTabs.filter((m) => m.msg?.type === "ML_SESSION_TO_PAGE" || m.msg?.type === "ADOPT_RUN_NOW" || JSON.stringify(m.msg).includes(RAW) || JSON.stringify(m.msg).includes(PG)).length, 0, JSON.stringify(w.toTabs));
        await new Promise((res) => setTimeout(res, 100));
        assert.equal(w.turns().length, 0);
        assert.equal(w.rows().get(PG)?.page?.tabId, TAB, "the row still names its own tab");
    }
    // Covered tab: forbidden with the person's sentence; nothing relayed.
    {
        const w = await restoredPageWorker(SITE_URL);
        w.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
        const got = await w.command(cmd);
        assert.deepEqual(plain(got), { ok: false, error: { code: "forbidden", message: PRIV_ALL } });
        assert.equal(w.toTabs.filter((m) => m.msg?.type === "ML_SESSION_TO_PAGE").length, 0);
    }
});

// --- R6 (real worker): the moved-tab model note and the divider event ---

const SALT = "redteam-e4-salt-0123456789abcdef0123456789";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const noteOf = (w) => /\[this session was resumed with no tab[^\]]*\]/.exec(JSON.stringify(w.turns()[0].body.messages))?.[0];

test("R6: the moved-tab note and divider name neither the page the tab went to nor a page privacy mode covers; an uncovered old page is named as before", T, async () => {
    // Control: uncovered old URL named, the new page never.
    {
        const r = await ranOnTabThenEvicted();
        r.openTabs[0].url = OTHER;
        const w = r.w;
        w.port.send({ type: "events", sub: 1, hash: r.hash });
        assert.deepEqual(await say(w, r.hash), { ok: true, data: { mode: "turn" } });
        assert.ok(await until(() => w.turns().length === 1 && w.idle(r.hash)), "the message started a turn");
        const note = noteOf(w);
        assert.ok(note, JSON.stringify(w.turns()[0].body.messages));
        assert.ok(note.includes(`the tab it ran on (${SITE_URL}) is now on another page.`), note);
        assert.ok(!JSON.stringify(w.turns()[0].body).includes(OTHER), "the model is never told which page the tab shows");
        assert.ok(await until(() => w.dividers().length === 1), "a resume divider came");
        const d = w.dividers()[0];
        assert.equal(d.tabMoved, true);
        assert.equal(d.fromUrl, SITE_URL);
        assert.equal(d.url, undefined);
        assert.ok(!JSON.stringify(d).includes(OTHER), JSON.stringify(d));
    }
    // Old page covered by privacy mode: the note says the tab is on another page and names neither page.
    {
        const r = await ranOnTabThenEvicted();
        r.openTabs[0].url = OTHER;
        const w = r.w;
        w.port.send({ type: "events", sub: 1, hash: r.hash });
        w.bg.setLocal({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [], urls: {}, pending: [hashOf(SITE_URL)] } });
        assert.deepEqual(await say(w, r.hash), { ok: true, data: { mode: "turn" } });
        assert.ok(await until(() => w.turns().length === 1 && w.idle(r.hash)), "the message started a turn");
        const note = noteOf(w);
        assert.ok(note, JSON.stringify(w.turns()[0].body.messages));
        assert.ok(note.includes("the tab it ran on is now on another page."), note);
        assert.ok(!note.includes("site.example") && !note.includes("other.example"), `the note names no page: ${note}`);
        const body = JSON.stringify(w.turns()[0].body);
        assert.ok(!body.includes(SITE_URL), "the model is not told the covered old page");
        assert.ok(!body.includes(OTHER), "the model is never told which page the tab shows");
        assert.ok(await until(() => w.dividers().length === 1), "a resume divider came");
        const d = w.dividers()[0];
        assert.equal(d.tabMoved, true);
        assert.equal(d.fromUrl, undefined, "the divider names no covered old page");
        assert.equal(d.url, undefined, "and no new page");
        assert.ok(!JSON.stringify(d).includes("site.example") && !JSON.stringify(d).includes("other.example"), JSON.stringify(d));
    }
});
