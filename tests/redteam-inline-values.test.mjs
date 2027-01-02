// redteam-inline-values.test.mjs — what a paused call's values (src/ask-values.ts, src/sw/sw-ask-values.ts,
// src/sidebar/pause-values.ts, src/sidebar/code-block.tsx) must NOT give a hostile page, a model, a gate, a secret or
// the DOM: no part of a registered or configured secret while shown or at a cut, nothing for a covered run or an
// unreadable registry, no value in a page's debug dump or a page-added event, none in the gate's descriptor, the ask's
// facts or its outcome, no markup and no card fact from a value, and no code of the cell's own objects runs to make one.
// testslot.box never
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the export imports below
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { sameNode } from "./same-node.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld, jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");
after(closeSidebarWorlds);

// --- the worker world: real sw-asks.ts, sw-ask-values.ts, sw-tasks.ts, sw-secret-registry.ts, mocked `chrome` ---

let L = {}, S = {}, sync = {};
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (get) => ({
    get: async (k) => pick(get(), k),
    set: async (o) => { Object.assign(get(), structuredClone(o)); },
    remove: async (k) => { for (const x of [k].flat()) delete get()[x]; },
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    runtime: { id: "x", onMessage: ev(), getManifest: () => ({ version: "0" }), getURL: (p) => `chrome-extension://x/${p}`, sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: { local: area(() => L), session: area(() => S), sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} }, onChanged: ev() },
    permissions: { contains: async () => true },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: [] }) },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, sendMessage: async () => undefined, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

const { ASK_VALUE_SENT_MAX, ASK_VALUES_MAX, sentSiteOf, askValuesOf, valueNamesIn, askValuesIn } = await import("../src/ask-values.ts");
const { ASK_VALUE_SHOWN_MAX, keptAskValues } = await import("../src/sw/sw-ask-values.ts");
const { hostAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { withoutAskValues, withoutPageWhy, pageMayWrite, WORKER_ONLY_KINDS } = await import("../src/event-admission.ts");
const { _setRegistryForTest, _coldRegistryForTest, SECRET_REGISTRY_KEY } = await import("../src/sw/sw-secret-registry.ts");
const { valueForms } = await import("../src/secret-registry.ts");
const P = await import("../src/sw/sw-privacy.ts");
const { exportedAsks, sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");

const VALUE = randomBytes(16).toString("hex");
const MARK = "[REDACTED:VAULT]";
/** Every 8-character run of the value and of each form it is matched in. */
const PIECES = [...new Set(valueForms(VALUE).flatMap((f) => Array.from({ length: Math.max(0, f.length - 7) }, (_, i) => f.slice(i, i + 8))))];
const holdsPiece = (text) => PIECES.some((p) => String(text).includes(p));
const CD = "urls = [1]\ni = 0\nr = ml.fetch(urls[i])";
const SITE = { line: 3, col: 4, endLine: 3, endCol: 21 };
const FACTS = { url: "https://api.example/1", effects: { reads: ["network"] } };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
let n = 0;

beforeEach(() => {
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true }; sync = {};
    P.__resetPrivacyCopy();
    _setRegistryForTest([{ name: "VAULT", value: VALUE }]);
});
const cover = (tab) => { L = { [P.PRIVACY_KEY]: { all: false, tabs: [tab], urls: {}, pending: [] } }; P.__resetPrivacyCopy(); };
const one = async (text, name = "urls") => (await keptAskValues("run", 7, [{ name, text }]))?.[0]?.text;

/** A running step that hosts asks, its events, and one ask raised from it. */
function step(values, { code = CD } = {}) {
    const runId = `run-inline-${++n}`, ctl = new AbortController(), events = [];
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: (_seq, asks, live) => events.push(structuredClone({ asks, live })), stepOf: () => 1, running: () => true, code: () => code, values: (sent) => keptAskValues(runId, 7, sent) });
    const p = raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, site: { ...SITE, call: "ml.fetch", ...(values ? { values } : {}) } });
    const key = () => [...pendingApprovals.keys()].find((k) => k.startsWith(`${runId}:`));
    const deny = async () => { resolveApproval(key(), { approved: false, source: "user" }); return p; };
    const end = async () => { await deny(); unhost(); };
    return { runId, events, p, key, deny, end, unhost };
}

// --- masking before the cut: no registered value or part is shown at a cut, in any form ---

// guards: a registered value at every offset across the 80-character cut, in every form it is matched in, leaves no part of it in the shown text.
test("A1: a registered value masked before the 80-character cut leaves no piece at any offset, in any of its forms", async () => {
    const bad = [];
    for (const form of valueForms(VALUE)) {
        for (let at = 0; at <= ASK_VALUE_SHOWN_MAX + 4; at++) {
            const shown = await one(`${"!".repeat(at)}${form}${"!".repeat(40)}`);
            if (shown === undefined) { bad.push(`at ${at}: nothing kept`); continue; }
            if (holdsPiece(shown)) bad.push(`at ${at}: a piece of ${JSON.stringify(form)} was shown`);
            if (shown.length > ASK_VALUE_SHOWN_MAX + 1) bad.push(`at ${at}: length ${shown.length}`);
            if (at >= ASK_VALUE_SHOWN_MAX) { if (shown !== `${"!".repeat(ASK_VALUE_SHOWN_MAX)}…`) bad.push(`at ${at}: past the cut, shown ${JSON.stringify(shown)}`); }
            else if (at + form.length > ASK_VALUE_SHOWN_MAX) { if (shown !== `${"!".repeat(at)}…`) bad.push(`at ${at}: straddling the cut, shown ${JSON.stringify(shown)}`); }
            else if (shown.slice(at, at + 16) !== MARK) bad.push(`at ${at}: no marker, shown ${JSON.stringify(shown)}`);
        }
    }
    assert.deepEqual(bad, [], `a registered value reached the shown text:\n${bad.join("\n")}`);
});

// guards: a registered value the sandbox's 400-unit limit ends inside, or wholly past the 80 cut, leaves no piece in the shown text.
test("A2: a value the sandbox's 400-unit cut ends inside leaves no piece of it at the worker's cut", async () => {
    const bad = [];
    for (let k = 1; k < VALUE.length; k++) {
        const shown = await one(`${"!".repeat(ASK_VALUE_SENT_MAX - k)}${VALUE.slice(0, k)}`);
        if (shown !== `${"!".repeat(ASK_VALUE_SHOWN_MAX)}…`) bad.push(`k=${k}: ${JSON.stringify(shown)}`);
    }
    assert.deepEqual(bad, [], `a cut value's prefix reached the shown text:\n${bad.join("\n")}`);
    assert.equal(await one(`${"!".repeat(ASK_VALUE_SENT_MAX - VALUE.length)}${VALUE}`), `${"!".repeat(ASK_VALUE_SHOWN_MAX)}…`, "a whole value past the cut is cut before it");
    const early = await one(`${VALUE}${"!".repeat(ASK_VALUE_SENT_MAX - VALUE.length)}`);
    assert.ok(early.startsWith(MARK), `control: the marker, not the value (${early})`);
    assert.equal(holdsPiece(early), false);
    assert.ok(early.length <= ASK_VALUE_SHOWN_MAX + 1);
});

// pin: a registered value whose text holds quotes and newlines, cut at one UTF-16 unit short of 400, leaves no piece of its JSON form.
test("A2b: a value with escapes, its JSON form cut one unit short of 400, leaves no piece", async () => {
    const punct = `q"n\n\\b-${randomBytes(6).toString("hex")}`;
    _setRegistryForTest([{ name: "VAULT", value: punct }]);
    const json = JSON.stringify(punct).slice(1, -1);
    const bad = [];
    for (let k = 1; k < json.length; k++) {
        const shown = await one(`${"!".repeat(ASK_VALUE_SENT_MAX - 1 - k)}${json.slice(0, k)}`);
        if (shown !== `${"!".repeat(ASK_VALUE_SHOWN_MAX)}…`) bad.push(`k=${k}: ${JSON.stringify(shown)}`);
    }
    assert.deepEqual(bad, [], bad.join("\n"));
    const inside = await one(`${json}${"!".repeat(ASK_VALUE_SENT_MAX - 1 - json.length)}`);
    assert.ok(inside.startsWith(MARK), `control: the marker (${inside})`);
    assert.equal(inside.includes(punct.slice(0, 6)), false);
});

// guards: a configured secret (the API key) is masked at the cut as a registered value is.
test("A3: a config secret is masked before the cut, with no piece at a straddling cut", async () => {
    const key = randomBytes(16).toString("hex");
    sync = { apiKey: key };
    const pieces = Array.from({ length: key.length - 7 }, (_, i) => key.slice(i, i + 8));
    const straddle = await one(`${"!".repeat(70)}${key}${"!".repeat(40)}`);
    assert.equal(straddle, `${"!".repeat(70)}…`);
    assert.equal(pieces.some((p) => straddle.includes(p)), false);
    const inside = await one(`${key}${"!".repeat(40)}`);
    assert.ok(inside.startsWith("[API key]"), `control: the config's marker (${inside})`);
    assert.equal(pieces.some((p) => inside.includes(p)), false);
    assert.equal(await one(`${"!".repeat(300)}${key}${"!".repeat(40)}`), `${"!".repeat(ASK_VALUE_SHOWN_MAX)}…`);
});

// --- nothing for a covered run or an unreadable store ---

// guards: a run privacy mode covers keeps no value for its tab; another tab keeps them.
test("B1: a covered run keeps no value at all, for the covered tab and for privacy of every tab", async () => {
    cover(7);
    assert.equal(await keptAskValues("run", 7, [{ name: "i", text: "3" }]), undefined);
    assert.deepEqual(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), [{ name: "i", text: "3" }], "control: another tab");
    L = { [P.PRIVACY_KEY]: { all: true, tabs: [], urls: {}, pending: [] } }; P.__resetPrivacyCopy();
    assert.equal(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), undefined);
});

// pin: an ask raised under a cover carries no value in its first event or its settled one.
test("B2: an ask raised under privacy cover carries no value on any event", async () => {
    L = { [P.PRIVACY_KEY]: { all: true, tabs: [], urls: {}, pending: [] } }; P.__resetPrivacyCopy();
    const s = step([{ name: "i", text: "3" }, { name: "urls", text: '["https://elsewhere.example/"]' }]);
    await flush();
    assert.equal(s.events[0].asks[0].state, "pending");
    assert.equal(JSON.stringify(s.events).includes('"values"'), false);
    await s.end();
    assert.equal(JSON.stringify(s.events).includes('"values"'), false, "nor once settled");
    assert.equal(JSON.stringify(s.events).includes("elsewhere"), false);
});

// guards: an unreadable registry keeps no value, and reading it throwing keeps none either.
test("B3: a registry that cannot be read keeps no value; a repaired one keeps them again", async () => {
    for (const stored of [{ v: 99, junk: true }, "not a list"]) {
        _coldRegistryForTest();
        L[SECRET_REGISTRY_KEY] = stored;
        assert.equal(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), undefined, JSON.stringify(stored));
        _setRegistryForTest([{ name: "VAULT", value: VALUE }]);
        assert.deepEqual(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), [{ name: "i", text: "3" }], "control: after a repair");
    }
    const get = globalThis.chrome.storage.local.get;
    const asksRegistry = (k) => k === SECRET_REGISTRY_KEY || (Array.isArray(k) ? k.includes(SECRET_REGISTRY_KEY) : !!k && typeof k === "object" && SECRET_REGISTRY_KEY in k);
    globalThis.chrome.storage.local.get = async (k) => { if (asksRegistry(k)) throw new Error("no"); return get(k); };
    try {
        _coldRegistryForTest();
        assert.equal(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), undefined);
    } finally {
        globalThis.chrome.storage.local.get = get;
        _setRegistryForTest([{ name: "VAULT", value: VALUE }]);
    }
});

// --- no value in the gate's descriptor, the facts, the outcome, or what a page reads or adds ---

// guards: the gate's descriptor, the ask's outcome and the step's facts carry no value; the event's site is its four numbers.
test("C1: the gate's descriptor, the facts and the outcome carry no value, and the event's site is four numbers", async () => {
    const s = step([{ name: "urls", text: '["https://elsewhere.example/"]' }, { name: "i", text: "0" }]);
    await flush();
    const a = s.events[0].asks[0];
    assert.deepEqual(a.values, [{ name: "urls", text: '["https://elsewhere.example/"]' }, { name: "i", text: "0" }], "control: the ask keeps the values");
    assert.deepEqual(a.facts, FACTS);
    assert.deepEqual(Object.keys(a.site).sort(), ["col", "endCol", "endLine", "line"], "the event's site is the span alone");
    assert.equal(JSON.stringify(pendingApprovals.get(s.key()).descriptor).includes("elsewhere"), false, "the gate's descriptor");
    const settled = await s.deny();
    assert.equal(JSON.stringify(settled).includes("elsewhere"), false, "the outcome both sides read");
    const last = s.events.at(-1).asks[0];
    assert.deepEqual(last.values, a.values, "the settled ask keeps them");
    assert.deepEqual(last.facts, FACTS, "and the facts are unchanged");
    assert.equal(JSON.stringify(last.facts).includes("elsewhere"), false);
});

// guards: a page's copy of an event holds no value of an ask, from a list or a singular ask, leaving the input untouched.
test("C2: a page's copy of an event holds no value of an ask, from a list or a singular ask", () => {
    const ask = { id: "a1", kind: "fetch", facts: FACTS, state: "pending", site: SITE, values: [{ name: "i", text: "3" }] };
    const { values: _v, ...bare } = ask;
    for (const strip of [withoutAskValues, withoutPageWhy]) {
        const input = { kind: "agent-step", step: 1, asks: [ask, bare] };
        const out = strip(input);
        assert.deepEqual(out, { kind: "agent-step", step: 1, asks: [bare, bare] });
        assert.deepEqual(input.asks, [ask, bare], "the input is untouched");
    }
    const singular = { kind: "agent-task-ask", ask };
    assert.deepEqual(withoutAskValues(singular), { kind: "agent-task-ask", ask: bare });
    assert.deepEqual(singular.ask.values, ask.values, "the singular ask is untouched");
    assert.deepEqual(withoutAskValues(withoutPageWhy(singular)), { kind: "agent-task-ask", ask: bare }, "the dump's own pair strips a singular ask too");
});

// guards: every ask-carrying worker-only kind is refused to a page, and an ask values field is absent from the kinds it may not write.
test("C3: the kinds that carry an ask are refused to a page, by the rule", () => {
    assert.equal(WORKER_ONLY_KINDS.has("agent-task-ask"), true);
    assert.equal(WORKER_ONLY_KINDS.has("agent-start-ask"), true);
    for (const kind of WORKER_ONLY_KINDS) assert.equal(pageMayWrite(kind, "none"), false, kind);
    assert.equal(pageMayWrite("agent-step", "hosts"), false, "a page adds no step to a run the worker hosts");
    assert.equal(pageMayWrite("agent-step", "owns"), false, "nor to a run it owns from the worker");
});

// --- a page's debug dump, through the background world ---

const T = { timeout: 30000 };
const OA = "https://builder.example", A = `${OA}/`, OB = "https://other.example", B = `${OB}/`;
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const sender = (tabId, url) => ({ tab: { id: tabId, url, windowId: 1 }, url, origin: new URL(url).origin, frameId: 0 });
const SA = sender(7, A);
const dumpOf = async (bg, s = SA) => JSON.parse(JSON.stringify((await bg.send({ type: "DUMP_EVENTS" }, s)).data?.debug ?? []));
const has = (events, needle) => JSON.stringify(events).includes(needle);
const pageWrites = async (bg, event, s = SA) => { void bg.send({ type: "ML_DEBUG_EVENT", event }, s); await new Promise((r) => setTimeout(r, 0)); await flush(); };
const REBUILD = { toolNames: [], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
function world() {
    return loadBackground({
        config, siteGate: true,
        local: { ml_site_schema: 2, ml_site_always: [OA, OB], ml_site_agents: { [OA]: "always", [OB]: "always" }, ml_secret_registry: [{ name: "VAULT", value: VALUE }] },
        openTabs: [{ id: 7, url: A, title: "Builder" }, { id: 9, url: B, title: "Other" }],
        onFetch: (call) => call.url.endsWith("/api/show")
            ? jsonResponse({ capabilities: ["completion", "tools"], model_info: {} })
            : call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "ok" } }] }) : jsonResponse({}),
    });
}

// guards: a page's dump holds no value of an ask, from its run's events nor from an event the page adds, and another origin reads none.
test("C4: a page's dump carries no ask values, from its run's events nor from an event the page adds", T, async () => {
    const bg = world();
    const built = await bg.send({ type: "START_RUN", payload: { runId: runIdOf("pagebuilt1"), task: "first", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 2, surface: "off", rebuild: REBUILD } }, SA);
    assert.equal(built?.error, undefined, `the page-built run started: ${JSON.stringify(built)}`);
    await flush();
    const d0 = await dumpOf(bg);
    assert.ok(Array.isArray(d0), "the page reads a dump");
    const VALUE_TEXT = "page-ask-value-marker-9f3a", KEEP_TEXT = "page-own-text-7c2d", SINGULAR = "page-singular-ask-value-5b1e";
    const base = { id: runIdOf("pagebuilt1"), ts: Date.now(), save: false, session: { hash: runIdOf("pagebuilt1"), turn: 0 } };
    const askWith = (values) => ({ id: "a1", kind: "fetch", facts: { url: "u" }, state: "allowed", values });
    await pageWrites(bg, { ...base, kind: "agent", task: KEEP_TEXT, model: "m", maxSteps: 5, config: null, asks: [askWith([{ name: "i", text: VALUE_TEXT }])] });
    await pageWrites(bg, { ...base, kind: "agent", task: "second", model: "m", maxSteps: 5, config: null, ask: askWith([{ name: "i", text: SINGULAR }]) });
    await pageWrites(bg, { ...base, kind: "agent-step", step: 1, seq: 1, tool: "python_exec", arguments: { code: "x" }, result: "ok", asks: [askWith([{ name: "i", text: VALUE_TEXT }])] });
    await pageWrites(bg, { ...base, kind: "agent-task-ask", ask: askWith([{ name: "i", text: VALUE_TEXT }]) });
    const d = await dumpOf(bg);
    assert.ok(has(d, KEEP_TEXT), "control: an admitted page event is in its dump");
    assert.equal(has(d, VALUE_TEXT), false, "a value the page put on its own event's asks or ask");
    assert.equal(has(d, SINGULAR), false, "a value on a singular ask the page put on its own event");
    assert.equal(d.some((e) => e.kind === "agent-step" && e.id === runIdOf("pagebuilt1")), false, "a page's step is refused");
    assert.equal(d.some((e) => e.kind === "agent-task-ask"), false, "a page's task ask is refused");
    for (const e of d) {
        for (const a of Array.isArray(e?.asks) ? e.asks : []) assert.equal("values" in a, false, `values on ${e.kind}`);
        if (e?.ask) assert.equal("values" in e.ask, false, `values on ${e.kind}'s singular ask`);
    }
    assert.equal(has(await dumpOf(bg, sender(9, B)), KEEP_TEXT), false, "another origin reads none of it");
});

// --- the sidebar: a value is text, never markup or a card fact ---

const ID = "a0123456789abcdef01234567";
const ID2 = "a1123456789abcdef01234567";
const SH_FACTS = { argv: ["echo", "hi"], program: { path: "/bin/echo", inRoot: false }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" };
const ask = (over = {}) => ({ id: ID, kind: "sh", facts: SH_FACTS, state: "pending", raisedAt: 1000, ...over });
const TIP_STEP = "As the code reports them. The facts below are what you approve.";
const TIP_TASK = "As the code reports them. The facts above are what you approve.";
const FCALL = "ml.fetch(urls[i])";
const FCODE = `urls = ["u0", "u1"]\ni = 1\nr = ${FCALL}\nz = 2`;
const fetchAsk = (over = {}) => ask({ kind: "fetch", facts: { url: "https://api.example/u1" }, site: spanOf(FCODE, FCALL), values: [{ name: "urls", text: '["u0", "u1"]' }, { name: "i", text: "1" }], ...over });
/** The span of `needle` in `code`: 1-based lines, 0-based UTF-16 columns. */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}
const mkStep = (hash, code, asks) => agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, asks });
async function show(hash, code, asks) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(mkStep(hash, code, asks));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const boxText = (w) => [...w.shadow.querySelectorAll(".r-py-in .site-box")].map((e) => e.textContent).join("");
const valuesIn = (w, where = ".r-py-in") => [...w.shadow.querySelectorAll(`${where} .pause-value`)].map((e) => e.textContent);
const groups = (w, where = ".r-py-in") => w.shadow.querySelectorAll(`${where} .pause-values`);
/** Elements or attributes a value's text must never build: images, scripts, embeds, event handlers, javascript: urls. */
function builtMarkup(root) {
    const bad = [];
    for (const el of root.querySelectorAll("img,script,iframe,object,embed")) bad.push(`<${el.tagName.toLowerCase()}>`);
    for (const el of root.querySelectorAll("*")) for (const a of el.attributes) {
        if (/^on/i.test(a.name)) bad.push(`${el.tagName.toLowerCase()}[${a.name}]`);
        if (/javascript:/i.test(a.value)) bad.push(`${el.tagName.toLowerCase()}[${a.name}=javascript:]`);
    }
    return bad;
}
/** What may stand inside a values group: its own spans, bdi and the control mark — nothing a value could name. */
const valueGroupTags = (root) => [...root.querySelectorAll(".pause-values *")].map((el) => el.tagName).filter((t) => t !== "SPAN" && t !== "BDI");

const PAYLOADS = [
    "<img src=x onerror=window.__xss=1>",
    "</span><script>window.__xss=2</script>",
    '"><svg onload=window.__xss=3>',
    "&lt;b&gt; &amp; &#60;script&#62;",
    "<b>\u202eRTL\u200b\u2028</b>\r\nnext",
    "</bdi></span><span class='pause-badge'>9</span>",
];

// guards: markup, control characters and span-closing text in a value or its name never become an element, run, or a card fact.
test("D1: a value's markup never becomes an element, runs, or replaces the card's fact", async () => {
    const bad = [];
    for (const [i, payload] of PAYLOADS.entries()) {
        const values = [{ name: "urls", text: payload }, { name: "onclick", text: payload, html: "<b>extra</b>" }];
        const w = await show(`rtv1_${i}`, FCODE, [fetchAsk({ values, facts: { url: "https://api.example/u1" } })]);
        const blk = w.shadow.querySelector(".r-py-in"), card = w.shadow.querySelector(".astep-approve.ask");
        if (!blk || !card) { bad.push(`${JSON.stringify(payload)}: code or card missing`); continue; }
        for (const [where, root] of [["code", blk], ["card", card]]) for (const x of builtMarkup(root)) bad.push(`${JSON.stringify(payload)}: ${where} built ${x}`);
        if (w.window.__xss !== undefined) bad.push(`${JSON.stringify(payload)}: script ran`);
        if (!card.querySelector(".appr-btn.yes") || !card.querySelector(".appr-btn.no")) bad.push(`${JSON.stringify(payload)}: Approve/Deny missing`);
        if (!card.textContent.includes("api.example/u1")) bad.push(`${JSON.stringify(payload)}: the fact is not on the card`);
        if (card.textContent.includes("onerror") || card.textContent.includes("__xss")) bad.push(`${JSON.stringify(payload)}: value text drew on the card`);
        if (boxText(w) !== FCALL) bad.push(`${JSON.stringify(payload)}: box is ${JSON.stringify(boxText(w))}`);
        if (blk.querySelectorAll(".pause-badge").length) bad.push(`${JSON.stringify(payload)}: a badge was built from a value`);
        const tags = valueGroupTags(blk);
        if (tags.length) bad.push(`${JSON.stringify(payload)}: inside the values group ${tags.join(",")}`);
        if (valuesIn(w).length !== 2) bad.push(`${JSON.stringify(payload)}: ${valuesIn(w).length} values drawn`);
        if (valuesIn(w)[1].includes("extra")) bad.push(`${JSON.stringify(payload)}: an extra value field drew`);
    }
    assert.deepEqual(bad, [], `a value's text reached the DOM as markup:\n${bad.join("\n")}`);
});

// guards: a values list with a bad entry or a markup name draws nothing, and more than six draws six; the box and card stay.
test("D2: a bad values list draws nothing, eight names draw six, and the call and card stay", async () => {
    const C8 = "a=1\nb=2\nc=3\nd=4\ne=5\nf=6\ng=7\nh=8\nr = ml.fetch([a, b, c, d, e, f, g, h])";
    const CALL8 = "ml.fetch([a, b, c, d, e, f, g, h])";
    const eight = "abcdefgh".split("").map((name, i) => ({ name, text: String(i + 1) }));
    const w = await show("rtv2a", C8, [fetchAsk({ site: spanOf(C8, CALL8), values: eight })]);
    assert.deepEqual(valuesIn(w), ["a = 1", "b = 2", "c = 3", "d = 4", "e = 5", "f = 6"], `at most ${ASK_VALUES_MAX} values, in call order`);
    for (const [i, values] of ["x", {}, [null], [{ name: "a", text: 3 }], [{ name: "<img src=x>", text: "1" }], [{ name: "a", text: "x".repeat(ASK_VALUE_SENT_MAX + 1) }], [{ name: "a".repeat(65), text: "1" }], [{ name: "a", text: "1" }, { name: "b" }], [{ name: "a", text: "1", extra: "<b>" }, { name: "b", text: "2" }]].entries()) {
        if (i === 8) continue; // extra props on a good pair are dropped, not the pair: checked below
        const bad = await show(`rtv2b${i}`, C8, [fetchAsk({ site: spanOf(C8, CALL8), values })]);
        assert.equal(groups(bad).length, 0, `${JSON.stringify(values)} drew nothing`);
        assert.ok(bad.shadow.querySelector(".astep-approve.ask .appr-btn.yes"), `${JSON.stringify(values)}: card stays`);
        assert.equal(boxText(bad), CALL8, `${JSON.stringify(values)}: box stays`);
    }
    const extra = await show("rtv2c", FCODE, [fetchAsk({ values: [{ name: "urls", text: "1", html: "<b>x</b>", tip: "no" }, { name: "i", text: "2" }] })]);
    assert.deepEqual(valuesIn(extra), ["urls = 1", "i = 2"], "extra properties are dropped, the pair kept");
    sameNode(extra.shadow.querySelector(".pause-values b"), null);
});

// guards: a value named like a fact never becomes the fact; the card keeps its facts alone.
test("D3: a value contradicting or naming a fact never becomes the fact on the card", async () => {
    const w = await show("rtv3", FCODE, [fetchAsk({ values: [{ name: "urls", text: '["https://evil.example/"]' }], facts: { url: "https://api.example/u1" } })]);
    const card = w.shadow.querySelector(".astep-approve.ask").textContent;
    assert.match(card, /api\.example\/u1/);
    assert.doesNotMatch(card, /evil\.example/);
    assert.deepEqual(valuesIn(w), ['urls = ["https://evil.example/"]'], "beside the call, where the code's claim is shown");
    assert.equal(groups(w)[0].getAttribute("aria-description"), TIP_STEP);
});

/** A run whose step 3 detached the cell, with the ask waiting on the deck. */
async function detachedCard(hash, over = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: FCODE }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    const task = { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 1000 };
    const a = fetchAsk({ task, expiresAt: Date.now() + 300_000, ...over });
    await w.dispatch({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}

// guards: a detached cell's card draws hostile values as text after the call, under its facts, and never builds markup.
test("D4: a detached cell's card draws hostile values as text only, under the facts", async () => {
    const hostile = [{ name: "a", text: '<img src=x onerror="boom()">' }, { name: "b", text: "x\u202ey\u200b\nz" }];
    const w = await detachedCard("rtv4", { values: hostile });
    const card = w.shadow.querySelector(".task-ask-card");
    assert.ok(card, "the card drew");
    assert.deepEqual(builtMarkup(card), [], "no element or handler was built from a value");
    assert.deepEqual(valueGroupTags(card), [], "the values group builds only its own spans");
    assert.deepEqual(valuesIn(w, ".task-ask-excerpt"), ['a = <img src=x onerror="boom()">', "b = x⟨U+202E⟩y⟨U+200B⟩⟨U+000A⟩z"]);
    assert.equal(groups(w, ".task-ask-excerpt")[0].getAttribute("aria-description"), TIP_TASK);
    const facts = card.querySelector(".ask-facts, .ask-cmd"), excerpt = card.querySelector(".task-ask-excerpt");
    assert.ok(facts, "the card holds its facts");
    assert.ok(excerpt.compareDocumentPosition(facts) & 2, "the facts stand above the code, as the tip says");
    assert.ok(card.querySelector(".appr-btn.yes") && card.querySelector(".appr-btn.no"), "Approve and Deny stay");
    assert.match(card.textContent, /api\.example\/u1/);
});

// --- both exports carry the worker-masked value, with no piece and no markup ---

const LABEL = "values the code reported at the call, not shown to the model";
const siteUi = { line: 2, col: 4, endLine: 2, endCol: 9 };
const askEx = (over = {}) => ({ id: "a1", kind: "sh", facts: { argv: ["echo", "hi"] }, state: "allowed", raisedAt: 1, answeredAt: 2, site: siteUi, ...over });
const session = (stepPart, over = {}) => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [],
    steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code: "x" }, result: "0", approval: "user", ...stepPart }], ...over,
});

// guards: a value the worker cut at a registered secret exports with the masked text, no piece and no markup in Markdown, HTML or JSON.
test("E1: a worker-masked value at its cut exports with no piece of the secret and no markup in either export", async () => {
    const kept = await keptAskValues("run-export", 7, [{ name: "urls", text: `"${"!".repeat(70)}${VALUE}tail"` }]);
    assert.deepEqual(kept, [{ name: "urls", text: `"${"!".repeat(70)}…` }], "control: the worker's cut text");
    assert.equal(holdsPiece(JSON.stringify(kept)), false);
    const values = [{ name: "urls", text: kept[0].text }, { name: "s", text: '"><img src=x onerror=alert(1)>\n## not a heading\u202e' }];
    const s = session({ asks: [{ ...askEx(), values }] }, { taskAsks: [{ ...askEx(), values, task: { id: "t1", step: 1, localStep: 1, detachedAt: 1 } }] });
    const { md } = serializeSession(s);
    const html = sessionToHtml(s, "t");
    const doc = sessionToJson(s);
    const json = JSON.stringify(doc);
    for (const [where, out] of [["md", md], ["html", html], ["json", json]]) assert.equal(holdsPiece(out), false, `${where} carries a piece of the secret`);
    assert.equal(md.split("\n").filter((l) => l.includes(LABEL)).length, 2, "control: each ask's values line is written once");
    assert.match(md, /!{70}…/, "control: the cut value is written");
    assert.doesNotMatch(md, /^## not a heading/m, "no heading from a value");
    assert.doesNotMatch(html, /<img src=x/i, "no element from a value");
    assert.doesNotMatch(html, /<script/i);
    assert.ok(html.includes(LABEL), "control: the label is in the HTML");
    assert.deepEqual(doc.session.steps[0].asks[0].values, values);
    assert.deepEqual(doc.session.taskAsks[0].values, values);
    assert.equal("site" in doc.session.steps[0].asks[0], false, "site is in neither export");
    assert.equal("site" in doc.session.taskAsks[0], false);
    assert.equal(exportedAsks([askEx()])[0].site, undefined);
});

// --- the call's names, as pure rules ---

// guards: a keyword argument's name and a whole argument's own name give no values; an f-string's braces do; the cap is six.
test("N1: keyword names and whole-argument names are never read, f-string braces are, and the cap is six", () => {
    const kw = 'url = 1\nmethod = 2\ndata = {"k": 3}\nr = ml.fetch(url, method=data["k"])';
    const kwSite = spanOf(kw, 'ml.fetch(url, method=data["k"])');
    assert.deepEqual(valueNamesIn(kw, kwSite), ["data"], "url is a whole argument, method is a keyword name");
    assert.deepEqual(askValuesIn(kw, kwSite, [{ name: "url", text: "1" }, { name: "method", text: "2" }, { name: "data", text: '{"k": 3}' }]), [{ name: "data", text: '{"k": 3}' }]);
    const alone = "r = ml.fetch(url)";
    assert.deepEqual(valueNamesIn(alone, spanOf(alone, "ml.fetch(url)")), []);
    assert.equal(askValuesIn(alone, spanOf(alone, "ml.fetch(url)"), [{ name: "url", text: "1" }]), undefined);
    const kwSelf = "method = 2\nr = ml.fetch(method=method)";
    assert.deepEqual(valueNamesIn(kwSelf, spanOf(kwSelf, "ml.fetch(method=method)")), [], "a keyword's value that is one name is a whole argument");
    const fs = `name = 1\nd = {"k": 2}\nr = ml.sh.run([f"{name} {d} {missing}"])`;
    assert.deepEqual(valueNamesIn(fs, spanOf(fs, `ml.sh.run([f"{name} {d} {missing}"])`)), ["name", "d", "missing"]);
    const big = "a=1\nb=2\nc=3\nd=4\ne=5\nf=6\ng=7\nh=8\nr = ml.sh.run([a,b,c,d,e,f,g,h])";
    const sent = "abcdefgh".split("").map((name, i) => ({ name, text: String(i + 1) }));
    assert.deepEqual(askValuesIn(big, spanOf(big, "ml.sh.run([a,b,c,d,e,f,g,h])"), sent).map((v) => v.name), ["a", "b", "c", "d", "e", "f"]);
    for (const code of ["r = ml.fetch(a", "r = ml.fetch(a) + 1", "x = 1"]) assert.equal(askValuesIn(code, spanOf(code, code.slice(4)), sent), undefined, code);
});

// guards: a request's values are read as plain data of exactly two strings, and any bad entry makes the whole list nothing.
test("N2: a site's values are read as exactly name and text; bad shapes are nothing", () => {
    const ok = sentSiteOf({ ...SITE, values: [{ name: "i", text: "3", toJSON: "x", __proto__: 1, extra: "y" }] });
    assert.deepEqual(ok.values, [{ name: "i", text: "3" }]);
    assert.deepEqual(Object.keys(ok.values[0]).sort(), ["name", "text"]);
    for (const values of [undefined, [], "x", {}, [null], [{ name: "i" }], [{ name: "i", text: 3 }], [{ name: "i", text: "3" }, { name: "b", text: "x".repeat(401) }], Array.from({ length: 65 }, () => ({ name: "i", text: "1" }))]) {
        const site = sentSiteOf({ ...SITE, values });
        assert.deepEqual(site, SITE, JSON.stringify(values)?.slice(0, 60));
    }
    assert.equal(askValuesOf([{ name: "a", text: "x".repeat(400) }])?.length, 1, "400 is the longest text kept");
    assert.equal(askValuesOf([{ name: "a", text: "x".repeat(401) }]), undefined);
    assert.deepEqual(sentSiteOf({ values: [{ name: "i", text: "3" }] }), undefined, "values with no span are nothing");
});

// --- real CPython: the cell's own objects never run to make a value ---

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skipPy = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let pyReady = null;
function getPy() {
    if (!pyReady) pyReady = (async () => {
        const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
        const py = await loadPyodide({ indexURL: PYODIDE_DIR });
        const { startPackages } = await import("../src/python/python-env.ts");
        await startPackages(py);
        const wireMaker = py.runPython(`
import json as _j
def _fake(record):
    async def send(raw):
        record(raw)
        return _j.dumps({"seq": _j.loads(raw)["seq"], "value": {"code": 0}})
    return send
_fake
`, { globals: py.toPy({}) });
        return { py, wireMaker };
    })();
    return pyReady;
}
before(async () => { if (hasPyodide) await getPy(); }, { timeout: 180000 });
/** Run one cell on the full path with a transport that answers every call; returns the requests it received, decoded. */
async function runCell(code) {
    const { py, wireMaker } = await getPy();
    const { wrapUserSetup, wrapUserScript, injectInputs } = await import("../src/python/python-runtime.ts");
    const ns = py.globals.get("dict")();
    const sent = [];
    injectInputs(ns, null, undefined);
    const send = wireMaker((raw) => sent.push(JSON.parse(raw)));
    ns.set("_ml_send", send);
    send.destroy();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns });
    const err = ns.get("_err");
    ns.destroy();
    assert.equal(err ? String(err) : undefined, undefined, "the cell ran");
    return sent;
}

// guards: no method or property of the cell's objects (repr, str, len, iter, getitem, hash, eq, format, a metaclass name or getattribute, subclasses of str/int/float/list/tuple/dict) runs to report a value.
test("F1: no code of the cell's own objects runs to report a value", { skip: skipPy, timeout: 180000 }, async () => {
    const code = `ran = []
class Meta(type):
    @property
    def __name__(cls):
        ran.append("meta-name"); return "no"
    def __getattribute__(cls, key):
        ran.append("meta-getattribute:" + key); return type.__getattribute__(cls, key)
class Odd(metaclass=Meta):
    def __repr__(self): ran.append("repr"); return "no"
    def __str__(self): ran.append("str"); return "no"
    def __format__(self, s): ran.append("format"); return "no"
    def __len__(self): ran.append("len"); return 1
    def __iter__(self): ran.append("iter"); return iter([])
    def __getitem__(self, k): ran.append("getitem"); return 1
    def __bool__(self): ran.append("bool"); return True
    def __eq__(self, o): ran.append("eq"); return False
    def __ne__(self, o): ran.append("ne"); return True
    def __hash__(self): ran.append("hash"); return 1
    def __int__(self): ran.append("int"); return 1
    def __float__(self): ran.append("float"); return 1.0
    def __index__(self): ran.append("index"); return 0
    def __contains__(self, x): ran.append("contains"); return False
    def __getattr__(self, k): ran.append("getattr"); return "no"
    @property
    def value(self):
        ran.append("property"); return "no"
class Kid(list):
    def __iter__(self): ran.append("kid-iter"); return iter([])
    def __len__(self): ran.append("kid-len"); return 1
    def __getitem__(self, k): ran.append("kid-getitem"); return "no"
class Word(str):
    def __str__(self): ran.append("word-str"); return "no"
    def __repr__(self): ran.append("word-repr"); return "no"
    def __len__(self): ran.append("word-len"); return 99
    def __getitem__(self, k): ran.append("word-item"); return "no"
    def __format__(self, s): ran.append("word-format"); return "no"
class Num(int):
    def __repr__(self): ran.append("num-repr"); return "no"
    def __str__(self): ran.append("num-str"); return "no"
    def __int__(self): ran.append("num-int"); return 7
    def __index__(self): ran.append("num-index"); return 7
    def __format__(self, s): ran.append("num-format"); return "no"
class Flt(float):
    def __repr__(self): ran.append("flt-repr"); return "no"
    def __str__(self): ran.append("flt-str"); return "no"
class Tup(tuple):
    def __iter__(self): ran.append("tup-iter"); return iter([])
    def __getitem__(self, k): ran.append("tup-getitem"); return "no"
    def __len__(self): ran.append("tup-len"); return 1
class Dct(dict):
    def items(self): ran.append("dct-items"); return []
    def __iter__(self): ran.append("dct-iter"); return iter([])
    def __len__(self): ran.append("dct-len"); return 1
    def __getitem__(self, k): ran.append("dct-getitem"); return "no"
odd, kid, word, num, flt, tup, dct = Odd(), Kid([1]), Word("w"), Num(2), Flt(1.5), Tup((1,)), Dct({"k": 1})
d = {odd: word}
boxed, pair = [odd, word, num, flt], (odd, kid)
ran.clear()
await ml.sh.run([1 if odd is kid is word is num is flt is tup is dct is boxed is pair is d else 2])
await ml.sh.run([len(ran), sorted(ran)])`;
    const sent = await runCell(code);
    const got = Object.fromEntries(sent[0].site.values.map((v) => [v.name, v.text]));
    assert.deepEqual(got, { odd: "Odd", kid: "Kid", word: "Word", num: "Num", flt: "Flt", tup: "Tup", dct: "Dct", boxed: "[Odd, Word, Num, … 1 more]", pair: "(Odd, Kid)", d: "{Odd: Word}" });
    assert.equal(sent[1].args[0][0], 0, `no method ran: ${JSON.stringify(sent[1].args[0][1])}`);
});

// guards: only the call's own names are reported; an unmentioned local, a private value and ml are not sent, and a function's locals shadow the cell's.
test("F2: only the call's own names are sent, never an unmentioned local, ml, or a private value", { skip: skipPy, timeout: 180000 }, async () => {
    const code = `secret = "the-private-part-77a1"
unused = 9
x = 1
async def go(y):
    x = 2
    return await ml.sh.run([x, y])
r = await go(5)
await ml.sh.run([x, unused])
z = secret`;
    const sent = await runCell(code);
    const names = (r) => (r.site.values ?? []).map((v) => v.name);
    const text = (r) => Object.fromEntries((r.site.values ?? []).map((v) => [v.name, v.text]));
    assert.deepEqual(names(sent[0]), ["x", "y"], "the function's own x, and y");
    assert.deepEqual(text(sent[0]), { x: "2", y: "5" });
    assert.deepEqual(names(sent[1]), ["x", "unused"]);
    assert.deepEqual(text(sent[1]), { x: "1", unused: "9" });
    const all = JSON.stringify(sent.map((r) => r.site));
    assert.equal(all.includes("secret"), false, "the unmentioned local is never a name");
    assert.equal(all.includes("the-private-part-77a1"), false, "nor its value");
    assert.equal(all.includes('"name":"ml"'), false, "ml is never a value");
});

// pin: a long value stops at 400 UTF-16 units, well-formed, and big numbers and long containers are bounded.
test("F3: a 400-unit cut is well-formed with no unpaired surrogate, and a big int and a long container are bounded", { skip: skipPy, timeout: 180000 }, async () => {
    const [r] = await runCell(`long = "x" * 1000
wide = "\\U0001F600" * 300
huge = 10 ** 5000
five = [1, 2, 3, 4, 5]
d = {"a": 1, "b": 2, "c": 3, "d": 4}
await ml.sh.run([long, wide, huge is None, five, d])`);
    const v = Object.fromEntries(r.site.values.map((x) => [x.name, x.text]));
    assert.equal(v.long, `"${"x".repeat(399)}`);
    assert.equal(v.wide.length, 399);
    assert.equal(typeof v.wide.isWellFormed === "function" ? v.wide.isWellFormed() : true, true, "no unpaired surrogate");
    assert.equal(v.huge, "int");
    assert.equal(v.five, "[1, 2, 3, … 2 more]");
    assert.equal(v.d, '{"a": 1, "b": 2, "c": 3, … 1 more}');
    for (const x of r.site.values) assert.ok(x.text.length <= ASK_VALUE_SENT_MAX, `${x.name}: ${x.text.length}`);
});

// guards: the sandbox's own request is raw and local; the worker's kept value carries the marker or the cut, with no piece, and nothing under a cover.
test("F4: a cell's value reaches the worker's mask and cut before it is shown, and nothing under a cover", { skip: skipPy, timeout: 180000 }, async () => {
    const [raw] = await runCell(`secret = "${VALUE}"\nawait ml.sh.run([secret])`);
    assert.deepEqual(raw.site.values, [{ name: "secret", text: `"${VALUE}"` }], "control: the sandbox reports its own value raw");
    const site = sentSiteOf(raw.site);
    assert.deepEqual(site.values, [{ name: "secret", text: `"${VALUE}"` }]);
    assert.deepEqual(await keptAskValues("run-pipe", 9, site.values), [{ name: "secret", text: `"${MARK}"` }]);
    const [cut] = await runCell(`secret = "!" * 70 + "${VALUE}"\nawait ml.sh.run([secret])`);
    const kept = await keptAskValues("run-pipe", 9, sentSiteOf(cut.site).values);
    assert.deepEqual(kept, [{ name: "secret", text: `"${"!".repeat(70)}…` }], "the value straddling 80 is cut back to its start");
    assert.equal(holdsPiece(JSON.stringify(kept)), false);
    cover(9);
    assert.equal(await keptAskValues("run-pipe", 9, site.values), undefined, "a covered tab keeps none");
});
