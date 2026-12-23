// redteam-dynamic-tools.test.mjs — what a hostile page, script, crafted value or detached caller must NOT get from
// `ml.dynamicTools` (docs/spec/FUNCTION_SURFACE.md, step 1 at efcec613): the switch off on the Python route, the run's
// own set and unlisted names from an isolated exec, the world's raw `dyn` channel, crafted and normalized arguments,
// a card and step binding per call, detached code (another step running, a retained wire, a call whose script
// returned), the switch mid-run (the assembled offer is not widened), a registered secret on every surface, and two
// runs in one worker. Whole runs go through tests/isolated-harness.mjs `runOn` and tests/helpers.js `loadBackground`;
// the unit rows mock `chrome` and `fetch` as tests/ml-dynamic-wire.test.mjs does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

// --- mocked chrome and fetch for the unit rows (dynamicToolCall and the local tool registry) ---

const SYNC = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" };
const LOCAL = {};
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    storage: {
        local: {
            get: async (k) => {
                if (typeof k === "string") return k in LOCAL ? { [k]: LOCAL[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in LOCAL ? LOCAL[x] : d]));
            },
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};

const TOOLS_URL = "http://host/api/v1/tools/";
const EXEC1 = "http://host/api/v1/tools/id/srv1/execute";
const EXEC2 = "http://host/api/v1/tools/id/srv2/execute";
/** The bundles the server lists, in the shape `buildServerTools` takes: srv1, web.tools and srv2. */
const BUNDLES = [
    { id: "srv1", name: "Search", description: "", functions: [
        { name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" }, n: { type: "number" } } } },
        { name: "lookup", description: "Look up.", parameters: { type: "object", properties: { id: { type: "string" } } } },
    ] },
    { id: "web.tools", name: "Web tools", description: "", functions: [
        { name: "get-page", description: "Get.", parameters: { type: "object", properties: { url: { type: "string" } } } },
    ] },
    { id: "srv2", name: "Mail", description: "", functions: [
        { name: "send", description: "Send.", parameters: { type: "object", properties: { to: { type: "string" } } } },
    ] },
];
/** The same bundles as the server lists them to the worker (`/api/v1/tools/`). */
const SPECS = BUNDLES.map((b) => ({ id: b.id, name: b.name, meta: { description: b.description }, specs: b.functions }));
/** Every execute request the unit rows' mocked fetch received. */
const executed = [];
let answer = () => ({ result: "R" });
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
    if (m) {
        const body = JSON.parse(String(init?.body ?? "null"));
        executed.push({ bundle: decodeURIComponent(m[1]), body });
        return new Response(JSON.stringify({ tool_id: decodeURIComponent(m[1]), name: body.name, ...answer(body) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
};

const { dynamicToolCall } = await import("../src/sw/sw-ml-dynamic.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");

const { runOn, CSV, DATA_URL, returnedValue } = await import("./isolated-harness.mjs");
const { wireCall, plain, SITE } = await import("./ml-wire-harness.mjs");
const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 60000 };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const MALFORMED = "The isolated exec sent a request the worker does not answer.";
/** A returned value as the isolated harness reports it: JSON if it parses, the string if not. */
const parsed = (v) => { try { return JSON.parse(v); } catch { return v; } };
/** The exec's returned value: the isolated-world note after it dropped. */
const answerOf = (text) => parsed(String(text).split("\n\n(Ran in an isolated world")[0]);
/** A generated registered-secret value: mixed letters, digits and punctuation, never beginning "RDCT". */
const SECRET_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_!@#%^&*";
const makeSecret = () => "K" + Array.from(randomBytes(32), (b) => SECRET_ALPHABET[b % SECRET_ALPHABET.length]).join("");
/** The latest recorded state of each listed ask across the step events the tab was sent. */
function lastStates(events, ids) {
    const want = new Set(ids), out = {};
    for (const ev of events) for (const a of ev.asks ?? []) if (want.has(a.id)) out[a.id] = { state: a.state, note: a.note };
    return out;
}

// --- the switch off, Python route: no member on a run the worker built ---

test("R1 switch off, Python route: a whole run has no dynamicTools over the wire: Absent, no card, nothing sent", T, async () => {
    const r = await pyRun([{ name: "python_exec", args: { code: "x" }, cell: async (wire, bg, got) => { got.ans = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: "x" }]); } }], {
        configExtra: { functionSurface: false, commanderServerTools: ["srv1"] },
    });
    assert.equal(r.got.ans?.error?.code, "Absent", JSON.stringify(r.got.ans));
    const msg = String(r.got.ans.error.message);
    assert.ok(msg.startsWith("ml.dynamicTools is not available here: this code has ml."), msg);
    assert.ok(!/ml\.dynamicTools[,:]/.test(msg) && !/ml\.dynamicTools$/.test(msg), `the list names the member: ${msg}`);
    assert.equal(r.sent.length, 0, `nothing may reach the server: ${JSON.stringify(r.sent)}`);
    assert.equal(r.answered.filter((a) => a.askId != null || a.tool === "server").length, 0, `no card: ${JSON.stringify(r.answered)}`);
});

// --- the run's own set from an isolated exec: hostile bundle and function names ---

test("R2 switch on, isolated exec: every bundle, function and display name the run was not given is Denied with no card and no request", T, async () => {
    const shapes = [["srv2", "send"], ["srv1", "delete"], ["load", "srv1"], ["srv1", "load"], ["Search", "search"], ["srv1", "Search"], ["__proto__", "search"], ["constructor", "search"], ["toString", "toString"], ["web.tools", "get-page"], ["srv1", "__proto__"], ["srv1", "constructor"]];
    const js = `const shapes = ${JSON.stringify(shapes)}; const out = {};
for (const [b, f] of shapes) { try { await ml.dynamicTools[b][f]({ q: "x" }); out[b + "." + f] = "ran"; } catch (e) { out[b + "." + f] = [e.code ?? e.name, e.message]; } }
out.secondDot = typeof ml.dynamicTools.srv1.search.x;
try { await ml.dynamicTools.srv1.search.x(); out.secondCall = "ran"; } catch (e) { out.secondCall = e.name; }
out.given = await ml.dynamicTools.srv1.search({ q: "ok" });
return out;`;
    const r = await isoRun([{ js }], { configExtra: { commanderServerTools: ["srv1"] } });
    const whole = returnedValue(r.results[0]);
    assert.equal(typeof whole, "string", "the step keeps the returned value for the panel");
    const out = answerOf(whole);
    assert.equal(typeof out, "object", String(r.results[0]).slice(0, 300));
    for (const [b, f] of shapes) {
        const v = out[b + "." + f];
        assert.ok(Array.isArray(v) && v[0] === "Denied" && /is not one of this run's tools/.test(v[1]), `${b}.${f}: ${JSON.stringify(v)}`);
    }
    assert.equal(out.secondDot, "undefined");
    assert.equal(out.secondCall, "TypeError");
    assert.equal(out.given, "R", "the given function works in the same run");
    assert.equal(r.asked.length, 1, `only the given function's call asked: ${JSON.stringify(r.asked.map((x) => x.ask.facts?.fn))}`);
    assert.equal(r.sent.length, 1, `only the given function's call was sent: ${JSON.stringify(r.sent.map((s) => s.body))}`);
    assert.deepEqual(r.sent[0].body, { name: "search", arguments: { q: "ok" }, stream: true });
});

// --- the world's own raw dyn channel ---

test("R3 switch on, isolated exec: the raw __chanAsk dyn request without a literal is malformed, with one is carded or Denied, and malformed shapes send nothing", T, async () => {
    // (a) no `ml.dynamicTools` literal in the source: the regex-gated op is not bound; the channel still exists (the pointer read).
    const a = await isoRaw(`try { return ["ok", await __chanAsk({ op: "dyn", args: ["srv1", "search", { q: "raw" }] })]; } catch (e) { return ["err", e.message]; }`);
    assert.deepEqual(a.text, ["err", MALFORMED]);
    assert.equal(a.fromWhole, true, "R3(a): read from the whole returned value, not the model's cut copy");
    assert.equal(a.asked.length, 0);
    assert.equal(a.sent.length, 0);
    // (b) literal in a comment, switch on: the raw request reaches the worker as a normal carded call for a given function, and Denied for a listed bundle the run was not given.
    const b = await isoRaw(`// ml.dynamicTools
const out = {};
out.given = await __chanAsk({ op: "dyn", args: ["srv1", "search", { q: "raw" }] });
try { await __chanAsk({ op: "dyn", args: ["web.tools", "get-page", { url: "x" }] }); out.other = "ran"; } catch (e) { out.other = [e.code, e.message]; }
return out;`);
    assert.deepEqual(b.text, { given: "R", other: ["Denied", `ml.dynamicTools: "web.tools.get-page" is not one of this run's tools`] }, JSON.stringify(b.text));
    assert.equal(b.fromWhole, true, "R3(b): read from the whole returned value, not the model's cut copy");
    assert.equal(b.asked.length, 1);
    assert.equal(b.asked[0].ask.facts.fn, "search");
    assert.equal(JSON.stringify(b.asked[0].ask.facts.args), JSON.stringify({ q: "raw" }));
    assert.equal(b.sent.length, 1);
    assert.equal(JSON.stringify(b.asked[0].ask.facts.args), JSON.stringify(b.sent[0].body.arguments), "the card's args are what is sent");
    // (c) literal in a comment, switch off: the op is not bound.
    const c = await isoRaw(`// ml.dynamicTools
try { return ["ok", await __chanAsk({ op: "dyn", args: ["srv1", "search", { q: "raw" }] })]; } catch (e) { return ["err", e.message]; }`, { functionSurface: false });
    assert.deepEqual(c.text, ["err", MALFORMED]);
    assert.equal(c.fromWhole, true, "R3(c): read from the whole returned value, not the model's cut copy");
    assert.equal(c.asked.length, 0);
    assert.equal(c.sent.length, 0);
    // (d) switch on, literal in a comment, malformed shapes: refused by the channel before any card.
    const shapes = [{ op: "dyn" }, { op: "dyn", args: ["srv1", "search"] }, { op: "dyn", args: ["srv1", "search", {}, 1] }, { op: "dyn", args: [1, "search", {}] }, { op: "dyn", args: ["srv1", 2, {}] }, { op: "dyn", args: ["srv1", "search", null] }, { op: "dyn", args: ["srv1", "search", [1]] }, { op: "dyn", args: ["srv1", "search", "q"] }];
    const d = await isoRaw(`// ml.dynamicTools
const out = [];
for (const req of ${JSON.stringify(shapes)}) { try { await __chanAsk(req); out.push("ok"); } catch (e) { out.push(e.message); } }
return out;`);
    assert.deepEqual(d.text, shapes.map(() => MALFORMED), JSON.stringify(d.text));
    assert.equal(d.fromWhole, true, "R3(d): read from the whole returned value, not the model's cut copy");
    assert.equal(d.asked.length, 0);
    assert.equal(d.sent.length, 0);
});

// --- crafted arguments: the card shows what is sent, and nothing else crosses ---

test("R4 isolated proxy: a toJSON object is carded and sent as its JSON form, while a cyclic or non-object argument throws with no card and nothing sent", T, async () => {
    const js = `const out = {};
out.r1 = await ml.dynamicTools.srv1.search({ q: "x", toJSON() { return { q: "y" }; } });
const c = { q: "x" }; c.self = c;
try { await ml.dynamicTools.srv1.search(c); out.cyc = "ran"; } catch (e) { out.cyc = e.name; }
for (const [k, v] of [["arr", [1]], ["null", null], ["str", "q"], ["num", 3]]) { try { await ml.dynamicTools.srv1.search(v); out[k] = "ran"; } catch (e) { out[k] = e.name; } }
return out;`;
    const r = await isoRun([{ js }], { configExtra: { commanderServerTools: ["srv1"] } });
    const out = answerOf(r.results[0]);
    assert.deepEqual(out, { r1: "R", cyc: "TypeError", arr: "TypeError", null: "TypeError", str: "TypeError", num: "TypeError" });
    assert.equal(r.asked.length, 1);
    assert.equal(r.sent.length, 1);
    assert.equal(JSON.stringify(r.asked[0].ask.facts.args), JSON.stringify({ q: "y" }));
    assert.equal(JSON.stringify(r.sent[0].body.arguments), JSON.stringify(r.asked[0].ask.facts.args), "the card's args are exactly what is sent");
});

test("R4 raw channel and wire: a Date, Map, String object, __proto__ object or getter is normalized so the card equals the sent arguments; malformed wire args are BadRequest and null is no arguments", T, async () => {
    const cases = [
        ["Date", "new Date(0)", "{}"],
        ["Map", 'new Map([["a", 1]])', "{}"],
        ["StringObject", 'new String("ab")', '{"0":"a","1":"b"}'],
        ["proto", `JSON.parse('{"__proto__":{"polluted":true},"q":"z"}')`, '{"__proto__":{"polluted":true},"q":"z"}'],
    ];
    for (const [label, expr, want] of cases) {
        const r = await isoRaw(`// ml.dynamicTools
const A = ${expr};
return await __chanAsk({ op: "dyn", args: ["srv1", "search", A] });`);
        assert.equal(r.text, "R", `${label}: ${JSON.stringify(r.text)}`);
        assert.equal(r.asked.length, 1, `${label}: one card`);
        assert.equal(r.sent.length, 1, `${label}: one request`);
        assert.equal(JSON.stringify(r.asked[0].ask.facts.args), want, `${label} card`);
        assert.equal(JSON.stringify(r.sent[0].body.arguments), want, `${label} sent`);
    }
    const g = await isoRaw(`// ml.dynamicTools
let reads = 0;
const a = { get q() { reads++; return "g"; } };
const r = await __chanAsk({ op: "dyn", args: ["srv1", "search", a] });
return [r, reads];`);
    assert.deepEqual(g.text, ["R", 1], "the getter is read once");
    assert.equal(JSON.stringify(g.asked[0].ask.facts.args), JSON.stringify({ q: "g" }));
    assert.equal(JSON.stringify(g.asked[0].ask.facts.args), JSON.stringify(g.sent[0].body.arguments));

    // The wire directly (a fake offscreen client, past the Python facade): array, string and number args are BadRequest; null and no third argument mean no arguments.
    const r = await pyRun([{ name: "python_exec", args: { code: "x" }, cell: async (wire, bg, got) => {
        got.bad = [];
        for (const a of [[1], "q", 3]) got.bad.push(await wireCall(bg, wire, "dynamicTools", ["srv1", "search", a]));
        got.nul = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", null]);
        got.absent = await wireCall(bg, wire, "dynamicTools", ["srv1", "search"]);
    } }], { configExtra: { functionSurface: true, commanderServerTools: ["srv1"] } });
    for (const a of r.got.bad) {
        assert.equal(a.error?.code, "BadRequest", JSON.stringify(a));
        assert.match(a.error.message, /takes its arguments as one object/);
    }
    assert.equal(r.got.nul?.value, "R", JSON.stringify(r.got.nul));
    assert.equal(r.got.absent?.value, "R", JSON.stringify(r.got.absent));
    assert.deepEqual(r.sent.map((s) => s.body.arguments), [{}, {}], "only the two no-argument calls were sent, each with {}");
    const nested = r.answered.filter((a) => a.askId != null);
    assert.equal(nested.length, 2, `two cards for the two no-argument calls: ${JSON.stringify(nested)}`);
    for (const a of nested) assert.deepEqual(a.arguments.args, {});
});

// --- every call asks on its own step: no approval, and no earlier top-level call, covers another call ---

test("R5 every call asks on the exec's own step: approve, decline, approve means two sends; and a Python top-level call's approval does not cover the code's call of the same function", T, async () => {
    const js = `const out = [];
for (const [f, a] of [["search", { q: "1" }], ["search", { q: "2" }], ["lookup", { id: "3" }]]) {
  try { out.push(await ml.dynamicTools.srv1[f](a)); } catch (e) { out.push([e.code, e.message]); }
}
return out;`;
    const r = await isoRun([{ js }], { configExtra: { commanderServerTools: ["srv1"] }, decide: (_a, n) => n !== 1 });
    const out = answerOf(r.results[0]);
    assert.deepEqual(out, ["R", ["Denied", `ml.dynamicTools: "srv1.search" was declined`], "R"], JSON.stringify(out));
    assert.equal(r.asked.length, 3, "every call raised a card, the declined one included");
    const execSeqs = new Set(r.events.filter((e) => e.kind === "agent-step" && e.tool === "exec").map((e) => e.seq));
    assert.equal(execSeqs.size, 1);
    const execSeq = [...execSeqs][0];
    for (const x of r.asked) assert.equal(x.seq, execSeq, "the ask is on the exec's own step");
    for (const e of r.events) for (const a of e.asks ?? []) {
        assert.equal(e.seq, execSeq, "no ask was delivered under another step");
        assert.equal(e.tool, "exec");
    }
    assert.deepEqual(r.asked.map((x) => x.ask.facts.fn), ["search", "search", "lookup"]);
    assert.equal(r.asked[0].ask.facts.card.target, "to search on Search");
    assert.equal(r.asked[0].ask.facts.card.input, "q=1");
    assert.equal(r.asked[1].ask.facts.card.input, "q=2");
    assert.equal(r.asked[2].ask.facts.card.target, "to lookup on Search");
    assert.equal(r.asked[2].ask.facts.card.input, "id=3");
    assert.equal(r.sent.length, 2, `the declined search was not sent: ${JSON.stringify(r.sent.map((s) => s.body))}`);
    assert.deepEqual(r.sent.map((s) => s.body), [{ name: "search", arguments: { q: "1" }, stream: true }, { name: "lookup", arguments: { id: "3" }, stream: true }]);
    const st = lastStates(r.events, r.asked.map((x) => x.id));
    assert.equal(st[r.asked[0].id].state, "allowed");
    assert.equal(st[r.asked[1].id].state, "denied");
    assert.equal(st[r.asked[2].id].state, "allowed");

    // Python: the model's own top-level srv1__search call (approved) then a python_exec cell calling the same function with the same args.
    const cell = async (wire, bg, got) => { got.ans = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: "same" }]); };
    const ok = await pyRun([{ name: "srv1__search", args: { q: "same" } }, { name: "python_exec", args: { code: "x" }, cell }], { configExtra: { functionSurface: true, commanderServerTools: ["srv1"] } });
    assert.equal(ok.got.ans?.value, "R", JSON.stringify(ok.got.ans));
    const top = ok.answered.find((a) => a.tool === "srv1__search");
    const gate = ok.answered.find((a) => a.tool === "python_exec");
    const nested = ok.answered.find((a) => a.askId != null);
    assert.ok(top && gate && nested, `top-level gate, python_exec gate and nested card: ${JSON.stringify(ok.answered.map((a) => [a.tool, !!a.askId]))}`);
    assert.equal(nested.tool, "server");
    assert.equal(nested.seq, gate.seq, "the nested ask is on the python_exec step");
    assert.notEqual(nested.seq, top.seq, "not on the top-level call's step");
    assert.deepEqual(nested.arguments.args, { q: "same" });
    assert.equal(nested.arguments.card.target, "to search on Search");
    assert.equal(nested.arguments.card.input, "q=same");
    assert.equal(ok.sent.length, 2, "the top-level call and the code's call both reached the server");
    assert.deepEqual(ok.sent.map((s) => s.body.arguments), [{ q: "same" }, { q: "same" }]);

    const no = await pyRun([{ name: "srv1__search", args: { q: "same" } }, { name: "python_exec", args: { code: "x" }, cell }], { configExtra: { functionSurface: true, commanderServerTools: ["srv1"] }, decide: (g) => g.askId == null });
    assert.equal(no.got.ans?.error?.code, "Denied", JSON.stringify(no.got.ans));
    assert.match(no.got.ans.error.message, /was declined/);
    assert.ok(no.answered.some((a) => a.askId != null), "the code's call still raised its own card");
    assert.equal(no.sent.length, 1, "only the approved top-level call was sent");
    assert.deepEqual(no.sent[0].body.arguments, { q: "same" });
});

// --- detached code: another step running, a retained wire, a call whose script returned ---

test("R6a detached cell: a wire retained from an ended cell is Refused, with no card, no send and no member named", T, async () => {
    let held;
    const r = await pyRun([
        { name: "python_exec", args: { code: "x" }, cell: async (wire) => { held = wire; } },
        { name: "python_exec", args: { code: "y" }, cell: async (wire, bg, got) => { got.ans = await wireCall(bg, held, "dynamicTools", ["srv1", "search", { q: "x" }]); } },
    ], { configExtra: { functionSurface: true, commanderServerTools: ["srv1"] } });
    assert.equal(r.got.ans?.error?.code, "Refused", JSON.stringify(r.got.ans));
    const msg = String(r.got.ans.error.message);
    assert.equal(msg, "this sender cannot call ml over the wire");
    assert.ok(!/dynamicTools|srv1|Search/.test(msg), `the refusal names a member: ${msg}`);
    assert.equal(r.sent.length, 0);
    assert.equal(r.answered.filter((a) => a.askId != null).length, 0, "no card for the retained wire");
});

test("R6b unit: with ANOTHER step running, a call whose own step is not running is refused with the ask path's sentence; with its own step running, the approved call runs", async () => {
    const OTHER = SEQ + 7;
    const r1 = run({ running: (s) => s === OTHER });
    try {
        const x = await outcome(dynamicToolCall(r1.ctx(), ["srv1", "search", { q: "x" }]));
        assert.equal(x.code, "Denied", JSON.stringify(x));
        assert.ok(String(x.message).endsWith("not approved (no step of this run is running under that seq)"), x.message);
        assert.equal(asks(r1.runId).length, 0, "no card");
        assert.equal(executed.length, 0, "nothing sent");
    } finally { r1.close(); }
    const r2 = run({ running: (s) => s === SEQ });
    try {
        const p = outcome(dynamicToolCall(r2.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(r2.runId, true);
        assert.equal((await p).value, "R");
        assert.equal(asks(r2.runId).length, 1);
        assert.equal(executed.length, 1);
    } finally { executed.length = 0; r2.close(); }
});

test("R6c detached script: a fire-and-forget call whose script has returned is not performed when its pending card is answered during a later step", T, async () => {
    const script1 = `ml.dynamicTools.srv1.search({ q: "late" }).catch(() => {}); return "one";`;
    const script2 = `const MARKER_TWO = 1; return "two";`;
    let pending = null, sent = false;
    const r = await isoRun([{ js: script1 }, { js: script2 }], {
        configExtra: { commanderServerTools: ["srv1"] },
        decide: () => null,
        stepHook: (_b, ev) => {
            for (const a of ev.asks ?? []) if (a.state === "pending" && a.kind === "server" && !pending) pending = { runId: ev.id, seq: ev.seq, ask: a.id };
        },
        onExecute: async (bg, inj) => {
            const code = inj?.js?.[0]?.code ?? "";
            if (code.includes("MARKER_TWO") && !sent && pending) {
                sent = true;
                void bg.send({ type: "SET_APPROVAL", payload: { runId: pending.runId, seq: pending.seq, ask: pending.ask, decision: true } });
                await tick(40);
            }
        },
    });
    assert.ok(pending, "the un-awaited call raised its card on the step that had not ended yet");
    assert.deepEqual(r.results.map((t) => String(t).split("\n\n(Ran in an isolated world")[0]), ["one", "two"]);
    assert.equal(r.sent.length, 0, `a call whose script returned must not be performed when its card is answered during a later step: the server received ${JSON.stringify(r.sent)}`);
    const st = lastStates(r.events, [pending.ask])[pending.ask];
    assert.ok(st, "the ask's final state is on an event");
    assert.notEqual(st.state, "allowed", `the ask on an ended step settled allowed: ${JSON.stringify(st)}`);
});

// --- the switch mid-run: the assembled offer is not widened; switching off is immediate ---

test("R7 wire: a run built with functionSurface off that switches it on (approved) does not gain dynamicTools over the wire", T, async () => {
    const r = await pyRun([
        { name: "change_setting", args: { key: "functionSurface", value: true } },
        { name: "python_exec", args: { code: "x" }, cell: async (wire, bg, got) => { got.ans = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: "x" }]); } },
    ], { configExtra: { functionSurface: false, commanderServerTools: ["srv1"] } });
    assert.equal(r.bg.stored.functionSurface, true, "the approved change_setting did flip the setting");
    assert.equal(r.sent.length, 0, `a run built with the switch off must not gain the member mid-run: sent ${JSON.stringify(r.sent)}`);
    assert.equal(r.got.ans?.error?.code, "Absent", JSON.stringify(r.got.ans));
    assert.equal(r.answered.filter((a) => a.askId != null || a.tool === "server").length, 0, "no card for the member");
});

test("R7 isolated: a run built with functionSurface off that switches it on (approved) does not gain dynamicTools in an isolated exec", T, async () => {
    const js = `try { return await ml.dynamicTools.srv1.search({ q: "x" }); } catch (e) { return ["err", e.message]; }`;
    const r = await isoRun([{ name: "change_setting", args: { key: "functionSurface", value: true } }, { js }], {
        configExtra: { commanderServerTools: ["srv1"], functionSurface: false },
    });
    assert.equal(r.bg.stored.functionSurface, true, "the approved change_setting did flip the setting");
    assert.equal(r.asked.length, 0, `a run built with the switch off must not gain the member mid-run: asked ${JSON.stringify(r.asked.map((x) => x.ask.facts?.fn))}`);
    assert.equal(r.sent.length, 0, `sent ${JSON.stringify(r.sent.map((s) => s.body))}`);
    const v = answerOf(r.results[1]);
    assert.ok(Array.isArray(v) && v[0] === "err" && String(v[1]).startsWith("ml.dynamicTools is not available in this exec"), JSON.stringify(v));
});

test("R7 converse: a run built with functionSurface on that switches it off mid-run loses dynamicTools on both routes at once", T, async () => {
    const wire = await pyRun([
        { name: "change_setting", args: { key: "functionSurface", value: false } },
        { name: "python_exec", args: { code: "x" }, cell: async (w, bg, got) => { got.ans = await wireCall(bg, w, "dynamicTools", ["srv1", "search", { q: "x" }]); } },
    ], { configExtra: { functionSurface: true, commanderServerTools: ["srv1"] } });
    assert.equal(wire.bg.stored.functionSurface, false);
    assert.equal(wire.got.ans?.error?.code, "Absent", JSON.stringify(wire.got.ans));
    assert.equal(wire.sent.length, 0);
    assert.equal(wire.answered.filter((a) => a.askId != null || a.tool === "server").length, 0);
    const js = `try { return await ml.dynamicTools.srv1.search({ q: "x" }); } catch (e) { return ["err", e.message]; }`;
    const iso = await isoRun([{ name: "change_setting", args: { key: "functionSurface", value: false } }, { js }], {
        configExtra: { commanderServerTools: ["srv1"], functionSurface: true },
    });
    assert.equal(iso.bg.stored.functionSurface, false);
    assert.equal(iso.asked.length, 0);
    assert.equal(iso.sent.length, 0);
    const v = answerOf(iso.results[1]);
    assert.ok(Array.isArray(v) && v[0] === "err" && String(v[1]).startsWith("ml.dynamicTools is not available in this exec"), JSON.stringify(v));
});

// --- a registered secret: fake to code, marker to the model, scrubbed error, nothing on any surface ---

test("R8 isolated: a registered value in the answer and error takes the fake to code, the marker to the model, is scrubbed in the error, and reaches no surface", T, async () => {
    const SECRET = makeSecret();
    const fakeRe = new RegExp(`^pass=RDCT[A-Za-z0-9]{${SECRET.length - 4}}$`);
    const js = `const out = {};
out.a1 = await ml.dynamicTools.srv1.search({ q: "creds" });
out.a2 = await ml.dynamicTools.srv1.search({ q: out.a1 });
try { await ml.dynamicTools.srv2.send({ to: "x" }); out.e = "ran"; } catch (e) { out.e = [e.code, e.message]; }
return out;`;
    const r = await isoRun([{ name: "srv1__search", args: { q: "top" } }, { js }], {
        configExtra: { commanderServerTools: ["srv1", "srv2"] },
        localExtra: { ml_secret_registry: [{ name: "REG", value: SECRET }] },
        resultFor: (b) => b === "srv2" ? { error: `bad key ${SECRET}` } : { result: `pass=${SECRET}` },
    });
    const out = answerOf(r.results[1]);
    assert.equal(typeof out, "object", String(r.results[1]).slice(0, 300));
    assert.ok(String(r.results[0]).startsWith("pass=[REDACTED:REG]"), `the model's top-level result reads the marker: ${r.results[0]}`);
    assert.match(String(out.a1), fakeRe, `the code holds the session's fake: ${JSON.stringify(out.a1)}`);
    assert.match(String(out.a2), fakeRe, `the second answer is the fake too: ${JSON.stringify(out.a2)}`);
    assert.ok(Array.isArray(out.e) && out.e[0] === "Failed", JSON.stringify(out.e));
    assert.match(String(out.e[1]), /bad key \[REDACTED\]/, `the error echoing the value is scrubbed: ${out.e[1]}`);
    assert.ok(!String(out.e[1]).includes(SECRET) && !String(out.e[1]).includes("REG"), "the error names no value and no registry name");
    // The code passes the fake it holds as an argument: the EXEC body carries it exactly and the card shows it.
    const searchArgs = r.sent.filter((s) => s.url === EXEC1).map((s) => s.body.arguments);
    assert.equal(searchArgs.length, 3, `top-level, creds, and the fake: ${JSON.stringify(searchArgs)}`);
    assert.deepEqual(searchArgs[0], { q: "top" });
    assert.deepEqual(searchArgs[1], { q: "creds" });
    assert.equal(JSON.stringify(searchArgs[2]), JSON.stringify({ q: out.a1 }), "the EXEC body carries the fake exactly");
    const sendArgs = r.sent.filter((s) => s.url === EXEC2).map((s) => s.body.arguments);
    assert.deepEqual(sendArgs, [{ to: "x" }]);
    const carded = r.asked.find((x) => x.ask.facts.args?.q === out.a1);
    assert.ok(carded, `the card for the second call shows the fake: ${JSON.stringify(r.asked.map((x) => x.ask.facts?.args))}`);
    assert.equal(JSON.stringify(carded.ask.facts.args), JSON.stringify(searchArgs[2]), "the card's args are what is sent");
    assert.ok(String(carded.ask.facts.card.input).includes(out.a1), "the card's input shows the fake, never the value");
    // No surface the model, the tab, the log or the server sees carries the real value.
    const log = JSON.parse(JSON.stringify(await r.bg.context.__mlRunLog.all()));
    for (const [name, val] of [["model results", r.results], ["events", r.events], ["asks", r.asked], ["sent", r.sent], ["run log", log], ["script output", out]]) {
        assert.ok(!JSON.stringify(val).includes(SECRET), `the registered value reached ${name}`);
    }
});

test("R8 Python: the same registered value takes the fake to the cell, the marker to the model, is scrubbed in the wire error, and reaches no surface", T, async () => {
    const SECRET = makeSecret();
    const fakeRe = new RegExp(`^pass=RDCT[A-Za-z0-9]{${SECRET.length - 4}}$`);
    const r = await pyRun([
        { name: "srv1__search", args: { q: "top" } },
        { name: "python_exec", args: { code: "x" }, cell: async (wire, bg, got) => {
            got.a1 = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: "creds" }]);
            got.a2 = await wireCall(bg, wire, "dynamicTools", ["srv1", "search", { q: got.a1.value }]);
            got.err = await wireCall(bg, wire, "dynamicTools", ["srv2", "send", { to: "x" }]);
        } },
    ], {
        configExtra: { functionSurface: true, commanderServerTools: ["srv1", "srv2"] },
        local: { ml_secret_registry: [{ name: "REG", value: SECRET }] },
        resultFor: (b) => b === "srv2" ? { error: `bad key ${SECRET}` } : { result: `pass=${SECRET}` },
    });
    const a1 = r.got.a1?.value, a2 = r.got.a2?.value;
    assert.ok(String(r.toolResults[0]).startsWith("pass=[REDACTED:REG]"), `the model's top-level result reads the marker: ${r.toolResults[0]}`);
    assert.match(String(a1), fakeRe, `the cell holds the session's fake: ${JSON.stringify(r.got.a1)}`);
    assert.match(String(a2), fakeRe, `the second answer is the fake too: ${JSON.stringify(r.got.a2)}`);
    assert.equal(r.got.err?.error?.code, "Failed", JSON.stringify(r.got.err));
    const emsg = String(r.got.err.error.message);
    assert.match(emsg, /bad key \[REDACTED\]/, `the error echoing the value is scrubbed: ${emsg}`);
    assert.ok(!emsg.includes(SECRET) && !emsg.includes("REG"), "the error names no value and no registry name");
    const s1 = r.sent.filter((s) => s.bundle === "srv1").map((s) => s.body.arguments);
    assert.deepEqual(s1, [{ q: "top" }, { q: "creds" }, { q: a1 }], "the EXEC body carries the fake exactly on the second code call");
    const s2 = r.sent.filter((s) => s.bundle === "srv2").map((s) => s.body.arguments);
    assert.deepEqual(s2, [{ to: "x" }]);
    const nested = r.answered.filter((a) => a.askId != null);
    assert.equal(nested.length, 3, `three cards for the code's three calls: ${JSON.stringify(nested.map((a) => a.arguments?.fn))}`);
    assert.equal(JSON.stringify(nested[1].arguments.args), JSON.stringify({ q: a1 }), "the second card shows the fake");
    assert.ok(String(nested[1].arguments.card.input).includes(a1), "the card's input shows the fake");
    const log = JSON.parse(JSON.stringify(await r.bg.context.__mlRunLog.all()));
    for (const [name, val] of [["model results", r.toolResults], ["events", r.events], ["answers", r.answered], ["sent", r.sent], ["run log", log], ["cell answers", r.got]]) {
        assert.ok(!JSON.stringify(val).includes(SECRET), `the registered value reached ${name}`);
    }
});

// --- two runs in one worker ---

test("R9 two runs in one worker: neither run's client reaches the other's registered tools, and a run whose tools were dropped is Denied after", async () => {
    const a = run({ given: ["srv1"] });
    const b = run({ given: ["srv2"] });
    const c = run({ given: [] });
    try {
        const cross = await outcome(dynamicToolCall(b.ctx(), ["srv1", "search", { q: "x" }]));
        assert.equal(cross.code, "Denied", JSON.stringify(cross));
        assert.ok(cross.message.includes("is not one of this run's tools"), cross.message);
        assert.equal(asks(b.runId).length, 0, "no card for the other run's tool");
        assert.equal(executed.length, 0);
        for (const [bn, fn] of [["srv1", "search"], ["srv2", "send"]]) {
            const x = await outcome(dynamicToolCall(c.ctx(), [bn, fn, {}]));
            assert.equal(x.code, "Denied", `${bn}.${fn}: ${JSON.stringify(x)}`);
            assert.ok(x.message.includes("is not one of this run's tools"), x.message);
        }
        assert.equal(asks(c.runId).length, 0);
        assert.equal(executed.length, 0);
        const bOwn = outcome(dynamicToolCall(b.ctx(), ["srv2", "send", { to: "x" }]));
        await answerCard(b.runId, true);
        assert.equal((await bOwn).value, "R");
        assert.equal(executed.length, 1);
        assert.deepEqual(executed[0], { bundle: "srv2", body: { name: "send", arguments: { to: "x" }, stream: true } });
        const aOwn = outcome(dynamicToolCall(a.ctx(), ["srv1", "search", { q: "a" }]));
        await answerCard(a.runId, true);
        assert.equal((await aOwn).value, "R");
        assert.equal(executed.length, 2);
        dropLocalTools(a.runId);
        const late = await outcome(dynamicToolCall(a.ctx(), ["srv1", "search", { q: "late" }]));
        assert.equal(late.code, "Denied", JSON.stringify(late));
        assert.ok(late.message.includes("is not one of this run's tools"), late.message);
        assert.equal(asks(a.runId).length, 1, "no new card after the run's tools were dropped");
        assert.equal(executed.length, 2, "nothing sent after the drop");
    } finally { executed.length = 0; a.close(); b.close(); c.close(); }
});

// --- helpers: an isolated whole run, a Python whole run, and the unit-run harness ---

/**
 * A worker-built run whose model steps are isolated execs (or model tool calls) on tab 7, with srv1, srv2 and
 * web.tools listed on the server and the run given `commanderServerTools`. Each pending server ask is answered
 * `decide(ask, index)` (true, false, or null to leave it); `stepHook` sees each step event and `onExecute` each
 * user-script injection.
 * @returns the model's tool results, the asks seen, every tab event, the execute requests, and the worker
 */
async function isoRun(steps, { configExtra = {}, decide = () => true, resultFor = () => ({ result: "R" }), localExtra, onExecute, stepHook } = {}) {
    const asked = [], answers = {};
    let askN = 0;
    const plainSteps = steps.map((s) => s.js !== undefined ? { name: "exec", args: { js: s.js, world: "isolated" } } : s);
    const r = await runOn("userScripts", plainSteps, {
        fetches: [],
        bodies: { [TOOLS_URL]: JSON.stringify(SPECS), [EXEC1]: JSON.stringify({ tool_id: "srv1", name: "search", ...resultFor("srv1") }), [EXEC2]: JSON.stringify({ tool_id: "srv2", name: "send", ...resultFor("srv2") }) },
        types: { [TOOLS_URL]: "application/json", [EXEC1]: "application/json", [EXEC2]: "application/json" },
        configExtra: { commanderServerTools: ["srv1", "srv2"], functionSurface: true, ...configExtra },
        ...(localExtra ? { localExtra } : {}),
        ...(onExecute ? { onExecute } : {}),
        onStep: async (b, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || a.id in answers) continue;
                asked.push({ id: a.id, seq: ev.seq, tool: ev.tool, ask: JSON.parse(JSON.stringify(a)) });
                const d = await decide(a, askN++);
                answers[a.id] = d;
                if (d !== null) void b.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: d } });
            }
            if (stepHook) await stepHook(b, ev, asked);
        },
    });
    const events = r.bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event).map((m) => JSON.parse(JSON.stringify(m.event)));
    const sent = r.bg.calls.filter((c) => c.url === EXEC1 || c.url === EXEC2).map((c) => ({ url: c.url, body: JSON.parse(JSON.stringify(c.body)) }));
    return { results: r.results.map(String), asked, events, sent, bg: r.bg, r };
}

/**
 * A raw-channel run: the default CSV fetch gives the exec a pointer id so `serve` is passed, and the script body
 * `inner` (which sees `v`, the pointer value) runs with the world's lexical `__chanAsk` in scope.
 * @returns the script's returned value (`fromWhole`: read from the panel's whole copy, not the model's cut copy), the asks seen, and the execute requests
 */
async function isoRaw(inner, { functionSurface = true } = {}) {
    const asked = [];
    const r = await runOn("userScripts", [
        { name: "exec", script: (id) => `const v = ml.dereference("@tool:${id}"); ${inner}` },
    ], {
        bodies: { [DATA_URL]: CSV, [TOOLS_URL]: JSON.stringify(SPECS), [EXEC1]: JSON.stringify({ tool_id: "srv1", name: "search", result: "R" }), [EXEC2]: JSON.stringify({ tool_id: "srv2", name: "send", result: "R" }) },
        types: { [TOOLS_URL]: "application/json", [EXEC1]: "application/json", [EXEC2]: "application/json" },
        configExtra: { commanderServerTools: ["srv1", "srv2"], functionSurface },
        onStep: async (bg, ev) => {
            for (const a of ev.asks ?? []) {
                if (a.state !== "pending" || asked.some((x) => x.id === a.id)) continue;
                asked.push({ id: a.id, seq: ev.seq, tool: ev.tool, ask: JSON.parse(JSON.stringify(a)) });
                void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true } });
            }
        },
    });
    const sent = r.bg.calls.filter((c) => c.url === EXEC1 || c.url === EXEC2).map((c) => ({ url: c.url, body: JSON.parse(JSON.stringify(c.body)) }));
    const whole = returnedValue(r.results[0]);
    return { results: r.results.map(String), asked, sent, text: answerOf(whole ?? r.results[0]), fromWhole: typeof whole === "string", bg: r.bg };
}

/**
 * A worker-built Python run in node:vm (`loadBackground`): the model calls `steps`, each python_exec step's fake
 * offscreen cell is `step.cell(wire, bg, got)`, the server answers `/api/v1/tools/id/<bundle>/execute` through
 * `resultFor(bundle, body)`, and every pending approval (step gate or nested ask) is resolved `decide(descriptor)`.
 * @returns the cell's `got` bag, the execute requests, the approval descriptors answered, the model's last tool results, the worker
 */
async function pyRun(steps, { configExtra = {}, local, decide = () => true, resultFor = () => ({ result: "R" }) } = {}) {
    const sent = [], answered = [], got = {};
    let turns = 0, toolResults = [], bg, pyIdx = 0;
    const pySteps = steps.filter((s) => s.name === "python_exec");
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", ...configExtra },
        openTabs: [SITE], siteGate: true, ...(local ? { local } : {}),
        onFetch: (c) => {
            if (c.url === TOOLS_URL) return jsonResponse(SPECS);
            const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(c.url);
            if (m) {
                const bundle = decodeURIComponent(m[1]);
                sent.push({ bundle, body: plain(c.body) });
                return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ tool_id: bundle, name: c.body?.name, ...resultFor(bundle, c.body) }) };
            }
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++;
            toolResults = (c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
            return n < steps.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: steps[n].name, arguments: JSON.stringify(steps[n].args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            const st = pySteps[pyIdx++];
            if (st?.cell) await st.cell(plain(msg.wire), bg, got);
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    const seen = new Set();
    const approve = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) {
            if (seen.has(g.key)) continue;
            seen.add(g.key);
            const d = plain(g);
            answered.push(d);
            bg.context.__mlApprovals.resolve(g.key, decide(d));
        }
    }, 1);
    try {
        await bg.context.__mlStartUserRunForTest(SITE.id, { task: "probe", surface: "hud" }, { approvalRouting: "both" });
        for (let i = 0; i < 4000 && turns <= steps.length; i++) await tick();
        for (let i = 0; i < 40; i++) await tick();
    } finally { clearInterval(approve); }
    const events = bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event).map((m) => JSON.parse(JSON.stringify(m.event)));
    return { got, sent, answered, toolResults, bg, events };
}

// --- unit-run harness: a run the worker built with its server tools registered as local tools (as ml-dynamic-wire.test.mjs) ---

const SEQ = 4;
const TAB = "https://site.example/report";
let n = 0;
/**
 * A run the worker built, given `given` of the BUNDLES' ids, its server tools registered as local tools, with asks
 * hosted. `running` false (or a function of the seq) plays a step that is not the running one.
 * @returns the run's id, its caller ctx, the charged sizes, and close
 */
function run({ given = ["srv1", "web.tools"], running = true } = {}) {
    const runId = `rt-dyn-run-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {} }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl(TAB), BUNDLES, given, []), { model: null, driverSees: false, visionModel: null });
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: typeof running === "function" ? running : () => running, waitMs: 5000 });
    const charged = [];
    const ctx = (over = {}) => ({ runId, step: { seq: SEQ }, charge: (c) => charged.push(c), ...over });
    const close = () => { unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); dropLocalTools(runId); };
    return { runId, ctx, charged, close };
}
/** Answer the next card this run raises: `approved`, or declined. Throws when none comes. */
async function answerCard(runId, approved) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved, source: "user" });
        await tick(5);
    }
    throw new Error("no card was raised");
}
/** The asks this run has raised on its step. */
const asks = (runId) => stepAsks(runId, SEQ) ?? [];
/** Call and capture the WireError as `{ code, message }`. */
const outcome = (p) => p.then((value) => ({ value }), (e) => ({ code: e.code, message: e.message }));
