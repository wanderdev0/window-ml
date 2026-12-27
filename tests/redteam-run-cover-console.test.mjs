// redteam-run-cover-console.test.mjs — privacy mode for an approved exec in an isolated world (docs/spec/PRIVACY_MODE.md,
// gate 4; src/sw/sw-isolated-exec.ts, src/sw/run-covered.ts): a console line of the exec that is delivered once the
// switch covers the RUN is not shown, though the tab itself is not listed. A line already shown stays; every later one
// is judged by the run, at delivery, and once any judgement during an exec found the run covered that exec's RESULT is
// the fixed privacy sentence, also when the cover has ended by the end (live lines after it still show). A cover that
// begins and ends between two judgements while the script runs is judged by the switch's change, so the result is
// withheld too; a cover that begins and ends after the last change the worker was told of before the result was decided
// is not seen (pinned). The same exec runs as a user-script world and as a CDP world (context 11), the two routes an
// isolated exec takes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import vm from "node:vm";
import { world, SITE_URL, cdpWorld } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, streamResponse, loadBackground } = require("./helpers");
const P = await import("../src/sw/sw-privacy.ts");
const PRIVACY_REFUSAL = P.PRIVACY_REFUSAL;
const T = { timeout: 120000 };
const ROUTES = ["userScripts", "cdp"];

// --- the switch a run on tab 7 meets: the run's page is held under another tab ---
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** The run was placed on SITE_URL; the switch holds that page's hash under tab 77, not tab 7. */
const HELD_RUN_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf(SITE_URL) }, pending: [] });
const HELD_OTHER_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf("https://other.example/x") }, pending: [] });
const OFF = () => ({ all: false, tabs: [], urls: {}, pending: [] });
const hold = (shape) => ({ privacyModeSalt: SALT, privacyMode: shape });
const SITE = { id: 7, url: SITE_URL, title: "Site" };
/** The sender a user-script world of this run has: the run's tab, top frame, routed document. */
const OWN_SENDER = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false };
/** The line a script logs under cover; built at run time so the script's own source never holds it. */
const MARK = "WITHHELD-CONSOLE-7f3a";
const MARK_EXPR = '["WITHHELD","-CONSOLE-7f3a"].join("")';

// --- the scripts: each names ml.current, so it runs in an isolated world on either route ---
/** Logs once before the cover, starts the cover, logs again after it. */
const BEFORE_AFTER = `ml.current.env; console.log("before-cover"); await __sleep(150); __testCover(); await __sleep(150); console.log("after-cover"); await __sleep(150); return "done";`;
/** Logs, starts the cover at once (its delivery is deferred by the harness), then sleeps. */
const PENDING_LINE = `ml.current.env; console.log("pending-line"); __testCover(); await __sleep(150); return "done";`;
/** Three lines, the last two in one tick, then returns at once: order kept, nothing streamed after the result. */
const IN_ORDER = `ml.current.env; console.log("one"); await __sleep(150); console.log("two"); console.log("three"); return "three-value";`;
/** Logs before the cover, under it, and returns under it: the withheld line may appear nowhere else. */
const NOWHERE = `ml.current.env; console.log("shown-before"); await __sleep(150); __testCover(); await __sleep(150); console.log(${MARK_EXPR}); await __sleep(150); return "done";`;
/** Logs one line under the cover, ends the cover, logs again, and returns; a second step follows. */
const DROPPED_THEN_OFF = `ml.current.env; console.log("shown-before"); await __sleep(150); __testCover(); await __sleep(150); console.log(${MARK_EXPR}); await __sleep(150); __uncover(); await __sleep(150); console.log("shown-after"); await __sleep(150); return "first-done";`;
const LATER_STEP = `ml.current.env; console.log("later-step"); await __sleep(150); return "second-done";`;
/** Logs, starts the cover and ends it again between two judgements, logs, and returns. */
const COVER_BETWEEN = `ml.current.env; console.log("between-before"); await __sleep(150); __testCover(); await __sleep(20); __uncover(); await __sleep(150); console.log("between-after"); await __sleep(150); return "between-done";`;
/** Logs, writes the switch covered and back off with the worker told of neither change, logs, and returns. */
const UNTOLD_COVER = `ml.current.env; console.log("untold-before"); await __sleep(150); __testCover(); await __sleep(20); __uncover(); await __sleep(150); console.log("untold-after"); await __sleep(150); return "untold-done";`;

/** Deliver a CDP binding's stream line one tick late, as a pending delivery; everything else goes at once. */
const deferCdpStream = (bg) => {
    const orig = bg.emitDebuggerEvent.bind(bg);
    bg.emitDebuggerEvent = (tabId, method, params) => {
        if (method === "Runtime.bindingCalled" && params?.name === "__mlIsoStream") {
            let m = null;
            try { m = JSON.parse(params.payload); } catch {}
            if (typeof m?.text === "string" && m.text) { setTimeout(() => orig(tabId, method, params), 0); return; }
        }
        return orig(tabId, method, params);
    };
};

/**
 * One worker-built streaming run on tab 7 (an approved page) whose model runs each script in `scripts` as an approved
 * exec. `route`: "userScripts" (a vm context per user-script world) or "cdp" (context 11 through the debugger fake).
 * `coverLocal`: what the script's `__testCover()` writes to local storage; `uncover` writes the switch off.
 * `deferStream`: a console line's delivery is deferred one tick behind the print, on both routes.
 * `quietSwitch`: `__testCover()` and `__uncover()` write the stored switch without firing storage.onChanged (which the
 * harness fires inside the write), so the worker is told of neither change.
 * Returns the panel's step events, the live console text it showed, the model's results, the run log and the page's
 * debug events.
 */
async function consoleRun(route, scripts, { coverLocal = hold(HELD_RUN_PAGE()), localExtra = {}, deferStream = false, quietSwitch = false, onBg } = {}) {
    let n = 0, bg, hash;
    const writeSwitch = (b, obj) => { if (quietSwitch) Object.assign(b.localStore, obj); else b.setLocal(obj); };
    const worlds = new Map();
    const onEvaluate = (b, _params, ctx) => {
        ctx.__testCover = () => writeSwitch(b, coverLocal);
        ctx.__uncover = () => writeSwitch(b, hold(OFF()));
        ctx.__sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    };
    const userScripts = route !== "userScripts" ? undefined : {
        available: true,
        execute: async (inj) => {
            const ctx = worlds.get(inj.worldId) ?? world({
                TextDecoder, TextEncoder,
                chrome: { runtime: { sendMessage: (m) => {
                    if (deferStream && m?.type === "ISO_EXEC_STREAM") { setTimeout(() => bg.emitUserScriptMessage(m, OWN_SENDER), 0); return Promise.resolve(); }
                    return bg.emitUserScriptMessage(m, OWN_SENDER);
                } } },
                __sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
                __testCover: () => writeSwitch(bg, coverLocal),
                __uncover: () => writeSwitch(bg, hold(OFF())),
            });
            worlds.set(inj.worldId, ctx);
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
        },
    };
    bg = loadBackground({
        config: { ...config, cdp: route === "cdp" },
        openTabs: [SITE],
        userScripts,
        ...(route === "cdp" ? { onDebuggerCommand: cdpWorld(() => bg, onEvaluate) } : {}),
        local: { ml_site_always: ["https://site.example"], ...localExtra },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const js = scripts[n++];
            if (js === undefined) return streamResponse(['data: {"choices":[{"delta":{"content":"done"}}]}\n', "data: [DONE]\n"]);
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${n}`, function: { name: "exec", arguments: JSON.stringify({ js }) } }] } }] })}\n`, 'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n', "data: [DONE]\n"]);
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: 'value: "FROM THE PAGE"' };
        },
    });
    if (deferStream && route === "cdp") deferCdpStream(bg);
    await onBg?.(bg);
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "scripts", surface: "hud", stream: true }));
    for (let i = 0; i < 2000 && n <= scripts.length; i++) await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
    const panelMsgs = panel.messages.map((m) => m.__mlDebug).filter((e) => e && typeof e === "object");
    const stepEvents = panelMsgs.filter((e) => e.kind === "agent-step");
    const streamOutputs = stepEvents.filter((e) => typeof e.streamOutput === "string").map((e) => e.streamOutput);
    const chatCalls = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const results = (chatCalls.at(-1)?.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const log = JSON.parse(JSON.stringify(await bg.context.__mlRunLog.all()));
    const pageEvents = bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event && typeof m.event === "object").map(([, m]) => JSON.parse(JSON.stringify(m.event)));
    return { bg, hash, panelMsgs, stepEvents, streamOutputs, live: streamOutputs.at(-1) ?? "", chatCalls, results, log, pageEvents };
}

/** The exec took the route the row names, once per script. */
function assertRoute(r, route, label, n = 1) {
    const recs = r.log.filter((x) => x.run === r.hash && x.subsystem === "routing" && /^exec-/.test(x.kind));
    assert.deepEqual(recs.map((x) => [x.kind, x.reason, x?.detail?.how]), Array.from({ length: n }, () => ["exec-isolated", "current", route]), `${label}: the exec ran in the ${route} world`);
}

/** The start of an exec's result: its console, in order, then its value. */
const consoleText = (lines, value) => `console:\n${lines.join("\n")}\n\nvalue: ${value}`;

/** The run's stored session as the sidebar keeps it, with both exports built from it. */
async function storedSessionOf(r) {
    await import("./stub-css.mjs");
    const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
    const { sessionMap } = await import("../src/sidebar/store.ts");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const key = r.hash ?? r.pageEvents.find((e) => e.session?.hash)?.session.hash;
    sessionMap.clear();
    for (const ev of r.pageEvents) onDebug(ev);
    const s = key ? sessionMap.get(key) : undefined;
    return { s, stored: s ? JSON.stringify(s) : "", json: s ? JSON.stringify(sessionToJson(s)) : "", md: s ? String(serializeSession(s).md) : "" };
}

/** The live view showed no line of `text`, in any of its snapshots. */
const neverLive = (r, text) => assert.ok(!r.streamOutputs.some((s) => s.includes(text)), `the live view showed ${JSON.stringify(text)}: ${JSON.stringify(r.streamOutputs).slice(0, 300)}`);

// --- a line delivered before the cover is shown; one delivered after it is not ---

for (const route of ROUTES) {
    test(`RED TEAM: a ${route} console line delivered before the run is covered is shown, and one delivered after it is not`, T, async () => {
        // guards: live console lines (sw-isolated-exec.ts runIsolatedExec: each line judged by the run)
        const r = await consoleRun(route, [BEFORE_AFTER]);
        assertRoute(r, route, route);
        assert.ok(r.live.includes("before-cover"), `positive control: the line shown before the cover reached the live view (${JSON.stringify(r.streamOutputs).slice(0, 300)})`);
        neverLive(r, "after-cover");
        assert.equal(r.results[0], PRIVACY_REFUSAL, `the cover stayed on to the result: ${String(r.results[0]).slice(0, 200)}`);
    });

    test(`CONTROL: ${route} console lines are all shown when the run's page is not held: switch off, another page held`, T, async () => {
        for (const [label, shape] of [["switch off", OFF()], ["another page held", HELD_OTHER_PAGE()]]) {
            const r = await consoleRun(route, [BEFORE_AFTER], { coverLocal: hold(shape) });
            assertRoute(r, route, `${route}, ${label}`);
            const text = String(r.results[0] ?? "");
            assert.ok(text.startsWith(consoleText(["before-cover", "after-cover"], "done")), `${label}: the console kept both lines in order: ${text.slice(0, 200)}`);
            assert.ok(!text.includes(PRIVACY_REFUSAL), `${label}: not refused: ${text.slice(0, 200)}`);
            assert.ok(r.streamOutputs.some((s) => s.includes("before-cover")), `${label}: the first line reached the live view`);
            assert.ok(r.streamOutputs.some((s) => s.includes("after-cover")), `${label}: the second line reached the live view`);
        }
    });

    // --- a line printed before the cover whose delivery is still pending when the cover starts is not shown ---

    test(`RED TEAM: a ${route} console line printed before the cover whose delivery is still pending when the cover starts is not shown`, T, async () => {
        // guards: live console lines, judged at delivery (sw-isolated-exec.ts runIsolatedExec: each line judged by the run)
        const r = await consoleRun(route, [PENDING_LINE], { deferStream: true });
        assertRoute(r, route, route);
        neverLive(r, "pending-line");
        assert.equal(r.results[0], PRIVACY_REFUSAL, `the cover stayed on to the result: ${String(r.results[0]).slice(0, 200)}`);
    });

    test(`CONTROL: ${route} console line whose delivery is pending is shown when the run is not covered`, T, async () => {
        const r = await consoleRun(route, [PENDING_LINE], { deferStream: true, coverLocal: hold(OFF()) });
        assertRoute(r, route, route);
        assert.ok(r.streamOutputs.some((s) => s.includes("pending-line")), `the deferred line reached the live view: ${JSON.stringify(r.streamOutputs).slice(0, 300)}`);
        assert.ok(String(r.results[0] ?? "").startsWith(consoleText(["pending-line"], "done")), `the result carried the line: ${String(r.results[0]).slice(0, 200)}`);
    });

    // --- order kept, and no line after the step's result ---

    test(`CONTROL: ${route} console lines keep their order and none arrives after the step's result`, T, async () => {
        const r = await consoleRun(route, [IN_ORDER], { coverLocal: hold(OFF()) });
        assertRoute(r, route, route);
        const text = String(r.results[0] ?? "");
        assert.ok(text.startsWith(consoleText(["one", "two", "three"], "three-value")), `the console kept its order: ${text.slice(0, 200)}`);
        const live = r.live;
        const [a, b] = [live.indexOf("one"), live.indexOf("two")];
        assert.ok(a >= 0 && b > a, `the live view kept the order one, two: ${JSON.stringify(r.streamOutputs).slice(0, 300)}`);
        const doneAt = r.panelMsgs.findIndex((e) => e.kind === "agent-step" && e.result !== undefined);
        assert.ok(doneAt >= 0, "positive control: the step's result event reached the panel");
        const lateAt = r.panelMsgs.findIndex((e, i) => i > doneAt && e.kind === "agent-step" && typeof e.streamOutput === "string");
        assert.equal(lateAt, -1, "a live console line reached the panel after the step's result");
    });

    // --- fail closed: the run's page cannot be judged against the held hash ---

    test(`RED TEAM: a ${route} console line delivered after the cover is not shown when the salt is absent or unusable`, T, async () => {
        // guards: live console lines, failing closed (src/sw/run-covered.ts runCovered; src/sw/sw-privacy.ts urlCovered)
        const cases = [["the salt is absent", {}], ["the salt is unusable", { localExtra: { privacyModeSalt: "short" } }]];
        for (const [label, opts = {}] of cases) {
            const r = await consoleRun(route, [BEFORE_AFTER], { coverLocal: { privacyMode: HELD_RUN_PAGE() }, ...opts });
            assertRoute(r, route, `${route}, ${label}`);
            assert.ok(r.live.includes("before-cover"), `${label}: the line shown before the cover reached the live view (${JSON.stringify(r.streamOutputs).slice(0, 300)})`);
            neverLive(r, "after-cover");
            assert.equal(r.results[0], PRIVACY_REFUSAL, `${label}: the cover stayed on to the result: ${String(r.results[0]).slice(0, 200)}`);
        }
    });

    // --- a line withheld under cover appears nowhere else ---

    test(`RED TEAM: a ${route} console line withheld under cover appears nowhere else: not in the stored session, the run log, the step's raw view or either export`, T, async () => {
        // guards: live console lines and what is kept of a step (sw-isolated-exec.ts runIsolatedExec; docs/spec/PRIVACY_MODE.md)
        const r = await consoleRun(route, [NOWHERE]);
        assertRoute(r, route, route);
        assert.ok(r.streamOutputs.some((s) => s.includes("shown-before")), `positive control: the line shown before the cover reached the live view (${JSON.stringify(r.streamOutputs).slice(0, 300)})`);
        neverLive(r, MARK);
        const stored = await storedSessionOf(r);
        assert.ok(stored.s, "positive control: the run's session was built from its events");
        assert.ok(stored.json.includes(PRIVACY_REFUSAL), `positive control: the JSON export carries the model's result: ${stored.json.slice(0, 200)}`);
        assert.ok(stored.md.includes(PRIVACY_REFUSAL), "positive control: the Markdown export carries the model's result");
        const scans = [
            ["the live stream", r.streamOutputs.join("\n")],
            ["the panel's events", JSON.stringify(r.panelMsgs)],
            ["the page's events (the step's raw view)", JSON.stringify(r.pageEvents)],
            ["the model's messages", JSON.stringify(r.chatCalls.map((c) => c.body?.messages ?? null))],
            ["the run log", JSON.stringify(r.log)],
            ["the stored session", stored.stored],
            ["the JSON export", stored.json],
            ["the Markdown export", stored.md],
            ["the local store", JSON.stringify(r.bg.localStore)],
            ["the session store", JSON.stringify(r.bg.sessionStore)],
        ];
        for (const [where, text] of scans) assert.equal(text.includes(MARK), false, `the withheld line reached ${where}`);
    });

    // --- a line withheld under cover makes the exec's result the privacy sentence ---

    test(`RED TEAM: a ${route} console line withheld under cover makes the exec's result the privacy sentence, also after the cover ends`, T, async () => {
        // guards: live console lines and the step's console (sw-isolated-exec.ts runIsolatedExec: each line judged by the run)
        const r = await consoleRun(route, [DROPPED_THEN_OFF, LATER_STEP]);
        assertRoute(r, route, route, 2);
        assert.ok(r.streamOutputs.some((s) => s.includes("shown-before")), `positive control: the line shown before the cover reached the live view (${JSON.stringify(r.streamOutputs).slice(0, 300)})`);
        assert.ok(r.streamOutputs.some((s) => s.includes("shown-after")), `no latch: the line printed after the cover ended reached the live view (${JSON.stringify(r.streamOutputs).slice(0, 300)})`);
        neverLive(r, MARK);
        const first = String(r.results[0] ?? "");
        assert.equal(first, PRIVACY_REFUSAL, `once a judgement found the run covered, the exec's result is the fixed privacy sentence: ${first.slice(0, 240)}`);
        const second = String(r.results[1] ?? "");
        assert.ok(second.includes("later-step"), `positive control: the later step ran: ${second.slice(0, 240)}`);
        assert.equal(second.includes(MARK), false, `the later step showed the withheld line: ${second.slice(0, 240)}`);
        assert.equal(JSON.stringify(r.pageEvents).includes(MARK), false, "a debug event carried the withheld line");
    });

    // --- a cover that begins and ends between two judgements is judged too ---

    test(`RED TEAM: a ${route} cover that begins and ends between two judgements withholds the exec's result, and the lines printed while uncovered still reach the live view`, T, async () => {
        // guards: every change of the switch while the script runs is judged for the run (sw-isolated-exec.ts
        // runIsolatedExec: onPrivacyChange, runCoveredBy)
        const r = await consoleRun(route, [COVER_BETWEEN]);
        assertRoute(r, route, route);
        const text = String(r.results[0] ?? "");
        assert.equal(text, PRIVACY_REFUSAL, `a cover that began and ended between two judgements still withholds the result: ${text.slice(0, 240)}`);
        assert.equal(text.includes("between-done"), false, "the withheld result holds no value of the script");
        assert.ok(r.streamOutputs.some((s) => s.includes("between-before")), `the line printed before the cover reached the live view: ${JSON.stringify(r.streamOutputs).slice(0, 300)}`);
        assert.ok(r.streamOutputs.some((s) => s.includes("between-after")), `the line printed after the cover ended reached the live view: ${JSON.stringify(r.streamOutputs).slice(0, 300)}`);
    });

    // --- the stated limit: a cover whose change the worker is not told of before the result is decided is not seen ---

    test(`PIN: a ${route} cover that begins and ends with the worker told of neither change before the result is decided is not seen`, T, async () => {
        // pin (docs/spec/PRIVACY_MODE.md, "In flight"): a cover that begins and ends after the last change the worker was
        // told of before the result was decided is not seen, so the result and the live view are as they would be
        // uncovered. The harness fires storage.onChanged inside a write, so the switch is written stored and the worker
        // is told of neither change (in a browser the two events arrive after the result was decided).
        const r = await consoleRun(route, [UNTOLD_COVER], { quietSwitch: true });
        assertRoute(r, route, route);
        const text = String(r.results[0] ?? "");
        assert.ok(text.startsWith(consoleText(["untold-before", "untold-after"], "untold-done")), `the result kept both lines: ${text.slice(0, 200)}`);
        assert.ok(!text.includes(PRIVACY_REFUSAL), `not refused: ${text.slice(0, 200)}`);
        assert.ok(r.streamOutputs.some((s) => s.includes("untold-before")), "the first line reached the live view");
        assert.ok(r.streamOutputs.some((s) => s.includes("untold-after")), "the second line reached the live view");
    });
}
