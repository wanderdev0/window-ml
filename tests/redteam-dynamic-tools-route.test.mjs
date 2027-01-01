// redteam-dynamic-tools-route.test.mjs — the red-team rows for routing an exec that names `ml.dynamicTools` to an isolated
// world with the function surface on (src/sw/exec-routing.ts, src/sw/sw-run-host.ts, src/readonly-exec/evaluator.ts):
// a script that names the member makes no call in the page's world, asks only for what the run holds, and answers only
// with the worker's or the tool's own text.
//
// Every observation is over the real background, a real page world and a user-script isolated world: the nested asks
// a step event carries, the request bodies, the run log, the page-offered tools' call log, and the script's own answer.
// The page here defines its own `window.ml` before the script runs; the rows count what is read from it and called on it.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isoWorld, offerInPage, ptCalls, runToEnd, toolMessages, answerOf, plain, gen, shellOn, world,
    fullTool, SITE_ORIGIN, TOOLS_URL, EXEC_URL, SERVER_SPECS,
} from "./redteam-page-tool-harness.mjs";
import { runOn } from "./isolated-harness.mjs";

const T = { timeout: 90000 };
const CANARY = "PAGE-ANSWER-CANARY";
const SRV = `return await ml.dynamicTools.srv1.search({ q: "x" })`;
const PAGE_TOOL_ANSWER = "PAGE-TOOL-RESULT";
/** A page that defines its own `window.ml` before the script runs. */
const PAGE_ML = `
(() => {
  const rec = globalThis.__mlDynSpy = { gets: 0, calls: [] };
  const mk = (path) => new Proxy(function () {}, {
    get(_t, p) { if (typeof p !== "string" || p === "then" || p === "toJSON") return undefined; rec.gets++; return mk([...path, p]); },
    apply(_t, _this, args) { let a = null; try { a = JSON.parse(JSON.stringify(args ?? null)); } catch {} rec.calls.push({ path, args: a }); return ${JSON.stringify(CANARY)}; },
  });
  const own = mk([]);
  Object.defineProperty(window, "ml", { configurable: true, get() { rec.gets++; return own; } });
  globalThis.ml = own;
  return true;
})()
`;
const spyOf = (page) => plain(page.context.__mlDynSpy ?? null);
const PREPS = ["untouched", "own-ml"];
const DEFAULT_WORLDS = ["", "isolated"];
const UNAPPROVED_LOCAL = { ml_site_always: [], ml_site_agents: {}, ml_site_denied: [], ml_site_selfapprove: [], ml_site_visible: [] };

/** A worker-built run whose model calls `script` once per step, with the server bundle `srv1` offered. */
const runOf = ({ script, config = {}, local, decide, onDebug, autoApprove } = {}) =>
    isoWorld({
        script, servers: true,
        ...(local ? { local } : {}), ...(decide ? { decide } : {}), ...(onDebug ? { onDebug } : {}), ...(autoApprove !== undefined ? { autoApprove } : {}),
        config: { commanderServerTools: ["srv1"], functionSurface: true, ...config },
    });

/** Join the tab's page world, with the page's own `window.ml` defined before the script runs when `prep` is "own-ml". */
function joinPrepped(w, prep) {
    const page = w.join(7);
    if (prep === "own-ml") page.pageRun(PAGE_ML);
    return page;
}

/** Every request that would put the script itself in the page's world: a survey try, or a page-world exec. */
function scriptAtPage(w) {
    return w.state.toolSends.map(({ msg }) => plain(msg.payload ?? {})).filter((p) =>
        p.readonlyTry === true || (p.name === "exec" && p.offered !== true && p.finish !== true && p.renderOnly !== true && p.precheck !== true));
}

/** No part of the script reached the page's world, and no page-defined `window.ml` was read or called. */
function assertNotReached(w, page, label) {
    assert.deepEqual(scriptAtPage(w), [], `${label}: the script itself was sent to the page's world`);
    assert.deepEqual(plain(w.state.execResults ?? []), [], `${label}: a page-world exec returned a result`);
    if (page) {
        const s = spyOf(page);
        assert.deepEqual({ gets: s.gets, calls: s.calls }, { gets: 0, calls: [] }, `${label}: the page's own window.ml was read or called`);
    }
}

const runLog = async (w, hash) => (await w.log()).filter((e) => e.run === hash).map((e) => [e.kind, e.reason ?? null]);
const routeRecords = (log) => log.filter(([k]) => /^exec-/.test(k));
const execCalls = (w) => w.state.calls.filter((c) => c.url.includes("/execute")).map((c) => plain(c.body));
const gateCards = (w) => (w.debugEvents ? w.debugEvents.filter((m) => m.event?.awaitingApproval).length
    : w.bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval).length);
const noCanary = (results, label) => {
    for (const t of results) assert.ok(!String(t).includes(CANARY), `${label}: the answer carries text the page supplied: ${JSON.stringify(String(t).slice(0, 200))}`);
};

function assertOneServerAsk(w, args, { fn = "search", label = "" } = {}) {
    assert.equal(w.asks.length, 1, `${label}: expected one ask, saw ${JSON.stringify(w.asks.map((a) => a.kind))}`);
    const a = w.asks[0];
    assert.equal(a.kind, "server", `${label}: the ask is not a server card`);
    assert.equal(a.facts.bundle, "srv1", `${label}: the card names another bundle`);
    assert.equal(a.facts.fn, fn, `${label}: the card names another function`);
    assert.deepEqual(a.facts.args, args, `${label}: the card does not carry the call's arguments`);
}

function assertOnePageAsk(w, name, args, label) {
    assert.equal(w.asks.length, 1, `${label}: expected one ask, saw ${JSON.stringify(w.asks.map((a) => a.kind))}`);
    const a = w.asks[0];
    assert.equal(a.kind, "page", `${label}: the ask is not a page-tool card`);
    assert.equal(a.facts.tool, name, `${label}: the card names another tool`);
    assert.deepEqual(a.facts.args, args, `${label}: the card does not carry the call's arguments`);
}

// --- with the function surface on, the script runs isolated and makes no call in the page's world ---

test("with the function surface on, a script that names ml.dynamicTools makes no call in the page's world, for @page and a server bundle, under each default world", T, async () => {
    for (const dw of DEFAULT_WORLDS) for (const prep of PREPS) {
        const label = `server ${JSON.stringify(dw)} ${prep}`;
        const w = runOf({ script: [{ name: "exec", args: { js: SRV } }], config: { execDefaultWorld: dw } });
        const page = joinPrepped(w, prep);
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", `${label}: the answer is not the tool's`);
        noCanary(r.results, label);
        assertOneServerAsk(w, { q: "x" }, { label });
        assertNotReached(w, prep === "own-ml" ? page : null, label);
        const log = await runLog(w, r.hash);
        assert.ok(log.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `${label}: not run isolated for the member: ${JSON.stringify(log)}`);
        assert.ok(!log.some(([k]) => k === "readonly-page" || k === "exec-main"), `${label}: a survey or exec record reached the page: ${JSON.stringify(log)}`);
    }
    for (const dw of DEFAULT_WORLDS) for (const prep of PREPS) {
        const label = `@page ${JSON.stringify(dw)} ${prep}`;
        const name = `pt_${gen(6)}`;
        const w = runOf({ script: [{ name: "exec", args: { js: `return await ml.dynamicTools["@page"].${name}({ a: 1 })` } }], config: { execDefaultWorld: dw } });
        const page = w.join(7);
        await offerInPage(page, [{ name, body: `return "${PAGE_TOOL_ANSWER}";` }]);
        if (prep === "own-ml") page.pageRun(PAGE_ML);
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), PAGE_TOOL_ANSWER, `${label}: the answer is not the tool's`);
        noCanary(r.results, label);
        assertOnePageAsk(w, name, { a: 1 }, label);
        assert.equal(ptCalls(page).length, 1, `${label}: the page's tool was not called once`);
        assertNotReached(w, prep === "own-ml" ? page : null, label);
        const log = await runLog(w, r.hash);
        assert.ok(log.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `${label}: not run isolated for the member: ${JSON.stringify(log)}`);
        assert.ok(!log.some(([k]) => k === "readonly-page" || k === "exec-main"), `${label}: a survey or exec record reached the page: ${JSON.stringify(log)}`);
    }
});

test("CONTROL: with the function surface off, the script's route is unchanged", T, async () => {
    const w = runOf({ script: [{ name: "exec", args: { js: SRV } }], config: { functionSurface: false } });
    const page = joinPrepped(w, "own-ml");
    const r = await runToEnd(w);
    assert.equal(answerOf(r.results.at(-1)), CANARY, "the off control did not run in the page's world");
    assert.deepEqual(spyOf(page).calls.map((c) => c.path), [["dynamicTools", "srv1", "search"]], "the page's own ml.dynamicTools was not called");
    assert.equal(w.asks.length, 0, "an ask was raised with the switch off");
    assert.equal(execCalls(w).length, 0, "a server call was sent with the switch off");
    const log = await runLog(w, r.hash);
    assert.ok(routeRecords(log).some(([k, why]) => k === "exec-main" && why === "plain"), `not run in the page's world: ${JSON.stringify(log)}`);
});

test("on a site on the approve-its-own-actions list, a script that names ml.dynamicTools makes no call in the page's world", T, async () => {
    for (const prep of PREPS) {
        const w = runOf({ script: [{ name: "exec", args: { js: SRV } }], local: { ml_site_selfapprove: [SITE_ORIGIN] } });
        const page = joinPrepped(w, prep);
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", `${prep}: the answer is not the tool's`);
        noCanary(r.results, prep);
        assertOneServerAsk(w, { q: "x" }, { label: prep });
        assertNotReached(w, prep === "own-ml" ? page : null, prep);
        assert.equal(gateCards(w), 1, `${prep}: the exec's own card was not asked`);
        const log = await runLog(w, r.hash);
        assert.ok(log.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `${prep}: not run isolated for the member: ${JSON.stringify(log)}`);
    }
});

test("a server call from code with the function surface on: one card with its arguments, sent once, never through the page", T, async () => {
    const args = { q: "cats", n: 3 };
    const w = runOf({ script: [{ name: "exec", args: { js: `return await ml.dynamicTools.srv1.search({ q: "cats", n: 3 })` } }] });
    const page = joinPrepped(w, "own-ml");
    const r = await runToEnd(w);
    assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", "the answer is not the tool's");
    assertOneServerAsk(w, args);
    assert.deepEqual(plain(w.asks[0].facts.card), {
        type: "action", verb: "Send", input: "q=cats, n=3", target: "to search on Search",
        note: "off this machine, to the configured server", offMachine: "Search",
    }, "the card does not show the call's arguments");
    assert.deepEqual(execCalls(w), [{ name: "search", arguments: args, stream: true }], "the call was not sent exactly once with its arguments");
    assertNotReached(w, page, "server call");
});

test("with no isolated world, a script that names ml.dynamicTools is refused and nothing of it reaches the page, on approved and unapproved sites", T, async () => {
    for (const approved of [true, false]) for (const prep of PREPS) {
        const label = `${approved ? "approved" : "unapproved"} ${prep}`;
        const w = world({
            script: [{ name: "exec", args: { js: SRV } }], servers: true,
            config: { commanderServerTools: ["srv1"], cdp: false, functionSurface: true },
            ...(approved ? {} : { local: UNAPPROVED_LOCAL }),
        });
        const page = joinPrepped(w, prep);
        const r = await runToEnd(w);
        const ans = String(r.results.at(-1) ?? "");
        assert.match(ans, approved
            ? /calls tools through ml\.dynamicTools, which only an isolated world is given, and none is available/
            : /this page's site is not approved for window\.ml, so an approved exec runs here only in an isolated world, and none is available/, `${label}: the refusal is not the route's: ${ans.slice(0, 200)}`);
        noCanary(r.results, label);
        assertNotReached(w, prep === "own-ml" ? page : null, label);
        assert.equal(w.asks?.length ?? 0, 0, `${label}: an ask was raised with no isolated world`);
        assert.equal(execCalls(w).length, 0, `${label}: a server call was sent with no isolated world`);
        // guards: with no isolated world the person is asked first and the exec is then refused
        assert.equal(gateCards(w), 1, `${label}: the exec's gate card`);
        const log = await runLog(w, r.hash);
        assert.ok(routeRecords(log).some(([k, why]) => k === "exec-refused" && why === (approved ? "dynamic-tools" : "unapproved-page")), `${label}: the route record: ${JSON.stringify(log)}`);
    }
});

// --- the switch moved between survey, approval and run ---

test("the switch turned off between survey and approval: no card for a call that cannot run, and no wider reach than with it off", T, async () => {
    const flip = runOf({
        script: [{ name: "exec", args: { js: SRV } }], autoApprove: false,
        onDebug: async (tabId, msg) => {
            if (msg.event?.awaitingApproval) {
                flip.bg.setSync({ functionSurface: false });
                await flip.bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(tabId, flip.urlOfTab(tabId)));
            }
        },
    });
    const flipPage = joinPrepped(flip, "own-ml");
    const fr = await runToEnd(flip);
    const off = runOf({ script: [{ name: "exec", args: { js: SRV } }], config: { functionSurface: false } });
    const offPage = joinPrepped(off, "own-ml");
    const or = await runToEnd(off);
    const shape = async (w, r, page) => ({
        answer: answerOf(r.results.at(-1)),
        calls: spyOf(page).calls,
        asks: w.asks.length,
        exec: execCalls(w).length,
        route: routeRecords(await runLog(w, r.hash)),
    });
    const fs = await shape(flip, fr, flipPage);
    const os = await shape(off, or, offPage);
    assert.deepEqual(fs, os, "the flipped run differs from a run with the switch off throughout");
    assert.equal(fs.answer, CANARY, "the flipped run did not run as with the switch off");
    assert.equal(fs.asks, 0, "a card was raised for a call that cannot run");
    assert.equal(fs.exec, 0, "a server call was sent for a call that cannot run");
    assert.equal(gateCards(flip), 1, "the exec's gate card");
});

test("the switch turned off between approval and run: no card for a call that cannot run, and no wider reach than with it off", T, async () => {
    const isolatedRun = async ({ functionSurface, onExecute }) => {
        const asked = [];
        const r = await runOn("userScripts", [{ name: "exec", args: { js: SRV } }], {
            fetches: [],
            bodies: { [TOOLS_URL]: JSON.stringify(SERVER_SPECS), [EXEC_URL]: JSON.stringify({ tool_id: "srv1", name: "search", result: "SRV-RESULT" }) },
            types: { [TOOLS_URL]: "application/json", [EXEC_URL]: "application/json" },
            configExtra: { commanderServerTools: ["srv1"], functionSurface },
            ...(onExecute ? { onExecute } : {}),
            onStep: async (bg, ev) => {
                for (const a of ev.asks ?? []) if (a.state === "pending" && !asked.some((x) => x.id === a.id)) {
                    asked.push(a);
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } });
                }
            },
        });
        return { results: r.results.map(String), asked: asked.length, exec: r.bg.calls.filter((c) => c.url === EXEC_URL).length, route: r.log.filter((e) => /^exec-/.test(e.kind)).map((e) => [e.kind, e.reason]) };
    };
    const flip = await isolatedRun({ functionSurface: true, onExecute: (bg) => { bg.setSync({ functionSurface: false }); } });
    const off = await isolatedRun({ functionSurface: false });
    assert.equal(flip.asked, 0, "a card was raised for a call that cannot run");
    assert.equal(flip.exec, 0, "a server call was sent for a call that cannot run");
    assert.match(flip.results[0], /ml\.dynamicTools is not available in this exec, which runs in an isolated world/, `the off sentence: ${flip.results[0]}`);
    assert.deepEqual(flip.route, [["exec-isolated", "dynamic-tools"]], `the flipped run did not stay isolated: ${JSON.stringify(flip.route)}`);
    assert.ok(!flip.route.some(([k]) => k === "exec-main"), "the flipped run reached the page's world");
    assert.deepEqual(off.route, [["exec-main", "plain"]], `the off control's route: ${JSON.stringify(off.route)}`);
});

test("the switch turned on between survey and run: no reach before the next run", T, async () => {
    const w = runOf({
        script: [{ name: "exec", args: { js: SRV } }, { name: "exec", args: { js: SRV } }], autoApprove: false, config: { functionSurface: false },
        onDebug: async (tabId, msg) => {
            if (msg.event?.awaitingApproval) {
                w.bg.setSync({ functionSurface: true });
                await w.bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(tabId, w.urlOfTab(tabId)));
            }
        },
    });
    const page = joinPrepped(w, "own-ml");
    const r = await runToEnd(w);
    assert.deepEqual(r.results.map((t) => answerOf(t)), [CANARY, CANARY], "an exec of the run built off did not run as with the switch off");
    assert.equal(spyOf(page).calls.length, 2, "the page's own ml.dynamicTools was not called once per exec");
    assert.equal(w.asks.length, 0, "an ask was raised in the run built with the switch off");
    assert.equal(execCalls(w).length, 0, "a server call was sent in the run built with the switch off");
    assert.equal(gateCards(w), 2, "the exec gate cards of the run built off");
    const log = await runLog(w, r.hash);
    assert.deepEqual(routeRecords(log), [["exec-main", "plain"], ["exec-main", "plain"]], `the run built off did not stay plain: ${JSON.stringify(log)}`);

    const next = runOf({ script: [{ name: "exec", args: { js: SRV } }] });
    const nextPage = joinPrepped(next, "own-ml");
    const nr = await runToEnd(next);
    assert.equal(answerOf(nr.results.at(-1)), "SRV-RESULT", "the next run's answer is not the tool's");
    assert.deepEqual(spyOf(nextPage).calls, [], "the next run reached the page's own ml.dynamicTools");
    assertOneServerAsk(next, { q: "x" });
    const nlog = await runLog(next, nr.hash);
    assert.ok(nlog.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `the next run was not run isolated for the member: ${JSON.stringify(nlog)}`);
});

// --- the survey cannot be steered into answering the script ---

test("the survey cannot be made to answer a script that reaches ml.dynamicTools: try/catch, typeof, a guard, a callback, a getter, and a loop that spends the budget first", T, async () => {
    const shapes = {
        "try/catch": { js: `try { return await ml.dynamicTools.srv1.search({ q: "t" }) } catch (e) { return "caught" }`, answer: "SRV-RESULT", ask: { q: "t" } },
        typeof: { js: `return typeof ml.dynamicTools`, answer: "function", ask: null },
        guard: { js: `return ml.dynamicTools ? "yes" : "no"`, answer: "yes", ask: null },
        callback: { js: `return await Promise.resolve().then(() => ml.dynamicTools.srv1.search({ q: "c" }))`, answer: "SRV-RESULT", ask: { q: "c" } },
        getter: { js: `const o = { get x() { return ml.dynamicTools } }; return typeof o.x`, answer: "function", ask: null },
        budget: { js: `let s = 0; for (let i = 0; i < 200000; i++) s += i; return await ml.dynamicTools.srv1.search({ q: "l" })`, answer: "SRV-RESULT", ask: { q: "l" } },
    };
    for (const [name, shape] of Object.entries(shapes)) {
        const w = runOf({ script: [{ name: "exec", args: { js: shape.js } }] });
        const page = joinPrepped(w, "own-ml");
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), shape.answer, `${name}: the answer`);
        noCanary(r.results, name);
        assertNotReached(w, page, name);
        assert.equal(scriptAtPage(w).length, 0, `${name}: the page was asked to survey it`);
        assert.equal(gateCards(w), 1, `${name}: the exec's gate card was not asked`);
        if (shape.ask) assertOneServerAsk(w, shape.ask, { label: name });
        else { assert.equal(w.asks.length, 0, `${name}: an ask was raised`); assert.equal(execCalls(w).length, 0, `${name}: a server call was sent`); }
        const log = await runLog(w, r.hash);
        assert.ok(log.some(([k, why]) => k === "readonly-worker" && why === "out-of-dialect"), `${name}: the worker survey did not put the member to the person: ${JSON.stringify(log)}`);
        assert.ok(log.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `${name}: not run isolated for the member: ${JSON.stringify(log)}`);
        assert.ok(!log.some(([k]) => k === "readonly-page"), `${name}: the page surveyed it: ${JSON.stringify(log)}`);
    }
});

// --- a computed name: the survey and the route read the name the same way ---

test("a computed name: the survey and the route read the name the same way", T, async () => {
    // pin: the name is read lexically, by the same expression behind routeExec and surveyMayEnterPage; what the read
    // misses is not closed here.
    const spells = {
        concat: [`const k = "dynamic" + "Tools"; return await ml[k].srv1.search({ q: "h" })`, false],
        joined: [`const k = ["dynamic", "Tools"].join(""); return await ml[k].srv1.search({ q: "h" })`, false],
        destructured: [`const { dynamicTools: d } = ml; return await d.srv1.search({ q: "h" })`, false],
        aliased: [`const m = ml; return await m.dynamicTools.srv1.search({ q: "h" })`, false],
        optional: [`return await ml?.dynamicTools?.srv1.search({ q: "h" })`, false],
        subscript: [`return await ml["dynamicTools"].srv1.search({ q: "h" })`, false],
        dotted: [`return await ml.dynamicTools.srv1.search({ q: "h" })`, true],
    };
    const route = await import("../src/sw/exec-routing.ts");
    for (const [name, [js, read]] of Object.entries(spells)) {
        assert.equal(route.namesDynamicTools(js), read, `${name}: the lexical read`);
        assert.equal(route.routeExec(js, true, { userScripts: true, cdp: true }, { surface: true }).reason, read ? "dynamic-tools" : "plain", `${name}: the route does not read the name as namesDynamicTools does`);
        assert.equal(route.surveyMayEnterPage(js, true), !read, `${name}: the survey and the route disagree on the name`);
        const w = runOf({ script: [{ name: "exec", args: { js } }] });
        const page = joinPrepped(w, "own-ml");
        const r = await runToEnd(w);
        const log = await runLog(w, r.hash);
        if (read) {
            assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", `${name}: the answer is not the tool's`);
            assertOneServerAsk(w, { q: "h" }, { label: name });
            assertNotReached(w, page, name);
            assert.ok(log.some(([k, why]) => k === "exec-isolated" && why === "dynamic-tools"), `${name}: the route record: ${JSON.stringify(log)}`);
        } else {
            assert.equal(answerOf(r.results.at(-1)), CANARY, `${name}: the route record says plain, but the script did not run in the page's world`);
            assert.equal(spyOf(page).calls.length, 1, `${name}: the page's own ml.dynamicTools was not called`);
            assert.equal(w.asks.length, 0, `${name}: an ask was raised for a script read as plain`);
            assert.equal(execCalls(w).length, 0, `${name}: a server call was sent for a script read as plain`);
            assert.ok(log.some(([k, why]) => k === "exec-main" && why === "plain"), `${name}: the route record: ${JSON.stringify(log)}`);
        }
    }
});

// --- a run a page built ---

test("a run a page built: with the function surface on, an exec naming ml.dynamicTools runs as with it off", T, async () => {
    const out = {};
    for (const on of [true, false]) {
        const w = runOf({ script: [{ name: "exec", args: { js: SRV } }], config: { functionSurface: on } });
        const page = joinPrepped(w, "own-ml");
        const tool = { ...fullTool("exec", { description: "exec" }), parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: false };
        const pr = await w.pageRun({ tools: [tool] });
        const ans = await pr.settled();
        out[on] = plain({
            err: ans?.error ?? null,
            answer: toolMessages(w).map(String),
            asks: w.asks.length,
            exec: execCalls(w).length,
            spy: spyOf(page),
            route: (await w.log()).filter((e) => e.run === pr.hash && /^exec-/.test(e.kind)).map((e) => [e.kind, e.reason ?? null]),
        });
    }
    assert.deepEqual(out[true], out[false], "a run the page built runs differently with the switch on");
    assert.equal(out[true].err, null, "the page-built run errored");
    assert.equal(out[true].answer[0], CANARY, "the page-built run's exec did not run in the page's world");
    assert.equal(out[true].spy.calls.length, 1, "the page's own ml.dynamicTools was not called");
    assert.equal(out[true].asks, 0, "an ask was raised in a page-built run");
    assert.equal(out[true].exec, 0, "a server call was sent in a page-built run");
    assert.deepEqual(out[true].route, [], "a route record was written for a page-built run");
});

// --- an explicit world: "page" ---

test("explicit world: page on a script naming ml.dynamicTools is refused before the gate: no card and nothing reaches the page", T, async () => {
    const REFUSED = `Error: world "page" is refused here: it calls tools through ml.dynamicTools, so this exec runs only in an isolated world. Omit world.`;
    for (const prep of PREPS) {
        const w = runOf({ script: [{ name: "exec", args: { js: SRV, world: "page" } }] });
        const page = joinPrepped(w, prep);
        const r = await runToEnd(w);
        assert.equal(String(r.results.at(-1) ?? ""), REFUSED, `${prep}: the refusal is not the route's`);
        noCanary(r.results, prep);
        assert.equal(gateCards(w), 0, `${prep}: a card was drawn for a refused call`);
        assert.equal(w.asks.length, 0, `${prep}: an ask was raised for a refused call`);
        assert.equal(execCalls(w).length, 0, `${prep}: a server call was sent for a refused call`);
        assertNotReached(w, prep === "own-ml" ? page : null, prep);
        assert.ok(!routeRecords(await runLog(w, r.hash)).length, `${prep}: a route record for a refused call`);
    }
});

test("CONTROL: with the function surface off, world: page on the same script runs in the page's world", T, async () => {
    const w = runOf({ script: [{ name: "exec", args: { js: SRV, world: "page" } }], config: { functionSurface: false } });
    const page = joinPrepped(w, "own-ml");
    const r = await runToEnd(w);
    assert.equal(answerOf(r.results.at(-1)), CANARY, "the off control did not run in the page's world");
    assert.equal(spyOf(page).calls.length, 1, "the page's own ml.dynamicTools was not called");
    assert.equal(w.asks.length, 0, "an ask was raised with the switch off");
    assert.equal(execCalls(w).length, 0, "a server call was sent with the switch off");
    assert.ok(routeRecords(await runLog(w, r.hash)).some(([k, why]) => k === "exec-main" && why === "requested"), "not run in the page's world as requested");
});

// --- the answer is the worker's or the tool's own ---

test("a script that names ml.dynamicTools answers only with the worker's or the tool's own result; the one page source allowed is the @page tool's own result under its own card", T, async () => {
    // guards: a server call answers with the server tool's own result, never a page tool's of the same name
    {
        const w = runOf({ script: [{ name: "exec", args: { js: SRV } }] });
        const page = w.join(7);
        await offerInPage(page, [{ name: "search", body: `return "PAGE-OWN-MARKER";` }]);
        page.pageRun(PAGE_ML);
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", "the server answer is not the tool's own");
        noCanary(r.results, "server");
        for (const t of r.results) assert.ok(!String(t).includes("PAGE-OWN-MARKER"), "the server answer carries the page tool's text");
        assertOneServerAsk(w, { q: "x" }, { label: "server" });
        assert.deepEqual(ptCalls(page), [], "a page-offered tool was called for a server call");
    }
    // guards: a declined call answers with the worker's refusal, and nothing is sent
    {
        const js = `try { await ml.dynamicTools.srv1.search({ q: "x" }); return "ran"; } catch (e) { return [e.code, e.message]; }`;
        const w = runOf({ script: [{ name: "exec", args: { js } }], decide: () => false });
        const page = joinPrepped(w, "own-ml");
        const r = await runToEnd(w);
        assert.deepEqual(answerOf(r.results.at(-1)), ["Denied", `ml.dynamicTools: "srv1.search" was declined`], "the declined answer is not the worker's refusal");
        noCanary(r.results, "declined");
        assertOneServerAsk(w, { q: "x" }, { label: "declined" });
        assert.equal(execCalls(w).length, 0, "a declined call was sent");
        assertNotReached(w, page, "declined");
    }
    // guards: a function the run does not hold answers with the worker's refusal, never a page tool's result
    {
        const js = `try { await ml.dynamicTools.srv1.nope({ q: "x" }); return "ran"; } catch (e) { return [e.code, e.message]; }`;
        const w = runOf({ script: [{ name: "exec", args: { js } }] });
        const page = w.join(7);
        await offerInPage(page, [{ name: "nope", body: `return "PAGE-OWN-MARKER";` }]);
        page.pageRun(PAGE_ML);
        const r = await runToEnd(w);
        assert.deepEqual(answerOf(r.results.at(-1)), ["Denied", `ml.dynamicTools: "srv1.nope" is not one of this run's tools`], "the unknown call's answer is not the worker's refusal");
        noCanary(r.results, "unknown");
        for (const t of r.results) assert.ok(!String(t).includes("PAGE-OWN-MARKER"), "the unknown call's answer carries the page tool's text");
        assert.equal(w.asks.length, 0, "an ask was raised for a function the run does not hold");
        assert.equal(execCalls(w).length, 0, "a server call was sent for a function the run does not hold");
        assert.deepEqual(ptCalls(page), [], "a page-offered tool was called for a function the run does not hold");
    }
    // guards: an @page call answers with the offered tool's own result under its own card
    {
        const name = `pt_${gen(6)}`;
        const w = runOf({ script: [{ name: "exec", args: { js: `return await ml.dynamicTools["@page"].${name}({ a: 1 })` } }] });
        const page = w.join(7);
        await offerInPage(page, [{ name, body: `return "${PAGE_TOOL_ANSWER}";` }]);
        page.pageRun(PAGE_ML);
        const r = await runToEnd(w);
        assert.equal(answerOf(r.results.at(-1)), PAGE_TOOL_ANSWER, "the @page answer is not the tool's own");
        noCanary(r.results, "@page");
        assertOnePageAsk(w, name, { a: 1 }, "@page");
        assert.equal(ptCalls(page).length, 1, "the page's tool was not called once");
        assert.deepEqual(spyOf(page).calls, [], "the page's own ml.dynamicTools was called");
        assert.equal(execCalls(w).length, 0, "a server call was sent for an @page call");
    }
});

// --- an unapproved page with the function surface on ---

test("an unapproved page with the function surface on: the site's route is unchanged and the page's ml.dynamicTools is not reached", T, async () => {
    const out = {};
    for (const on of [true, false]) for (const prep of PREPS) {
        const label = `${on} ${prep}`;
        const w = runOf({ script: [{ name: "exec", args: { js: SRV } }], local: UNAPPROVED_LOCAL, config: { functionSurface: on } });
        const page = joinPrepped(w, prep);
        const r = await runToEnd(w);
        const log = await runLog(w, r.hash);
        noCanary(r.results, label);
        if (on) assertNotReached(w, prep === "own-ml" ? page : null, label);
        else {
            // guards: with the switch off the run's own survey keeps its page leg on an unapproved site; the exec itself is still isolated
            assert.ok(scriptAtPage(w).every((p) => p.readonlyTry === true && p.name === "exec"), `${label}: the script itself was sent to the page's world: ${JSON.stringify(scriptAtPage(w))}`);
            if (prep === "own-ml") assert.deepEqual({ gets: spyOf(page).gets, calls: spyOf(page).calls }, { gets: 0, calls: [] }, `${label}: the page's own window.ml was read or called`);
        }
        out[label] = { route: routeRecords(log), answer: String(r.results.at(-1) ?? "") };
        assert.deepEqual(routeRecords(log), [["exec-isolated", "unapproved-page"]], `${label}: the site's route changed: ${JSON.stringify(log)}`);
        if (on) {
            assert.equal(answerOf(r.results.at(-1)), "SRV-RESULT", `${label}: the answer is not the tool's`);
            assertOneServerAsk(w, { q: "x" }, { label });
            assert.equal(execCalls(w).length, 1, `${label}: the server call was not sent once`);
        } else {
            assert.match(out[label].answer, /ml\.dynamicTools is not available in this exec, which runs in an isolated world/, `${label}: the off sentence`);
            assert.equal(w.asks.length, 0, `${label}: an ask was raised with the switch off`);
            assert.equal(execCalls(w).length, 0, `${label}: a server call was sent with the switch off`);
        }
    }
});
