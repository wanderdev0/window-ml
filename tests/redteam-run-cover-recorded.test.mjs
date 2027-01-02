// redteam-run-cover-recorded.test.mjs — the red-team pass for privacy mode judging a RUN by the pages it is recorded at
// (src/sw/run-covered.ts, src/sw/page-url-shown.ts; PRIVACY_MODE.md, "Over-cover"): a run whose recorded page the switch
// holds reads as covered with no wait and before its rows are restored, and no caller that turns a run's page into text
// (the model's fetch resolution, the start event, the moved and detached notes) hands that page's URL or title out.
// Every caller of the three readers is enumerated from the source and pinned to the row that guards it, so a new caller
// without a row fails here.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// --- the worker's modules, under a mocked chrome with real stores ---

let L = {}, S = {}, reads = 0, open = {};
const listeners = [];
const area = (get, set) => ({
    get: async (k) => { reads++; const o = get(); return typeof k === "string" ? (k in o ? { [k]: o[k] } : {}) : { ...o }; },
    set: async (o) => { const was = { ...get() }; set({ ...was, ...o }); if (get() === L) for (const f of listeners) f(Object.fromEntries(Object.keys(o).map((k) => [k, { oldValue: was[k], newValue: o[k] }])), "local"); },
    remove: async () => {},
});
const quiet = { addListener() {}, removeListener() {} };
globalThis.chrome = {
    storage: { local: area(() => L, (o) => { L = o; }), session: area(() => S, (o) => { S = o; }), sync: area(() => ({}), () => {}), onChanged: { addListener: (f) => listeners.push(f), removeListener() {} } },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: quiet, id: "x", getURL: (p) => `chrome-extension://x/${p}` },
    tabs: { get: async (id) => { if (!(id in open)) throw new Error("no tab"); return { id, url: open[id] }; }, query: async () => [], sendMessage: async () => {}, onRemoved: quiet, onReplaced: quiet, onCreated: quiet, onUpdated: quiet },
};

const P = await import("../src/sw/sw-privacy.ts");
const { bindRunRows, runCovered, runCoveredNow, shownUrl, warmRunCover } = await import("../src/sw/run-covered.ts");
const { bgRuns, tabPageUrl } = await import("../src/sw/sw-runs.ts");
const { NO_TAB } = await import("../src/sw/no-tab.ts");
const { jsonResponse, digestHold, EVICTION_TOKEN, loadBackground } = require("./helpers.js");

const P_REFUSAL = P.PRIVACY_REFUSAL;
const T = { timeout: 30000 };
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const SITE_URL = "https://site.example/page", OTHER_URL = "https://other.example/doc", UNRELATED_URL = "https://unrelated.example/else";
const HUD_URL = "chrome-extension://test/sidebar.html";
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 8000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const readText = (body) => (body?.messages ?? []).map((m) => String(typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
const toolTexts = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const siteRequests = (calls) => calls.filter((c) => /^https?:\/\/site\.example\//.test(c.url) || /^https?:\/\/other\.example\//.test(c.url)).map((c) => c.url);
const hudOn = (id, url) => ({ tab: { id, url }, url: HUD_URL, frameId: 1 });
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

// --- the rows, named here so the caller list can point at them ---

const SELF = {
    live: "RED TEAM: a run whose page the switch holds mid-turn sends the page URL to no request body, resolves no relative fetch against it and reaches no tab",
    start: "RED TEAM: a run's start event, announced again after an eviction, names neither the page URL nor its title when the switch holds its page",
    stale: "RED TEAM: a run moved or detached from a tab that has gone on to another page carries a note naming no page the switch holds",
    cover: "RED TEAM: a run reads as covered before its restore ends, when its rows throw, and through a stale tab id",
    survey: "RED TEAM: a worker survey of a run covered by its recorded page reads no page in its ml, though its tab is not covered",
};
const SHOT_PAGE_ROW = "RED TEAM: a fetch_url session render of a covered run is refused with the fixed sentence and its tab is asked nothing";
const SHOT_PAGE_FILE = "tests/redteam-run-cover-shot-page.test.mjs";
const MOVED_DETACH_ROW = "privacy: the run's tab is not covered, and the page it is recorded at is held under another tab: the moved and the detach note name no page; another page held, both name it";
const MOVED_DETACH_FILE = "tests/no-tab-run.test.mjs";

// --- R1: every source caller that turns a run's page into text the model reads, pinned to its row ---

/**
 * Each call site of `pageUrlShown`, `shownUrl` and `runCoveredNow` outside run-covered.ts and sw-privacy.ts: the exact
 * file and call text (so a new caller, a moved call or a changed expression fails the enumeration), and the row that
 * guards it, a pin where the value only feeds a config flag and no URL is rendered, or a self row in this file.
 */
const CALLERS = [
    { file: "src/sw/page-url-shown.ts", callee: "shownUrl", call: 'shownUrl(runId, tabId, tabPageUrl.get(tabId) || stored || "")', self: "live" },
    // tabUrlNow (:893), fetchOnPageOrigin (:1319) and fetchIsCurrentPage (:3291): the same call text three times.
    { file: "src/sw/sw-run-host.ts", callee: "pageUrlShown", call: "pageUrlShown(runId, tabId, p.pageUrl)", count: 3, self: "live" },
    { file: "src/sw/sw-run-host.ts", callee: "runCoveredNow", call: "runCoveredNow(runId, tabId, [p.pageUrl])", self: "start" },
    { file: "src/sw/sw-run-host.ts", callee: "shownUrl", call: 'shownUrl(runId, tabId, tabPageUrl.get(tabId) ?? "")', self: "survey" },
    { file: "src/sw/sw-run-start.ts", callee: "pageUrlShown", call: "pageUrlShown(runId, tabNow(), url)", self: "live" },
    {
        file: "src/sw/sw-run-start.ts", callee: "shownUrl", call: 'shownUrl(hash, tabId, tabPageUrl.get(tabId) || "")',
        pin: "feeds workerMl(tabUrl).config().pageApprovalAllowed only; routeTurnImages renders no URL of the page",
    },
    // moveRun's moved note (:254) and detachRun's detached note (:382).
    { file: "src/sw/move-run.ts", callee: "shownUrl", call: 'shownUrl(runId, from, snap.p.pageUrl ?? "")', count: 2, self: "stale" },
];
/** Direct reads of a run's recorded pages outside the three readers: `runPageUrls` in a tool that renders the page. */
const DIRECT = [
    { file: "src/sw/worker-tools.ts", call: "runPageUrls(ctx.runId, ctx.tabId)", row: SHOT_PAGE_ROW, rowFile: SHOT_PAGE_FILE },
];

/** The balanced call text starting at a match on one line. */
function callAt(line, from) {
    const openAt = line.indexOf("(", from);
    if (openAt < 0) return line.slice(from).trim();
    let depth = 0;
    for (let i = openAt; i < line.length; i++) {
        if (line[i] === "(") depth++;
        else if (line[i] === ")" && --depth === 0) return line.slice(from, i + 1);
    }
    return line.slice(from).trim();
}

/** Every call of the three readers in src/, as `{ file, callee, call, line }`. */
function readCalls() {
    const skip = new Set(["src/sw/run-covered.ts", "src/sw/sw-privacy.ts"]);
    const out = [];
    const walk = (dir) => {
        for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
            const rel = `${dir}/${e.name}`;
            if (e.isDirectory()) { walk(rel); continue; }
            if (!e.name.endsWith(".ts") || e.name.endsWith(".gen.ts") || skip.has(rel)) continue;
            for (const line of fs.readFileSync(path.join(ROOT, rel), "utf8").split("\n")) {
                if (/^\s*(import|export)\b/.test(line)) continue;
                const re = /\b(pageUrlShown|shownUrl|runCoveredNow)\s*\(/g;
                let m;
                while ((m = re.exec(line))) out.push({ file: rel, callee: m[1], call: callAt(line, m.index), line: line.trim() });
            }
        }
    };
    walk("src");
    return out;
}

test("RED TEAM: every caller that turns a run's page into text is enumerated here, each with the row that guards it", () => {
    // guards: gate 6 (run-covered.ts shownUrl / page-url-shown.ts pageUrlShown / run-covered.ts runCoveredNow callers)
    const expected = [];
    for (const c of CALLERS) {
        assert.ok(c.self !== undefined || typeof c.row === "string" || typeof c.pin === "string", `${c.file} ${c.call}: no row, pin or self`);
        assert.ok(c.pin === undefined || (typeof c.pin === "string" && c.pin.length > 20), `${c.file} ${c.call}: the pin says nothing`);
        for (let i = 0; i < (c.count ?? 1); i++) expected.push(c);
        if (c.self !== undefined) {
            assert.ok(Object.hasOwn(SELF, c.self), `${c.file} ${c.call}: no row SELF.${c.self}`);
            assert.ok(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").includes(`test(SELF.${c.self},`), `${c.file} ${c.call}: SELF.${c.self} is not a test in this file`);
        }
        if (c.row !== undefined) {
            const src = fs.readFileSync(path.join(ROOT, c.rowFile), "utf8");
            assert.ok(src.includes(`test(${JSON.stringify(c.row)}, `), `${c.file} ${c.call}: the row is not in ${c.rowFile}`);
        }
    }
    const used = new Set();
    for (const o of readCalls()) {
        const i = expected.findIndex((e, idx) => !used.has(idx) && e.file === o.file && e.callee === o.callee && e.call === o.call);
        assert.ok(i >= 0, `a caller of pageUrlShown, shownUrl or runCoveredNow has no entry in CALLERS, or its call text changed: ${o.file}: ${o.line.slice(0, 160)}`);
        used.add(i);
    }
    assert.equal(used.size, expected.length, `a listed caller is no longer in src: ${expected.filter((_, i) => !used.has(i)).map((e) => `${e.file} ${e.call}`).join("; ")}`);
    for (const d of DIRECT) {
        const src = fs.readFileSync(path.join(ROOT, d.file), "utf8");
        assert.equal(src.split(d.call).length - 1, 1, `${d.file}: ${d.call} is not there exactly once`);
        assert.ok(fs.readFileSync(path.join(ROOT, d.rowFile), "utf8").includes(`test(${JSON.stringify(d.row)}, `), `${d.file} ${d.call}: the row is not in ${d.rowFile}`);
    }
});

// --- R3, R5, R1: the page is held while a turn runs: nothing after that names it, and a relative fetch resolves against nothing ---

/**
 * A worker-built run on tab 7 over the real origin gate, with the switch turned on to hold `heldUrl` under tab 99 on the
 * first model call (so the page is covered mid-turn, tab 7 not listed). The script tries a relative fetch plain, the
 * same credentialed and rendered, the same credentialed, a click, and a plain fetch of the run's recorded page. Every
 * approval card is answered yes except the last one (the model's own absolute URL), which is denied.
 */
async function liveMidTurn(heldUrl) {
    const steps = [
        { name: "fetch_url", args: { url: "/secret" } },
        { name: "fetch_url", args: { url: "/secret", credentials: true, rendered: true, ask: "what?" } },
        { name: "fetch_url", args: { url: "/secret", credentials: true } },
        { name: "click", args: { selector: "#go" } },
        { name: "fetch_url", args: { url: SITE_URL } },
    ];
    const chats = [], cards = [], toTab = [];
    let n = 0;
    const bg = loadBackground({
        session: { privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "SiteTitle" }, { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({ ok: true });
            chats.push(call.body);
            if (chats.length === 1) await bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [99], urls: { 99: hashOf(heldUrl) }, pending: [] } });
            const step = steps.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${++n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                cards.push(msg.event);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: msg.event.arguments?.url !== SITE_URL } }, { tab: { id: 7, url: SITE_URL }, url: "chrome-extension://test/sidebar.html", frameId: 1 });
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            toTab.push(msg.payload);
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: `ran on ${t}` };
        },
    });
    bg.commit(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    assert.ok(await until(() => chats.length >= 6 && !bg.context.__mlRunStateForTest().controllers.includes(hash), 12000), `the turn ended: ${chats.length} model calls`);
    return { bg, chats, cards, toTab, hash };
}

test(SELF.live, T, async () => {
    // guards: gate 6 (run-covered.ts shownUrl; page-url-shown.ts pageUrlShown; worker-tools.ts runPageUrls read)
    const HELD = await liveMidTurn(SITE_URL);
    const results = toolTexts(HELD.chats.at(-1));
    const RELATIVE = 'Error: Refused: "/secret" is a relative URL, and this call has no page to resolve it against. Give the full URL, starting with https://.';
    assert.equal(results.length, 5, JSON.stringify(results));
    assert.equal(results[0], RELATIVE, "a plain relative fetch_url under cover resolves against nothing");
    assert.equal(results[1], `Error: ${P_REFUSAL}`, "a credentialed, rendered relative fetch_url under cover is refused");
    assert.equal(results[2], RELATIVE, "a credentialed relative fetch_url under cover resolves against nothing");
    assert.ok(results[3].includes(P_REFUSAL), `a click under cover is refused: ${JSON.stringify(results[3].slice(0, 160))}`);
    assert.ok(results[4].startsWith("Denied by the user."), `a plain fetch_url of the recorded page asks the person first: ${JSON.stringify(results[4].slice(0, 160))}`);
    for (const [i, body] of HELD.chats.slice(1, 5).entries()) {
        const text = readText(body);
        assert.ok(!text.includes("site.example"), `model call ${i + 1} names the held page's host: ${text.slice(Math.max(0, text.indexOf("site.example") - 60), text.indexOf("site.example") + 60)}`);
        assert.ok(!text.includes("SiteTitle"), `model call ${i + 1} names the held page's title`);
    }
    assert.deepEqual(siteRequests(HELD.bg.calls), [], "a request left for the held page or its host");
    assert.deepEqual(HELD.toTab, [], "a page tool reached the tab under cover");
    assert.equal(HELD.cards.length, 5, `cards asked: ${HELD.cards.length}`);
    for (const card of HELD.cards.slice(0, 4)) {
        const j = JSON.stringify(card);
        assert.ok(!j.includes("site.example") && !j.includes("SiteTitle"), `an approval card names the held page: ${j.slice(0, 300)}`);
    }
    assert.equal(HELD.cards[4].arguments?.url, SITE_URL, "the last card is the model's own absolute fetch_url");
    const log = JSON.stringify(await HELD.bg.context.__mlRunLog.all());
    assert.ok(!log.includes("SiteTitle"), "the run log names the held page's title");
    assert.ok(!log.includes("site.example/secret"), "the run log holds the relative URL resolved against the held page");

    // Control: the switch holds another page, so the same run resolves "/secret" against its page and fetches it.
    const OPEN = await liveMidTurn(OTHER_URL);
    assert.ok(siteRequests(OPEN.bg.calls).includes("https://site.example/secret"), `the control resolved and asked for /secret: ${JSON.stringify(siteRequests(OPEN.bg.calls))}`);
    assert.ok(readText(OPEN.chats[1]).includes("site.example"), "the control's second model call names the run's page");
    assert.ok(OPEN.toTab.some((p) => p.name === "click"), "the control's click reached the tab");
    assert.ok(OPEN.cards.every((c) => c.arguments?.url !== SITE_URL), "the control's fetch_url of the page it is on asks the person nothing");
});

// --- R1: a worker survey's ml.config() reads no page for a run covered by its recorded page, its tab not covered ---

const SURVEY_JS = "const c = await ml.config(); return c.pageApprovalAllowed;";

/**
 * A worker-built run on tab 7 at SITE_URL (its recorded page). On the first model call the switch is turned on to hold
 * `heldUrl` under tab 99 and tab 7 commits OTHER_URL: tab 7 is not covered, and the switch's page is not the tab's.
 * That turn then asks twice for a read-only worker survey of `ml.config().pageApprovalAllowed`, a moment apart so a page
 * URL's answer has been filled. `other.example` is on the self-approval list, so a survey handed the tab's URL answers
 * true.
 * @returns the tool results the model read in that turn
 */
async function surveyApproval(heldUrl) {
    const chats = [];
    let n = 0, stale = false;
    const bg = loadBackground({
        siteGate: true,
        session: { privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true },
        local: { ml_site_schema: 2, ml_site_always: [], ml_site_agents: {}, ml_site_selfapprove: ["https://other.example"] },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }, { id: 8, windowId: 3, active: false, url: OTHER_URL, title: "Other" }],
        onTabsGet: async (id, answer) => { if (id === 7 && stale) { answer.url = OTHER_URL; answer.title = "Other"; } },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({ ok: true });
            chats.push(call.body);
            if (chats.length === 1) {
                await bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [99], urls: { 99: hashOf(heldUrl) }, pending: [] } });
                bg.commit(7, { documentId: "doc-7b", url: OTHER_URL });
                stale = true;
            }
            if (chats.length === 2) for (let i = 0; i < 40; i++) await tick();
            if (chats.length <= 2) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${++n}`, type: "function", function: { name: "exec", arguments: JSON.stringify({ js: SURVEY_JS }) } }] } }] });
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: `ran on ${t}` };
        },
    });
    bg.commit(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    assert.ok(await until(() => chats.length >= 3 && !bg.context.__mlRunStateForTest().controllers.includes(hash), 12000), `the two surveys ran and the turn ended: ${chats.length} model calls`);
    return { results: toolTexts(chats.at(-1)), bg };
}

test(SELF.survey, T, async () => {
    // guards: gate 6 (sw-run-host.ts worker survey: shownUrl runId, tabId, tabPageUrl feeds workerReadonlyMl.config().pageApprovalAllowed)
    const HELD = await surveyApproval(SITE_URL);
    assert.equal(HELD.results.length, 2, JSON.stringify(HELD.results));
    for (const [i, read] of HELD.results.entries()) {
        assert.match(read, /\bfalse\b/, `survey ${i + 1}: the survey did not answer the config read: ${JSON.stringify(read).slice(0, 200)}`);
        assert.ok(!/\btrue\b/.test(read), `survey ${i + 1}: a run covered by its recorded page had its survey read pageApprovalAllowed=true, so the tab's URL decided it: ${JSON.stringify(read).slice(0, 200)}`);
    }
    const CONTROL = await surveyApproval(UNRELATED_URL);
    assert.equal(CONTROL.results.length, 2, JSON.stringify(CONTROL.results));
    assert.match(CONTROL.results[1], /\btrue\b/, `control: a run not held reads pageApprovalAllowed=true: ${JSON.stringify(CONTROL.results[1]).slice(0, 200)}`);
});

// --- R4: the moved note and the detach note of a run whose recorded page is held name no page ---

/**
 * A worker-built run on tab 7 at SITE_URL that settles, then tab 7 moves on to OTHER_URL (its top frame commits and
 * `chrome.tabs.get` reports the new page), so the run's start page is a stale tab's old URL. The switch then holds
 * `heldUrl` under tab 99, and the run is either detached from tab 7 or moved to tab 8, then sent "go on".
 */
async function staleTabNote(heldUrl, how) {
    const chats = [];
    let stale = false;
    const bg = loadBackground({
        session: { privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "SiteTitle" }, { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" }],
        onTabsGet: async (id, answer) => { if (id === 7 && stale) { answer.url = OTHER_URL; answer.title = "Other"; } },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({ ok: true });
            chats.push(call.body);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: `ran on ${t}` };
        },
    });
    bg.commit(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    assert.ok(await until(() => chats.length >= 1 && !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the first turn ended");
    bg.commit(7, { documentId: "doc-7b", url: OTHER_URL });
    stale = true;
    for (let i = 0; i < 40; i++) await tick();
    await bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [99], urls: { 99: hashOf(heldUrl) }, pending: [] } });
    for (let i = 0; i < 40; i++) await tick();
    const from = chats.length;
    if (how === "detached") {
        assert.deepEqual(plain(await bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7, OTHER_URL))), { data: true });
        for (let i = 0; i < 40; i++) await tick();
        port.send({ type: "cmd", id: 1, command: { type: "session.send", session: { runtime: "local", hash }, text: "go on" } });
    } else {
        assert.deepEqual(plain(await bg.send({ type: "MOVE_RUN", payload: { runId: hash } }, hudOn(8, OTHER_URL))), { data: true });
        for (let i = 0; i < 40; i++) await tick();
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
    }
    assert.ok(await until(() => chats.length > from && !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the turn after the note ended");
    const last = chats.at(-1);
    const note = (last?.messages ?? []).filter((m) => m.role === "system" && /moved this run|the person detached this run/.test(String(m.content)));
    return { note, from, bodies: chats.slice(from).map(readText) };
}

test(SELF.stale, T, async () => {
    // guards: gate 6 (move-run.ts moveRun's moved note and detachRun's detached note, both through run-covered.ts shownUrl)
    for (const how of ["detached", "moved"]) {
        const held = await staleTabNote(SITE_URL, how);
        assert.equal(held.note.length, 1, `${how}: ${JSON.stringify(held.note)}`);
        assert.ok(!String(held.note[0].content).includes("site.example"), `${how}: the note names the held page: ${String(held.note[0].content).slice(0, 200)}`);
        for (const [i, text] of held.bodies.entries()) assert.ok(!text.includes("site.example"), `${how}: model call ${i + 1} names the held page`);
        const control = await staleTabNote(UNRELATED_URL, how);
        assert.equal(control.note.length, 1, `${how} control: ${JSON.stringify(control.note)}`);
        assert.ok(String(control.note[0].content).includes("site.example"), `${how} control: the note does not name the run's page: ${String(control.note[0].content).slice(0, 200)}`);
    }
});

// --- R6: the start event announced again after an eviction names neither the page URL nor its title while the page is held ---

/** The payload of a saved worker run on tab 7 at SITE_URL, resumed by a restarted worker and re-announced on the panel. */
const START_PAYLOAD = {
    runId: "run00001", task: "go", systemPrompt: "S", tools: [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }],
    model: "m", think: null, maxSteps: 3, surface: "devtools", autoApprovePython: false, autoApproveReadonly: false, crossPage: true,
    rebuild: { tools: ["pageInfo"] }, pageUrl: SITE_URL, pageTitle: "Site title",
};

async function resurrectedStart(heldUrl, cover) {
    const ORIGIN = "https://site.example";
    const page = { tab: { id: 7, url: SITE_URL, title: "Site title" }, url: SITE_URL, origin: ORIGIN, frameId: 0 };
    const local = {
        ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" }, privacyModeSalt: SALT,
        ...(cover ? { privacyMode: { all: false, tabs: [77], urls: { 77: hashOf(heldUrl) }, pending: [] } } : {}),
        "ml_bgrun_run00001": { version: "9.9.9", ts: Date.now(), browser: EVICTION_TOKEN, tabId: 7, messages: [{ role: "user", content: "t" }], p: START_PAYLOAD },
    };
    const bg = loadBackground({
        manifestVersion: "9.9.9", digests: digestHold(), siteGate: true,
        session: { ml_sessions_browser_seen: true, ml_browser_token: EVICTION_TOKEN, privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        local,
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site title" }, { id: 8, windowId: 3, active: false, url: OTHER_URL, title: "Other" }],
        onFetch: (c) => (c.url.endsWith("/api/models") ? jsonResponse({ data: [{ id: "m" }] }) : jsonResponse({ choices: [{ message: { content: "ok" } }] })),
        onTabMessage: async (tab, m) => (m.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : m.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const inPanel = () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    await bg.send({ type: "CONTENT_READY", payload: {} }, page);
    void bg.send({ type: "RUN_READOPTED", payload: { runId: "run00001" } }, page);
    assert.ok(await until(() => inPanel().some((e) => e.kind === "agent-result")), "the run's end");
    const starts = inPanel().filter((e) => e.kind === "agent" && e.id === "run00001");
    const rows = port.messages.filter((m) => m.type === "index").flatMap(({ update: u }) => (u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : []));
    return { starts, events: inPanel(), rows: rows.filter((r) => r.id.hash === "run00001") };
}

test(SELF.start, T, async () => {
    // guards: gate 6 (sw-run-host.ts start event: runCoveredNow on the run's recorded page drops pageUrl and pageTitle)
    const HELD = await resurrectedStart(SITE_URL, true);
    assert.equal(HELD.starts.length, 1, `the start event: ${HELD.starts.length}`);
    assert.equal(HELD.starts[0].pageUrl, undefined, `the start event names the held page: ${HELD.starts[0].pageUrl}`);
    assert.equal(HELD.starts[0].pageTitle, undefined, `the start event names the held page's title: ${HELD.starts[0].pageTitle}`);
    assert.ok(!JSON.stringify(HELD.events).includes("site.example/page"), "an event names the held page");
    assert.ok(!JSON.stringify(HELD.events).includes("Site title"), "an event names the held page's title");
    assert.ok(!JSON.stringify(HELD.rows).includes("site.example/page") && !JSON.stringify(HELD.rows).includes("Site title"), `a session row names the held page: ${JSON.stringify(HELD.rows).slice(0, 300)}`);
    for (const [label, w] of [["another page held", await resurrectedStart(OTHER_URL, true)], ["privacy off", await resurrectedStart(SITE_URL, false)]]) {
        assert.equal(w.starts.length, 1, `${label}: the start event: ${w.starts.length}`);
        assert.equal(w.starts[0].pageUrl, SITE_URL, `${label}: the start event does not name the run's page`);
        assert.equal(w.starts[0].pageTitle, "Site title", `${label}: the start event does not name the run's page title`);
        assert.ok(JSON.stringify(w.events).includes("site.example/page"), `${label}: no event names the run's page`);
    }
});

// --- R2: covered with no wait before the restore ends, when the rows throw, and through a stale tab id ---

const RUN = "run00001";
const OFF = { all: false, tabs: [], urls: {}, pending: [] };
const never = new Promise(() => {});
const settle = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const start = (state) => { L = { [P.PRIVACY_KEY]: state, [P.PRIVACY_SALT_KEY]: SALT }; P.__resetPrivacyCopy(); };
const rows = async (urls, loaded = Promise.resolve()) => { bindRunRows({ index: { recordedUrls: () => urls } }, loaded); await settle(2); };

beforeEach(async () => {
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true }; open = {};
    bgRuns.clear(); tabPageUrl.clear();
    P.__resetPrivacyCopy();
    await rows([]);
});

test(SELF.cover, async () => {
    // guards: state (run-covered.ts restored: a run reads as covered until runCovered.ts bindRunRows' rows and runs are in)
    const X = "https://vault.test/secret?token=T0K3N", Y = "https://other.example/doc";
    const HELD_X = { ...OFF, tabs: [9], urls: { 9: hashOf(X) } };

    // A worker whose restore has not settled fails closed: every page reads as covered even when filled.
    open = { 9: X };
    start(HELD_X);
    await P.privacyState();
    await rows([], never);
    await warmRunCover(RUN, 7, [Y]);
    await settle();
    assert.equal(runCoveredNow(RUN, 7), true, "not restored: covered with no wait");
    assert.equal(shownUrl(RUN, 7, Y), "", "not restored: the page URL is hidden");
    // Once the restore settles, the same answers hold: the switch's page alone stays covered.
    await rows([]);
    await warmRunCover(RUN, 7, [Y]);
    assert.equal(shownUrl(RUN, 7, Y), Y, "control: restored and not held, the page URL is shown");
    assert.equal(shownUrl(RUN, 7, X), "", "restored: the held page is hidden");

    // A tab that was replaced (stale tab id): the run's stored page is held under another tab, so its new tab is covered too.
    bgRuns.set(RUN, { p: { pageUrl: X }, tabId: 7, messages: [] });
    tabPageUrl.set(12, Y);
    start(HELD_X);
    await P.privacyState();
    await rows([]);
    await warmRunCover(RUN, 12);
    assert.equal(runCoveredNow(RUN, 12), true, "stale tab id: covered with no wait");
    assert.equal(shownUrl(RUN, 12, Y), "", "stale tab id: the new tab's page URL is hidden");
    assert.equal(await runCovered(RUN, 12), true, "stale tab id: the check that waits agrees");

    // A detached run (no tab id): its stored page still covers it.
    bgRuns.set("run00002", { p: { pageUrl: X }, tabId: NO_TAB, messages: [] });
    start(HELD_X);
    await P.privacyState();
    await rows([]);
    await warmRunCover("run00002", NO_TAB);
    assert.equal(runCoveredNow("run00002", NO_TAB), true, "detached: covered with no wait");
    assert.equal(shownUrl("run00002", NO_TAB, Y), "", "detached: a page URL is hidden");

    // A run known only through its session row: the row's recorded URL covers it on any tab.
    bgRuns.clear(); tabPageUrl.clear();
    start(HELD_X);
    await P.privacyState();
    await rows([X]);
    await warmRunCover("run00003", 12);
    assert.equal(runCoveredNow("run00003", 12), true, "row record: covered with no wait");
    assert.equal(shownUrl("run00003", 12, Y), "", "row record: the page URL is hidden");

    // A record that cannot be read is covered.
    start({ ...OFF, pending: [hashOf(X)] });
    await P.privacyState();
    bindRunRows({ index: { recordedUrls: () => { throw new Error("unavailable"); } } }, Promise.resolve());
    await settle();
    await warmRunCover(RUN, 7);
    assert.equal(runCoveredNow(RUN, 7), true, "throwing rows: covered");
    assert.equal(shownUrl(RUN, 7, Y), "", "throwing rows: the page URL is hidden");

    // Control: the switch holds a page of no run here; the same checks show the page.
    bgRuns.clear(); tabPageUrl.clear();
    start({ ...OFF, tabs: [9], urls: { 9: hashOf(X) } });
    await P.privacyState();
    await rows([Y]);
    open = { 9: X };
    await warmRunCover("run00004", 12);
    assert.equal(shownUrl("run00004", 12, Y), Y, "control: an unheld page of another run is shown");
});
