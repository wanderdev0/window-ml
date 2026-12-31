// redteam-privacy-mode.test.mjs — the red-team pass for privacy mode (docs/spec/PRIVACY_MODE.md, "Rows"): what a
// person who has covered a tab must NOT lose while they are away. Every row is written as the thing that must hold,
// through the pieces that own it: the built worker (dist/background.js in node:vm, tests/helpers.js `loadBackground`),
// a worker-built run's isolated world (tests/isolated-harness.mjs `runOn`), and the module-level paths whose refusal
// must come before the tab is read at all (worker-page-read.ts, worker-vision.ts, sw-isolated-exec.ts).
//
// The switch has no control in this build (spec, "Build order" step 3), so every row sets `privacyMode` in
// chrome.storage.local itself. The gate must not depend on how the value got there: it reads storage, and a control
// only writes it.
//
// What this build makes REACHABLE, and so how each row is written (measured on 3b897ad1, 2026-12-05):
// - A task-woken run cannot start on a covered tab: the wake's `userRunAction("continue")` adopts the run through
//   `delegateSend`, gate 1 raises `PrivacyRefused`, and sw-tasks.ts parks the task with `not-started privacy`, says
//   the placement sentence in the run's step list, and calls no model. The task rows therefore assert that stronger
//   fact, and the gates a live turn CAN reach are driven by a turn whose switch is flipped while its model call is
//   held (nobody present at that point).
// - The `exec` of a read-only script in a worker-built run runs in the worker's mediated interpreter and never touches
//   the page, so gate 4's end-to-end row is the isolated harness's world (`runOn`) and the CDP world below, not a live
//   turn. Gates 2, 3 and 5 are unreachable by a model behind gate 1 (each has its own unit rows in
//   tests/privacy-mode-gates.test.mjs).
//
// Not repeated here, because they are already rows in the unit suite and this file would only restate them:
// - the parse matrix, the read that fails, `tabs.onUpdated`'s hash refresh and the late-restore match by `onCreated`
//   (tests/privacy-mode.test.mjs): that chrome mock can fire the events tests/helpers.js cannot;
// - gate 2's refusal and release, gate 3's `captureOwnTab`, gate 5's injections, gate 7's placement and the
//   fail-closed read matrix (tests/privacy-mode-gates.test.mjs).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey } = require("./helpers");
const { runOn } = await import("./isolated-harness.mjs");
const { fakeNativeHost } = await import("./fake-native-host.mjs");

// --- the chrome the MODULE-level imports see: storage with real change listeners, and spies --------------------------
const L = {}, S = {};
const listeners = { changed: [] };
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (name) => ({
    get: async (k) => pick(name === "local" ? L : S, k),
    set: async (o) => {
        const store = name === "local" ? L : S;
        const changes = {};
        for (const [key, v] of Object.entries(structuredClone(o))) { changes[key] = { oldValue: store[key], newValue: v }; store[key] = v; }
        for (const f of listeners.changed) f(changes, name);
    },
    remove: async (k) => { for (const x of [].concat(k)) delete (name === "local" ? L : S)[x]; },
});
const ev = () => ({ addListener() {} });
const calls = { frame: [], send: [], attach: [], detach: [], command: [], usExecute: [] };
globalThis.chrome = {
    storage: { local: area("local"), session: area("session"), sync: area("sync"), onChanged: { addListener: (f) => listeners.changed.push(f) } },
    runtime: {
        getManifest: () => ({ version: "0", content_scripts: [{ js: ["content.js"] }] }), onMessage: ev(), id: "test",
        getURL: (p = "") => `chrome-extension://test/${p}`,
    },
    permissions: { contains: async () => true },
    tabs: {
        get: async () => { throw new Error("No tab with id"); }, query: async () => [],
        sendMessage: async (...a) => { calls.send.push(a); return { pageRead: { html: "SECRET" } }; },
    },
    webNavigation: { getFrame: async (a) => { calls.frame.push(a); return { documentId: "doc-7", url: "https://vault.test/secret" }; }, onCommitted: ev(), onCreatedNavigationTarget: ev() },
    debugger: {
        attach: async (...a) => { calls.attach.push(a); },
        detach: async (...a) => { calls.detach.push(a); },
        sendCommand: async (t, method, params) => {
            calls.command.push(method);
            if (method === "Runtime.enable") return {};
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 5 };
            return {};
        },
        onDetach: ev(), onEvent: ev(),
    },
    scripting: { executeScript: async () => [] },
    userScripts: { configureWorld: async () => {}, execute: async (...a) => { calls.usExecute.push(a); return [{}]; }, getWorldConfigurations: async () => [] },
};
const P = await import("../src/sw/sw-privacy.ts");
const { workerPageDocument, PAGE_READ_ELSEWHERE } = await import("../src/sw/worker-page-read.ts");

const PRIVACY_REFUSAL = P.PRIVACY_REFUSAL;
const KEY = P.PRIVACY_KEY;
const SALT = "a".repeat(64);
const VAULT = "https://vault.test/secret?token=T0K3N";
const TITLE = "Vault Secret Page";
const hashUrl = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const onTab = (tabs) => ({ all: false, tabs, urls: {}, pending: [] });
const ALL = { all: true, tabs: [], urls: {}, pending: [] };
/** The sentence a covered page must never get: the model's fixed text names the switch. */
const isPrivateText = (s) => String(s ?? "").includes("Privacy mode is on");
/** A value the built worker answered, brought out of its vm realm so deepEqual sees plain objects. */
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
/** The page's half of an adopt: a run may only start where the page answered that it holds the run. */
const answerAdopt = async (t, msg) => (msg?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined);

/** Set the module switch the way a Settings control would, and drain the write queue before the next row resets it. */
async function setSwitch(v) {
    L[KEY] = structuredClone(v);
    for (const f of listeners.changed) f({ [KEY]: { newValue: v } }, "local");
    await P.privacyState();
}
beforeEach(() => {
    delete L[KEY];
    delete L[P.PRIVACY_SALT_KEY];
    S[P.PRIVACY_SESSION_KEY] = true;
    P.__resetPrivacyCopy();
    for (const k of Object.keys(calls)) calls[k].length = 0;
});

// --- a page read or a shot must be refused before the tab is read at all -------------------------------------------

test("a page read that names a URL is refused on a covered tab before the tab's URL is compared", async () => {
    await setSwitch(onTab([7]));
    const err = await workerPageDocument("run-1", 7, VAULT).then(() => null, (e) => e);
    assert.equal(err?.message, PRIVACY_REFUSAL, "a covered tab's page read did not answer the fixed text");
    assert.equal(calls.frame.length, 0, "the tab's frame was read (and its URL compared) before the privacy gate");
    assert.equal(calls.send.length, 0, "the page was asked for its document");
    assert.ok(!String(err?.message).includes("elsewhere"), "the refusal used the not-on-that-URL sentence, which answers whether a covered tab is on it");
    // Positive control: uncovered, the same read on the wrong URL gets the compare's own sentence.
    await setSwitch(onTab([]));
    const open = await workerPageDocument("run-1", 9, "https://other.test/").then(() => null, (e) => e);
    assert.match(String(open?.message), new RegExp(PAGE_READ_ELSEWHERE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "positive control: the URL compare still answers for an uncovered tab");
});

test("a shot of a covered tab never asks its shell for SHOT_RECTS and never attaches the debugger", async () => {
    const { workerShot } = await import("../src/sw/worker-vision.ts");
    await setSwitch(onTab([7]));
    const err = await workerShot(7).then(() => null, (e) => e);
    assert.equal(err?.message, PRIVACY_REFUSAL, "a covered tab's shot did not answer the fixed text");
    assert.ok(!calls.send.some(([, m]) => m?.type === "SHOT_RECTS"), "SHOT_RECTS was sent to a covered tab");
    assert.equal(calls.attach.length + calls.command.length, 0, "the debugger was attached for a covered tab's shot");
    // Positive control: an uncovered, showing tab reaches the shell. The mock's tabs.get throws for every tab; the tab the browser calls showing is answered for this read alone.
    const tabsGet = chrome.tabs.get;
    chrome.tabs.get = async (id) => ({ id, windowId: 1, active: true });
    try {
        await setSwitch(onTab([]));
        await workerShot(7).catch(() => undefined);
        assert.ok(calls.send.some(([, m]) => m?.type === "SHOT_RECTS"), "positive control: an uncovered tab's shell is asked");
    } finally { chrome.tabs.get = tabsGet; }
});

// --- the CDP path: an answer that arrives after the switch covers the tab ------------------------------------------

test("an isolated exec's CDP world that answers after the switch returns the fixed text, and the debugger is let go", async () => {
    const { runIsolatedExec } = await import("../src/sw/sw-isolated-exec.ts");
    const SECRET = "CDP-WORLD-SECRET";
    chrome.debugger.sendCommand = async (t, method) => {
        calls.command.push(method);
        if (method === "Runtime.enable") return {};
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 5 };
        // The answer arrives after the person (or their other device) turned the switch on.
        await setSwitch(onTab([7]));
        return { result: { value: { __mlWrapped: true, v: SECRET, logs: [] } } };
    };
    const r = await runIsolatedExec({ tabId: 7, documentId: "doc-7", runId: "run-cdp", js: "return document.title", how: "cdp", reason: "strict-csp", reads: [] });
    assert.equal(r.result, PRIVACY_REFUSAL, `the model read ${JSON.stringify(r.result).slice(0, 160)}`);
    assert.ok(!JSON.stringify(r).includes(SECRET), "the world's answer reached the run");
    assert.deepEqual(calls.detach.map((a) => a[0].tabId), [7], "the debugger was not let go of the covered tab");
});

// --- the CDP world's binding: what a covered world sends after the switch is not streamed and not served ------------

test("a CDP world covered while it runs streams nothing more, and answers none of its reads", { timeout: 30000 }, async () => {
    const { runInCdpWorld } = await import("../src/sw/sw-isolated-exec.ts");
    const origSend = chrome.debugger.sendCommand, origEvents = chrome.debugger.onEvent;
    const listeners = [];
    chrome.debugger.onEvent = { addListener: (f) => listeners.push(f), removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } };
    const evalOk = () => ({ result: { value: { __mlWrapped: true, v: "ok", logs: [] } } });
    let nonce, firstEval = null, releaseEval;
    /** One run of the world; `hold` keeps its first evaluate pending until the returned release is called. */
    const runOnce = async ({ hold }) => {
        const streamed = [], served = [], expressions = [];
        const held = new Promise((r) => { releaseEval = r; });
        let evals = 0;
        nonce = undefined;
        chrome.debugger.sendCommand = async (t, method, params) => {
            calls.command.push(method);
            if (method === "Runtime.enable" || method === "Runtime.addBinding") return {};
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: 5 };
            if (method === "Runtime.evaluate") {
                expressions.push(String(params?.expression ?? ""));
                nonce = nonce ?? /nonce: "([^"]+)"/.exec(String(params?.expression ?? ""))?.[1];
                evals++;
                if (evals === 1 && hold) return held;
                return evalOk();
            }
            return {};
        };
        const call = runInCdpWorld(7, "doc-7", "run-cdp-binding", "return document.title", { reads: [] },
            (text) => streamed.push(text), async (req) => { served.push(req); return { text: "SERVED-SECRET" }; });
        const fire = (m) => listeners.forEach((f) => f({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: 5, payload: JSON.stringify({ nonce, ...m }) }));
        return { call, fire, streamed, served, expressions, heldReady: () => releaseEval };
    };
    try {
        // Covered mid-call: the world's console line and its pointer read arrive after the switch.
        const a = await runOnce({ hold: true });
        assert.ok(await until(() => a.expressions.length >= 1, 8000), "the world's evaluate was never sent");
        await setSwitch(onTab([7]));
        a.fire({ text: "LEAKED-CDP" });
        a.fire({ ask: 3, req: { kind: "deref", ref: "@tool:POINTER" } });
        await tick();
        a.heldReady()(evalOk());
        const got = await a.call;
        assert.equal(got.value, "ok", `the world's result is not its own: ${JSON.stringify(got).slice(0, 160)}`);
        assert.deepEqual(a.streamed, [], `the covered world's console line was streamed to the run: ${JSON.stringify(a.streamed)}`);
        assert.deepEqual(a.served, [], `the covered world's pointer read was served: ${JSON.stringify(a.served)}`);
        assert.equal(a.expressions.length, 1, `a pointer answer was evaluated into the covered world: ${JSON.stringify(a.expressions.slice(1)).slice(0, 160)}`);
        // Positive control: uncovered, the same binding events reach the run.
        await setSwitch(onTab([]));
        const b = await runOnce({ hold: true });
        assert.ok(await until(() => b.expressions.length >= 1, 8000), "control: the world's evaluate was never sent");
        b.fire({ text: "STREAMED-OK" });
        b.heldReady()(evalOk());
        await b.call;
        assert.deepEqual(b.streamed, ["STREAMED-OK"], "positive control: an uncovered world's console line was not streamed");
    } finally {
        chrome.debugger.sendCommand = origSend;
        chrome.debugger.onEvent = origEvents;
    }
});

// --- the isolated world's channel: each read it asks for from the moment of the switch ------------------------------

test("an isolated exec covered while it runs: its result is the fixed text and its ml.sh, ml.fs and pointer reads are each refused", { timeout: 30000 }, async () => {
    const ops = {
        sh: `const v = await ml.sh.run(["ls"]); return v;`,
        fs: `const v = await ml.fs.readdir("/"); return v;`,
        pipe: `const r = await ml.dereference("@tool:POINTER"); return (await r.pipe("head -n 5")).text;`,
    };
    for (const [op, body] of Object.entries(ops)) {
        const host = fakeNativeHost();
        const asks = [];
        let first = true;
        const script = (id) => `(async () => { ${body.replaceAll("POINTER", id)} })()`;
        const { results } = await runOn("userScripts", [script], {
            fetches: [{ url: "https://data.example/orders.csv", token: "orders" }],
            onNative: host.onNative,
            configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
            onExecute: async (b) => {
                if (!first) return;
                first = false;
                b.setLocal({ [KEY]: onTab([7]) });
                const orig = b.emitUserScriptMessage;
                b.emitUserScriptMessage = (m, s) => orig(m, s).then((ans) => { asks.push([m?.type === "ISO_EXEC_ASK" ? m.req?.op : m?.type, ans]); return ans; });
            },
        });
        const got = asks.filter(([k]) => k === op);
        assert.equal(got.length, 1, `"${op}": the world asked ${got.length} time(s), not once: ${JSON.stringify(asks).slice(0, 200)}`);
        assert.deepEqual(plain(got[0][1]), { error: PRIVACY_REFUSAL }, `"${op}" was answered ${JSON.stringify(got[0][1]).slice(0, 120)}`);
        assert.equal(asks.length, 1, `"${op}": the world made ${asks.length} asks, not the one call`);
        assert.equal(results[0], PRIVACY_REFUSAL, `"${op}": the model read ${JSON.stringify(results[0]).slice(0, 160)}`);
        assert.ok(!JSON.stringify(results).includes("LEAKED-SECRET"), `"${op}": the world's own output reached the run`);
    }
    // Positive control: the same sh call with no switch set reaches the host and gets a real answer, so the refusal
    // above is the switch's, not the channel's.
    const host = fakeNativeHost();
    const ctlAsks = [];
    const ctl = (id) => `(async () => { ${ops.sh} })()`;
    const { results: ctlOut } = await runOn("userScripts", [ctl], {
        onNative: host.onNative,
        configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
        onExecute: async (b) => {
            const orig = b.emitUserScriptMessage;
            b.emitUserScriptMessage = (m, s) => orig(m, s).then((ans) => { ctlAsks.push(ans); return ans; });
        },
    });
    assert.equal(ctlAsks.length, 1, "positive control: the uncovered world made no ask");
    assert.ok(!isPrivateText(JSON.stringify(ctlAsks[0])) && ctlOut[0] !== PRIVACY_REFUSAL, `positive control: an uncovered exec was refused: ${JSON.stringify(ctlOut[0]).slice(0, 160)}`);
});

// --- a covered tab's URL must not be READ to judge the page a turn starts on ---------------------------------------

test("a turn starting on a covered tab is not judged: its URL never reaches the run's arrival judge", async () => {
    const nav = await import("../src/sw/nav-arrival.ts");
    const judged = [];
    const origGet = chrome.tabs.get;
    chrome.tabs.get = async (id) => ({ id, url: VAULT, title: TITLE });
    // A judge that returns "allowed", so judging the URL holds nothing back: the row sees the judge's call itself.
    const unwatch = nav.watchArrivals(7, "run-arrival-1", (u) => { judged.push(u); });
    try {
        await setSwitch(onTab([7]));
        await nav.judgeTurnStart(7, "run-arrival-1", { first: false, force: true });
        assert.deepEqual(judged, [], `the covered tab's URL reached the run's arrival judge: ${JSON.stringify(judged)}`);
        // Positive control: the same forced turn start on the same tab, uncovered, judges the URL it reads.
        await setSwitch(onTab([]));
        await nav.judgeTurnStart(7, "run-arrival-1", { first: false, force: true });
        assert.deepEqual(judged, [VAULT], "positive control: an uncovered turn start was not judged");
    } finally {
        unwatch();
        chrome.tabs.get = origGet;
        nav.forgetArrivalRun("run-arrival-1");
    }
});

test("a person's turn on a covered tab answers from the hold it has, never by judging the covered URL", async () => {
    const nav = await import("../src/sw/nav-arrival.ts");
    const pol = await import("../src/sw/sw-policies.ts");
    const origGet = chrome.tabs.get;
    chrome.tabs.get = async (id) => ({ id, url: VAULT, title: TITLE });
    try {
        // A page denial over the covered host: judging VAULT anywhere would hold the run on it.
        pol.addRunPolicy("run-arrival-2", { consumer: "fetch", effect: "deny", source: '(c) => c.host === "vault.test"', label: "never vault.test", origin: "person" });
        await setSwitch(onTab([7]));
        assert.equal(await nav.holdStands(7, "run-arrival-2"), false, "a covered tab held a run it never judged");
        // Positive control: uncovered, the same tab is judged against the same policy and held, so the check has teeth.
        await setSwitch(onTab([]));
        assert.equal(await nav.holdStands(7, "run-arrival-2"), true, "positive control: the deny policy did not hold the run on its page");
    } finally {
        chrome.tabs.get = origGet;
        pol.forgetRunPolicies("run-arrival-2");
        nav.forgetArrivalRun("run-arrival-2");
    }
});

// --- the built worker: a turn whose switch is flipped while its model call is held ---------------------------------
const HOST = "http://host/api/chat/completions";
const EXT = { url: "chrome-extension://test/sidebar.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(fn, cap = 8000) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }
/** Wait until `fn()` holds, by the clock and bounded: a task's decision ends a chain of awaits (the settings, the refused
 *  start, the placement text), so a fixed sleep before reading it is a race on a loaded runner. Throws naming `what`. */
async function arrives(fn, what, ms = 5000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); }
    if (!(await fn())) throw new Error(`never arrived within ${ms} ms: ${what}`);
}
const toolTexts = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
const leakOf = (text) => ["vault.test", "Vault Secret Page", "T0K3N"].filter((s) => String(text).includes(s));
const pageSender = (tabId, url, title = TITLE) => ({ tab: { id: tabId, url, title }, url, origin: new URL(url).origin, frameId: 0 });
const siteLists = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };

/**
 * A run on `tabId` (the vault page) whose first model call is held until the switch is flipped, so nobody is acting
 * when the tool runs. The page answers any `RUN_TOOL_IN_PAGE` with PAGE-SECRET, so a result that is not the fixed text
 * says the page was reached.
 * @param o the tool the held call asks for, the switch it is flipped to, extra config/site lists/userScripts, and
 *   fetches the fake server does not answer itself
 * @returns the run's requests, every page send, every approval card (a copy), and the request after the tool
 */
async function liveTurn({ tool, args, switchTo = onTab([7]), tabId = 7, url = VAULT, configExtra = {}, local = siteLists, userScripts, onFetchExtra, onPageTiming = "before-answer" }) {
    const completions = [], pageSends = [], asks = [];
    let release1, seen1;
    const held1 = new Promise((r) => { release1 = r; });
    const call1 = new Promise((r) => { seen1 = r; });
    let bg;
    bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", ...configExtra },
        local: { ...local },
        openTabs: [{ id: tabId, windowId: 3, active: true, url, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        focusedWindow: { id: 3, focused: true, tabs: [{ id: tabId, active: true, url, title: TITLE }] },
        ...(userScripts ? { userScripts } : {}),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return onFetchExtra ? onFetchExtra(call) : jsonResponse({});
            completions.push(JSON.parse(JSON.stringify(call.body ?? {})));
            if (completions.length === 1) {
                seen1();
                await held1;
                return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] });
            }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            pageSends.push([t, JSON.parse(JSON.stringify(msg ?? null))]);
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                asks.push(JSON.parse(JSON.stringify(msg.event)));
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, EXT);
            }
            if (msg.type === "RUN_TOOL_IN_PAGE") {
                // The answer arrives after the switch covers the tab: "before-answer".
                if (onPageTiming === "before-answer") bg.setLocal({ [KEY]: switchTo });
                return { result: "PAGE-SECRET" };
            }
            return undefined;
        },
    });
    bg.commit?.(tabId, { documentId: `doc-${tabId}`, url });
    const { hash } = await bg.context.__mlStartUserRunForTest(tabId, { task: "probe", surface: "hud", maxSteps: 5 });
    await call1;
    bg.setLocal({ [KEY]: switchTo });
    release1();
    assert.ok(await until(() => completions.length >= 2), `the tool ran and the model was asked again (completions=${completions.length})`);
    await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash));
    return { bg, hash, completions, pageSends, asks, body: completions.at(-1) };
}

test("a live turn's page tool on a covered tab answers the fixed text and never reaches the page", T, async () => {
    const r = await liveTurn({ tool: "pageInfo", args: {} });
    const read = toolTexts(r.body).at(-1);
    assert.equal(read, PRIVACY_REFUSAL, `the model read ${JSON.stringify(read)?.slice(0, 120)}`);
    assert.ok(!r.pageSends.some(([, m]) => m?.type === "RUN_TOOL_IN_PAGE"), "a page tool was sent to the covered tab");
    assert.deepEqual(leakOf(read), [], "the refusal names the covered page");
});

test("a live turn's relative fetch_url on a covered tab is not resolved against the covered page", T, async () => {
    const r = await liveTurn({ tool: "fetch_url", args: { url: "secret/relative-page" } });
    const read = String(toolTexts(r.body).at(-1) ?? "");
    assert.match(read, /relative URL/i, `the model read ${JSON.stringify(read).slice(0, 160)}`);
    assert.ok(!read.includes("vault.test"), "the relative URL was resolved against the covered page");
    assert.ok(!r.bg.calls.some((c) => c.url.includes("vault.test")), "the covered page's origin was fetched");
    assert.deepEqual(leakOf(read), [], "the refusal names the covered page");
});

test("'all tabs': a credentialed fetch from a run answers the fixed text and nothing is fetched", T, async () => {
    const r = await liveTurn({ tool: "fetch_url", args: { url: "https://other.test/x", credentials: true }, switchTo: ALL });
    const read = String(toolTexts(r.body).at(-1) ?? "");
    assert.equal(read, `Error: ${PRIVACY_REFUSAL}`, `the model read ${JSON.stringify(read).slice(0, 160)}`);
    assert.ok(!r.bg.calls.some((c) => c.url === "https://other.test/x"), "the credentialed fetch was made");
});

test("'all tabs': a plain fetch still runs", T, async () => {
    const r = await liveTurn({ tool: "fetch_url", args: { url: "https://other.test/plain" }, switchTo: ALL, onFetchExtra: () => jsonResponse({ ok: 1 }) });
    assert.ok(r.bg.calls.some((c) => c.url === "https://other.test/plain"), "the plain fetch was refused too");
    assert.ok(!isPrivateText(toolTexts(r.body).at(-1)), "the plain fetch read the fixed text");
});

test("an as-you fetch of the covered page's OWN ORIGIN is put to the person, not freed as the page you are on", T, async () => {
    const r = await liveTurn({ tool: "fetch_url", args: { url: "https://vault.test/other", credentials: true } });
    const cards = r.asks.filter((e) => JSON.stringify(e).includes("vault.test"));
    assert.ok(cards.length >= 1, `no card was raised for an as-you read of the covered page's origin, so the run spent the person's identity on it unasked: ${JSON.stringify(r.asks).slice(0, 400)}`);
});

test("a plain fetch of the covered page's EXACT URL is put to the person, not freed as the page the run is on", T, async () => {
    // No site list frees it: the only tier that could is "the page you are on", which a covered tab must not open.
    const r = await liveTurn({ tool: "fetch_url", args: { url: VAULT }, local: {} });
    const cards = r.asks.filter((e) => JSON.stringify(e).includes("vault.test"));
    assert.ok(cards.length >= 1, `no card was raised for a fetch of the covered page itself: ${JSON.stringify(r.asks).slice(0, 400)}`);
});

test("a read-only survey on a covered tab is not told the covered origin is a site that may use window.ml", T, async () => {
    // The covered origin is on the self-approval list, so a survey handed its URL would answer true.
    const r = await liveTurn({ tool: "exec", args: { js: "const c = await ml.config(); return c.pageApprovalAllowed;" }, configExtra: { autoApproveReadonly: true }, local: { ...siteLists, ml_site_selfapprove: ["https://vault.test"] } });
    const read = String(toolTexts(r.body).at(-1) ?? "");
    assert.match(read, /\bfalse\b/, `the survey did not answer the config read: ${JSON.stringify(read).slice(0, 200)}`);
    assert.ok(!/\btrue\b/.test(read), `the covered tab's survey read pageApprovalAllowed=true, so the covered URL decided it: ${JSON.stringify(read).slice(0, 200)}`);
});

test("a page's answer that arrives after the switch never reaches the model", T, async () => {
    const r = await liveTurn({ tool: "pageInfo", args: {}, onPageTiming: "before-answer" });
    const read = String(toolTexts(r.body).at(-1) ?? "");
    assert.ok(!read.includes("PAGE-SECRET"), "the page's answer reached the model");
});

test("a page's answer that arrives after the switch reads the fixed text alone", T, async () => {
    const r = await liveTurn({ tool: "pageInfo", args: {}, onPageTiming: "before-answer" });
    assert.equal(toolTexts(r.body).at(-1), PRIVACY_REFUSAL);
});

// --- a run resumed after an eviction: its tools are rebuilt from the tab, which is covered by then -------------------

test("a run resumed after an eviction resolves no relative URL against the covered tab it was resumed on", T, async () => {
    const { IDBFactory } = await import("fake-indexeddb");
    const pageSends = [], completions = [];
    let n = 0, release2, seen2;
    const held2 = new Promise((r) => { release2 = r; });
    const call2 = new Promise((r) => { seen2 = r; });
    let bg;
    bg = loadBackground({
        indexedDB: new IDBFactory(),
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            completions.push(JSON.parse(JSON.stringify(call.body ?? {})));
            const i = n++;
            if (i === 0) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            if (i === 1) {
                seen2();
                await held2;
                return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fetch_url", arguments: JSON.stringify({ url: "secret/relative-page" }) } }] } }] });
            }
            return jsonResponse({ choices: [{ message: { content: "done2" } }] });
        },
        onTabMessage: async (t, msg) => {
            pageSends.push([t, JSON.parse(JSON.stringify(msg ?? null))]);
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, EXT);
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "PAGE-SECRET" };
            return undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: VAULT });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    assert.ok(await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the run's first turn ends");
    await bg.context.__mlEvictForTest();
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: 7 } } });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1)), "the resume is answered");
    const resumed = port.messages.find((m) => m.id === 1)?.result;
    assert.equal(resumed?.ok, true, `the run was not resumed onto its tab: ${JSON.stringify(resumed).slice(0, 200)}`);
    void bg.context.__mlUserRunActionForTest(hash, "continue", { text: "go", surface: "hud" }).catch(() => { /* answered by the run */ });
    assert.ok(await until(() => n >= 2, 8000), "the resumed run's turn calls the model");
    // Nobody is acting: the held call's answer arrives after the tab is covered.
    bg.setLocal({ [KEY]: onTab([7]) });
    release2();
    assert.ok(await until(() => n >= 3, 8000), "the model is asked again after the tool");
    const text = String(toolTexts(completions.at(-1)).at(-1) ?? "");
    assert.match(text, /relative URL/i, `the model read ${JSON.stringify(text).slice(0, 160)}`);
    assert.ok(!text.includes("vault.test"), "the relative URL was resolved against the covered page");
    assert.ok(!bg.calls.some((c) => c.url.includes("vault.test")), `the covered page's origin was fetched: ${JSON.stringify(bg.calls.map((c) => c.url).filter((u) => !u.includes("/api/")))}`);
});

test("a task waking a run on a covered tab starts no turn, calls no model, and sends the page nothing", T, async () => {
    const completions = [], pageSends = [];
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            completions.push(JSON.parse(JSON.stringify(call.body ?? {})));
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            pageSends.push([t, msg?.type, msg?.payload?.name ?? msg?.event?.kind]);
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type === "RUN_TOOL_IN_PAGE") return { result: "PAGE-SECRET" };
            return undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: VAULT });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    await until(() => completions.length >= 1 && !bg.context.__mlRunStateForTest().controllers.includes(hash));
    const before = completions.length, sends = pageSends.length;
    bg.setLocal({ [KEY]: onTab([7]) });
    const task = bg.context.__mlDetachTaskForTest(hash, "ml.sh");
    task.finish({ text: "built 3 files" });
    await arrives(async () => (await bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.subsystem === "task" && e.kind === "not-started" && e.reason === "privacy"), "the run log's task not-started record with reason privacy");
    assert.equal(completions.length, before, "the wake called the model");
    const sent = pageSends.slice(sends).map(([, ty]) => ty);
    assert.deepEqual(sent.filter((ty) => ty === "RUN_TOOL_IN_PAGE" || ty === "ADOPT_RUN_NOW"), [], "the wake sent the covered page a run or an adopt");
    assert.ok(!JSON.stringify(pageSends.slice(sends)).includes("vault.test") && !JSON.stringify(pageSends.slice(sends)).includes("built 3 files"), "the wake's payload named the covered page or the task's result");
    const log = JSON.parse(JSON.stringify(await bg.context.__mlRunLog.all()));
    assert.ok(log.some((e) => e.run === hash && e.subsystem === "task" && e.kind === "not-started" && e.reason === "privacy"), `the run log does not say privacy mode stopped the task: ${JSON.stringify(log.filter((e) => e.run === hash).slice(-6))}`);
    assert.ok(!JSON.stringify(pageSends).includes("PAGE-SECRET"));
});

test("the person is told WHY a task-woken turn did not start", T, async () => {
    const completions = [];
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            completions.push(1);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => (msg?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit?.(7, { documentId: "doc-7", url: VAULT });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    await until(() => completions.length >= 1 && !bg.context.__mlRunStateForTest().controllers.includes(hash));
    bg.setLocal({ [KEY]: onTab([7]) });
    const task = bg.context.__mlDetachTaskForTest(hash, "ml.sh");
    task.finish({ text: "built 3 files" });
    await arrives(async () => JSON.stringify((await bg.context.__mlRunLog.all()).filter((e) => e.run === hash)).includes("Privacy mode is on"), "a run-log record of this run that says \"Privacy mode is on\"");
    await arrives(() => bg.tabMessages.some(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && m.event.id === hash && String(m.event.text ?? "").includes("Privacy mode is on")), "an agent-note to the run's step list that says \"Privacy mode is on\"");
    const log = await bg.context.__mlRunLog.all();
    const shown = JSON.stringify(log.filter((e) => e.run === hash));
    assert.ok(shown.includes("Privacy mode is on"), `nothing the person can see says why: ${shown.slice(-300)}`);
    const notes = bg.tabMessages.map(([, m]) => m).filter((m) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && m.event.id === hash);
    assert.ok(notes.some((m) => String(m.event.text ?? "").includes("Privacy mode is on")), `the run's step list did not say why: ${JSON.stringify(notes.map((m) => m.event.text))}`);
});

// --- "this tab" across events, in the built worker ----------------------------------------------------------------

test("this tab: a run on another tab works, and a navigation inside the covered tab stays covered", T, async () => {
    const r = await liveTurn({ tool: "pageInfo", args: {}, tabId: 8, url: "https://other.test/page" });
    assert.ok(r.pageSends.some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE"), "positive control: the uncovered tab's run reached its page");
    assert.ok(!isPrivateText(toolTexts(r.body).at(-1)), "the uncovered tab's run read the fixed text");
    // The covered tab navigating to another URL of its own is still the same covered tab.
    const bg = r.bg;
    bg.setLocal({ [KEY]: onTab([7]) });
    bg.commit(7, { documentId: "doc-7b", url: "https://vault.test/moved" });
    const res = await bg.send({ type: "GET_CONFIG", payload: {} }, pageSender(7, "https://vault.test/moved"));
    assert.match(String(res?.error ?? ""), /^Refused: https:\/\/vault\.test is not approved/, `a covered tab after a navigation answered ${JSON.stringify(res).slice(0, 160)}`);
    assert.ok((bg.localStore[KEY]?.tabs ?? []).includes(7), "the navigation dropped the cover");
});

test("this tab: closing the tab clears the entry, and a tabs.onReplaced swap keeps it under the new id", T, async () => {
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: { all: false, tabs: [7], urls: { "7": "a".repeat(64) }, pending: [] } },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    // A swap: the cover moves with the tab, hash and all.
    bg.replaceTab(7, 77);
    assert.ok(await until(() => (bg.localStore[KEY]?.tabs ?? []).includes(77)), `the cover did not move: ${JSON.stringify(bg.localStore[KEY])}`);
    assert.ok(!(bg.localStore[KEY]?.tabs ?? []).includes(7), "the old id kept the cover");
    assert.equal(bg.localStore[KEY]?.urls?.["77"], "a".repeat(64), "the restored URL hash did not move with the tab");
    // Closing the tab ends "this tab".
    bg.closeTab(77);
    assert.ok(await until(() => !(bg.localStore[KEY]?.tabs ?? []).includes(77)), `closing the tab kept the cover: ${JSON.stringify(bg.localStore[KEY])}`);
});

// --- a restart: the match by URL, and what it must not lose -------------------------------------------------------

test("a restart: a restored tab is covered under its new id before the first gated call answers", T, async () => {
    const PRIV = "https://priv.test/secret";
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: { all: false, tabs: [21], urls: { "21": hashUrl(PRIV) }, pending: [] }, [P.PRIVACY_SALT_KEY]: SALT },
        openTabs: [{ id: 30, windowId: 3, active: true, url: PRIV, title: "Restored" }, { id: 31, windowId: 3, active: false, url: "https://priv.test/elsewhere" }],
        session: {},   // no marker: a new browser session
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    // The FIRST thing this worker is asked: no warm-up, no earlier read.
    const start = bg.context.__mlStartUserRunForTest(30, { task: "probe", surface: "hud", maxSteps: 2 }).then(() => null, (e) => e);
    await until(async () => (bg.localStore[KEY]?.tabs ?? []).includes(30));
    const err = await start;
    assert.match(String(err?.message ?? ""), /^Privacy mode is on for this tab/, `the cold worker started a run on the restored tab: ${JSON.stringify(String(err?.message ?? ""))}`);
    assert.ok(!(bg.localStore[KEY]?.tabs ?? []).includes(31), "an uncovered tab on the same origin was covered too");
    // A run on the uncovered tab still starts.
    const ok = await bg.context.__mlStartUserRunForTest(31, { task: "probe", surface: "hud", maxSteps: 2 }).then(() => null, (e) => e);
    assert.equal(ok, null, `the same-origin uncovered tab was refused: ${JSON.stringify(String(ok?.message ?? ""))}`);
    assert.ok(bg.localStore[KEY].pending.includes(hashUrl(PRIV)), "the entry was not kept pending for a second restore");
});

test("a restart: two restored tabs with the same URL are both covered, and no URL is stored in the clear", T, async () => {
    const PRIV = "https://priv.test/secret";
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: { all: false, tabs: [21], urls: { "21": hashUrl(PRIV) }, pending: [] }, [P.PRIVACY_SALT_KEY]: SALT },
        openTabs: [{ id: 30, windowId: 3, active: true, url: PRIV, title: "A" }, { id: 32, windowId: 3, active: false, url: PRIV, title: "B" }],
        session: {},
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    for (const id of [30, 32]) {
        const err = await bg.context.__mlStartUserRunForTest(id, { task: "probe", surface: "hud", maxSteps: 2 }).then(() => null, (e) => e);
        assert.match(String(err?.message ?? ""), /^Privacy mode is on for this tab/, `tab ${id} was not covered: ${JSON.stringify(String(err?.message ?? ""))}`);
    }
    assert.ok(!JSON.stringify(bg.localStore).includes("priv.test"), "chrome.storage.local holds a covered URL in the clear");
});

test("a restart: an entry whose tab is still open keeps its id, and an uncovered tab on the same URL stays uncovered", T, async () => {
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: { all: false, tabs: [7], urls: { "7": hashUrl(VAULT) }, pending: [] }, [P.PRIVACY_SALT_KEY]: SALT },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }, { id: 8, windowId: 3, active: false, url: VAULT, title: TITLE }],
        session: {},   // an extension reload: tab ids survive, the session marker does not
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    const kept = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 2 }).then(() => null, (e) => e);
    assert.match(String(kept?.message ?? ""), /^Privacy mode is on for this tab/, `the still-open covered tab lost its cover: ${JSON.stringify(String(kept?.message ?? ""))}`);
    const other = await bg.context.__mlStartUserRunForTest(8, { task: "probe", surface: "hud", maxSteps: 2 }).then(() => null, (e) => e);
    assert.equal(other, null, `an uncovered tab on the same URL was covered: ${JSON.stringify(String(other?.message ?? ""))}`);
});

// --- the upgrade and a value the worker cannot read ----------------------------------------------------------------

test("the upgrade: a profile with no key reads as off, and an old-shaped value still covers its tab", T, async () => {
    const off = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    const res = await off.send({ type: "GET_CONFIG", payload: {} }, pageSender(7, VAULT));
    assert.ok(res?.data && !res?.error, `a profile with no key was refused: ${JSON.stringify(res).slice(0, 120)}`);
    assert.equal(off.localStore[KEY], undefined, "a profile with no key gained one");
    // The value the first build wrote (no urls, no pending) covers its tab.
    const old = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: { all: false, tabs: [7] } },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
        onTabMessage: answerAdopt,
    });
    const refused = await old.send({ type: "GET_CONFIG", payload: {} }, pageSender(7, VAULT));
    assert.match(String(refused?.error ?? ""), /^Refused: https:\/\/vault\.test is not approved/, `an old-shaped value answered ${JSON.stringify(refused).slice(0, 120)}`);
});

test("a malformed or half-written switch covers every tab and is never rewritten by the worker", T, async () => {
    for (const bad of ["on", { all: "yes" }, { all: false, tabs: [7], urls: { "7": "not-a-hash" } }, { all: false, tabs: ["7"] }, { all: false, tabs: [7], pending: ["nope"] }]) {
        const bg = loadBackground({
            siteGate: true,
            config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
            local: { ...siteLists, [KEY]: structuredClone(bad) },
            openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
            session: { [P.PRIVACY_SESSION_KEY]: true },
            onFetch: async (call) => (call.url.endsWith("/api/models") || call.url.includes("/api/show") ? jsonResponse({ data: [] }) : jsonResponse({})),
            onTabMessage: answerAdopt,
        });
        const res = await bg.send({ type: "GET_CONFIG", payload: {} }, pageSender(7, VAULT));
        assert.match(String(res?.error ?? ""), /^Refused: https:\/\/vault\.test is not approved/, `${JSON.stringify(bad)} answered ${JSON.stringify(res).slice(0, 120)}`);
        assert.deepEqual(bg.localStore[KEY], bad, `the worker rewrote ${JSON.stringify(bad)}`);
    }
});

// --- a sheet read, its title read, and the focus line -------------------------------------------------------------

test("'all tabs': a Sheets read answers the fixed text, the title read makes no request, and neither fetches", T, async () => {
    const SHEET = "https://docs.google.com/spreadsheets/d/abc/export?format=csv";
    const mk = (local) => loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, ...local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async () => jsonResponse({ csv: "a,b", name: "Sheet" }),
        onTabMessage: answerAdopt,
    });
    const bg = mk({ [KEY]: ALL });
    const sheet = await bg.send({ type: "FETCH_SHEET", payload: { url: SHEET } }, EXT);
    assert.equal(sheet?.error, PRIVACY_REFUSAL, `the sheet read answered ${JSON.stringify(sheet).slice(0, 140)}`);
    const title = await bg.send({ type: "FETCH_SHEET_TITLE", payload: { id: "abc" } }, EXT);
    assert.deepEqual(plain(title), { data: null }, `the title read answered ${JSON.stringify(title).slice(0, 140)}`);
    assert.deepEqual(bg.calls.filter((c) => c.url.includes("docs.google.com")), [], "a Google request was made while 'all tabs' was on");
    // Positive control, "this tab" only: the same title read does ask.
    const open = mk({ [KEY]: onTab([7]) });
    await open.send({ type: "FETCH_SHEET_TITLE", payload: { id: "abc" } }, EXT);
    assert.ok(open.calls.some((c) => c.url.includes("docs.google.com") && c.opts?.method === "HEAD"), "positive control: the title read asks when 'this tab' is on");
});

test("the focus line with a covered tab in front answers as unknown focus", T, async () => {
    const mk = (local) => loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", agentSeesFocus: true },
        local: { ...siteLists, ...local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        focusedWindow: { id: 3, focused: true, tabs: [{ id: 7, active: true, url: VAULT, title: TITLE }] },
        onFetch: async () => jsonResponse({}),
        onTabMessage: answerAdopt,
    });
    const sender9 = pageSender(9, VAULT);
    const open = await mk({}).send({ type: "USER_FOCUS", payload: { hash: "h" } }, sender9);
    await new Promise((r) => setTimeout(r, 50));
    const covered = await mk({ [KEY]: onTab([7]) }).send({ type: "USER_FOCUS", payload: { hash: "h" } }, sender9);
    // Two workers on the same code path, differing only in the switch: an uncovered tab in front answers a line, a covered one does not.
    assert.deepEqual(plain(covered), { data: null }, `a covered tab in front answered ${JSON.stringify(covered).slice(0, 140)}`);
    assert.ok(typeof open?.data === "string" && open.data.includes("another tab"), `positive control: an uncovered tab in front answered ${JSON.stringify(open).slice(0, 140)}`);
});

// --- the composer, and a session command: told, not sent; a cancel sent --------------------------------------------

// A page event's session key is an async digest, so the index row is not there the moment the event is relayed: wait
// for it by polling, bounded, and throw if it never arrives so an unindexed session fails its row instead of skipping
// the route it names.
const ROUTE_POLL_ATTEMPTS = 300;
const ROUTE_POLL_MS = 10;

/** A page session bound to tab 7, indexed and (unless `covered: false`) on a covered tab. Throws if it never indexes. */
async function boundSession({ covered = true } = {}) {
    const pageSends = [], completions = [];
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models") || call.url.includes("/api/show")) return jsonResponse({ data: [{ id: "m" }] });
            if (call.url.includes("/chat/completions")) completions.push(1);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            pageSends.push([t, msg?.type, msg?.action]);
            if (msg?.type === "ML_SESSION_TO_PAGE") return { outcome: "turn" };
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            return undefined;
        },
    });
    const HASH = "aaaa0001";
    const origin = new URL(VAULT).origin;
    // The person names a page-built session by the worker's id: the page's origin key (docs/dev/state.md).
    const key = pageKey(origin, HASH);
    await bg.send({ type: "ML_SESSION_EVENT", event: { kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "go", model: "m", maxSteps: 5, config: null } }, pageSender(7, VAULT));
    // Poll the index (the snapshot an extension page reads over the ml-sessions port) until the session is routable:
    // its row exists on the tab's origin, which is what pageHashFor needs before it hands the page a message.
    const probe = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    const routable = () => {
        probe.send({ type: "sessions" });
        const snapshot = probe.messages.filter((m) => m.type === "index" && m.update?.type === "snapshot").pop();
        return !!snapshot?.update.sessions.some((s) => s.id?.hash === key && s.origin === origin);
    };
    let ready = false;
    for (let i = 0; i < ROUTE_POLL_ATTEMPTS && !ready; i++) {
        ready = routable();
        if (!ready) await new Promise((r) => setTimeout(r, ROUTE_POLL_MS));
    }
    probe.disconnect();
    if (!ready) throw new Error(`boundSession: session ${key} was not routable after ${ROUTE_POLL_ATTEMPTS} attempts`);
    if (covered) bg.setLocal({ [KEY]: onTab([7]) });
    return { bg, HASH: key, pageSends, completions };
}
const race = (p, ms = 200) => Promise.race([p.then((r) => ({ answered: r }), (e) => ({ rejected: String(e) })), new Promise((r) => setTimeout(() => r({ timeout: true }), ms))]);

test("the composer: a send to a covered page-bound session is not relayed to the page", T, async () => {
    const { bg, HASH, pageSends } = await boundSession();
    await race(bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash: HASH, text: "hi" }, EXT));
    assert.deepEqual(pageSends.filter(([, ty]) => ty === "ML_SESSION_TO_PAGE"), [], "the person's message was relayed to a covered tab");
    // Positive control: the same send is relayed when the tab is not covered.
    const open = await boundSession({ covered: false });
    await race(open.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash: open.HASH, text: "hi" }, EXT));
    assert.ok(open.pageSends.some(([, ty, action]) => ty === "ML_SESSION_TO_PAGE" && action === "send"), `positive control: the send was not relayed to an uncovered tab: ${JSON.stringify(open.pageSends)}`);
});

test("the composer: a cancel is still sent to the covered tab", T, async () => {
    const { bg, HASH, pageSends } = await boundSession();
    await race(bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "cancel", hash: HASH }, EXT));
    assert.ok(pageSends.some(([, ty, action]) => ty === "ML_SESSION_TO_PAGE" && action === "cancel"), `the cancel was not relayed: ${JSON.stringify(pageSends)}`);
});

test("the composer: the person is answered when their message is not sent", T, async () => {
    const { bg, HASH } = await boundSession();
    const got = await race(bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash: HASH, text: "hi" }, EXT), 400);
    assert.ok(!got.timeout, "the composer was never answered");
    assert.match(String(got.answered?.refused ?? ""), /Privacy mode is on/, `the composer answered without the person's sentence: ${JSON.stringify(got.answered).slice(0, 200)}`);
});

test("a session command to a covered page-bound session sends nothing to the page; a cancel is sent", T, async () => {
    const { bg, HASH, pageSends } = await boundSession();
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    await new Promise((r) => setTimeout(r, 30));
    port.send({ type: "cmd", id: 9, command: { type: "session.send", session: { runtime: "local", hash: HASH }, text: "from the chat page" } });
    for (let i = 0; i < 100 && !port.messages.some((m) => m.type === "result" && m.id === 9); i++) await tick();
    assert.ok(port.messages.some((m) => m.type === "result" && m.id === 9), "the command was never answered");
    assert.deepEqual(pageSends.filter(([, ty]) => ty === "ML_SESSION_TO_PAGE"), [], "a session send was relayed to a covered tab");
    port.send({ type: "cmd", id: 10, command: { type: "session.cancel", session: { runtime: "local", hash: HASH } } });
    for (let i = 0; i < 100 && !port.messages.some((m) => m.type === "result" && m.id === 10); i++) await tick();
    assert.ok(pageSends.some(([, ty, action]) => ty === "ML_SESSION_TO_PAGE" && action === "cancel"), `the cancel was not relayed: ${JSON.stringify(pageSends)}`);
    // Positive control: the same session.send command is relayed when the tab is not covered.
    const open = await boundSession({ covered: false });
    const openPort = open.bg.connect("ml-sessions", EXT);
    openPort.send({ type: "sessions" });
    await new Promise((r) => setTimeout(r, 30));
    openPort.send({ type: "cmd", id: 12, command: { type: "session.send", session: { runtime: "local", hash: open.HASH }, text: "from the chat page" } });
    for (let i = 0; i < 100 && !openPort.messages.some((m) => m.type === "result" && m.id === 12); i++) await tick();
    assert.ok(openPort.messages.some((m) => m.type === "result" && m.id === 12), "positive control: the command was never answered");
    assert.ok(open.pageSends.some(([, ty, action]) => ty === "ML_SESSION_TO_PAGE" && action === "send"), `positive control: a session send was not relayed to an uncovered tab: ${JSON.stringify(open.pageSends)}`);
});

test("a session command's answer names privacy mode, not a false reachability", T, async () => {
    const { bg, HASH } = await boundSession();
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    await new Promise((r) => setTimeout(r, 30));
    port.send({ type: "cmd", id: 11, command: { type: "session.send", session: { runtime: "local", hash: HASH }, text: "x" } });
    for (let i = 0; i < 100 && !port.messages.some((m) => m.type === "result" && m.id === 11); i++) await tick();
    const res = port.messages.find((m) => m.type === "result" && m.id === 11)?.result;
    assert.match(String(res?.error?.message ?? ""), /Privacy mode is on/, `the person was told ${JSON.stringify(res?.error ?? res).slice(0, 200)}`);
});

// --- the origin gate: every page-started type, and nothing a page can read or write --------------------------------

const { PAGE_STARTED_TYPES, HANDLE_MAP } = await import("../src/page-relay.ts");

test("gate 9: every page-started type from a covered tab gets the unapproved-origin answer, byte for byte", T, async () => {
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: onTab([7]) },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }, { id: 8, windowId: 3, active: false, url: "https://other.test/p", title: "Other" }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async () => jsonResponse({}),
        onTabMessage: answerAdopt,
    });
    const covered = pageSender(7, VAULT), unapproved = pageSender(8, "https://other.test/p");
    assert.ok(PAGE_STARTED_TYPES.size > 30, `only ${PAGE_STARTED_TYPES.size} types enumerated`);
    for (const [pageType, entry] of Object.entries(HANDLE_MAP)) assert.ok(PAGE_STARTED_TYPES.has(entry.type), `HANDLE_MAP's ${pageType} -> ${entry.type} is not in the set this row walks`);
    for (const type of PAGE_STARTED_TYPES) {
        const a = await bg.send({ type }, covered);
        const b = await bg.send({ type }, unapproved);
        assert.match(String(a?.error ?? ""), /^Refused: https:\/\/vault\.test is not approved/, `${type}: a covered tab answered ${JSON.stringify(a).slice(0, 140)}`);
        assert.match(String(b?.error ?? ""), /^Refused: https:\/\/other\.test is not approved/, `${type}: an unapproved origin answered ${JSON.stringify(b).slice(0, 140)}`);
        assert.equal(a.error.replace("https://vault.test", "ORIGIN"), b.error.replace("https://other.test", "ORIGIN"), `${type}: the covered answer differs from the unapproved-origin answer`);
        assert.ok(!isPrivateText(a?.error), `${type}: the page was told the switch is on`);
    }
    // Positive control: the same type from the approved, uncovered tab is not refused.
    const ok = await bg.send({ type: "GET_CONFIG", payload: {} }, pageSender(9, VAULT));
    assert.ok(ok?.data && !ok?.error, `positive control: an approved uncovered tab was refused: ${JSON.stringify(ok).slice(0, 120)}`);
});

// --- privacy mode: a covered tab's own page events reach neither the index nor a relay ---

const PE_PAGE = { url: "chrome-extension://test/chat.html" };
const peFlush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 5)); };

/** A real page chat start, the event a page's `ml.chat` forwards. */
const peChat = (hash) => ({ kind: "chat", id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} });

/** The index as an extension page reads it over the sessions port. */
function peIndex(bg) {
    const port = bg.connect("ml-sessions", PE_PAGE);
    port.send({ type: "sessions" });
    return () => {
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
}

/** A DevTools panel attached to `tabId`: what the relay pushes to it. */
function pePanel(bg, tabId) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId });
    return port;
}

/** A background whose tab 7 is covered and whose tab 9, on the same approved origin, is not. */
function pageEventsBackground() {
    return loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: onTab([7]) },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }, { id: 9, windowId: 3, active: false, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async () => jsonResponse({}),
        onTabMessage: answerAdopt,
    });
}


test("a covered tab's ML_SESSION_EVENT and ML_DEBUG_EVENT are refused, indexed nowhere and relayed nowhere", T, async () => {
    const bg = pageEventsBackground();
    const rows = peIndex(bg);
    const panel7 = pePanel(bg, 7);
    await peFlush();
    const before = panel7.messages.length;
    const sHash = "aaaa0001", dHash = "bbbb0002";
    const a = await bg.send({ type: "ML_SESSION_EVENT", event: peChat(sHash) }, pageSender(7, VAULT));
    const b = await bg.send({ type: "ML_DEBUG_EVENT", event: peChat(dHash) }, pageSender(7, VAULT));
    for (const [name, r] of [["ML_SESSION_EVENT", a], ["ML_DEBUG_EVENT", b]]) {
        assert.match(String(r?.error ?? ""), /^Refused: .* is not approved/, `${name}: a covered tab answered ${JSON.stringify(r)?.slice(0, 160)}`);
    }
    await peFlush();
    const origin = new URL(VAULT).origin;
    const ids = [...rows().keys()];
    assert.deepEqual(ids, [], `a covered tab's event indexed a session: ${ids.join(",")}`);
    assert.ok(!rows().has(pageKey(origin, sHash)) && !rows().has(pageKey(origin, dHash)), "the covered tab's hashes are in the index");
    const relayed = panel7.messages.slice(before).filter((m) => m && "__mlDebug" in m);
    assert.deepEqual(relayed, [], "a covered tab's event was relayed to its DevTools panel");
    // A panel that connects later replays the ring: nothing was buffered either.
    const late = pePanel(bg, 7);
    await peFlush();
    assert.deepEqual(late.messages.filter((m) => JSON.stringify(m).includes(dHash) || JSON.stringify(m).includes(sHash)), [], "the ring replayed a covered tab's event");
});

test("positive control: the same events from an approved uncovered tab index a session and are relayed", T, async () => {
    const bg = pageEventsBackground();
    const rows = peIndex(bg);
    const panel9 = pePanel(bg, 9);
    await peFlush();
    const sHash = "aaaa0001", dHash = "bbbb0002";
    void bg.send({ type: "ML_SESSION_EVENT", event: peChat(sHash) }, pageSender(9, VAULT));
    void bg.send({ type: "ML_DEBUG_EVENT", event: peChat(dHash) }, pageSender(9, VAULT));
    await peFlush();
    const origin = new URL(VAULT).origin;
    assert.ok(rows().has(pageKey(origin, sHash)) && rows().has(pageKey(origin, dHash)), `the uncovered tab's sessions are missing: ${[...rows().keys()].join(",")}`);
    assert.ok(panel9.messages.some((m) => m && "__mlDebug" in m), "the uncovered tab's debug event was not relayed to its panel");
});

test("a page cannot read the switch, and no page-started type changes it", T, async () => {
    const seeded = { all: false, tabs: [], urls: {}, pending: [] };
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [KEY]: structuredClone(seeded) },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }],
        session: { [P.PRIVACY_SESSION_KEY]: true },
        onFetch: async () => jsonResponse({}),
        onTabMessage: answerAdopt,
    });
    const cfg = await bg.send({ type: "GET_CONFIG", payload: {} }, pageSender(7, VAULT));
    assert.ok(!JSON.stringify(cfg).includes("privacyMode"), `GET_CONFIG names the switch: ${JSON.stringify(cfg).slice(0, 200)}`);
    for (const type of PAGE_STARTED_TYPES) await race(bg.send({ type }, pageSender(7, VAULT)), 100);
    assert.deepEqual(bg.localStore[KEY], seeded, "a page-started type changed the switch");
});
