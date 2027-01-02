// payload-tool-bounds.test.mjs — the size bounds on a page's tool descriptors in START_RUN: every page-written
// string of a tool, and the list as a whole, counted in UTF-8 bytes and refused (never clipped) at the router, before
// the start card or the model's offer is built.
//
// START_RUN is the only run-control message whose payload carries a tools list (RESUME_RUN and INJECT_MESSAGE read the
// stored run's), and the only way a page's tools reach the worker: `ml.defineTool` builds a local object and sends
// nothing. The checker is `runControlPayloadError` (src/sw/run-payload-check.ts), run at the top of `route()`
// (src/background.ts); the bounds are `RUN_PAYLOAD_LIMITS`, read here, never restated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const BOUND_RUN = runIdOf("boundrun1");
const { runControlPayloadError, RUN_PAYLOAD_LIMITS: L } = await import("../src/sw/run-payload-check.ts");
const { RUN_CONTROL_TYPES } = await import("../src/page-relay.ts");

const bytes = (v) => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v));
const tool = (o = {}) => ({ name: "site_tool", description: "d", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], ...o });
const start = (tools) => ({ runId: BOUND_RUN, task: "t", systemPrompt: "S", tools, model: "m", think: null, maxSteps: 3, autoApprovePython: false, autoApproveReadonly: false, surface: "off" });
const check = (tools) => runControlPayloadError("START_RUN", start(tools));
/** A string of exactly `n` UTF-8 bytes, ASCII. */
const ascii = (n) => "a".repeat(n);
/** A parameters schema whose JSON is exactly `n` bytes (n >= 40). */
const schemaOf = (n) => {
    const base = { type: "object", properties: { q: { type: "string", description: "" } } };
    const s = { ...base, properties: { q: { type: "string", description: ascii(n - bytes(base)) } } };
    assert.equal(bytes(s), n, "the schema is the size asked");
    return s;
};

// --- the bounds exist, are byte counts, and admit everything the extension builds ---

test("every tool bound is a positive whole number of bytes in RUN_PAYLOAD_LIMITS", () => {
    for (const k of ["toolName", "toolDescriptionBytes", "toolSchemaBytes", "toolSummaryBytes", "capabilityBytes", "toolsTotalBytes"]) {
        assert.ok(Number.isInteger(L[k]) && L[k] > 0, `${k}: ${L[k]}`);
    }
});

test("every builtin's own description and schema, as the worker builds them for any run, passes the bounds", async () => {
    const { builtinTexts } = await import("../src/sw/builtin-texts.ts");
    for (const facts of [{}, { crossOrigin: true, docs: true, toolTokens: true, exec: true, driverSees: true }, { toolTokens: true, exec: true }]) {
        const tools = [...builtinTexts("https://site.example/", facts)].map(([name, t]) => tool({ name, description: t.description, parameters: t.parameters, summary: name }));
        assert.ok(tools.length > 10, "positive control: the builtins were built");
        assert.equal(check(tools), null, JSON.stringify(facts));
    }
});

// --- each page-written field: at the bound accepted, one byte over refused, by name ---

const FIELDS = [
    ["description", "toolDescriptionBytes", (n) => tool({ description: ascii(n) })],
    ["parameters", "toolSchemaBytes", (n) => tool({ parameters: schemaOf(n) })],
    ["summary", "toolSummaryBytes", (n) => tool({ summary: ascii(n) })],
    ["capabilities[0]", "capabilityBytes", (n) => tool({ capabilities: [ascii(n)] })],
    ["name", "toolName", (n) => tool({ name: ascii(n) })],
    ["remote.toolId", "toolName", (n) => tool({ remote: { via: "openwebui", toolId: ascii(n), fn: "f" } })],
    ["remote.fn", "toolName", (n) => tool({ remote: { via: "openwebui", toolId: "t", fn: ascii(n) } })],
];

for (const [field, key, make] of FIELDS) {
    test(`tools[0].${field}: at ${key} bytes it is accepted; one byte over, START_RUN is refused naming the field and the bound`, () => {
        assert.equal(check([make(L[key])]), null, "at the bound");
        const e = check([make(L[key] + 1)]);
        assert.ok(e?.startsWith(`START_RUN refused: tools[0].${field} `), `over: ${e?.slice(0, 200)}`);
        assert.ok(e.includes(`${L[key]} bytes`), `the bound in bytes: ${e}`);
    });
}

test("bytes, not characters: a description one multi-byte character over the bound is refused although it has fewer characters", () => {
    const at = ascii(L.toolDescriptionBytes - 3) + "€";
    assert.equal(bytes(at), L.toolDescriptionBytes);
    assert.equal(check([tool({ description: at })]), null, "exactly at the bound");
    const over = ascii(L.toolDescriptionBytes - 2) + "€";
    assert.ok(over.length < L.toolDescriptionBytes, "fewer characters than the bound");
    assert.match(check([tool({ description: over })]) ?? "", /^START_RUN refused: tools\[0\]\.description /);
});

test("a non-ASCII tool name within 128 characters but over 128 bytes is now refused (the name was counted in characters)", () => {
    const at = "é".repeat(L.toolName / 2);
    assert.equal(check([tool({ name: at })]), null, `${at.length} characters, ${bytes(at)} bytes`);
    const over = "é".repeat(L.toolName / 2 + 1);
    assert.ok(over.length <= 128, "within the old character bound");
    assert.match(check([tool({ name: over })]) ?? "", /^START_RUN refused: tools\[0\]\.name /);
});

test("nesting inside parameters: the payload's depth bound holds there, at the bound accepted and one deeper refused", () => {
    // payload 0, tools 1, the tool 2, parameters 3: a chain of k objects from parameters puts its last at depth 2 + k.
    const chain = (k) => { let o = {}; for (let i = 1; i < k; i++) o = { a: o }; return o; };
    assert.equal(check([tool({ parameters: chain(L.depth - 2) })]), null, "the innermost object at the bound");
    assert.match(check([tool({ parameters: chain(L.depth - 1) })]) ?? "", /nested deeper than/);
});

// --- the list as a whole ---

test("the tools list in total: many tools each under every bound, at toolsTotalBytes accepted, one byte over refused", () => {
    const per = L.toolDescriptionBytes - 64;
    const n = Math.ceil(L.toolsTotalBytes / per) + 1;
    assert.ok(n <= L.tools, `${n} tools fit the count bound`);
    const fill = (target) => {
        const tools = Array.from({ length: n }, (_, i) => tool({ name: `t${i}`, description: "" }));
        let room = target - bytes(tools);
        for (const t of tools) { const take = Math.min(per, room); t.description = ascii(take); room -= take; }
        assert.equal(room, 0, "the list reaches the size asked");
        assert.equal(bytes(tools), target);
        return tools;
    };
    assert.equal(check(fill(L.toolsTotalBytes)), null, "at the total bound");
    const e = check(fill(L.toolsTotalBytes + 1));
    assert.ok(e?.startsWith("START_RUN refused: tools "), `over: ${e?.slice(0, 200)}`);
    assert.ok(e.includes(`${L.toolsTotalBytes} bytes`), e);
});

// --- every field the extension's own descriptor carries is bounded: walked, not listed ---

test("every string, string list and object field of a tool descriptor, the remote sub-shape included, is refused when oversized", async () => {
    const { toolDescriptors } = await import("../src/agent/run-assembly.ts");
    // The descriptor exactly as the extension builds one, every optional field present: what a page's START_RUN mirrors.
    const [d] = toolDescriptors([{ name: "srv_tool", description: "d", parameters: { type: "object", properties: {} }, summary: "s", run: () => "", requiresApproval: true,
        capabilities: ["vision"], precheck: () => null, remote: { via: "openwebui", toolId: "t", fn: "f" } }]);
    assert.equal(check([d]), null, "positive control: the descriptor passes");
    const huge = ascii(L.toolsTotalBytes + 1);
    const leaves = [];
    const walk = (v, path) => {
        if (typeof v === "string") leaves.push([path, huge]);
        else if (Array.isArray(v)) { if (v.every((x) => typeof x === "string")) leaves.push([`${path}[0]`, huge, (o) => (o.capabilities = [huge])]); }
        else if (v && typeof v === "object") {
            if (path === "parameters") leaves.push([path, { type: "object", description: huge }]);
            else for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
        }
    };
    walk(d, "");
    assert.deepEqual(leaves.map(([p]) => p).sort(), ["capabilities[0]", "description", "name", "parameters", "remote.fn", "remote.toolId", "remote.via", "summary"].sort(), "the walk saw every field");
    for (const [path, value, put] of leaves) {
        const t = structuredClone(d);
        if (put) put(t);
        else { const ks = path.split("."); let o = t; for (const k of ks.slice(0, -1)) o = o[k]; o[ks.at(-1)] = value; }
        assert.ok(check([t])?.startsWith("START_RUN refused: "), `${path} oversized is refused`);
    }
});

// --- the carriers: which run-control message can bring a tools list ---

test("only START_RUN carries a tools list: RESUME_RUN and INJECT_MESSAGE leave an oversized tools field unread, and the run keeps its stored tools", { timeout: 20_000 }, async () => {
    assert.deepEqual([...RUN_CONTROL_TYPES].sort(), ["INJECT_MESSAGE", "PAGE_CANCEL_RUN", "RESUME_RUN", "START_RUN"], "the run-control types this row covers");
    const { bg } = worker();
    assert.equal((await bg.send({ type: "START_RUN", payload: start([tool()]) }, page))?.data?.summary, "done", "positive control: a run to resume");
    const huge = [tool({ name: "planted", description: ascii(L.toolsTotalBytes + 1) })];
    const res = await bg.send({ type: "RESUME_RUN", payload: { runId: BOUND_RUN, task: "go on", tools: huge } }, page);
    assert.equal(res?.data?.summary, "done", `the resume ran: ${JSON.stringify(res)?.slice(0, 200)}`);
    const offered = (bg.calls.at(-1)?.body?.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(offered.includes("site_tool") && !offered.includes("planted"), `the stored tools were offered: ${offered}`);
});

// --- refused at the router: no card, no run, no request ---

const SITE = "https://site.example/page";
const page = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0, documentId: "doc-7" };
function worker() {
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-x", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, local: { ml_site_always: ["https://site.example"] }, openTabs: [{ id: 7, url: SITE, title: "Site" }],
        onFetch: (call) => (call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})),
        onTabMessage: async (_t, msg) => (msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    return { bg };
}

for (const [field, key, make] of FIELDS.slice(0, 3)) {
    test(`a START_RUN whose tools[0].${field} is one byte over is refused at the router: no start card, no run registered, no model request, nothing sent to the tab`, { timeout: 20_000 }, async () => {
        const { bg } = worker();
        const res = await bg.send({ type: "START_RUN", payload: start([make(L[key] + 1)]) }, page);
        assert.ok(res?.error?.startsWith(`START_RUN refused: tools[0].${field} `), JSON.stringify(res)?.slice(0, 200));
        assert.equal(bg.calls.filter((c) => c.url.includes("/chat/completions")).length, 0, "no model request");
        assert.equal(bg.tabMessages.filter(([, m]) => m?.type !== "PRESENCE_CHECK").length, 0, "nothing reached the tab");
        const held = JSON.parse(JSON.stringify(bg.context.__mlRunStateForTest()));
        assert.equal(held.pendingApprovals, 0, "no card is up");
        assert.deepEqual([held.controllers, held.bgRuns, held.starting], [[], [], []], "no run registered");
    });
}
