// redteam-tool-cap.test.mjs — a hostile page's tool descriptors in START_RUN: every page-written string of a tool,
// and the list as a whole, is bounded in UTF-8 bytes and refused whole at the router, before the start card, the run
// registry, builtin text replacement or any model request; the refusal carries the field and its bound and nothing of
// the payload. Bounds are read from `RUN_PAYLOAD_LIMITS` (src/sw/run-payload-check.ts), never restated here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { runControlPayloadError, RUN_PAYLOAD_LIMITS } = await import("../src/sw/run-payload-check.ts");
const { ourToolTexts } = await import("../src/sw/builtin-texts.ts");

const T = { timeout: 30000 };
const L = RUN_PAYLOAD_LIMITS ?? {};

/** A bound from the one table; a key not there yet fails the row naming it. */
function need(key) {
    const v = L[key];
    assert.ok(Number.isInteger(v) && v > 0, `RUN_PAYLOAD_LIMITS.${key} is not defined (got ${JSON.stringify(v)}): the bound is not in the one table yet`);
    return v;
}

const bytes = (v) => Buffer.byteLength(typeof v === "string" ? v : JSON.stringify(v));
const ascii = (n) => "a".repeat(n);
/** Random uppercase letters of `n`; private to `marker`, which only runs inside a marker draw. */
const randomUpper = (n) => Array.from(randomBytes(n), (b) => String.fromCharCode(65 + (b % 26))).join("");
/** True only while `freshMarker` calls `marker`; `marker` refuses to run outside it. */
let drawingMarker = false;
/**
 * A generated marker of uppercase letters only. Throws unless called from a `freshMarker` draw, so a row cannot
 * draw a marker that skipped the redraw: the only way to get one is `freshMarker`, which collects the wire text
 * a control marker produces first.
 */
const marker = (n = 24) => {
    if (!drawingMarker) throw new Error("marker() runs only inside a marker draw (freshMarker): a marker must be drawn free of the wire text's 4-letter windows");
    return randomUpper(n);
};
const tool = (o = {}) => ({ name: "site_tool", description: "d", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], ...o });
const start = (tools, extra = {}) => ({ runId: runIdOf("caprun1"), task: "t", systemPrompt: "S", tools, model: "m", think: null, maxSteps: 3, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...extra });
const check = (tools) => runControlPayloadError("START_RUN", start(tools));
const SCHEMA_BASE = { type: "object", properties: { q: { type: "string", description: "" } } };

/** A parameters schema whose JSON is exactly `n` UTF-8 bytes, with `prefix` as the first characters of its description. */
function schemaWith(n, prefix = "") {
    const preBytes = Buffer.byteLength(JSON.stringify(prefix).slice(1, -1));
    const pad = n - bytes(SCHEMA_BASE) - preBytes;
    assert.ok(pad >= 0, `schemaWith(${n}): no room for the prefix`);
    const s = { type: "object", properties: { q: { type: "string", description: prefix + "a".repeat(pad) } } };
    assert.equal(bytes(s), n, "the schema is the size asked");
    return s;
}

/** The one refusal shape: the field's path and its bound in bytes, nothing else. */
function expectRefusal(err, path, bound) {
    const want = `START_RUN refused: ${path} is longer than ${bound} bytes.`;
    assert.equal(err, want, `the refusal names the field and its bound only; got ${JSON.stringify(err)?.slice(0, 200)}`);
    assert.ok(want.length < 200, "the refusal is short");
    assert.ok(!want.includes("[REDACTED"), "no scrub marker in the refusal");
}

// --- the bounds exist, and each page-written tool field admits the bound and refuses one byte over ---

test("the tool bounds are positive whole numbers in RUN_PAYLOAD_LIMITS", () => {
    for (const k of ["toolName", "toolDescriptionBytes", "toolSchemaBytes", "toolSummaryBytes", "capabilityBytes", "toolsTotalBytes"]) assert.ok(Number.isInteger(need(k)), k);
});

const FIELDS = [
    ["description", "toolDescriptionBytes", (n) => tool({ description: ascii(n) })],
    ["parameters", "toolSchemaBytes", (n) => tool({ parameters: schemaWith(n) })],
    ["summary", "toolSummaryBytes", (n) => tool({ summary: ascii(n) })],
    ["capabilities[0]", "capabilityBytes", (n) => tool({ capabilities: [ascii(n)] })],
    ["name", "toolName", (n) => tool({ name: ascii(n) })],
    ["remote.toolId", "toolName", (n) => tool({ remote: { via: "openwebui", toolId: ascii(n), fn: "f" } })],
    ["remote.fn", "toolName", (n) => tool({ remote: { via: "openwebui", toolId: "t", fn: ascii(n) } })],
];

for (const [field, key, make] of FIELDS) {
    test(`tools[0].${field}: at ${key} bytes accepted; one byte over refused naming the field and the bound only`, () => {
        const b = need(key);
        assert.equal(check([make(b)]), null, `at the bound (${b} bytes)`);
        const err = check([make(b + 1)]);
        expectRefusal(err, `tools[0].${field}`, b);
        assert.ok(!err.includes("aaaa"), "no fragment of the over-bound text in the refusal");
    });
}

// --- bytes, not characters ---

test("a 3-byte character in the description: bound-1 and bound accepted, bound+1 refused though it has fewer characters than the bound", () => {
    const b = need("toolDescriptionBytes");
    for (const [n, d] of [[b - 1, ascii(b - 4) + "€"], [b, ascii(b - 3) + "€"]]) {
        assert.equal(bytes(d), n);
        assert.equal(check([tool({ description: d })]), null, `${n} bytes accepted`);
    }
    const over = ascii(b - 2) + "€";
    assert.equal(bytes(over), b + 1);
    assert.ok(over.length < b, `fewer characters (${over.length}) than the bound (${b})`);
    expectRefusal(check([tool({ description: over })]), "tools[0].description", b);
});

test("a 4-byte astral character in the description: bound-1 and bound accepted, bound+1 refused though its UTF-16 length is under the bound", () => {
    const b = need("toolDescriptionBytes");
    for (const [n, d] of [[b - 1, ascii(b - 5) + "😀"], [b, ascii(b - 4) + "😀"]]) {
        assert.equal(bytes(d), n);
        assert.equal(check([tool({ description: d })]), null, `${n} bytes accepted`);
    }
    const over = ascii(b - 3) + "😀";
    assert.equal(bytes(over), b + 1);
    assert.ok(over.length < b, `UTF-16 length (${over.length}) under the bound (${b})`);
    expectRefusal(check([tool({ description: over })]), "tools[0].description", b);
});

test("parameters are counted in the JSON bytes sent: a multi-byte character at bound-1 and bound accepted, bound+1 refused", () => {
    const b = need("toolSchemaBytes");
    for (const n of [b - 1, b]) assert.equal(check([tool({ parameters: schemaWith(n, "€") })]), null, `${n} JSON bytes accepted`);
    expectRefusal(check([tool({ parameters: schemaWith(b + 1, "€") })]), "tools[0].parameters", b);
});

test("parameters are counted in the JSON bytes sent: a control character, escaped six bytes each in the JSON, is over the bound although its raw string length is under half of it", () => {
    const b = need("toolSchemaBytes");
    const ctrl = "\u0001".repeat(10_900);
    const at = schemaWith(b, ctrl);
    assert.ok(at.properties.q.description.length < b / 2, "the raw description string is far shorter than the bound");
    assert.equal(check([tool({ parameters: at })]), null, `exactly ${b} JSON bytes accepted`);
    const over = schemaWith(b + 1, ctrl);
    assert.ok(over.properties.q.description.length < b, "raw string length under the bound");
    expectRefusal(check([tool({ parameters: over })]), "tools[0].parameters", b);
});

test("a tool name within the old 128 characters but over 128 bytes is refused; at 128 bytes accepted", () => {
    const b = need("toolName");
    assert.equal(check([tool({ name: "é".repeat(b / 2) })]), null, `${b / 2} characters, ${b} bytes accepted`);
    const over = "é".repeat(b / 2 + 1);
    assert.ok(over.length <= 128, "within the old character bound");
    expectRefusal(check([tool({ name: over })]), "tools[0].name", b);
});

// --- depth: the size bound holds at depth 60; the nesting bound holds at 64 and 65; a 50,000-level schema is refused cleanly ---

/** `n` wrapper objects around `leaf`: with `parameters` at depth 3, the leaf sits at depth 3 + n. */
const wrap = (n, leaf) => { let o = leaf; for (let i = 0; i < n; i++) o = { a: o }; return o; };

test("the parameters size bound is checked at depth 60: at the bound accepted, one byte over refused as the size, not as nesting", () => {
    const b = need("toolSchemaBytes");
    assert.ok(need("depth") >= 60, "a leaf at depth 60 is inside the nesting bound");
    const overhead = bytes(wrap(57, { type: "object", description: "" }));
    const at = wrap(57, { type: "object", description: ascii(b - overhead) });
    assert.equal(bytes(at), b, "the schema is exactly at the bound, its leaf at depth 60");
    assert.equal(check([tool({ parameters: at })]), null, "at the bound at depth 60 accepted");
    const over = wrap(57, { type: "object", description: ascii(b - overhead + 1) });
    expectRefusal(check([tool({ parameters: over })]), "tools[0].parameters", b);
});

test("nesting inside parameters: the innermost object at depth 64 accepted; at depth 65 refused as nesting", () => {
    const d = need("depth");
    assert.equal(check([tool({ parameters: wrap(d - 3, {}) })]), null, `innermost object at depth ${d} accepted`);
    assert.equal(check([tool({ parameters: wrap(d - 2, {}) })]), `START_RUN refused: payload is nested deeper than ${d} levels.`);
});

test("a 50,000-level parameters schema is refused cleanly, with the nesting bound and no stack overflow", () => {
    const d = need("depth");
    const deep = wrap(50_000, {});
    const t0 = Date.now();
    let err, threw = null;
    try { err = check([tool({ parameters: deep })]); } catch (e) { threw = e; }
    assert.equal(threw, null, `the check threw instead of refusing: ${threw?.message}`);
    assert.equal(err, `START_RUN refused: payload is nested deeper than ${d} levels.`);
    assert.ok(Date.now() - t0 < 5000, "the walk is iterative and bounded");
});

// --- the list as a whole: the total bound and the count bound ---

test("many tools each at the description bound, count under the count bound: the list over toolsTotalBytes is refused as the total", () => {
    const bd = need("toolDescriptionBytes"), total = need("toolsTotalBytes"), count = need("tools");
    const n = Math.floor(total / bd) + 1;
    assert.ok(n <= count, `${n} tools fit the count bound ${count}`);
    const tools = Array.from({ length: n }, (_, i) => tool({ name: `t${i}`, description: ascii(bd) }));
    assert.equal(check([tools[0]]), null, "positive control: one of them alone is within every bound");
    assert.ok(bytes(tools) > total, `the list (${bytes(tools)} bytes) is over ${total}`);
    expectRefusal(check(tools), "tools", total);
});

test("the count bound: 256 tiny tools accepted; 257 refused as the count, the list far under the total bound", () => {
    const count = need("tools"), total = need("toolsTotalBytes");
    const tiny = (n) => Array.from({ length: n }, (_, i) => tool({ name: `t${i}` }));
    assert.equal(check(tiny(count)), null, `at ${count} tools accepted`);
    assert.ok(bytes(tiny(count + 1)) < total, "the 257-tool list is under the total bound, so the count is what refused");
    assert.equal(check(tiny(count + 1)), `START_RUN refused: tools has ${count + 1} entries, more than ${count}.`);
});

// --- enumeration: every field the tool shape's validator reads is bounded or refused when mistyped ---

/** Top-level field names of the object literal passed to `shape({...})` in run-payload-check.ts. */
function shapeKeys(src, name) {
    const head = new RegExp(`const\\s+${name}\\s*=\\s*shape\\(\\s*\\{`).exec(src);
    assert.ok(head, `run-payload-check.ts has no \`const ${name} = shape({...})\` to walk`);
    const keys = [];
    let i = head.index + head[0].length, depth = 1, atStart = true;
    while (i < src.length && depth > 0) {
        const c = src[i];
        if (c === '"' || c === "'" || c === "`") {
            const q = c;
            i++;
            while (i < src.length && src[i] !== q) { if (src[i] === "\\") i++; i++; }
            i++;
            continue;
        }
        if (atStart) {
            const m = /^\s*([A-Za-z_$][\w$]*)\s*:/.exec(src.slice(i));
            if (m) { keys.push(m[1]); i += m[0].length; atStart = false; continue; }
            atStart = false;
        }
        if (c === "{" || c === "[" || c === "(") depth++;
        else if (c === "}" || c === "]" || c === ")") { depth--; if (depth === 0) break; }
        else if (c === "," && depth === 1) atStart = true;
        i++;
    }
    return keys;
}

test("enumeration: every string and object field of the tool shape, remote's sub-shape included, is bounded by its own key and refused naming the field and the bound; any other field is refused when mistyped; a field with no probe fails here", () => {
    const src = fs.readFileSync(new URL("../src/sw/run-payload-check.ts", import.meta.url), "utf8");
    const toolKeys = shapeKeys(src, "tool");
    const remoteKeys = shapeKeys(src, "remote");
    assert.ok(toolKeys.includes("description") && toolKeys.includes("parameters") && toolKeys.includes("capabilities"), `walked the tool shape: ${toolKeys}`);
    assert.ok(remoteKeys.includes("toolId") && remoteKeys.includes("fn"), `walked the remote shape: ${remoteKeys}`);
    const total = need("toolsTotalBytes");
    const huge = ascii(Math.floor(total / 2));
    const SIZED = {
        name: ["name", "toolName", (v) => v],
        description: ["description", "toolDescriptionBytes", (v) => v],
        parameters: ["parameters", "toolSchemaBytes", (v) => ({ type: "object", description: v })],
        summary: ["summary", "toolSummaryBytes", (v) => v],
        capabilities: ["capabilities[0]", "capabilityBytes", (v) => [v]],
    };
    let sized = 0;
    for (const key of toolKeys) {
        if (key === "remote") {
            for (const rk of remoteKeys) {
                const t = tool({ remote: { via: "openwebui", toolId: "t", fn: "f", [rk]: rk === "via" ? "not-a-via" : huge } });
                assert.ok(bytes(t) < total, `remote.${rk}: the single tool is under the total bound`);
                if (rk === "via") { assert.match(check([t]) ?? "", /^START_RUN refused: tools\[0\]\.remote\.via /, "remote.via is an enum"); continue; }
                expectRefusal(check([t]), `tools[0].remote.${rk}`, need("toolName"));
                sized++;
            }
            continue;
        }
        const probe = SIZED[key];
        if (probe) {
            const [path, limit, make] = probe;
            const t = tool({ [key]: make(huge) });
            assert.ok(bytes(t) < total, `${key}: the single tool is under the total bound`);
            expectRefusal(check([t]), `tools[0].${path}`, need(limit));
            sized++;
            continue;
        }
        if (key === "requiresApproval" || key === "precheck") {
            assert.match(check([tool({ [key]: "yes" })]) ?? "", new RegExp(`^START_RUN refused: tools\\[0\\]\\.${key} `), `${key} is a boolean`);
            continue;
        }
        assert.fail(`run-payload-check.ts's tool shape has field "${key}" with no probe here: give it a byte bound in RUN_PAYLOAD_LIMITS and add it to this row`);
    }
    assert.ok(sized >= 7, `sized fields probed: ${sized}`);
});

test("an over-bound description under a builtin's name is refused before builtin text replacement, while the same name within the bound passes the check and is replaced on the card", () => {
    const bd = need("toolDescriptionBytes");
    // Positive control: ourToolTexts swaps in the extension's own text for a builtin name (the card path).
    const small = tool({ name: "fetch_url", description: "the page's own words" });
    const replaced = ourToolTexts({ tools: [small], crossOrigin: false, toolTokens: false }, "https://site.example/").tools[0];
    assert.notEqual(replaced.description, small.description, "positive control: a builtin name's text is replaced");
    assert.equal(check([small]), null, "positive control: the same name within the bound passes the payload check");
    // Hostile: the page's own over-bound description under the builtin name is the one that is refused.
    const over = tool({ name: "fetch_url", description: ascii(bd + 1) });
    expectRefusal(check([over]), "tools[0].description", bd);
});

// --- the router: refused whole before any card, run, builtin text replacement or model request ---

const SITE = "https://site.example/page";
const ORIGIN = "https://site.example";
const page = { tab: { id: 7, url: SITE }, url: SITE, origin: ORIGIN, frameId: 0, documentId: "doc-7" };
const shell = { tab: { id: 7, url: SITE }, url: SITE, frameId: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, n = 400) { for (let i = 0; i < n && !fn(); i++) await sleep(2); return fn(); }

/** A worker whose site may use window.ml at agent level `level`: one model reply "done"; requests, events and tab messages kept. */
function world({ level = "always", local = {} } = {}) {
    const models = [], events = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: `sk-${randomUpper(20).toLowerCase()}`, model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, siteAgents: null,
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: level }, ...local },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            models.push(call.body);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (tabId, msg) => {
            if (msg?.type === "ML_DEBUG_TO_PAGE") events.push({ tabId, ...JSON.parse(JSON.stringify(msg.event)) });
            if (msg?.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    const asks = () => events.filter((e) => e.kind === "agent-start-ask").map((e) => e.ask);
    return { bg, models, events, asks };
}

const offeredIn = (body) => (body?.tools ?? []).map((t) => t.function ?? t);

/** The wire texts the leak check scans while a control-marker pass runs (`assertRefusedWhole`'s `wire`). Null outside one. */
let collectingWire = null;
const noteWire = (wire) => { if (collectingWire) collectingWire.push(String(wire ?? "")); };

/** Whether `m` or any 4-letter window of it occurs in `text`: the scan `assertRefusedWhole` makes. */
function fragmentIn(text, m) {
    const t = String(text ?? "");
    if (t.includes(m)) return true;
    for (let i = 0; i + 4 <= m.length; i++) if (t.includes(m.slice(i, i + 4))) return true;
    return false;
}

/** A fixed marker of `n` uppercase letters for a row's control pass, different from the drawn one: all `Z`s, whose
 *  only 4-letter window is `ZZZZ` and which no fixed wording in the wire carries; a collision fails the pass loudly. */
const controlMarker = (n = 24) => "Z".repeat(n);

/** Runs a row body driven by the control marker and collects every wire text its leak check scans. */
async function collectWire(run) {
    collectingWire = [];
    try { await run(); return collectingWire.join("\n---\n"); } finally { collectingWire = null; }
}

/**
 * A row's only source of markers. Runs the row body once with a different control marker to collect the wire
 * texts its leak check scans, then draws an uppercase marker (inside the draw, the only place `marker()` will run)
 * until none of its 4-letter windows occurs in that wire text (cap 10,000). `assertRefusedWhole`'s scan and
 * window are unchanged: only the draw rejects a marker whose windows occur in fixed wording the wire always holds
 * (such a collision is a false red, not a leak).
 */
async function freshMarker(row, n = 24) {
    const ctl = controlMarker(n);
    const fixed = await collectWire(() => row(ctl));
    assert.ok(!fragmentIn(fixed, ctl), "control: the control marker's own windows occur in the wire text; pick another control");
    for (let i = 0; i < 10000; i++) {
        let m;
        drawingMarker = true;
        try { m = marker(n); } finally { drawingMarker = false; }
        if (m !== ctl && !fragmentIn(fixed, m)) return m;
    }
    throw new Error("could not draw a marker free of the wire text's 4-letter windows");
}

/** The refusal reached the page as the field-and-bound sentence only, and nothing else happened. */
async function assertRefusedWhole(w, res, expected, markers, label) {
    assert.equal(res?.error, expected, `${label}: the page is told the field and the bound only; got ${JSON.stringify(res)?.slice(0, 300)}`);
    assert.ok(String(res.error).length < 200, `${label}: the refusal is short`);
    assert.ok(!String(res.error).includes("[REDACTED"), `${label}: no scrub marker in the refusal`);
    assert.equal(w.models.length, 0, `${label}: no model request`);
    assert.equal(w.events.length, 0, `${label}: no event drawn`);
    assert.equal(w.bg.tabMessages.filter(([, m]) => m?.type !== "PRESENCE_CHECK").length, 0, `${label}: nothing reached the tab (no card)`);
    const held = JSON.parse(JSON.stringify(w.bg.context.__mlRunStateForTest()));
    assert.equal(held.pendingApprovals, 0, `${label}: no card is up`);
    assert.deepEqual([held.controllers, held.bgRuns, held.starting, held.inboxes], [[], [], [], []], `${label}: no run registered`);
    const logs = JSON.parse(JSON.stringify((await w.bg.context.__mlRunLog.all()) ?? null));
    assert.deepEqual(logs, [], `${label}: no run-log record, so no scrub record`);
    const wire = JSON.stringify({ calls: w.bg.calls, tab: w.bg.tabMessages, events: w.events, held, logs, res });
    noteWire(wire);
    for (const m of markers) {
        assert.ok(!wire.includes(m), `${label}: the marker is in nothing`);
        for (let i = 0; i + 4 <= m.length; i++) assert.ok(!wire.includes(m.slice(i, i + 4)), `${label}: no 4-char fragment of the marker is anywhere`);
    }
}

test("at the bound accepted at the router: description, parameters, summary and a capabilities item each at its bound start a run and are offered byte-equal as sent", T, async () => {
    const bd = need("toolDescriptionBytes"), bp = need("toolSchemaBytes"), bs = need("toolSummaryBytes"), bc = need("capabilityBytes");
    const sent = tool({ name: "at_bound", description: ascii(bd), parameters: schemaWith(bp), summary: ascii(bs), capabilities: ["vision", ascii(bc)] });
    assert.ok(bytes([sent]) < need("toolsTotalBytes"), "the tool is under the total bound");
    const w = world();
    const res = await w.bg.send({ type: "START_RUN", payload: start([sent]) }, page);
    assert.equal(res?.data?.summary, "done", `the run ran: ${JSON.stringify(res)?.slice(0, 300)}`);
    assert.equal(w.models.length, 1, "one model request");
    const [offered] = offeredIn(w.models[0]);
    assert.equal(offered.name, "at_bound");
    assert.equal(offered.description, sent.description, "description offered byte-equal");
    assert.ok(Buffer.from(JSON.stringify(offered.parameters)).equals(Buffer.from(JSON.stringify(sent.parameters))), "parameters offered byte-equal");
});

test("control: an ordinary page tool passes the router and is offered byte-equal to the page's own descriptor (today's behaviour)", T, async () => {
    const sent = tool({ name: "site_filter", description: "Filter the list on this page.", parameters: { type: "object", properties: { needle: { type: "string", description: "text" }, limit: { type: "number" } }, required: ["needle"] }, summary: "filter", capabilities: ["vision", "answer"] });
    const w = world();
    const res = await w.bg.send({ type: "START_RUN", payload: start([sent]) }, page);
    assert.equal(res?.data?.summary, "done", `${JSON.stringify(res)?.slice(0, 300)}`);
    assert.equal(w.models.length, 1);
    const [offered] = offeredIn(w.models[0]);
    assert.equal(offered.name, sent.name);
    assert.equal(offered.description, sent.description);
    assert.deepEqual(offered.parameters, sent.parameters);
    assert.ok(Buffer.from(JSON.stringify(offered.parameters)).equals(Buffer.from(JSON.stringify(sent.parameters))), "byte-equal schema");
});

for (const [field, key, make] of [
    ["description", "toolDescriptionBytes", (v) => tool({ name: "over_tool", description: v })],
    ["parameters", "toolSchemaBytes", (v) => tool({ name: "over_tool", parameters: { type: "object", description: v } })],
    ["summary", "toolSummaryBytes", (v) => tool({ name: "over_tool", summary: v })],
    ["capabilities[0]", "capabilityBytes", (v) => tool({ name: "over_tool", capabilities: [v] })],
]) {
    test(`tools[1].${field} one byte over its bound, beside a valid tool: refused whole at the router, the marker in nothing, nothing through sw-scrub`, T, async () => {
        const row = async (m) => {
            const b = need(key);
            const over = make(m + ascii(b + 1 - m.length));
            const payload = start([tool({ name: "legit_tool", description: "ok" }), over]);
            const expected = `START_RUN refused: tools[1].${field} is longer than ${b} bytes.`;
            assert.equal(runControlPayloadError("START_RUN", payload), expected, "the payload check itself answers exactly this sentence");
            const w = world({ local: { ml_secret_registry: [{ name: "CAPSECRET", value: m }] } });
            const res = await w.bg.send({ type: "START_RUN", payload }, page);
            await assertRefusedWhole(w, res, expected, [m], `tools[1].${field}`);
        };
        await row(await freshMarker(row));
    });
}

test("the total bound at the router: many tools each within every per-field bound and under the count bound, refused as the total", T, async () => {
    const row = async (m) => {
        const bd = need("toolDescriptionBytes"), total = need("toolsTotalBytes"), count = need("tools");
        const n = Math.floor(total / bd) + 1;
        assert.ok(n <= count, `${n} tools fit the count bound`);
        const tools = Array.from({ length: n }, (_, i) => tool({ name: `t${i}`, description: i === 0 ? ascii(bd - m.length) + m : ascii(bd) }));
        assert.ok(bytes(tools) > total, "the list is over the total");
        const payload = start(tools);
        const expected = `START_RUN refused: tools is longer than ${total} bytes.`;
        assert.equal(runControlPayloadError("START_RUN", payload), expected);
        const w = world({ local: { ml_secret_registry: [{ name: "CAPSECRET", value: m }] } });
        const res = await w.bg.send({ type: "START_RUN", payload }, page);
        await assertRefusedWhole(w, res, expected, [m], "tools total");
    };
    await row(await freshMarker(row));
});

test("at the site's ask level: the start card quotes a within-bound site tool's text (positive control); an over-bound tool under a builtin's name raises no card, draws no event and sends no request", T, async () => {
    const row = async (m) => {
        const bd = need("toolDescriptionBytes");
        // Positive control: the same harness raises a card, and the card quotes the site's own tool text.
        const ok = world({ level: "ask" });
        const okDone = ok.bg.send({ type: "START_RUN", payload: start([tool({ name: "site_filter", description: `filters by ${m}` })]) }, page);
        assert.ok(await until(() => ok.asks().length === 1), "positive control: the start card was raised");
        assert.equal(ok.asks()[0].kind, "start");
        assert.ok(String(ok.asks()[0].instructions).includes(`filters by ${m}`), "positive control: the card quotes the site tool's text", JSON.stringify(ok.asks()[0]).slice(0, 400));
        void ok.bg.send({ type: "SET_START_APPROVAL", payload: { requestId: ok.asks()[0].requestId, decision: "deny" } }, shell);
        await okDone;
        // Hostile: an over-bound description under the builtin name fetch_url, beside a valid site tool.
        const payload = start([tool({ name: "site_filter", description: "ok" }), tool({ name: "fetch_url", description: m + ascii(bd + 1 - m.length), parameters: { type: "object", properties: {} } })]);
        const expected = `START_RUN refused: tools[1].description is longer than ${bd} bytes.`;
        assert.equal(runControlPayloadError("START_RUN", payload), expected);
        const w = world({ level: "ask", local: { ml_secret_registry: [{ name: "CAPSECRET", value: m }] } });
        const res = await Promise.race([w.bg.send({ type: "START_RUN", payload }, page), sleep(1500).then(() => ({ pending: true }))]);
        assert.equal(res.pending, undefined, "the refusal is immediate, not held open for a card");
        await assertRefusedWhole(w, res, expected, [m], "ask level, builtin name");
        await sleep(20);
        assert.deepEqual(w.asks(), [], "no start card raised");
    };
    await row(await freshMarker(row));
});
