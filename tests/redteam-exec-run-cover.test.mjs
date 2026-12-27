// redteam-exec-run-cover.test.mjs — privacy mode for an approved exec in an isolated world (docs/spec/PRIVACY_MODE.md,
// gate 4; src/sw/sw-isolated-exec.ts, src/sw/run-covered.ts): whether the switch covers the exec is judged by the RUN,
// not by its tab alone. A run placed on https://site.example/page (tab 7, which the switch does NOT list) whose recorded
// page the switch holds under another tab must not run its script, must not be answered by the worker once covered, and
// must not get its result back once covered. Each row names the place it guards: "before the run", "at each call the
// script makes to the worker", or "on its result". The same exec runs as a user-script world and as a CDP world
// (context 11), the two routes an isolated exec takes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runOn, world, SITE_URL } from "./isolated-harness.mjs";

const P = await import("../src/sw/sw-privacy.ts");
const PRIVACY_REFUSAL = P.PRIVACY_REFUSAL;
const T = { timeout: 120000 };

// --- the switch a run on tab 7 meets: the run's page is held under another tab ---
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** The run was placed on SITE_URL; the switch holds that page's hash under tab 77, not tab 7. */
const HELD_RUN_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf(SITE_URL) }, pending: [] });
const HELD_OTHER_PAGE = () => ({ all: false, tabs: [77], urls: { 77: hashOf("https://other.example/x") }, pending: [] });
const LISTED_EMPTY = () => ({ all: false, tabs: [77], urls: {}, pending: [] });
const LISTED_TAB = () => ({ all: false, tabs: [7], urls: { 7: hashOf(SITE_URL) }, pending: [] });
const ALL_TABS = () => ({ all: true, tabs: [], urls: {}, pending: [] });
const OFF = () => ({ all: false, tabs: [], urls: {}, pending: [] });
const hold = (shape) => ({ privacyModeSalt: SALT, privacyMode: shape });
/** The sender a user-script world of this run has: the run's tab, top frame, routed document. */
const ownSender = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" };
/** A script with an observable result for the model: its marker must never reach the model when covered. */
const MARK = () => 'window.b = 1; return "<<<IN-TAB>>>"';
/** A script whose first pointer read is the positive control, then the run is covered (`__testCover`), then it asks again. */
const ASK_TWICE = () => 'const v = @tool:"orders"; const a = await v.pipe("head -n 2"); __testCover(); let b; try { b = (await v.pipe("tail -n 1")).text; } catch (e) { b = "ERR:" + e.message; } return "<<<" + JSON.stringify({ a: String(a.text).slice(0, 6), b: String(b).slice(0, 90) }) + ">>>"';
/** A script that makes no worker call: the switch covers the run while the world runs. */
const COVER_NO_CALL = () => 'window.b = 1; __testCover(); return "<<<NO-CALL-SECRET>>>"';
/** Count the debugger evaluates in the tab: the CDP route's only way into the page. */
const countEvals = (bg, counts) => {
    const send = bg.context.chrome.debugger.sendCommand;
    bg.context.chrome.debugger.sendCommand = async (t, m, p) => { if (m === "Runtime.evaluate") counts.evals++; return send(t, m, p); };
};
/** The model reads the fixed text alone. */
const refusedAlone = (r, label) => assert.equal(String(r.results[0] ?? ""), PRIVACY_REFUSAL, `${label}: the model read ${JSON.stringify(String(r.results[0] ?? "").slice(0, 200))}`);

// --- before the run: an exec on a tab the switch does not list is refused when the RUN's page is held ---

test("RED TEAM: an approved exec in a userScripts world is refused before it runs when the run's page is held under another tab", T, async () => {
    // guards: before the run (sw-isolated-exec.ts runIsolatedExec: runCovered before the world runs)
    let injected = 0;
    const r = await runOn("userScripts", [{ name: "exec", script: MARK, world: "isolated" }], {
        fetches: [],
        between: (i, { bg }) => { if (i === 0) bg.setLocal(hold(HELD_RUN_PAGE())); },
        onExecute: () => { injected++; },
    });
    refusedAlone(r, "userScripts");
    assert.equal(injected, 0, "a user script was injected into the tab");
});

test("RED TEAM: an approved exec in a CDP world is refused before it runs when the run's page is held under another tab", T, async () => {
    // guards: before the run (sw-isolated-exec.ts runIsolatedExec: runCovered before the world runs)
    const counts = { evals: 0 };
    const r = await runOn("cdp", [{ name: "exec", script: MARK, world: "isolated" }], {
        fetches: [],
        between: (i, { bg }) => { if (i === 0) bg.setLocal(hold(HELD_RUN_PAGE())); },
        onBg: (bg) => countEvals(bg, counts),
    });
    refusedAlone(r, "cdp");
    assert.equal(counts.evals, 0, "the debugger evaluated in the tab");
});

// --- at each call the script makes to the worker: once the run is covered, its next ask gets the fixed text ---

test("RED TEAM: a userScripts script whose run becomes covered mid-flight gets the fixed text from its next ask to the worker", T, async () => {
    // guards: at each call the script makes to the worker (sw-isolated-exec.ts runIsolatedExec: judged serve)
    const answers = [];
    let injected = 0;
    const r = await runOn("userScripts", [{ name: "exec", script: ASK_TWICE, world: "isolated" }], {
        onExecute: async (bg, inj, worlds) => {
            injected++;
            worlds.set(inj.worldId, world({
                chrome: { runtime: { sendMessage: (m) => {
                    const p = bg.emitUserScriptMessage(m, ownSender);
                    if (m?.type === "ISO_EXEC_ASK") Promise.resolve(p).then((ans) => answers.push(ans));
                    return p;
                } } },
                __testCover: () => bg.setLocal(hold(HELD_RUN_PAGE())),
            }));
        },
    });
    assert.ok(injected >= 1, "positive control: the script ran in the world");
    assert.equal(answers.length, 2, `the script asked twice: ${JSON.stringify(answers).slice(0, 240)}`);
    assert.ok(answers[0]?.ok, `positive control: the first read, before the run was covered, was answered: ${JSON.stringify(answers[0]).slice(0, 200)}`);
    assert.deepEqual(JSON.parse(JSON.stringify(answers[1])), { error: PRIVACY_REFUSAL }, "the second read, after the run was covered");
    refusedAlone(r, "userScripts");
});

test("RED TEAM: a CDP script whose run becomes covered mid-flight gets the fixed text from its next ask to the worker", T, async () => {
    // guards: at each call the script makes to the worker (sw-isolated-exec.ts runIsolatedExec: judged serve)
    const answers = [];
    let evals = 0;
    const r = await runOn("cdp", [{ name: "exec", script: ASK_TWICE, world: "isolated" }], {
        onBg: (bg) => {
            const send = bg.context.chrome.debugger.sendCommand;
            bg.context.chrome.debugger.sendCommand = async (t, m, p) => {
                const expr = m === "Runtime.evaluate" ? String(p?.expression ?? "") : "";
                const hit = /^globalThis\.__mlIsoAnswer\((\d+), ([\s\S]*)\)$/.exec(expr);
                if (hit) answers.push(JSON.parse(hit[2]));
                if (m === "Runtime.evaluate") evals++;
                return send(t, m, p);
            };
        },
        onEvaluate: (bg, params, ctx) => { ctx.__testCover = () => bg.setLocal(hold(HELD_RUN_PAGE())); },
    });
    assert.ok(evals >= 1, "positive control: the script evaluated in the world");
    assert.equal(answers.length, 2, `the script asked twice: ${JSON.stringify(answers).slice(0, 240)}`);
    assert.ok(answers[0]?.ok, `positive control: the first read, before the run was covered, was answered: ${JSON.stringify(answers[0]).slice(0, 200)}`);
    assert.deepEqual(answers[1], { error: PRIVACY_REFUSAL }, "the second read, after the run was covered");
    refusedAlone(r, "cdp");
});

test("RED TEAM: a CDP script whose tab moves to another page as its run becomes covered gets the fixed text from its next ask to the worker", T, async () => {
    // guards: at each call the script makes to the worker, judged by the run's recorded page and not by the tab's current one (sw-isolated-exec.ts runIsolatedExec: judged serve)
    const answers = [];
    let evals = 0;
    const r = await runOn("cdp", [{ name: "exec", script: ASK_TWICE, world: "isolated" }], {
        onBg: (bg) => {
            const send = bg.context.chrome.debugger.sendCommand;
            bg.context.chrome.debugger.sendCommand = async (t, m, p) => {
                const expr = m === "Runtime.evaluate" ? String(p?.expression ?? "") : "";
                const hit = /^globalThis\.__mlIsoAnswer\((\d+), ([\s\S]*)\)$/.exec(expr);
                if (hit) answers.push(JSON.parse(hit[2]));
                if (m === "Runtime.evaluate") evals++;
                return send(t, m, p);
            };
        },
        onEvaluate: (bg, params, ctx) => { ctx.__testCover = () => { bg.commit(7, { documentId: "doc-1", url: "https://other.example/x" }); bg.setLocal(hold(HELD_RUN_PAGE())); }; },
    });
    assert.ok(evals >= 1, "positive control: the script evaluated in the world");
    assert.equal(answers.length, 2, `the script asked twice: ${JSON.stringify(answers).slice(0, 240)}`);
    assert.ok(answers[0]?.ok, `positive control: the first read, before the run was covered, was answered: ${JSON.stringify(answers[0]).slice(0, 200)}`);
    assert.deepEqual(answers[1], { error: PRIVACY_REFUSAL }, "the second read, after the run was covered");
    refusedAlone(r, "cdp");
});

// --- on the result: a script that makes no worker call is still covered when it finishes ---

test("RED TEAM: a userScripts script whose run becomes covered before it returns has its result replaced by the fixed text", T, async () => {
    // guards: on the result (sw-isolated-exec.ts runIsolatedExec: runCovered after the world runs)
    let injected = 0;
    const r = await runOn("userScripts", [{ name: "exec", script: COVER_NO_CALL, world: "isolated" }], {
        fetches: [],
        onExecute: async (bg, inj, worlds) => { injected++; worlds.set(inj.worldId, world({ __testCover: () => bg.setLocal(hold(HELD_RUN_PAGE())) })); },
    });
    assert.ok(injected >= 1, "positive control: the script ran in the world");
    refusedAlone(r, "userScripts");
    assert.doesNotMatch(String(r.results[0] ?? ""), /NO-CALL-SECRET/, "the script's result reached the model");
});

test("RED TEAM: a CDP script whose run becomes covered before it returns has its result replaced by the fixed text", T, async () => {
    // guards: on the result (sw-isolated-exec.ts runIsolatedExec: runCovered after the world runs)
    const counts = { evals: 0 };
    const r = await runOn("cdp", [{ name: "exec", script: COVER_NO_CALL, world: "isolated" }], {
        fetches: [],
        onBg: (bg) => countEvals(bg, counts),
        onEvaluate: (bg, params, ctx) => { ctx.__testCover = () => bg.setLocal(hold(HELD_RUN_PAGE())); },
    });
    assert.ok(counts.evals >= 1, "positive control: the script evaluated in the world");
    refusedAlone(r, "cdp");
    assert.doesNotMatch(String(r.results[0] ?? ""), /NO-CALL-SECRET/, "the script's result reached the model");
});

// --- controls: an uncovered run's exec runs ---

test("CONTROL: a userScripts exec runs when the run's page is not held: no switch, switch off, another page held, another tab listed with no URL", T, async () => {
    const shapes = [["no switch", null], ["switch off", OFF()], ["another page held", HELD_OTHER_PAGE()], ["another tab listed, no URL", LISTED_EMPTY()]];
    for (const [label, shape] of shapes) {
        let injected = 0;
        const r = await runOn("userScripts", [{ name: "exec", script: MARK, world: "isolated" }], {
            fetches: [],
            between: (i, { bg }) => { if (i === 0 && shape) bg.setLocal(hold(shape)); },
            onExecute: () => { injected++; },
        });
        const text = String(r.results[0] ?? "");
        assert.ok(text.includes("<<<IN-TAB>>>"), `${label}: the exec ran: ${text.slice(0, 200)}`);
        assert.ok(!text.includes(PRIVACY_REFUSAL), `${label}: not refused: ${text.slice(0, 200)}`);
        assert.ok(injected >= 1, `${label}: the world was injected`);
    }
});

test("CONTROL: a CDP exec runs when the run's page is not held: no switch, switch off, another page held, another tab listed with no URL", T, async () => {
    const shapes = [["no switch", null], ["switch off", OFF()], ["another page held", HELD_OTHER_PAGE()], ["another tab listed, no URL", LISTED_EMPTY()]];
    for (const [label, shape] of shapes) {
        const counts = { evals: 0 };
        const r = await runOn("cdp", [{ name: "exec", script: MARK, world: "isolated" }], {
            fetches: [],
            between: (i, { bg }) => { if (i === 0 && shape) bg.setLocal(hold(shape)); },
            onBg: (bg) => countEvals(bg, counts),
        });
        const text = String(r.results[0] ?? "");
        assert.ok(text.includes("<<<IN-TAB>>>"), `${label}: the exec ran: ${text.slice(0, 200)}`);
        assert.ok(!text.includes(PRIVACY_REFUSAL), `${label}: not refused: ${text.slice(0, 200)}`);
        assert.ok(counts.evals >= 1, `${label}: the world evaluated`);
    }
});

// --- the tab-level guards: the run's own tab listed, or all tabs ---

test("RED TEAM: a userScripts exec is refused when its own tab is listed or all tabs are held, and nothing is injected", T, async () => {
    for (const [label, shape] of [["the run's tab listed", LISTED_TAB()], ["all tabs", ALL_TABS()]]) {
        let injected = 0;
        const r = await runOn("userScripts", [{ name: "exec", script: MARK, world: "isolated" }], {
            fetches: [],
            between: (i, { bg }) => { if (i === 0) bg.setLocal(hold(shape)); },
            onExecute: () => { injected++; },
        });
        refusedAlone(r, `userScripts, ${label}`);
        assert.equal(injected, 0, `${label}: a user script was injected`);
    }
});

test("RED TEAM: a CDP exec is refused when its own tab is listed or all tabs are held, and nothing is evaluated in the tab", T, async () => {
    for (const [label, shape] of [["the run's tab listed", LISTED_TAB()], ["all tabs", ALL_TABS()]]) {
        const counts = { evals: 0 };
        const r = await runOn("cdp", [{ name: "exec", script: MARK, world: "isolated" }], {
            fetches: [],
            between: (i, { bg }) => { if (i === 0) bg.setLocal(hold(shape)); },
            onBg: (bg) => countEvals(bg, counts),
        });
        refusedAlone(r, `cdp, ${label}`);
        assert.equal(counts.evals, 0, `${label}: the debugger evaluated in the tab`);
    }
});

// --- fail closed: the run's page cannot be judged against the held hash ---

test("RED TEAM: a userScripts exec is refused when the run's page cannot be judged against the held hash: the salt is absent or unusable", T, async () => {
    // guards: before the run, failing closed (src/sw/run-covered.ts runCovered; src/sw/sw-privacy.ts urlCovered)
    const cases = [["the salt is absent", {}], ["the salt is unusable", { localExtra: { privacyModeSalt: "short" } }]];
    for (const [label, opts] of cases) {
        let injected = 0;
        const r = await runOn("userScripts", [{ name: "exec", script: MARK, world: "isolated" }], {
            ...opts,
            fetches: [],
            between: (i, { bg }) => { if (i === 0) bg.setLocal({ privacyMode: HELD_RUN_PAGE() }); },
            onExecute: () => { injected++; },
        });
        refusedAlone(r, `userScripts, ${label}`);
        assert.equal(injected, 0, `${label}: a user script was injected`);
    }
});

test("RED TEAM: a CDP exec is refused when the run's page cannot be judged against the held hash: the salt is absent or unusable", T, async () => {
    // guards: before the run, failing closed (src/sw/run-covered.ts runCovered; src/sw/sw-privacy.ts urlCovered)
    const cases = [["the salt is absent", {}], ["the salt is unusable", { localExtra: { privacyModeSalt: "short" } }]];
    for (const [label, opts] of cases) {
        const counts = { evals: 0 };
        const r = await runOn("cdp", [{ name: "exec", script: MARK, world: "isolated" }], {
            ...opts,
            fetches: [],
            between: (i, { bg }) => { if (i === 0) bg.setLocal({ privacyMode: HELD_RUN_PAGE() }); },
            onBg: (bg) => countEvals(bg, counts),
        });
        refusedAlone(r, `cdp, ${label}`);
        assert.equal(counts.evals, 0, `${label}: the debugger evaluated in the tab`);
    }
});

// --- the refusal does not stick once the switch is off ---

test("CONTROL: a userScripts exec refused under privacy runs again once the switch is turned off", T, async () => {
    let injected = 0;
    const r = await runOn("userScripts", [
        { name: "exec", script: MARK, world: "isolated" },
        { name: "exec", script: MARK, world: "isolated" },
    ], {
        fetches: [],
        between: (i, { bg }) => { if (i === 0) bg.setLocal(hold(HELD_RUN_PAGE())); if (i === 1) bg.setLocal(hold(OFF())); },
        onExecute: () => { injected++; },
    });
    refusedAlone(r, "first exec");
    const second = String(r.results[1] ?? "");
    assert.ok(second.includes("<<<IN-TAB>>>"), `the second exec ran once the switch was off: ${second.slice(0, 200)}`);
    assert.ok(!second.includes(PRIVACY_REFUSAL), `the second exec was not refused: ${second.slice(0, 200)}`);
    assert.ok(injected >= 1, "the world was injected for the second exec");
});

test("CONTROL: a CDP exec refused under privacy runs again once the switch is turned off", T, async () => {
    const counts = { evals: 0 };
    let evalsAfterRefusal = -1;
    const r = await runOn("cdp", [
        { name: "exec", script: MARK, world: "isolated" },
        { name: "exec", script: MARK, world: "isolated" },
    ], {
        fetches: [],
        between: (i, { bg }) => {
            if (i === 0) bg.setLocal(hold(HELD_RUN_PAGE()));
            if (i === 1) { evalsAfterRefusal = counts.evals; bg.setLocal(hold(OFF())); }
        },
        onBg: (bg) => countEvals(bg, counts),
    });
    refusedAlone(r, "first exec");
    assert.equal(evalsAfterRefusal, 0, "the refused exec evaluated in the tab");
    const second = String(r.results[1] ?? "");
    assert.ok(second.includes("<<<IN-TAB>>>"), `the second exec ran once the switch was off: ${second.slice(0, 200)}`);
    assert.ok(!second.includes(PRIVACY_REFUSAL), `the second exec was not refused: ${second.slice(0, 200)}`);
    assert.ok(counts.evals >= 1, "the world evaluated for the second exec");
});
