// page-offer-tools.test.mjs — what a page's `ml.offerTools` holds and what a person-started run takes from it
// (docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page""): the check's text carries no byte of the offer,
// `requiresApproval` is accepted and never held, a covered tab gives no read and no record, and a run stored before
// `pageTools` existed resumes with none and sends no read.
//
// The check is `offerToolsError` (src/sw/run-payload-check.ts), the bounds `RUN_PAYLOAD_LIMITS`, read here, never restated.
// The page side runs the built content and page bundles (tests/helpers.js `loadPageWorld`); the worker side the built
// worker (`loadBackground`), the content script played by `onTabMessage`, what was taken read from the run's snapshot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld } = require("./helpers");
/** What a browser sets in a tab's top document: only that document may offer. */
const TOP = "window.top = window; window.self = window;";
const { offerToolsError, RUN_PAYLOAD_LIMITS: L } = await import("../src/sw/run-payload-check.ts");
const { MAX_DETAIL_STRING } = await import("../src/log/housekeeping.ts");

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await tick(); };
const until = async (pred, n = 2000) => { for (let i = 0; i < n; i++) { if (await pred()) return true; await tick(); } return false; };
const HELD = ["capabilities", "description", "name", "parameters", "summary"];

// --- the check's text: a field path, an index and a bound, never a byte the page wrote ---

/** A marker no check sentence could contain unless it copied page text: `MK<n>X`. */
let n = 0;
const mk = () => `MK${n++}X`;
/** A tool with a marker in every page-written string, keys included. */
const marked = () => ({ name: mk(), description: mk(), summary: mk(), capabilities: [mk()], requiresApproval: false, parameters: { type: "object", properties: { [mk()]: { type: "string", description: mk() } } } });
/** A nest `depth` objects deep, each key a marker. */
const nest = (depth) => { let v = { [mk()]: mk() }; for (let i = 0; i < depth; i++) v = { [mk()]: v }; return v; };

/** Every way an offer is refused, each a list built with markers throughout. The list is the check's, case by case. */
const REFUSED = {
    "the offer is not a list": () => ({ [mk()]: marked() }),
    "more tools than the bound": () => Array.from({ length: L.tools + 1 }, (_, i) => ({ ...marked(), name: `${mk()}${i}` })),
    "the list over its total bytes": () => Array.from({ length: Math.ceil(L.toolsTotalBytes / (L.toolDescriptionBytes - 64)) + 1 }, () => ({ ...marked(), description: mk() + "a".repeat(L.toolDescriptionBytes - 64) })),
    "an entry not an object": () => [marked(), mk()],
    "an entry with no name": () => { const t = marked(); delete t.name; return [t]; },
    "an empty name": () => [{ ...marked(), name: "" }],
    "a name not a string": () => [{ ...marked(), name: { [mk()]: mk() } }],
    "a name over its bound": () => [{ ...marked(), name: mk().repeat(L.toolName) }],
    "a name repeated": () => { const a = marked(); return [a, marked(), { ...marked(), name: a.name }]; },
    "a description not a string": () => [{ ...marked(), description: { [mk()]: mk() } }],
    "a description over its bound": () => [{ ...marked(), description: mk().repeat(L.toolDescriptionBytes) }],
    "parameters not an object": () => [{ ...marked(), parameters: mk() }],
    "parameters over their bound": () => [{ ...marked(), parameters: { type: "object", description: mk().repeat(L.toolSchemaBytes) } }],
    "a summary not a string": () => [{ ...marked(), summary: [mk()] }],
    "a summary over its bound": () => [{ ...marked(), summary: mk().repeat(L.toolSummaryBytes) }],
    "no capabilities": () => { const t = marked(); delete t.capabilities; return [t]; },
    "capabilities not a list": () => [{ ...marked(), capabilities: mk() }],
    "more capabilities than the bound": () => [{ ...marked(), capabilities: Array.from({ length: L.capabilities + 1 }, mk) }],
    "a capability not a string": () => [{ ...marked(), capabilities: [{ [mk()]: mk() }] }],
    "a capability over its bound": () => [{ ...marked(), capabilities: [mk().repeat(L.capabilityBytes)] }],
    "a __proto__ key under page-written keys": () => [{ ...marked(), parameters: JSON.parse(`{"type":"object","properties":{"${mk()}":{"${mk()}":{"__proto__":{"${mk()}":1}}}}}`) }],
    "nested deeper than the bound": () => [{ ...marked(), parameters: { type: "object", properties: nest(L.depth + 2) } }],
};

test("control: an offer with markers in every page-written field, keys included, passes the check", () => {
    assert.equal(offerToolsError([marked(), marked()]), null);
});

test("every refusal of an offer names a path, an index and a bound and carries no byte the page wrote", () => {
    for (const [why, build] of Object.entries(REFUSED)) {
        const before = n;
        const offer = build();
        const text = offerToolsError(offer);
        assert.equal(typeof text, "string", `${why}: refused`);
        assert.ok(n > before, `${why}: the case carries markers`);
        assert.ok(!/MK\d+X/.test(text), `${why}: the check text quotes the page: ${text.slice(0, 200)}`);
        assert.ok(text.length <= MAX_DETAIL_STRING, `${why}: the check text fits the run log's detail uncut: ${text.length} chars`);
    }
});

test("a repeated name is refused as tools[j].name repeats tools[i].name", () => {
    const a = marked();
    assert.equal(offerToolsError([a, marked(), marked(), { ...marked(), name: a.name }]), "tools[3].name repeats tools[0].name");
});

test("a __proto__ key under arrays nested to the depth bound gives a check text that fits the run log's detail uncut", () => {
    let v = JSON.parse(`{"__proto__":{"${mk()}":1}}`);
    for (let i = 0; i < L.depth - 4; i++) v = [v];
    const tools = [...Array.from({ length: L.tools - 1 }, (_, i) => ({ name: `t${i}`, capabilities: [] })), { name: "last", capabilities: [], parameters: { type: "object", x: v } }];
    const text = offerToolsError(tools);
    assert.match(text, /__proto__/);
    assert.ok(text.length <= MAX_DETAIL_STRING, `${text.length} chars: ${text.slice(0, 120)}`);
});

// --- requiresApproval: accepted from the page, held nowhere ---

/** The page world with its gate open, `ml.offerTools` called from the page. */
async function offered(tools) {
    const w = loadPageWorld({ onRuntimeMessage: () => ({ data: null }), beforeInjected: TOP });
    await flush();
    const answer = await w.ml.offerTools(tools);
    const read = await w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" });
    return { answer, read };
}

const SITE_TOOL = (o) => ({ name: "lookup", description: "Look a word up.", parameters: { type: "object", properties: { q: { type: "string" } } }, summary: "looks up", capabilities: ["read"], ...o });

test("requiresApproval true and false are both accepted by ml.offerTools and neither is held: the content script's answer to the worker's read has the five fields only", T, async () => {
    const { answer, read } = await offered([SITE_TOOL({ requiresApproval: true }), SITE_TOOL({ name: "lookup2", requiresApproval: false }), SITE_TOOL({ name: "lookup3" })]);
    assert.deepEqual(answer, { offered: 3 });
    assert.ok(Array.isArray(read?.tools), `the read answers a list: ${JSON.stringify(read)}`);
    assert.deepEqual(read.tools.map((t) => t.name), ["lookup", "lookup2", "lookup3"]);
    for (const t of read.tools) assert.deepEqual(Object.keys(t).sort(), HELD, `held fields of ${t.name}`);
});

// --- a direct post to the content script: its own check is the authority, whatever ml.offerTools filters first ---

/** A payload nested `levels` objects deep, built without recursion. */
const deep = (levels) => { let v = { leaf: 1 }; for (let i = 0; i < levels; i++) v = { a: v }; return v; };
/** A list holding itself. */
const cyclic = () => { const t = { name: "loop", capabilities: [] }; t.parameters = { self: t }; const l = [t]; t.parameters.list = l; return l; };
/** Every payload a page can post past `ml.offerTools`: the posted `payload` field as it is. */
const DIRECT = {
    // 2,000 levels: about as deep as a post's structured clone carries; a deeper one overflows in the page's own postMessage.
    "a tool nested 2,000 levels deep": { tools: [{ name: "deep", capabilities: [], parameters: deep(2_000) }] },
    "a list nested 2,000 levels deep": { tools: (() => { let v = []; for (let i = 0; i < 2_000; i++) v = [v]; return v; })() },
    "a __proto__ key in parameters": { tools: [{ name: "proto", capabilities: [], parameters: JSON.parse('{"__proto__":{"polluted":1}}') }] },
    "a __proto__ key at a tool's root": { tools: [JSON.parse('{"name":"proto","capabilities":[],"__proto__":{"polluted":1}}')] },
    "a list that holds itself": { tools: cyclic() },
    "tools not a list": { tools: 5 },
    "no tools": {},
    "a payload that is a number": 5,
    "a payload that is a string": "tools",
    "no payload": undefined,
};

test("control: a post nested 50,000 levels deep never leaves the page: its own structured clone overflows", () => {
    assert.throws(() => structuredClone(deep(50_000)), RangeError);
    assert.doesNotThrow(() => structuredClone(deep(2_000)));
});

test("a direct OFFER_TOOLS_REQUEST of every refused shape is refused with a check text, clears what was held, and the next offer is still answered", T, async () => {
    const w = loadPageWorld({ onRuntimeMessage: () => ({ data: null }), beforeInjected: TOP });
    await flush();
    const answers = [];
    w.fromContent((e) => { if (e?.data?.type === "OFFER_TOOLS_RESPONSE") answers.push(e.data); });
    let i = 0;
    for (const [why, payload] of Object.entries(DIRECT)) {
        assert.deepEqual(await w.ml.offerTools([SITE_TOOL()]), { offered: 1 }, `${why}: control, a valid offer is held before`);
        const requestId = `direct${i++}`;
        w.asInjected({ type: "OFFER_TOOLS_REQUEST", requestId, ...(payload === undefined ? {} : { payload }) });
        assert.ok(await until(() => answers.some((a) => a.requestId === requestId)), `${why}: the content script answered`);
        const a = answers.find((x) => x.requestId === requestId);
        assert.equal(a.result, undefined, `${why}: accepted: ${JSON.stringify(a.result)}`);
        assert.equal(typeof a.error, "string", `${why}: refused with a check text`);
        assert.ok(a.error.length > 0 && a.error.length <= 200, `${why}: ${a.error}`);
        const read = await w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" });
        assert.deepEqual(JSON.parse(JSON.stringify(read?.tools ?? null)), [], `${why}: what was held before is cleared`);
    }
    assert.deepEqual(await w.ml.offerTools([SITE_TOOL()]), { offered: 1 }, "the content script still answers after every refused post");
});

test("once the worker hides the page, what it held is dropped and a later offer, by ml.offerTools or posted directly, is not answered", T, async () => {
    const w = loadPageWorld({ onRuntimeMessage: () => ({ data: null }), beforeInjected: TOP });
    await flush();
    const answers = [];
    w.fromContent((e) => { if (e?.data?.type === "OFFER_TOOLS_RESPONSE") answers.push(e.data); });
    assert.deepEqual(await w.ml.offerTools([SITE_TOOL()]), { offered: 1 }, "control: held before the hide");
    const before = await w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" });
    assert.deepEqual(JSON.parse(JSON.stringify(before.tools)).map((t) => t.name), ["lookup"], "control: the read sees it");
    await w.fireRuntimeMessage({ type: "PRESENCE_HIDE" });
    const read = await w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" });
    assert.deepEqual(JSON.parse(JSON.stringify(read?.tools ?? null)), [], "the held set survived the hide");
    const n0 = answers.length;
    w.asInjected({ type: "OFFER_TOOLS_REQUEST", requestId: "after-hide", payload: { tools: [SITE_TOOL()] } });
    const late = await Promise.race([w.ml.offerTools([SITE_TOOL()]).then(() => "answered", () => "answered"), new Promise((r) => setTimeout(() => r("unanswered"), 300))]);
    await flush();
    assert.equal(late, "unanswered", "ml.offerTools was answered after the hide");
    assert.equal(answers.length, n0, `a post after the hide was answered: ${JSON.stringify(answers.slice(n0))}`);
    const again = await w.fireRuntimeMessage({ type: "PAGE_TOOLS_READ" });
    assert.deepEqual(JSON.parse(JSON.stringify(again?.tools ?? null)), [], "an offer after the hide was held");
});

// --- the worker's pull: a person-started run on tab 7 ---

const SITE = { id: 7, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", functionSurface: true };
const APPROVED = { ml_site_always: ["https://site.example"] };
const covering = (tabs) => ({ privacyMode: { all: false, tabs, urls: {}, pending: [] } });
const key = (hash) => `ml_bgrun_${hash}`;

/**
 * The built worker over tab 7, the content script answering PAGE_TOOLS_READ with `answer` (after `onRead(bg)`). The
 * model's reply is held until `bg.release()`, so the run's snapshot, which goes once the turn ends, can be read.
 */
function worker({ answer = { tools: [] }, local = {}, onRead, onAdopt, onGetFrame } = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        config: CONFIG, openTabs: [SITE], local: { ...APPROVED, ...local }, ...(onGetFrame ? { onGetFrame: () => onGetFrame(bg) } : {}),
        onFetch: async (c) => {
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (c.url.includes("/chat/completions")) { await held; return jsonResponse({ choices: [{ message: { content: "done" } }] }); }
            return jsonResponse({});
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "PAGE_TOOLS_READ") { await onRead?.(bg); return structuredClone(answer); }
            if (msg.type === "ADOPT_RUN_NOW") { await onAdopt?.(bg); return { pageInfo: "" }; }
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    bg.release = release;
    return bg;
}

const chats = (bg) => bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
const reads = (bg) => bg.tabMessages.filter(([, m]) => m?.type === "PAGE_TOOLS_READ").length;
/** The run log's page-tools records, as plain JSON (the worker's realm is not this one). */
const pageRecords = async (bg) => JSON.parse(JSON.stringify((await bg.context.__mlRunLog.all()).filter((e) => e.subsystem === "page-tools")));

/** A person-started run on tab 7, held on its first model call: the snapshot then, the reads sent, the page-tools records. */
async function started(bg) {
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "probe", surface: "hud" }, { keep: true });
    assert.ok(await until(() => chats(bg) > 0), "the run's turn reached the model");
    assert.ok(await until(() => !!bg.localStore[key(hash)]), "the run's snapshot is stored");
    await flush(40);
    const snap = JSON.parse(JSON.stringify(bg.localStore[key(hash)]));
    const records = await pageRecords(bg);
    return { hash, snap, reads: reads(bg), records };
}

test("a tab's answer carrying requiresApproval true is taken with the five fields only: the run's pageTools holds no requiresApproval", T, async () => {
    const bg = worker({ answer: { tools: [SITE_TOOL({ requiresApproval: true }), SITE_TOOL({ name: "lookup2", requiresApproval: false })] } });
    const r = await started(bg);
    bg.release();
    assert.equal(r.reads, 1, "control: the worker read the tab once");
    assert.equal(r.snap.p.pageTools?.origin, "https://site.example");
    assert.deepEqual(r.snap.p.pageTools.tools.map((t) => t.name), ["lookup", "lookup2"]);
    for (const t of r.snap.p.pageTools.tools) assert.deepEqual(Object.keys(t).sort(), HELD, `held fields of ${t.name}`);
});

test("an empty read stores no pageTools and writes no page-tools record: absent is the empty set", T, async () => {
    const bg = worker({ answer: { tools: [] } });
    const r = await started(bg);
    bg.release();
    assert.equal(r.reads, 1, "control: the worker read the tab once");
    assert.equal("pageTools" in r.snap.p, false, `an empty read stored ${JSON.stringify(r.snap.p.pageTools)}`);
    assert.deepEqual(r.records, []);
});

// --- a covered tab: no read, no record ---

test("control: on an uncovered approved tab the run reads the offer once and writes one offered record with the worker's origin", T, async () => {
    const bg = worker({ answer: { tools: [SITE_TOOL()] } });
    const r = await started(bg);
    bg.release();
    assert.equal(r.reads, 1);
    assert.deepEqual(r.records.map((e) => ({ kind: e.kind, detail: e.detail })), [{ kind: "offered", detail: { count: 1, origin: "https://site.example" } }]);
});

test("a tab privacy mode covers when the run would start: the start is refused, no read is sent and no page-tools record is written", T, async () => {
    const bg = worker({ answer: { tools: [SITE_TOOL()] }, local: covering([SITE.id]) });
    await assert.rejects(bg.context.__mlStartUserRunForTest(SITE.id, { task: "probe", surface: "hud" }, { keep: true }), /Privacy mode/);
    await flush(40);
    bg.release();
    assert.equal(reads(bg), 0);
    assert.deepEqual(await pageRecords(bg), []);
});

test("a tab privacy mode covers after the run has adopted the tab and before its offer is read: no read is sent and the run holds no page tools", T, async () => {
    // Placement and the adoption's own privacy checks passed; the cover lands while the read looks up the tab's top
    // document, so only the read's own check before it sends can stop it.
    let adopted = false, covered = false;
    const bg = worker({
        answer: { tools: [SITE_TOOL()] },
        onAdopt: () => { adopted = true; },
        onGetFrame: async (w) => { if (adopted && !covered) { covered = true; w.setLocal(covering([SITE.id])); await flush(20); } },
    });
    let hash = null;
    try { ({ hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "probe", surface: "hud" }, { keep: true })); } catch { /* a refused start sends no read either */ }
    await flush(40);
    const snap = hash ? JSON.parse(JSON.stringify(bg.localStore[key(hash)] ?? null)) : null;
    bg.release();
    assert.ok(covered, "control: the tab was covered after adoption, during the read's frame lookup");
    assert.equal(reads(bg), 0, "a read was sent into a tab covered before it");
    assert.equal(snap?.p?.pageTools, undefined, `page tools held from a covered tab: ${JSON.stringify(snap?.p?.pageTools)}`);
    assert.deepEqual(await pageRecords(bg), []);
});

test("a tab privacy mode covers while its offer is being read: the run holds no page tools and writes no page-tools record", T, async () => {
    const bg = worker({ answer: { tools: [SITE_TOOL()] }, onRead: async (w) => { w.setLocal(covering([SITE.id])); await flush(20); } });
    const r = await started(bg);
    bg.release();
    assert.equal(r.reads, 1, "control: the read was sent before the tab was covered");
    assert.equal((r.snap.p.pageTools?.tools ?? []).length, 0, `nothing held: ${JSON.stringify(r.snap.p.pageTools)}`);
    assert.deepEqual(r.records, [], "no page-tools record");
});

// --- the upgrade: a run stored before pageTools existed ---

test("a run snapshot written without pageTools (the code before it) resumes with no page tools and sends no read", T, async () => {
    const first = worker({ answer: { tools: [SITE_TOOL()] } });
    const { hash, snap } = await started(first);
    assert.ok(snap?.p, "control: the snapshot was read mid-turn");
    delete snap.p.pageTools;
    const bg = worker({ answer: { tools: [SITE_TOOL()] }, local: { [key(hash)]: snap } });
    await flush(40);
    const sent = await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" });
    assert.ok(await until(() => chats(bg) >= 1), `the resumed run took a turn: ${JSON.stringify(sent)}`);
    await flush(40);
    const now = structuredClone(bg.localStore[key(hash)]);
    bg.release();
    first.release();
    assert.equal(reads(bg), 0, "no read on resume");
    assert.ok(now?.p, "the resumed run's snapshot is there mid-turn");
    assert.equal((now.p.pageTools?.tools ?? []).length, 0, "no page tools held");
});

// --- a page's own START_RUN cannot claim page tools ---

test("a page's START_RUN carrying pageTools, at the top level or inside rebuild, has it removed: only the worker's read writes it", async () => {
    const deep = () => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : deep()), apply: () => deep() });
    const prev = globalThis.chrome;
    globalThis.chrome = deep();
    let host;
    try { host = await import("../src/sw/sw-run-host.ts"); } finally { globalThis.chrome = prev; }
    const forged = { origin: "https://other.example", tools: [SITE_TOOL()] };
    const sender = { tab: { id: 7, url: SITE.url }, url: SITE.url, origin: "https://site.example", frameId: 0 };
    const out = host.pageStartPayload({ runId: "r1", task: "t", tools: [], pageTools: forged, rebuild: { toolNames: ["exec"], pageTools: forged } }, sender, {});
    assert.equal(out.task, "t", "control: the payload was read");
    assert.equal(Object.hasOwn(out, "pageTools"), false, "top level");
    assert.equal(Object.hasOwn(out.rebuild, "pageTools"), false, "inside rebuild");
});

// --- what a model reads: nothing of ml.offerTools ---

test("the model's API reference holds no offerTools, in the whole text or in any section", async () => {
    const { ML_API_DOCS, ML_API_PARTS } = await import("../src/api-docs.gen.ts");
    assert.match(ML_API_DOCS, /requestAccess\(/, "control: the page members beside it are in the reference");
    assert.doesNotMatch(ML_API_DOCS, /offerTools/);
    const walk = (v, at) => {
        if (typeof v === "string") assert.doesNotMatch(v, /offerTools/, at);
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
    };
    walk(ML_API_PARTS, "ML_API_PARTS");
});
