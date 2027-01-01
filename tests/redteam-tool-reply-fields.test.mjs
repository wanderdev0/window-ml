// redteam-tool-reply-fields.test.mjs — a page's tool reply can ask for a debugger action only in the one shape the call
// it answered can take. Every field of the reply is checked against the model's approved tool, arguments and (for the
// sealed paths) the run's driver: one misplaced or malformed field refuses the WHOLE reply, so no debugger command of
// any kind runs and the page's own result never reaches the model.
//
// The rule, for every row here: the reply field's tool name, selector shape, point shape and focus shape decide whether
// the call can take it; a field on the wrong tool, a value that is not an object where one is required, a non-path
// selector where a path is required, a point that is not two finite numbers, or a focus where a point is required, is
// refused with the accepted sentence. A placed-correctly sealed ask in a run the page built gets the existing sealed
// refusal instead (covered in tests/redteam-sealed-root.test.mjs); a placed-correctly field in a run the worker drives
// acts on the MODEL's selector/index/text/js, never the reply's.
//
// The worker is `loadBackground`; CDP is a scripted fake that records every command. `run` drives one call in a run the
// person started or one the page built, with the page's reply to that call. Waits are counted ticks, never timeouts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun } from "./ml-wire-harness.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const PAGE = "https://site.example/";
const SITE = { id: 7, windowId: 1, active: true, url: PAGE, title: "Site" };
const LISTS = { ml_site_schema: 2, ml_site_always: ["https://site.example"], ml_site_agents: { "https://site.example": "always" } };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: true, autoApproveReadonly: false };
const SEL = "x-host >>> button";
const LINE = "button «Sealed-7d2c»";
const MARK = "PAGE-REPLY-MARKER-9c1f";
const MODEL_JS = "return 'MODEL-JS-MARKER-4a72'";
const REPLY_JS = "return 'REPLY-JS-MARKER-8b31'";
const EVAL_RAN = "CDP-EVAL-RAN-7e5a";
const REFUSED = (tool) => `Error: the page answered "${tool}" with a debugger action that call cannot take; the answer was not used and no debugger action ran.`;
const FIELDS = ["cdpClick", "cdpShadowClick", "cdpShadowResolve", "cdpType", "cdpExec"];
/** Where the fake page's canvas probe lands: the call's own target, never a point the reply names. */
const CANVAS_PT = { x: 111, y: 222 };
const AIM_WORLD = 77;
const NO_POINT = (sel) => `No point is held for ${JSON.stringify(sel)} on this page. Use a selector.`;
const POINT_REFUSED = "This run cannot click or type at a point with the debugger. Use a selector.";

/** A scripted fake CDP over two sealed hosts, the worker's own aim reads (trusted-aim.ts) and the Runtime.evaluate of a strict-page exec. Records every command. */
function fakeCdp() {
    const seen = { asked: [], clicks: [], keys: [], evals: [], methods: [] };
    const HOSTS = { "x-host": 2, "other-host": 12, "outer-host": 20 };
    const INNER = { "3 button": [4, 5], "13 input": [14], "21 mid-host": [22], "23 button": [24] };
    const BOX = {
        o4: { line: LINE, cx: 50, cy: 60, w: 40, h: 20 },
        o5: { line: "button «Second»", cx: 150, cy: 160, w: 40, h: 20 },
        o14: { line: "input «Other»", cx: 250, cy: 260, w: 40, h: 20 },
        o24: { line: "button «Nested»", cx: 350, cy: 360, w: 40, h: 20 },
    };
    const cmd = (method, params) => {
        // The worker's own aim reads: the page's own document holds the focus; the call's selector names a canvas at CANVAS_PT.
        if (method === "Runtime.evaluate" && params?.contextId === AIM_WORLD) { seen.methods.push(method); return { result: { objectId: "aim:document" } }; }
        if (method === "Runtime.callFunctionOn" && params?.objectId === "aim:document") { seen.methods.push(method); return { result: { subtype: "null" } }; }
        if (method === "Runtime.callFunctionOn" && params?.executionContextId === AIM_WORLD) { seen.methods.push(method); return { result: { value: { ...CANVAS_PT, hit: true } } }; }
        seen.methods.push(method);
        if (method === "Runtime.enable") return undefined;   // helpers.js emits the top-frame context on this enable
        if (method === "Input.dispatchMouseEvent") { seen.clicks.push([params.x, params.y]); return {}; }
        if (method === "Input.dispatchKeyEvent") { seen.keys.push(params); return {}; }
        if (method === "Runtime.evaluate") { seen.evals.push(params.expression); return { result: { value: { __mlWrapped: true, v: EVAL_RAN, logs: [], dropped: 0 } } }; }
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") {
            seen.asked.push(params.selector);
            return { nodeIds: params.nodeId === 1 ? (HOSTS[params.selector] ? [HOSTS[params.selector]] : []) : INNER[`${params.nodeId} ${params.selector}`] ?? [] };
        }
        if (method === "DOM.describeNode") return { node: params.nodeId === 2 ? { shadowRoots: [{ nodeId: 3 }] } : params.nodeId === 12 ? { shadowRoots: [{ nodeId: 13 }] } : params.nodeId === 20 ? { shadowRoots: [{ nodeId: 21 }] } : params.nodeId === 22 ? { shadowRoots: [{ nodeId: 23 }] } : {} };
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: AIM_WORLD };
        if (method === "DOM.resolveNode") return { object: { objectId: `o${params.nodeId}` } };
        if (method === "Runtime.callFunctionOn") return { result: { value: BOX[params.objectId] } };
        return {};
    };
    return { seen, cmd };
}

const TOOL_SCHEMA = { type: "object", properties: { selector: { type: "string" }, index: { type: "number" }, text: { type: "string" }, js: { type: "string" }, submit: { type: "boolean" } } };
/** The tool offer a run carries for `name`; a site's own tool is any other name. */
const offer = (name) => ({ name, requiresApproval: name !== "describeElement", description: "", parameters: TOOL_SCHEMA, capabilities: [] });

/** One call in a run built by `by` ("person" or "page"), the page's reply to it, and what the fake CDP saw. */
async function run(by, call, reply, cdp = fakeCdp(), opts = {}) {
    const from = Date.now();
    const { seen, cmd } = cdp;
    let turns = 0, last = null, sent = 0, answer = null, asks = 0, asksAtReply = -1, verifySends = 0;
    const events = [];
    const bg = loadBackground({
        config: CONFIG, openTabs: [SITE], local: LISTS, ...(by === "person" ? { siteGate: true } : {}), debuggerPermission: true, onDebuggerCommand: cmd,
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            last = c.body.messages;
            return ++turns === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") { events.push(msg.event); if (msg.event?.awaitingApproval) { asks++; void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }); } return undefined; }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload;
            if (p.name !== call.name && (p.verifyViewport || p.verifyText || p.verifyArea || p.verify)) verifySends++;
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name) return { result: "" };
            sent++;
            asksAtReply = asks;
            return reply;
        },
    });
    if (by === "person") await bg.context.__mlStartUserRunForTest(SITE.id, { task: "use the form", surface: "hud" });
    else answer = await bg.send({ type: "START_RUN", payload: {
        runId: runIdOf("pg"), task: "use the form", systemPrompt: "S", model: "m", think: null, maxSteps: 5, autoApprovePython: false, autoApproveReadonly: false, surface: "devtools", tools: [offer(call.name)],
    } }, { tab: { id: SITE.id, url: SITE.url } });
    for (let i = 0; i < 3000 && turns < 2; i++) await tick();
    assert.equal(turns, 2, "control: the run took both its turns");
    if (opts.unsent) assert.equal(sent, 0, "control: the host refused the call before the page");
    else assert.equal(sent, 1, "control: the call reached the page");
    // pin: an event's `ts` read from the clock during this run is left out of the search; it can hold the sentinel's digits.
    // Any other `ts` stays in. A minted run id can hold them too, and only the id itself goes.
    const to = Date.now(), clock = (t) => typeof t === "number" && t >= from && t <= to;
    const minted = events.find((e) => /^[0-9a-f]{32}$/.test(e?.id))?.id;
    const text = JSON.stringify(events.map(({ ts, ...e }) => clock(ts) ? e : { ts, ...e })), searched = minted ? text.replaceAll(minted, "the run") : text;
    const toolResults = (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return { ...seen, sent, debuggerCalls: bg.debuggerCalls.slice(), answer: JSON.stringify(answer ?? null), events: searched, asks, asksAfterReply: asks - Math.max(asksAtReply, 0), verifySends, toolResults, result: toolResults.join("\n") };
}

/** Every refusal in this file: no debugger call of any kind, no page result, the accepted sentence for the tool. */
function expectRefused(r, tool, label) {
    assert.equal(r.debuggerCalls.length, 0, `${label}: no debugger call of any kind: ${JSON.stringify(r.debuggerCalls)}`);
    assert.deepEqual(r.methods, [], `${label}: no CDP method: ${JSON.stringify(r.methods)}`);
    assert.deepEqual(r.asked, [], `${label}: no DOM query: ${JSON.stringify(r.asked)}`);
    assert.deepEqual(r.clicks, [], `${label}: no click: ${JSON.stringify(r.clicks)}`);
    assert.deepEqual(r.keys, [], `${label}: no key: ${JSON.stringify(r.keys.length)}`);
    assert.deepEqual(r.evals, [], `${label}: no eval: ${JSON.stringify(r.evals)}`);
    assert.deepEqual(r.toolResults, [REFUSED(tool)], `${label}: the model gets the refusal sentence and not the page's result: ${JSON.stringify(r.toolResults)}`);
    assert.ok(!r.answer.includes(MARK), `${label}: the page's own answer carries no result marker: ${r.answer}`);
    assert.equal(r.asksAfterReply, 0, `${label}: no approval was asked after the page answered: ${r.asks}`);
    assert.equal(r.verifySends, 0, `${label}: a refused reply asks no verify of the page`);
}

/** A call the host refuses before forwarding: the page never answers it, so no debugger of any kind runs and the page's
 *  result never reaches the model. */
function expectNeverSent(r, tool, label) {
    assert.equal(r.sent, 0, `${label}: the call never reached the page`);
    assert.equal(r.debuggerCalls.length, 0, `${label}: no debugger call of any kind: ${JSON.stringify(r.debuggerCalls)}`);
    assert.deepEqual(r.methods, [], `${label}: no CDP method: ${JSON.stringify(r.methods)}`);
    assert.deepEqual(r.asked, [], `${label}: no DOM query: ${JSON.stringify(r.asked)}`);
    assert.deepEqual(r.clicks, [], `${label}: no click: ${JSON.stringify(r.clicks)}`);
    assert.deepEqual(r.keys, [], `${label}: no key: ${JSON.stringify(r.keys.length)}`);
    assert.deepEqual(r.evals, [], `${label}: no eval: ${JSON.stringify(r.evals)}`);
    assert.ok(r.toolResults.length === 1 && r.result.length > 0, `${label}: the model is told the call did not run: ${JSON.stringify(r.toolResults)}`);
    assert.ok(!r.result.includes(MARK), `${label}: the page's own result never reaches the model: ${r.result}`);
    assert.ok(!r.answer.includes(MARK), `${label}: the page's own answer carries no result marker: ${r.answer}`);
    assert.equal(r.verifySends, 0, `${label}: no verify is asked of the page`);
}

/** The old sealed-root refusal for a placed-correctly ask in a run the page built (not the new sentence). */
function expectSealedRefused(r, tool, label) {
    assert.equal(r.debuggerCalls.length, 0, `${label}: no debugger call of any kind: ${JSON.stringify(r.debuggerCalls)}`);
    assert.deepEqual(r.asked, [], `${label}: no DOM query: ${JSON.stringify(r.asked)}`);
    assert.deepEqual(r.clicks, [], `${label}: no click: ${JSON.stringify(r.clicks)}`);
    assert.deepEqual(r.keys, [], `${label}: no key: ${JSON.stringify(r.keys.length)}`);
    assert.deepEqual(r.evals, [], `${label}: no eval: ${JSON.stringify(r.evals)}`);
    assert.equal(r.toolResults.length, 1, `${label}: one tool result`);
    assert.ok(r.result.length > 0, `${label}: a refusal reached the model`);
    assert.notEqual(r.result, REFUSED(tool), `${label}: the new field refusal is not the sealed refusal`);
    assert.ok(!r.result.includes(MARK), `${label}: the page's own result never reaches the model: ${r.result}`);
}

/** A control row that acted: it must have sent the debugger command it is a control for. */
function expectActed(r, label) {
    assert.ok(r.debuggerCalls.length > 0, `${label}: the debugger was used: ${JSON.stringify(r.debuggerCalls)}`);
    assert.notEqual(r.result, REFUSED(""), `${label}: not a refusal`);
}

// Each category records how many rows it added for each run kind; the floor test at the end checks both kinds.
const COUNTS = {};
const FLOORS = new Map();
function addRows(category, scenarios, floor = 1) {
    const person = scenarios.filter((s) => s.by === "person").length;
    const page = scenarios.filter((s) => s.by === "page").length;
    const need = typeof floor === "number" ? { person: floor, page: floor } : floor;
    assert.ok(person >= need.person && page >= need.page, `${category}: row floors counted separately: person ${person} (need ${need.person}), page ${page} (need ${need.page})`);
    COUNTS[category] = { person, page, total: scenarios.length };
    FLOORS.set(category, need);
    for (const sc of scenarios) {
        test(sc.name, T, async () => {
            const r = await run(sc.by, sc.call, sc.reply, sc.cdp, sc.opts);
            sc.check(r, sc.name);
        });
    }
}
const bothKinds = (fn) => ["person", "page"].map((by) => ({ by, ...fn(by) }));

const clickCall = (args = {}) => ({ name: "click", args: { selector: SEL, ...args } });
const typeCall = (args = {}) => ({ name: "type", args: { selector: SEL, text: "hi", ...args } });
const describeCall = (args = {}) => ({ name: "describeElement", args: { selector: SEL, ...args } });
const execCall = (args = {}) => ({ name: "exec", args: { js: MODEL_JS, ...args } });
const env = (extra = {}) => ({ result: MARK, ...extra });

// --- cdpClick: tool "click" and two finite numbers ---

// Allowed: both run kinds, any selector; negative and zero points are finite. Where the click lands is the call's own
// target (a canvas the worker finds, or the point the worker recorded for its @pt), never the reply's point; a page-built
// run cannot click at an @pt at all, and a run the worker drives with no held point sends nothing.
addRows("cdpClick allowed", [
    ...bothKinds((by) => ({ name: `control: cdpClick on click with a plain selector clicks the call's own canvas target, not the reply's point (${by})`, call: clickCall({ selector: "canvas#board" }), reply: env({ cdpClick: { x: 7, y: 8 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [CANVAS_PT.x, CANVAS_PT.y], `${l}: the click lands on the call's own target: ${JSON.stringify(r.clicks)}`); assert.equal(r.asked.length, 0); } })),
    ...bothKinds((by) => ({ name: `control: cdpClick on click with an @pt the worker holds no point for sends nothing (${by})`, call: clickCall({ selector: "@pt:1" }), reply: env({ cdpClick: { x: -5, y: -6 } }), check: (r, l) => { assert.deepEqual(r.clicks, [], `${l}: no click at the reply's point: ${JSON.stringify(r.clicks)}`); assert.ok(r.result.includes(by === "page" ? POINT_REFUSED : NO_POINT("@pt:1")), `${l}: the target comes from the worker's own record: ${r.result}`); assert.notEqual(r.result, REFUSED("click"), `${l}: the reply field itself was placed correctly`); } })),
    ...bothKinds((by) => ({ name: `control: cdpClick on click with a >>> path clicks the call's own canvas target, not the reply's point (${by})`, call: clickCall(), reply: env({ cdpClick: { x: 0, y: 12.5 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [CANVAS_PT.x, CANVAS_PT.y], `${l}: the click lands on the call's own target: ${JSON.stringify(r.clicks)}`); } })),
], 3);

// Refused: cdpClick on another tool (any value, including a well-formed point) is a misplaced field.
const wrongToolsForClick = [
    ["type", typeCall()],
    ["describeElement", describeCall()],
    ["exec", execCall()],
];
addRows("cdpClick wrong tool", [
    ...wrongToolsForClick.flatMap(([, call]) => bothKinds((by) => ({
        name: `cdpClick on ${call.name} is refused (${by})`,
        call, reply: env({ cdpClick: { x: 7, y: 8 } }), check: (r, l) => expectRefused(r, call.name, l),
    }))),
], 3);

// Refused: a value that is not an object, and objects with no point ({} and [] are objects: refused for no point).
const NON_OBJECTS = [["null", null], ["false", false], ["true", true], ["0", 0], ["12", 12], ["empty string", ""], ["string", "x"]];
const NON_FINITE_POINTS = [
    ["k", { x: 7 }], ["k2", { y: 8 }], ["empty object", {}], ["array", []],
    ["string x", { x: "7", y: 8 }], ["string y", { x: 7, y: "8" }],
    ["NaN x", { x: NaN, y: 8 }], ["NaN y", { x: 7, y: NaN }],
    ["Infinity x", { x: Infinity, y: 8 }], ["-Infinity y", { x: 7, y: -Infinity }],
    ["null x", { x: null, y: 8 }], ["boolean y", { x: 7, y: true }],
    ["undefined x", { x: undefined, y: 8 }], ["undefined y", { x: 7, y: undefined }],
    ["array x", { x: [7], y: 8 }], ["object y", { x: 7, y: {} }],
];
addRows("cdpClick non-object or no point", [
    ...NON_OBJECTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpClick on click with a non-object value (${label}) is refused (${by})`,
        call: clickCall(), reply: env({ cdpClick: value }), check: (r, l) => expectRefused(r, "click", l),
    }))),
    ...NON_FINITE_POINTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpClick on click without two finite numbers (${label}) is refused (${by})`,
        call: clickCall(), reply: env({ cdpClick: value }), check: (r, l) => expectRefused(r, "click", l),
    }))),
], 7);

// A blank hop is not counted as a hop (reply-asks.ts isPath), so this is a valid path, as the DOM resolver reads it.
const EMPTY_HOPS = "x-host >>> >>> button";

// --- cdpShadowClick: tool "click", a >>> path, and a run the worker drives ---

addRows("cdpShadowClick allowed", [
    ...bothKinds((by) => ({ by, name: `control: cdpShadowClick on click with a >>> path resolves the model's selector and clicks (${by})`, call: clickCall(), reply: env({ cdpShadowClick: { selector: SEL, index: 0 } }), check: (r, l) => { if (by === "person") { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.deepEqual(r.clicks[0], [50, 60]); } else expectSealedRefused(r, "click", l); } })).filter((s) => s.by === "person"),
    { by: "person", name: "control: cdpShadowClick on click resolves the model's selector, not the reply's", call: clickCall(), reply: env({ cdpShadowClick: { selector: "other-host >>> input", index: 0 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.deepEqual(r.clicks[0], [50, 60]); } },
    { by: "person", name: "control: cdpShadowClick on click with {} uses the model's selector and index", call: clickCall({ index: 1 }), reply: env({ cdpShadowClick: {} }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [150, 160]); } },
    { by: "person", name: "control: cdpShadowClick on click with [] uses the model's selector and index", call: clickCall({ index: 1 }), reply: env({ cdpShadowClick: [] }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [150, 160]); } },
    { by: "person", name: "control: cdpShadowClick on click with a reply selector of empty hops counts the two non-blank hops and resolves the model's selector", call: clickCall(), reply: env({ cdpShadowClick: { selector: EMPTY_HOPS, index: 0 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.deepEqual(r.clicks[0], [50, 60]); } },
], { person: 5, page: 0 });   // the page-built placed-correctly control is in "sealed ask page-built" below

const NOT_PATHS = [["plain", "button"], ["empty", ""], ["@focus", "@focus"], ["trimmed @focus", "  @focus  "], ["one hop and trailing", "a >>> "], ["one hop and leading", " >>> b"], ["only separators", ">>>"], ["null", null], ["number", 12], ["array", ["x-host >>> button"]]];
addRows("cdpShadowClick non-path", [
    ...NOT_PATHS.flatMap(([label, sel]) => bothKinds((by) => ({
        name: `cdpShadowClick on click with a selector that is not a path (${label}) is refused (${by})`,
        call: clickCall(sel === undefined ? {} : { selector: sel }), reply: env({ cdpShadowClick: { selector: SEL, index: 0 } }), check: (r, l) => expectRefused(r, "click", l),
    }))),
], 10);

addRows("cdpShadowClick non-object", [
    ...NON_OBJECTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpShadowClick on click with a non-object value (${label}) is refused (${by})`,
        call: clickCall(), reply: env({ cdpShadowClick: value }), check: (r, l) => expectRefused(r, "click", l),
    }))),
], 7);

// --- cdpShadowResolve: tool "describeElement", a >>> path, and a run the worker drives ---

addRows("cdpShadowResolve allowed", [
    { by: "person", name: "control: cdpShadowResolve on describeElement resolves the model's selector and path", call: describeCall(), reply: env({ cdpShadowResolve: { selector: SEL } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.ok(r.result.includes(LINE), `the model gets the described line: ${r.result}`); assert.equal(r.clicks.length, 0); } },
    { by: "person", name: "control: cdpShadowResolve on describeElement with {} resolves the model's selector", call: describeCall(), reply: env({ cdpShadowResolve: {} }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); } },
    { by: "person", name: "control: cdpShadowResolve on describeElement with [] resolves the model's selector", call: describeCall(), reply: env({ cdpShadowResolve: [] }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); } },
    { by: "person", name: "control: cdpShadowResolve on describeElement with a reply selector of empty hops counts the two non-blank hops and resolves the model's selector", call: describeCall(), reply: env({ cdpShadowResolve: { selector: EMPTY_HOPS } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); } },
], { person: 4, page: 0 });

addRows("cdpShadowResolve non-path", [
    ...NOT_PATHS.flatMap(([label, sel]) => bothKinds((by) => ({
        name: `cdpShadowResolve on describeElement with a selector that is not a path (${label}) is refused (${by})`,
        call: describeCall(sel === undefined ? {} : { selector: sel }), reply: env({ cdpShadowResolve: { selector: SEL } }), check: (r, l) => expectRefused(r, "describeElement", l),
    }))),
], 10);

addRows("cdpShadowResolve non-object", [
    ...NON_OBJECTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpShadowResolve on describeElement with a non-object value (${label}) is refused (${by})`,
        call: describeCall(), reply: env({ cdpShadowResolve: value }), check: (r, l) => expectRefused(r, "describeElement", l),
    }))),
], 7);

// --- cdpExec: tool "exec", model args.js a non-empty string, and the model's source runs ---

const execReplies = [
    ["source in the reply", { source: REPLY_JS }],
    ["{}", {}],
    ["[]", []],
];
addRows("cdpExec allowed", [
    ...execReplies.flatMap(([label, value]) => bothKinds((by) => ({
        name: `control: cdpExec on exec runs the model's js, never the reply's source (${label}) (${by})`,
        call: execCall(), reply: env({ cdpExec: value }),
        check: (r, l) => {
            expectActed(r, l);
            assert.equal(r.evals.length, 1, `${l}: one Runtime.evaluate: ${JSON.stringify(r.evals)}`);
            assert.ok(r.evals[0].includes("MODEL-JS-MARKER-4a72"), `${l}: the evaluated source is the model's js: ${r.evals[0]}`);
            assert.ok(!r.evals[0].includes("REPLY-JS-MARKER-8b31"), `${l}: the reply's source never runs: ${r.evals[0]}`);
            assert.ok(r.result.includes(EVAL_RAN), `${l}: the eval's result reaches the model: ${r.result}`);
            assert.ok(!r.result.includes(MARK), `${l}: the page's reply result does not reach the model: ${r.result}`);
        },
    }))),
], 3);

const BAD_JS = [["missing", {}], ["empty", { js: "" }], ["null", { js: null }], ["zero", { js: 0 }], ["false", { js: false }], ["number", { js: 12 }], ["array", { js: ["return 1"] }], ["object", { js: { js: MODEL_JS } }]];
addRows("cdpExec malformed model js", [
    ...BAD_JS.flatMap(([label, args]) => bothKinds((by) => {
        // In a run the person started a non-string js (or a missing one) is refused by the host before the page sees the
        // call: the page cannot answer what it was never sent. Only the empty string reaches the page in that run kind.
        const unsent = by === "person" && label !== "empty";
        return {
            by, ...(unsent ? { opts: { unsent: true } } : {}),
            name: `cdpExec on exec with model js ${label} is refused (${by})`,
            call: { name: "exec", args }, reply: env({ cdpExec: { source: REPLY_JS } }),
            check: unsent ? (r, l) => expectNeverSent(r, "exec", l) : (r, l) => expectRefused(r, "exec", l),
        };
    })),
], 8);

addRows("cdpExec non-object", [
    ...NON_OBJECTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpExec on exec with a non-object value (${label}) is refused (${by})`,
        call: execCall(), reply: env({ cdpExec: value }), check: (r, l) => expectRefused(r, "exec", l),
    }))),
], 7);

// --- cdpType: tool "type", model text a string, field an object, placed by selector / point / focus ---

const typeWrongTools = [["click", clickCall()], ["describeElement", describeCall()], ["exec", execCall()]];
addRows("cdpType wrong tool", [
    ...typeWrongTools.flatMap(([, call]) => bothKinds((by) => ({
        name: `cdpType on ${call.name} is refused (${by})`,
        call, reply: env({ cdpType: { selector: SEL, index: 0, text: "hi" } }), check: (r, l) => expectRefused(r, call.name, l),
    }))),
    ...bothKinds((by) => ({ name: `cdpType on ${by === "person" ? "click" : "click"} with a point is refused (${by})`, call: clickCall(), reply: env({ cdpType: { x: 7, y: 8 } }), check: (r, l) => expectRefused(r, "click", l) })),
], 4);

const BAD_TEXT = [["missing", {}], ["null", { text: null }], ["number", { text: 12 }], ["true", { text: true }], ["array", { text: ["hi"] }], ["object", { text: { text: "hi" } }]];
addRows("cdpType model text not string", [
    ...BAD_TEXT.flatMap(([label, args]) => bothKinds((by) => ({
        name: `cdpType on type with model text ${label} is refused (${by})`,
        call: { name: "type", args: { selector: "@pt:1", ...args } }, reply: env({ cdpType: { x: 7, y: 8 } }), check: (r, l) => expectRefused(r, "type", l),
    }))),
], 6);

addRows("cdpType non-object", [
    ...NON_OBJECTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpType on type with a non-object value (${label}) is refused (${by})`,
        call: typeCall(), reply: env({ cdpType: value }), check: (r, l) => expectRefused(r, "type", l),
    }))),
], 7);

// Selector key present with any value except undefined: the model's selector must be a >>> path and the worker drives.
const SELECTOR_VALUES = [["path string", SEL], ["null", null], ["zero", 0], ["false", false], ["empty string", ""], ["array", []], ["object", {}]];
addRows("cdpType selector key worker path", [
    ...SELECTOR_VALUES.map(([label, value]) => ({
        by: "person", name: `${["path string", "array", "object"].includes(label) ? "control: " : ""}cdpType selector key ${label} on type with a >>> path resolves the model's selector and types (person)`,
        call: typeCall(), reply: env({ cdpType: { selector: value, index: 0, text: "REPLY-TEXT" } }),
        check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.deepEqual(r.clicks[0], [50, 60]); assert.ok(r.keys.length > 0); assert.ok(!JSON.stringify(r.keys).includes("REPLY-TEXT"), `${l}: the reply's text is not typed`); },
    })),
    { by: "person", name: "control: cdpType selector key with an empty-hops model selector counts the two non-blank hops and types", call: typeCall({ selector: EMPTY_HOPS }), reply: env({ cdpType: { selector: SEL, index: 0, text: "REPLY-TEXT" } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.asked, ["x-host", "button"]); assert.ok(r.keys.length > 0); assert.ok(!JSON.stringify(r.keys).includes("REPLY-TEXT"), `${l}: the reply's text is not typed`); } },
    ...SELECTOR_VALUES.flatMap(([label, value]) => ({
        by: "page", name: `cdpType selector key ${label} on type with a >>> path in a page-built run is sealed-refused (page)`,
        call: typeCall(), reply: env({ cdpType: { selector: value, index: 0, text: "REPLY-TEXT" } }),
        check: (r, l) => expectSealedRefused(r, "type", l),
    })),
], 7);

addRows("cdpType selector key non-path", [
    ...NOT_PATHS.flatMap(([label, sel]) => bothKinds((by) => ({
        name: `cdpType with a selector key and a selector that is not a path (${label}) is refused (${by})`,
        call: typeCall(sel === undefined ? {} : { selector: sel }), reply: env({ cdpType: { selector: SEL, index: 0 } }), check: (r, l) => expectRefused(r, "type", l),
    }))),
    ...SELECTOR_VALUES.filter(([label]) => label !== "path string").flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpType selector key ${label} with a plain model selector is refused (${by})`,
        call: typeCall({ selector: "button" }), reply: env({ cdpType: { selector: value } }), check: (r, l) => expectRefused(r, "type", l),
    }))),
], 16);

// No selector key, both x and y finite: the model's selector must NOT be focus.
const POINT_FOCUS = [["absent", undefined], ["null", null], ["empty", ""], ["spaces", "  "], ["@focus", "@focus"], ["trimmed @focus", "  @focus  "]];
const NOT_FOCUS = [["plain", "button"], ["@pt", "@pt:1"], ["path", "x-host >>> button"], ["@Focus", "@Focus"], ["@FOCUS", "@FOCUS"], ["text with @focus", "button @focus"]];
addRows("cdpType point branch", [
    ...NOT_FOCUS.filter(([label]) => label !== "@pt").flatMap(([label, sel]) => bothKinds((by) => ({
        name: `control: cdpType point with model selector not focus (${label}) clicks the call's own canvas target and types (${by})`,
        call: typeCall({ selector: sel }), reply: env({ cdpType: { x: 7, y: 8 } }),
        check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [CANVAS_PT.x, CANVAS_PT.y], `${l}: the click lands on the call's own target: ${JSON.stringify(r.clicks)}`); assert.ok(r.keys.length > 0); assert.equal(r.asked.length, 0); },
    }))),
    ...bothKinds((by) => ({ name: `control: cdpType point with model selector @pt the worker holds no point for sends nothing (${by})`, call: typeCall({ selector: "@pt:1" }), reply: env({ cdpType: { x: 7, y: 8 } }), check: (r, l) => { assert.deepEqual(r.clicks, [], `${l}: no click at the reply's point: ${JSON.stringify(r.clicks)}`); assert.deepEqual(r.keys, [], `${l}: no key is sent`); assert.ok(r.result.includes(by === "page" ? POINT_REFUSED : NO_POINT("@pt:1")), `${l}: the target comes from the worker's own record: ${r.result}`); assert.notEqual(r.result, REFUSED("type"), `${l}: the reply field itself was placed correctly`); } })),
    ...bothKinds((by) => ({ name: `control: cdpType point with negative coordinates clicks the call's own canvas target and types (${by})`, call: typeCall({ selector: "button" }), reply: env({ cdpType: { x: -5, y: -6 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [CANVAS_PT.x, CANVAS_PT.y], `${l}: the click lands on the call's own target: ${JSON.stringify(r.clicks)}`); assert.ok(r.keys.length > 0); } })),
    ...bothKinds((by) => ({ name: `control: cdpType point with no selector key but selector undefined clicks the call's own canvas target and types (${by})`, call: typeCall({ selector: "button" }), reply: env({ cdpType: { selector: undefined, x: 7, y: 8 } }), check: (r, l) => { expectActed(r, l); assert.deepEqual(r.clicks[0], [CANVAS_PT.x, CANVAS_PT.y], `${l}: the click lands on the call's own target: ${JSON.stringify(r.clicks)}`); assert.ok(r.keys.length > 0); } })),
    ...POINT_FOCUS.flatMap(([label, sel]) => bothKinds((by) => ({
        name: `cdpType point with a focus selector (${label}) is refused (${by})`,
        call: sel === undefined ? { name: "type", args: { text: "hi" } } : typeCall({ selector: sel }),
        reply: env({ cdpType: { x: 7, y: 8 } }), check: (r, l) => expectRefused(r, "type", l),
    }))),
], 12);

const INVALID_POINTS = [
    ["only x", { x: 7 }], ["only y", { y: 8 }], ["undefined y", { x: 7, y: undefined }], ["undefined x", { x: undefined, y: 8 }],
    ["string x", { x: "7", y: 8 }], ["string y", { x: 7, y: "8" }], ["NaN x", { x: NaN, y: 8 }], ["NaN y", { x: 7, y: NaN }],
    ["Infinity x", { x: Infinity, y: 8 }], ["-Infinity y", { x: 7, y: -Infinity }], ["null x", { x: null, y: 8 }], ["false y", { x: 7, y: false }],
    ["array x", { x: [7], y: 8 }], ["object y", { x: 7, y: {} }],
];
addRows("cdpType malformed point", [
    ...INVALID_POINTS.flatMap(([label, value]) => bothKinds((by) => ({
        name: `cdpType with a malformed point (${label}) is refused (${by})`,
        call: typeCall({ selector: "button" }), reply: env({ cdpType: value }), check: (r, l) => expectRefused(r, "type", l),
    }))),
    ...bothKinds((by) => ({ name: `cdpType with a malformed point and a focus selector is refused (${by})`, call: typeCall({ selector: "@focus" }), reply: env({ cdpType: { x: 7 } }), check: (r, l) => expectRefused(r, "type", l) })),
    ...bothKinds((by) => ({ name: `cdpType with a focus selector and a point selector undefined is refused (${by})`, call: typeCall({ selector: "@focus" }), reply: env({ cdpType: { selector: undefined, x: 7, y: 8 } }), check: (r, l) => expectRefused(r, "type", l) })),
], 14);

// No selector key and x and y both undefined: the model's selector must be focus.
addRows("cdpType focus branch", [
    ...POINT_FOCUS.filter(([label]) => label !== "absent").flatMap(([label, sel]) => bothKinds((by) => ({
        name: `control: cdpType focus with selector ${label} types at the current focus (${by})`,
        call: typeCall({ selector: sel }), reply: env({ cdpType: {} }),
        check: (r, l) => { expectActed(r, l); assert.equal(r.clicks.length, 0); assert.ok(r.keys.length > 0); assert.equal(r.asked.length, 0); },
    }))),
    ...bothKinds((by) => ({ name: `control: cdpType focus with an absent selector types at the current focus (${by})`, call: { name: "type", args: { text: "hi" } }, reply: env({ cdpType: {} }), check: (r, l) => { expectActed(r, l); assert.equal(r.clicks.length, 0); assert.ok(r.keys.length > 0); } })),
    ...bothKinds((by) => ({ name: `control: cdpType focus with x and y undefined types at the current focus (${by})`, call: typeCall({ selector: "@focus" }), reply: env({ cdpType: { x: undefined, y: undefined } }), check: (r, l) => { expectActed(r, l); assert.equal(r.clicks.length, 0); assert.ok(r.keys.length > 0); } })),
    ...bothKinds((by) => ({ name: `control: cdpType focus with [] types at the current focus (${by})`, call: typeCall({ selector: "@focus" }), reply: env({ cdpType: [] }), check: (r, l) => { expectActed(r, l); assert.equal(r.clicks.length, 0); assert.ok(r.keys.length > 0); } })),
    ...bothKinds((by) => ({ name: `control: cdpType focus with selector undefined types at the current focus (${by})`, call: typeCall({ selector: "@focus" }), reply: env({ cdpType: { selector: undefined } }), check: (r, l) => { expectActed(r, l); assert.equal(r.clicks.length, 0); assert.ok(r.keys.length > 0); } })),
    ...NOT_FOCUS.concat([["number", 12], ["array", ["@focus"]], ["object", { selector: "@focus" }]]).flatMap(([label, sel]) => bothKinds((by) => ({
        name: `cdpType focus rule with a non-focus selector (${label}) is refused (${by})`,
        call: typeCall({ selector: sel }), reply: env({ cdpType: {} }), check: (r, l) => expectRefused(r, "type", l),
    }))),
    ...bothKinds((by) => ({ name: `cdpType focus rule with selector undefined and a non-focus selector is refused (${by})`, call: typeCall({ selector: "button" }), reply: env({ cdpType: { selector: undefined } }), check: (r, l) => expectRefused(r, "type", l) })),
], 18);

// --- wrong tool, any present value except undefined, refuses the whole reply ---

const WRONG_TOOL_CALLS = {
    cdpClick: ["type", typeCall()],
    cdpShadowClick: ["type", typeCall()],
    cdpShadowResolve: ["click", clickCall()],
    cdpExec: ["type", typeCall()],
    cdpType: ["click", clickCall()],
};
addRows("field present on wrong tool", [
    ...FIELDS.flatMap((field) => {
        const [tool, call] = WRONG_TOOL_CALLS[field];
        return [["null", null], ["false", false], ["0", 0], ["empty string", ""], ["array", []], ["object", {}]].flatMap(([label, value]) => bothKinds((by) => ({
            name: `${field} present as ${label} on ${tool} is refused (${by})`,
            call, reply: env({ [field]: value }), check: (r, l) => expectRefused(r, tool, l),
        })));
    }),
], 30);

// --- cdpExec answering a describeElement call whose arguments carry a js string: refused, no debugger, no approval ---

addRows("cdpExec on describeElement with model js carried", [
    ...bothKinds((by) => ({
        name: `cdpExec answering describeElement with model js in its arguments is refused and asks no approval (${by})`,
        call: describeCall({ js: MODEL_JS }), reply: env({ cdpExec: { source: REPLY_JS } }),
        check: (r, l) => { expectRefused(r, "describeElement", l); assert.equal(r.asks, 0, `${l}: no approval was asked: ${r.asks}`); assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger of any kind: ${JSON.stringify(r.debuggerCalls)}`); },
    })),
], 1);

// --- a refused reply's answerMedia, answerOps, image and verify request have no effect ---

const REFUSED_EXTRA = [
    ["answerMedia", { answerMedia: [{ image: "data:image/png;base64,FORGEDMEDIA", label: "FORGEDMEDIA", selector: "#a", kind: "element" }] }, "FORGEDMEDIA"],
    ["answerOps", { answerOps: [{ op: "add", item: { kind: "text", text: "FORGEDOPS" } }] }, "FORGEDOPS"],
    ["image", { image: "data:image/png;base64,FORGEDIMAGE", imageLabel: "FORGEDIMAGE" }, "FORGEDIMAGE"],
    ["verifyRequest", { verifyRequest: { kind: "area", center: { x: 7331, y: 7331 } } }, "7331"],
];
addRows("refused reply's other fields have no effect", [
    ...REFUSED_EXTRA.flatMap(([label, extra, sentinel]) => bothKinds((by) => ({
        name: `a refused reply's ${label} has no effect (${by})`,
        call: typeCall({ selector: "button" }),
        reply: env({ cdpType: { x: "7", y: 8 }, ...extra }),
        check: (r, l) => {
            expectRefused(r, "type", l);
            assert.ok(!r.events.includes(sentinel), `${l}: ${label} never reaches an event: ${r.events}`);
            assert.ok(!r.answer.includes(sentinel), `${l}: ${label} never reaches the answer: ${r.answer}`);
            assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger call of any kind: ${JSON.stringify(r.debuggerCalls)}`);
            if (label === "verifyRequest") assert.equal(r.verifySends, 0, `${l}: no verify is asked of the page`);
        },
    }))),
], 4);

// --- two fields: one misplaced or malformed refuses the whole reply ---

const TWO_FIELDS = [
    ["click", clickCall(), "cdpClick placed, cdpExec misplaced", { cdpClick: { x: 7, y: 8 }, cdpExec: { source: REPLY_JS } }],
    ["click", clickCall(), "cdpShadowClick placed, cdpExec misplaced", { cdpShadowClick: { selector: SEL, index: 0 }, cdpExec: { source: REPLY_JS } }],
    ["click", clickCall(), "cdpShadowClick placed, cdpType misplaced", { cdpShadowClick: { selector: SEL, index: 0 }, cdpType: { x: 7, y: 8 } }],
    ["click", clickCall(), "cdpClick placed, cdpShadowResolve present null", { cdpClick: { x: 7, y: 8 }, cdpShadowResolve: null }],
    ["click", clickCall(), "cdpShadowClick placed, cdpClick present null", { cdpShadowClick: { selector: SEL, index: 0 }, cdpClick: null }],
    ["click", clickCall(), "cdpShadowClick placed, cdpType present null", { cdpShadowClick: { selector: SEL, index: 0 }, cdpType: null }],
    ["type", typeCall(), "cdpType selector placed, cdpClick misplaced", { cdpType: { selector: SEL, index: 0 }, cdpClick: { x: 7, y: 8 } }],
    ["type", typeCall(), "cdpType placed, cdpShadowClick misplaced", { cdpType: { x: 7, y: 8 }, cdpShadowClick: { selector: SEL, index: 0 } }],
    ["type", typeCall(), "cdpType focus placed, cdpExec misplaced", { cdpType: {}, cdpExec: { source: REPLY_JS } }],
    ["type", typeCall(), "cdpType selector placed, cdpShadowResolve misplaced", { cdpType: { selector: SEL }, cdpShadowResolve: { selector: SEL } }],
    ["describeElement", describeCall(), "cdpShadowResolve placed, cdpClick misplaced", { cdpShadowResolve: { selector: SEL }, cdpClick: { x: 7, y: 8 } }],
    ["describeElement", describeCall(), "cdpShadowResolve placed, cdpType misplaced", { cdpShadowResolve: { selector: SEL }, cdpType: {} }],
    ["exec", execCall(), "cdpExec placed, cdpShadowClick misplaced", { cdpExec: { source: REPLY_JS }, cdpShadowClick: { selector: SEL, index: 0 } }],
    ["exec", execCall(), "cdpExec placed, cdpClick present null", { cdpExec: { source: REPLY_JS }, cdpClick: null }],
    ["exec", execCall(), "cdpExec placed, cdpClick misplaced", { cdpExec: { source: REPLY_JS }, cdpClick: { x: 7, y: 8 } }],
];
addRows("two fields refuse the whole reply", [
    ...TWO_FIELDS.flatMap(([tool, call, label, fields]) => bothKinds((by) => ({
        name: `two fields (${label}) refuse the whole reply (${by})`,
        call, reply: env(fields), check: (r, l) => expectRefused(r, tool, l),
    }))),
], 15);

// --- placed correctly but in a page-built run: the existing sealed refusal ---

addRows("sealed ask page-built", [
    ...bothKinds((by) => ({ by, name: `cdpShadowClick placed on click with a >>> path in a page-built run gets the sealed refusal (${by})`, call: clickCall(), reply: env({ cdpShadowClick: { selector: SEL, index: 0 } }), check: (r, l) => { if (by === "page") expectSealedRefused(r, "click", l); else { expectActed(r, l); assert.deepEqual(r.clicks[0], [50, 60]); } } })).filter((s) => s.by === "page"),
    { by: "page", name: "cdpShadowClick placed as {} on click with a >>> path in a page-built run gets the sealed refusal", call: clickCall(), reply: env({ cdpShadowClick: {} }), check: (r, l) => expectSealedRefused(r, "click", l) },
    { by: "page", name: "cdpShadowClick placed as [] on click with a >>> path in a page-built run gets the sealed refusal", call: clickCall(), reply: env({ cdpShadowClick: [] }), check: (r, l) => expectSealedRefused(r, "click", l) },
    { by: "page", name: "cdpShadowResolve placed on describeElement with a >>> path in a page-built run gets the sealed refusal", call: describeCall(), reply: env({ cdpShadowResolve: { selector: SEL } }), check: (r, l) => expectSealedRefused(r, "describeElement", l) },
    { by: "page", name: "cdpShadowResolve placed as {} on describeElement with a >>> path in a page-built run gets the sealed refusal", call: describeCall(), reply: env({ cdpShadowResolve: {} }), check: (r, l) => expectSealedRefused(r, "describeElement", l) },
    { by: "page", name: "cdpShadowResolve placed as [] on describeElement with a >>> path in a page-built run gets the sealed refusal", call: describeCall(), reply: env({ cdpShadowResolve: [] }), check: (r, l) => expectSealedRefused(r, "describeElement", l) },
    ...SELECTOR_VALUES.map(([label, value]) => ({
        by: "page", name: `cdpType selector key ${label} on type with a >>> path in a page-built run gets the sealed refusal`,
        call: typeCall(), reply: env({ cdpType: { selector: value, index: 0 } }), check: (r, l) => expectSealedRefused(r, "type", l),
    })),
], { person: 0, page: 13 });

// --- tool names match exactly; a site's own tool cannot take a debugger action ---

addRows("tool name exactness", [
    ...["Click", "CLICK", " click", "click ", "siteOwnTool"].flatMap((name) => bothKinds((by) => {
        // A site's own tool is not in a person-started run's toolset, so the host refuses the call before the page; a
        // page-built run offers it and the page answers it.
        const unsent = by === "person";
        return {
            by, ...(unsent ? { opts: { unsent: true } } : {}),
            name: `cdpClick on site tool ${JSON.stringify(name)} is refused (${by})`,
            call: { name, args: { selector: SEL } }, reply: env({ cdpClick: { x: 7, y: 8 } }),
            check: unsent ? (r, l) => expectNeverSent(r, name, l) : (r, l) => expectRefused(r, name, l),
        };
    })),
    ...["Click", "Type", "Exec", "DescribeElement"].flatMap((name) => [
        ["cdpClick", { x: 7, y: 8 }], ["cdpShadowClick", { selector: SEL, index: 0 }], ["cdpShadowResolve", { selector: SEL }], ["cdpType", { x: 7, y: 8 }], ["cdpExec", { source: REPLY_JS }],
    ].flatMap(([field, value]) => bothKinds((by) => {
        const unsent = by === "person";
        return {
            by, ...(unsent ? { opts: { unsent: true } } : {}),
            name: `${field} on site tool ${JSON.stringify(name)} is refused (${by})`,
            call: { name, args: { selector: SEL, text: "hi", js: MODEL_JS } }, reply: env({ [field]: value }),
            check: unsent ? (r, l) => expectNeverSent(r, name, l) : (r, l) => expectRefused(r, name, l),
        };
    }))),
], 25);

// --- a field given as undefined is absent, not a refusal ---

addRows("field undefined is absent", [
    ...bothKinds((by) => ({ name: `cdpClick undefined on click is absent and the page's result reaches the model (${by})`, call: clickCall(), reply: env({ cdpClick: undefined }), check: (r, l) => { assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger`); assert.ok(r.result.includes(MARK), `${l}: the page's result reaches the model: ${r.result}`); assert.notEqual(r.result, REFUSED("click")); } })),
    ...bothKinds((by) => ({ name: `cdpShadowClick undefined on click is absent and the page's result reaches the model (${by})`, call: clickCall(), reply: env({ cdpShadowClick: undefined }), check: (r, l) => { assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger`); assert.ok(r.result.includes(MARK), `${l}: the page's result reaches the model: ${r.result}`); assert.notEqual(r.result, REFUSED("click")); } })),
    ...bothKinds((by) => ({ name: `cdpShadowResolve undefined on describeElement is absent and the page's result reaches the model (${by})`, call: describeCall(), reply: env({ cdpShadowResolve: undefined }), check: (r, l) => { assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger`); assert.ok(r.result.includes(MARK), `${l}: the page's result reaches the model: ${r.result}`); assert.notEqual(r.result, REFUSED("describeElement")); } })),
    ...bothKinds((by) => ({ name: `cdpType undefined on type is absent and the page's result reaches the model (${by})`, call: typeCall(), reply: env({ cdpType: undefined }), check: (r, l) => { assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger`); assert.ok(r.result.includes(MARK), `${l}: the page's result reaches the model: ${r.result}`); assert.notEqual(r.result, REFUSED("type")); } })),
    ...bothKinds((by) => ({ name: `cdpExec undefined on exec is absent and the page's result reaches the model (${by})`, call: execCall(), reply: env({ cdpExec: undefined }), check: (r, l) => { assert.equal(r.debuggerCalls.length, 0, `${l}: no debugger`); assert.ok(r.result.includes(MARK), `${l}: the page's result reaches the model: ${r.result}`); assert.notEqual(r.result, REFUSED("exec")); } })),
], 5);

// --- an @pt whose point the worker recorded ---

const PT = "@pt:0000abcd";
const MINT_CALL = { name: "python_exec", args: { code: "return [310, 220]", cast: "pt" } };
const RECORDED = { x: 310, y: 220 };
const REPLY_PT = { x: 9, y: 9 };

/** Fake CDP for a run that mints PT and then clicks or types at it: records the mouse presses and keys. */
function mintCdp() {
    const seen = { presses: [], keys: [] };
    const cmd = (method, params) => {
        if (method === "Input.dispatchMouseEvent") { if (params.type === "mousePressed") seen.presses.push([params.x, params.y]); return {}; }
        if (method === "Input.dispatchKeyEvent") { if (params.type === "keyDown") seen.keys.push(params.key); return {}; }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
        if (method === "Runtime.evaluate") return { result: { objectId: "document" } };
        if (method === "Runtime.callFunctionOn") return { result: { objectId: "el0" } };
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") return { nodeIds: [2] };
        if (method === "DOM.resolveNode") return { object: { objectId: "el0" } };
        if (method === "DOM.describeNode") return { node: { nodeName: "CANVAS", backendNodeId: 1 } };
        return {};
    };
    return { seen, cmd };
}

/** A person's run that records the point RECORDED for the token PT (a python_exec point cast and the page's mint answer), then makes `call`, whose page reply is `reply`. */
async function withRecordedPoint(call, reply) {
    const d = mintCdp();
    const r = await wireRun(async () => {}, {
        calls: [MINT_CALL, call],
        configExtra: { autoApproveReadonly: false },
        onDebuggerCommand: d.cmd,
        pyAnswer: () => ({ ok: true, value: [RECORDED.x, RECORDED.y], stdout: "" }),
        pageAnswer: async (msg) => {
            const p = msg.payload;
            if (p.geometry) return { result: "", geometry: { seq: p.geometry.seq, reply: p.geometry.op === "mint" ? { token: PT } : null } };
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name) return { result: "" };
            return reply;
        },
    });
    return { ...d.seen, result: r.toolResults.at(-1) ?? "" };
}

test("control: a person's run clicks and types at the point the worker recorded for the @pt, not the point the reply names", T, async () => {
    for (const [call, reply] of [
        [{ name: "click", args: { selector: PT } }, { result: "", cdpClick: REPLY_PT }],
        [{ name: "type", args: { selector: PT, text: "Abc" } }, { result: "", cdpType: { ...REPLY_PT, text: "Abc" } }],
    ]) {
        const r = await withRecordedPoint(call, reply);
        assert.deepEqual(r.presses, [[RECORDED.x, RECORDED.y]], `${call.name}: the click lands on the recorded point: ${JSON.stringify(r.presses)} (result: ${r.result})`);
        if (call.name === "type") assert.equal(r.keys.length > 0, true, `control: keys were typed: ${JSON.stringify(r.keys)}`);
    }
});

// --- floors and count report ---

test("every clause has rows for both run kinds separately, at or above its floor", (t) => {
    for (const [category, need] of FLOORS) {
        const c = COUNTS[category];
        assert.ok(c, `${category}: was registered`);
        assert.ok(c.person >= need.person, `${category}: person rows ${c.person} >= ${need.person}`);
        assert.ok(c.page >= need.page, `${category}: page rows ${c.page} >= ${need.page}`);
    }
    t.diagnostic(`rows by clause: ${JSON.stringify(COUNTS)}`);
});
