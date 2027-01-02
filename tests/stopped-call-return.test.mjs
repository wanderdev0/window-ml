// stopped-call-return.test.mjs — a value a script returns is waited for under Stop as an awaited one is.

// guards: a call that was stopped writes nothing after its stop. The built worker in node:vm; the page leg is the page's own
// interpreter over a jsdom page. Each run row returns a value that is still waited for when the run is stopped, and then asks
// a later exec for the name the script set, before and after that value arrives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { wireRun } from "./ml-wire-harness.mjs";
import { evalReadonly, Stopped } from "../src/readonly-exec.ts";
import { registerRun, runDelegatedTool, endRun, stopSurvey } from "../src/agent/run-delegation.ts";

const { streamResponse, jsonResponse } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
/** What the value holds once it arrives: in no result, event or pointer of a stopped call. */
const LATE = "the-late-value";
const SCRIPTS = { "the worker": "const kept = 41; return ml.ps()", "the page": "const kept = 41; return document.late" };
/** A script whose returned value never arrives: an object of its own with a `then`, which answers nothing. */
const NEVER = { "the worker (a value that never arrives)": "const kept = 41; await ml.ps(); return { then: (ok) => 1 }" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 10000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(5); } };

/**
 * A run whose first call returns a value that is waited for, and two later turns that each ask for the name it set.
 * @param where the realm the script is answered in @param stop whether the run is stopped while the value is waited for
 * @returns the first call's result, each later turn's, the run's events as text, the names stored, and the first call's pointer
 */
async function returnsLate(where, stop) {
    let hash, arrive, waited = false, watched = false, asked = [];
    const late = new Promise((r) => { arrive = r; }), events = [];
    const call = (js) => ({ tool_calls: [{ index: 0, id: `c${js.length}`, type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] });
    const done = { content: "done" }, probe = call("typeof kept");
    const never = where in NEVER, says = [call(SCRIPTS[where] ?? NEVER[where]), ...(stop ? [] : [done]), probe, done, probe, done];
    let turns = 0;
    const d = new JSDOM("<!doctype html><title>T</title>", { url: "https://site.example/page" });
    d.window.document.late = { then(ok) { waited = true; void late.then(() => ok(LATE)); } };
    const globals = ["document", "Element", "window"].map((k) => [k, globalThis[k]]);
    Object.assign(globalThis, { document: d.window.document, Element: d.window.Element, window: d.window });
    d.window.ml = {};
    const { bg } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] }, configExtra: { autoApproveReadonly: true },
        stream: true,
        respond: async (c) => {
            if (/\/ps$/.test(c.url)) { waited = true; if (!never) await late; return jsonResponse({ models: [{ name: LATE, model: LATE, size: 1 }] }); }
            if (!c.url.includes("/chat/completions")) return undefined;
            asked = (c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
            return streamResponse([`data: ${JSON.stringify({ choices: [{ delta: says[turns++] ?? done }] })}\n`, "data: [DONE]\n"]);
        },
        onEvent: (e) => { hash ??= e?.id; events.push(e); },
        onStep: (w) => {
            if (watched) return;
            watched = true;
            const tabs = w.context.chrome.tabs, send = tabs.sendMessage;
            tabs.sendMessage = async (id, msg, ...rest) => { if (msg?.type === "CANCEL_TOOL_IN_PAGE") stopSurvey(msg.payload.runId); return send.call(tabs, id, msg, ...rest); };
        },
        stopped: () => waited,
        pageAnswer: async (msg) => {
            const { runId, name, args, readonlyTry, names } = msg.payload ?? {};
            if (name !== "exec" || msg.payload.renderOnly || msg.payload.precheck) return { result: "" };
            // A script that is not surveyed (it names nothing the run keeps) is approved and runs in the page's own world.
            if (!readonlyTry) return { result: `value: ${vm.runInNewContext(args.js)}` };
            registerRun(runId, [{ name: "exec", description: "", parameters: { type: "object", properties: {} }, requiresApproval: true, capabilities: [], run: () => "the tool ran" }]);
            return JSON.parse(JSON.stringify(await runDelegatedTool(runId, "exec", JSON.parse(JSON.stringify(args)), { readonlyTry: true, ...(names ? { names: JSON.parse(JSON.stringify(names)) } : {}) })));
        },
    });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    /** The later turn's answer to `typeof kept`. */
    const later = async () => {
        const from = turns;
        assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud", stream: true }), "turn");
        await until(() => turns >= from + 2 && !live(), "the later turn ended");
        return asked.at(-1);
    };
    try {
        await until(() => waited, "the returned value is waited for");
        await sleep(40);   // a value that never arrives is returned after the read that says the script runs
        if (stop) {
            void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
            await until(() => !live(), "the stopped turn ended");
        } else { arrive(); await until(() => turns >= 2 && !live(), "the turn ended"); }
        const before = await later();
        arrive(); await sleep(60);
        const after = await later(), key = `ml_js_names:${hash}`;
        const stored = (await bg.context.chrome.storage.session.get(key))[key];
        const first = events.find((e) => e.kind === "agent-step" && e.tool === "exec" && e.result !== undefined);
        return { first: asked[0], before, after, text: JSON.stringify(events), names: Object.keys(stored?.names ?? {}), pointer: first?.tokenId };
    } finally {
        arrive(); await bg.context.__mlCancelAllRunsForTest(); if (hash) endRun(hash);
        for (const [k, v] of globals) globalThis[k] = v;
    }
}

// --- a run stopped while a returned value is waited for ---

for (const where of [...Object.keys(SCRIPTS), ...Object.keys(NEVER)]) {
    if (where in SCRIPTS) test(`control: with no Stop a script answered in ${where} returns the value and keeps its name`, T, async () => {
        const r = await returnsLate(where, false);
        assert.match(r.first, new RegExp(LATE));
        assert.match(r.before, /number/); assert.match(r.after, /number/);
        assert.deepEqual(r.names, ["kept"]);
    });
    test(`a script stopped while ${where} waits for what it returned leaves no name, result or pointer, before or after the value arrives`, T, async () => {
        const r = await returnsLate(where, true);
        assert.match(r.first, /the user cancelled the run/i);
        assert.match(r.before, /undefined/); assert.match(r.after, /undefined/);
        assert.deepEqual([r.names, r.pointer], [[], undefined]);
        assert.ok(!r.text.includes(LATE), "the value is in no event");
    });
}

// --- the survey itself ---

test("a survey stopped while its returned value is waited for ends at the Stop, in both realms: what it changed is put back once, and no name is left", { timeout: 5000 }, async () => {
    const page = new JSDOM("").window.document;
    for (const [realm, returned, arrives] of [["page", "document.late", true], ["page", "{ then: (ok) => 1 }", false], ["worker", "ml.ps()", true], ["worker", "{ then: (ok) => 1 }", false]])
        for (const stop of arrives ? [true, false] : [true]) {
            const ctl = new AbortController(), names = { declared: ["kept"], given: new Map(), deletes: [] }, what = `${realm}: ${returned}`;
            let back = 0, arrive, ended = false;
            const late = new Promise((r) => { arrive = r; });
            page.late = { then(ok) { void late.then(ok); } };
            const end = evalReadonly(`const kept = 41; return ${returned}`, realm === "page" ? page : null, { ps: () => late }, undefined,
                { realm, signal: ctl.signal, names, checkpoint: () => () => { back++; } }).then((r) => r.value, (e) => e).finally(() => { ended = true; });
            await sleep(20);
            assert.deepEqual([ended, back, names.left], [false, 0, undefined], `${what} is waited for`);
            if (stop) {
                ctl.abort(); await sleep(20);
                assert.deepEqual([ended, back], [true, 1], `${what}: the Stop ends it`);
                assert.ok(await end instanceof Stopped, what);
            }
            arrive(LATE); await sleep(20);
            if (stop) assert.deepEqual([back, names.left], [1, undefined], `${what}: nothing after the value arrives`);
            else { assert.equal(await end, LATE, what); assert.deepEqual([back, !!names.left], [0, true], what); }
        }
});
