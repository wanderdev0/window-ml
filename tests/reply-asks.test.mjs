// reply-asks.test.mjs — a page's tool reply asks for a debugger action only where the call it answers takes one
// (src/sw/reply-asks.ts): every declared tool against every such field, in both kinds of run.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { builtinTools, pageRealm } from "../src/tools/tool-registry.ts";
import { SITE, wireRun } from "./ml-wire-harness.mjs";
const { aimAnswer, loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers");

/** Per field: the one tool whose call may be answered with it, a call that takes it, and a well-formed value. */
const TABLE = {
    cdpClick: { tool: "click", args: { selector: "#ok" }, value: { x: 5, y: 6 } },
    cdpShadowClick: { tool: "click", args: { selector: "sealed-host >>> .inner" }, value: { selector: "sealed-host >>> .inner" }, workerOnly: true },
    cdpShadowResolve: { tool: "describeElement", args: { selector: "sealed-host >>> .inner" }, value: { selector: "sealed-host >>> .inner" }, workerOnly: true },
    cdpType: { tool: "type", args: { selector: "#ok" }, value: { text: "hi", x: 5, y: 6 } },
    cdpExec: { tool: "exec", args: { selector: "#ok" }, value: { source: "1" } },
};
const FIELDS = Object.keys(TABLE);
/** What the page answers with. It opens with "Error", so the run waits for no navigation after `navigate`. */
const MARK = "Error: PAGE-SAID-THIS";
/** The names enumerated: every declared tool, one the site made, and a declared name in another case. */
const NAMES = [...builtinTools().map((t) => t.name), "siteTool", "Click"];

/** The page of the resolver's tests: one sealed host (node 10) whose root (20) holds one element (30). */
function cdp(method, params) {
    const aim = aimAnswer(method, params, { x: 5, y: 5 });
    if (aim) return aim;
    if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
    if (method === "DOM.querySelectorAll") return { nodeIds: params.nodeId === 1 ? [10] : [30] };
    if (method === "DOM.describeNode") return { node: { shadowRoots: [{ nodeId: 20 }] } };
    if (method === "DOM.resolveNode") return { object: { objectId: "o" } };
    if (method === "Runtime.callFunctionOn") return { result: { value: { line: "button.inner", cx: 50, cy: 60, w: 4, h: 4 } } };
    if (method === "Runtime.evaluate") return { result: { type: "number", value: 1 } };
    return undefined;   // the harness answers for the frame tree and the page's main world
}

/** One run whose model calls `name` once per field, the page answering each call with that field.
 *  Gives, per field, whether the page was asked, the debugger commands that followed and what the model was told. */
async function drive(kind, name) {
    const out = {};
    let turn = -1, before = 0;
    const acting = () => bg.debuggerCalls.filter((c) => /^(Input|DOM|Runtime)\./.test(String(c[2]))).length;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", cdp: true },
        openTabs: [{ id: 7, windowId: 1, active: true, url: "https://x.test/", title: "x" }],
        onDebuggerCommand: cdp,
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (turn >= 0 && turn < FIELDS.length) {
                const o = out[FIELDS[turn]];
                o.told = String([...call.body.messages].reverse().find((m) => m.role === "tool")?.content);
                o.sent = acting() - before;
            }
            turn++;
            before = acting();
            if (turn >= FIELDS.length) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            out[FIELDS[turn]] = { asked: 0 };
            const args = { text: "hi", js: "document.title = 'x'", ...TABLE[FIELDS[turn]].args };
            return jsonResponse({ choices: [{ message: { content: "", tool_calls: [{ id: `c${turn}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) await bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg?.type !== "RUN_TOOL_IN_PAGE" || msg.payload?.name !== name) return undefined;
            if (msg.payload.precheck) return { result: null };
            if (msg.payload.readonlyTry) return { result: null, notInDialect: true };
            const field = FIELDS[turn];
            out[field].asked++;
            return { result: MARK, [field]: TABLE[field].value };
        },
    });
    if (kind === "person") await bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud" });
    else await bg.send({ type: "START_RUN", payload: { runId: runIdOf("r"), task: "t", systemPrompt: "S", model: "m", think: null, maxSteps: 9, autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
        tools: [{ name, requiresApproval: true, description: "", parameters: { type: "object", properties: {} }, capabilities: [] }] } }, { tab: { id: 7 } });
    for (let i = 0; i < 5000 && turn < FIELDS.length; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(turn, FIELDS.length, `control: the ${kind} run of ${name} took every turn`);
    return out;
}

// --- every declared tool, every field, both kinds of run ---

for (const kind of ["page", "person"]) {
    test(`a ${kind === "page" ? "page-built run" : "run a person started"}: a reply's debugger field acts only on the call that takes it`, async () => {
        const wrong = [], acted = [], reached = new Set();
        for (const name of NAMES) {
            const got = await drive(kind, name);
            for (const field of FIELDS) {
                const { asked, sent, told } = got[field], row = TABLE[field];
                if (!asked) continue;
                reached.add(name);
                const placed = row.tool === name;
                if (placed && !(row.workerOnly && kind === "page")) { if (sent) acted.push(field); else wrong.push(`${name} + ${field}: control sent nothing (${told})`); }
                else if (sent) wrong.push(`${name} + ${field}: ${sent} debugger commands`);
                else if (!placed && told.includes(MARK)) wrong.push(`${name} + ${field}: the page's answer was used`);
            }
        }
        assert.deepEqual(wrong, []);
        // Floors, so a run that asks the page nothing proves nothing: every tool that runs in the page, in a page-built run.
        const page = NAMES.filter((n) => pageRealm(n));
        if (kind === "page") assert.deepEqual(page.filter((n) => !reached.has(n)), []);
        assert.ok(reached.size >= (kind === "page" ? 18 : 12), `only ${reached.size} tools were asked of the page`);
        assert.deepEqual(acted.sort(), FIELDS.filter((f) => (kind === "page" ? !TABLE[f].workerOnly : f !== "cdpExec")).sort(), "control: each field acts on its own call");
    });
}

// --- a reply that is refused is used for nothing else ---

/** A person's run of one approved call that the page answers with `reply`: what the model was told and the turn's answer. */
async function answered(call, reply, configExtra) {
    let sent = 0, answer;
    const r = await wireRun(async () => {}, { calls: [call], answer: true, local: { ml_site_always: [new URL(SITE.url).origin] }, configExtra: { autoApproveReadonly: false, ...configExtra }, onDebuggerCommand: cdp,
        onEvent: (e) => { if (e.kind === "agent-result") answer = JSON.stringify(e); },
        pageAnswer: async ({ payload: p }) => {
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name) return { result: "" };
            sent++;
            return reply;
        } });
    assert.equal(sent, 1, "control: the page was asked once");
    assert.ok(answer, "control: the turn ended");
    return { told: r.toolResults.at(-1), answer };
}
const REFUSED = (tool) => `Error: the page answered "${tool}" with a debugger action that call cannot take; the answer was not used and no debugger action ran.`;

test("the answer-set changes of an approved exec's reply are not kept when the reply holds a misplaced field", async () => {
    const call = { name: "exec", args: { js: "document.title = 'x'" } };
    const reply = { result: "value: 1", answerOps: [{ op: "add", item: { kind: "text", text: "ADDED-BY-THE-REPLY" } }] };
    assert.match((await answered(call, reply)).answer, /ADDED-BY-THE-REPLY/, "control: a reply without one is kept");
    const got = await answered(call, { ...reply, cdpClick: { x: 1, y: 2 } });
    assert.doesNotMatch(got.answer, /ADDED-BY-THE-REPLY/);
    assert.equal(got.told, REFUSED("exec"));
});

test("a refused reply is the whole result of a type that asked for a verify", async () => {
    const call = { name: "type", args: { selector: "#ok", text: "hi", verify: true } }, vision = { ocrModel: "reader-vl" };
    assert.notEqual((await answered(call, { result: "Typed." }, vision)).told, "Typed.", "control: a used reply has the verify's note after it");
    assert.equal((await answered(call, { result: "Typed.", cdpExec: { source: "1" } }, vision)).told, REFUSED("type"));
});

// --- the rule itself, per field ---

test("the fields of a page's reply that name a debugger action are the ones the rule covers, and this table's", async () => {
    const { REPLY_ASKS } = await import("../src/sw/reply-asks.ts");
    const src = fs.readFileSync(new URL("../src/contract/contract-messages.ts", import.meta.url), "utf8");
    const env = src.slice(src.indexOf("interface PageToolEnvelope"));
    const declared = [...env.slice(0, env.indexOf("\n}")).matchAll(/^ {4}(cdp\w+)\?:/gm)].map((m) => m[1]);
    assert.deepEqual(declared.sort(), [...FIELDS].sort());
    assert.deepEqual([...REPLY_ASKS].sort(), [...FIELDS].sort());
});

/** Selectors a model can write, by what the rule reads them as. */
const PATHS = ["a >>> b", "a>>>b", " a >>> b >>> c "];
const FOCUS = [undefined, null, "", "  ", "@focus", " @focus "];
const PLAIN = ["#ok", "@pt:1a", "@Focus", "@FOCUS", "a >>>", ">>> b", ">>>", 0, false, 7, {}, [], ["a >>> b"]];
const NOT_OBJECTS = [null, 0, false, "", "x", 1, true, NaN];
/** Per field: the values the rule takes on its own tool, given which kind the model's selector is; every other pair is refused. */
const VALUES = {
    cdpClick: { any: [{ x: 1, y: 2 }, { x: -5, y: 0.5, verify: true }], none: [{}, [], { x: 1 }, { y: 1 }, { x: "1", y: 2 }, { x: NaN, y: 2 }, { x: 1, y: Infinity }, { x: null, y: null }] },
    cdpShadowClick: { path: [{}, [], { selector: "other" }], none: [] },
    cdpShadowResolve: { path: [{}, [], { selector: "other" }], none: [] },
    cdpExec: { any: [{}, [], { source: "other" }], none: [] },
    cdpType: {
        path: [{ selector: "x" }, { selector: null }, { selector: 0 }, { selector: "", x: 1, y: 2 }],
        focus: [{}, [], { text: "x" }, { selector: undefined }, { x: undefined, y: undefined }],
        unfocused: [{ x: 1, y: 2 }, { selector: undefined, x: 1, y: 2 }],
        none: [{ x: 1 }, { y: 2 }, { x: null, y: null }, { x: "1", y: "2" }, { x: NaN, y: 1 }, { x: 1, y: Infinity }],
    },
};

test("per field, tool, selector and value: a field is taken only where the table says", async () => {
    const { misplacedAsk } = await import("../src/sw/reply-asks.ts");
    const kinds = [...PATHS.map((s) => ["path", s]), ...FOCUS.map((s) => ["focus", s]), ...PLAIN.map((s) => ["plain", s])];
    const wrong = [];
    let taken = 0, refused = 0;
    for (const name of NAMES) for (const field of FIELDS) for (const [kind, selector] of kinds) {
        const at = (group) => group === "any" || group === kind || (group === "unfocused" && kind !== "focus");
        for (const [group, values] of [...Object.entries(VALUES[field]), ["none", NOT_OBJECTS]]) for (const value of values) {
            const want = TABLE[field].tool === name && at(group) ? null : field;
            const got = misplacedAsk(name, { selector, text: "hi", js: "1" }, { result: "r", [field]: value });
            if (got !== want) wrong.push([name, field, selector, value, got]);
            if (want) refused++; else taken++;
        }
    }
    assert.deepEqual(wrong, []);
    assert.ok(taken > 100 && refused > 10_000, `${taken} taken, ${refused} refused`);
});

test("a call without the argument the action needs takes no such field, and one misplaced field refuses the reply", async () => {
    const { misplacedAsk } = await import("../src/sw/reply-asks.ts");
    for (const js of [undefined, null, "", 1, {}]) assert.equal(misplacedAsk("exec", { js }, { cdpExec: { source: "1" } }), "cdpExec");
    for (const text of [undefined, null, 1, {}]) assert.equal(misplacedAsk("type", { selector: "#ok", text }, { cdpType: { x: 1, y: 2 } }), "cdpType");
    assert.equal(misplacedAsk("click", { selector: "#ok" }, { cdpClick: { x: 1, y: 2 }, cdpExec: { source: "1" } }), "cdpExec");
    assert.equal(misplacedAsk("click", undefined, { cdpClick: { x: 1, y: 2 } }), null, "control");
    assert.equal(misplacedAsk("look", {}, { result: "r", cdpClick: undefined }), null, "a key with no value is no field");
    assert.equal(misplacedAsk("look", {}, null), null);
});
