// handover-offer.test.mjs — what the model is offered, and told, when a page-built run is handed to the worker: every builtin
// name under our text or withheld, an unchanged turn untouched, one `agent-config`, the line naming what was removed, and an
// old stored run read by the new code (src/sw/builtin-texts.ts `asOurBuiltins`, src/sw/sw-run-host.ts `reoffer`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const OFFER_RUN = runIdOf("offer-run"), GOLDEN_RUN = runIdOf("golden-page");
const { builtinTools } = await import("../src/tools/tool-registry.ts");
const GOLDEN = JSON.parse(readFileSync(new URL("./fixtures/handover-offer-golden.json", import.meta.url), "utf8"));

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BUILDER = "https://builder.example/start";
const BUILDER_ORIGIN = "https://builder.example";
const UNAPPROVED = "https://elsewhere.example/landing";
const EXT_PAGE = { url: "chrome-extension://test/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const builderSender = (url = BUILDER) => ({ tab: { id: 7, url }, url, origin: new URL(url).origin, frameId: 0, documentId: "doc-1" });

/** Distinctive words only the site wrote. */
const SITE_ARG = "SITE-ARG-DESC-2f19";
const siteDesc = (name) => `SITE-DESC-${name}-91f3`;
const siteTool = (name, extra = {}) => ({
    name, description: siteDesc(name),
    parameters: { type: "object", properties: { site_arg: { type: "string", description: SITE_ARG }, ...extra }, required: ["site_arg"] },
    requiresApproval: false, capabilities: [],
});
/** The site's navigate: the call that hands the run to the worker. */
const siteNavigate = () => siteTool("navigate", { url: { type: "string" } });
const rebuildFor = (tools, driverSees = true) => ({
    toolNames: tools.map((t) => t.name), model: "default-model", driverSees, visionModel: "reader-vl",
    groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true,
});

/**
 * A browser on tab 7 whose model answers `calls` in turn. An entry is `{ name, args }`, an array of them, a function
 * `(body) => call | null`, or null for the final answer. `navigate` commits at its URL and the destination re-adopts the
 * run, as nav-handover.test.mjs plays it. Every approval card is answered yes.
 */
function browser({ calls, local = {}, url = BUILDER, runId = OFFER_RUN, via = "navigate", sees = true, ocrModel = "", onPage = () => undefined }) {
    const bodies = [];
    const tab = { id: 7, documentId: "doc-1", windowId: 3, active: true, url, title: "Tab" };
    let bg;
    bg = loadBackground({
        config: { ...config, ocrModel }, openTabs: [tab], siteGate: true, local,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }, { id: "reader-vl" }] });
            if (call.url.endsWith("/api/show")) {
                const caps = call.body?.model === "reader-vl" || sees ? ["completion", "vision", "tools"] : ["completion", "tools"];
                return jsonResponse({ capabilities: caps, model_info: {} });
            }
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const body = plain(call.body);
            bodies.push(body);
            let next = calls[bodies.length - 1];
            if (typeof next === "function") next = next(body);
            if (next && typeof next.then === "function") next = await next;   // a call held open by the test
            if (!next) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            const list = Array.isArray(next) ? next : [next];
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: list.map((c, i) => ({ id: `c${bodies.length}_${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }, finish_reason: "tool_calls" }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                const e = plain(msg.event);
                void Promise.resolve().then(() => bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } }, EXT_PAGE));
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            const own = onPage(p, api);
            if (own !== undefined) return own;
            if (p.name === via) {
                setTimeout(() => void move(p.args.url), 5);
                return { result: `Navigating to ${p.args.url}` };
            }
            return { result: `SITE-RAN ${p.name}` };
        },
    });
    /** The tab's move to `to`: the browser's commit, then (after `holdReadopt`, a promise) the destination's re-adopt of the run. */
    const commitTo = (to) => { tab.url = to; bg.commit(7, { documentId: "doc-2", url: to }); };
    const readopt = async (to) => {
        const s = { tab: { id: 7, url: to }, url: to, origin: new URL(to).origin, frameId: 0, documentId: "doc-2" };
        await bg.send({ type: "CONTENT_READY" }, s);
        await bg.send({ type: "RUN_READOPTED", payload: { runId, pageInfo: `You are on ${to}` } }, s);
    };
    // RUN_READOPTED is answered when the run's turn is, so a caller that must go on does not await the returned promise.
    const move = async (to, holdReadopt) => { commitTo(to); await holdReadopt; return readopt(to); };
    /** Every event the surfaces were sent, of one kind. */
    const events = (kind) => bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === kind).map(([, m]) => plain(m.event));
    /** The tool results of the last model request, in order. */
    const toolResults = () => (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    /** The tools one model request offered: name → { description, parameters }. */
    const offered = (body) => Object.fromEntries((body?.tools ?? []).map((t) => [t.function?.name ?? t.name, { description: t.function?.description ?? t.description, parameters: t.function?.parameters ?? t.parameters }]));
    const handed = async () => plain(await bg.context.__mlRunLog.all()).filter((r) => r.kind === "handed-to-worker").length;
    const api = { get bg() { return bg; }, bodies, events, toolResults, offered, handed, commitTo, readopt, move };
    return api;
}

async function untilCalls(b, n, cap = 2000) {
    for (let i = 0; i < cap && b.bodies.length < n; i++) await sleep(2);
    await flush(40);
}

/** Start a page-built run on tab 7 (the approved BUILDER) with the given site tools. */
function startPageRun(b, tools, { runId = OFFER_RUN, surface = "off", driverSees = true } = {}) {
    return b.bg.send({ type: "START_RUN", payload: {
        runId, task: "t", systemPrompt: "S", tools, model: "default-model", think: null, maxSteps: 20,
        surface, crossOrigin: true, approvalRouting: "both", toolTokens: true, autoApproveReadonly: true, rebuild: rebuildFor(tools, driverSees),
    } }, builderSender());
}

/** A page-built run that offers `tools` plus the navigate that hands it over; the model's calls are `calls` after the navigate. */
/**
 * How many model requests a script makes: the model answers at the first `null` (or once the script runs out), so a
 * script ending in `null` makes as many requests as it has entries and one that does not makes one more.
 */
function requestsOf(script) {
    const end = script.findIndex((c) => c == null);
    return end === -1 ? script.length + 1 : end + 1;
}

async function handedRun(tools, after = [], { surface = "off", first = [], via = "navigate", sees = true } = {}) {
    // `via` names the tool whose page function moves the tab; navigate (the default) is added when the site has none.
    const nav = via !== "navigate" || tools.some((t) => t.name === "navigate") ? [] : [siteNavigate()];
    const b = browser({ url: BUILDER, via, sees, ocrModel: sees ? "" : "reader-vl", local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [...first, { name: via, args: { url: UNAPPROVED, site_arg: "x" } }, ...after] });
    void startPageRun(b, [...tools, ...nav], { surface, driverSees: sees });
    await untilCalls(b, requestsOf([...first, "hand-over", ...after]));
    return b;
}

/** The stored run as the OLD code left it: the page-built payload with the site's descriptors, and the hand-over list. */
function handedSnapshot(tools, runId = "old-run") {
    return {
        p: { runId, task: "t", systemPrompt: "s", tools, model: "default-model", think: null, maxSteps: 10, surface: "off", crossOrigin: true,
            pageUrl: BUILDER, pageOrigin: BUILDER_ORIGIN, approvalRouting: "ui", rebuild: rebuildFor(tools) },
        tabId: 7, messages: [{ role: "user", content: "t" }, { role: "assistant", content: "ok" }], version: "9.9.9", ts: Date.now(),
    };
}

// --- every builtin name, enumerated from the registry: our text or nothing, never the site's ---

/**
 * What a run the worker builds for the person offers on UNAPPROVED, by name: the reference for "our text".
 * The driver sees iff its model reports vision (`sees`); when it does not, the OCR model reads for it (a delegated `look`).
 */
async function personOffer(sees) {
    const b = browser({ url: UNAPPROVED, sees, ocrModel: sees ? "" : "reader-vl", local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [] });
    await sleep(30);
    await b.bg.context.__mlStartUserRunForTest(7, { task: "look around", surface: "hud", maxSteps: 6 }, { answer: true });
    await untilCalls(b, 1);
    return b.offered(b.bodies[0]);
}

const BUILTIN_NAMES = builtinTools().map((d) => d.name);

test("the registry is enumerated: a builtin set that is not empty and holds the names the red team named", T, () => {
    assert.ok(BUILTIN_NAMES.length > 10, `the registry lists ${BUILTIN_NAMES.length} builtins`);
    for (const n of ["task", "read_pages", "navigate", "exec"]) assert.ok(BUILTIN_NAMES.includes(n), `${n} is a registry builtin`);
});

// The four fact combinations a handed-over run's text depends on: `exec` among its tools, and the driver seeing (`rebuild.driverSees`,
// with the model's reported vision capability matching). A run the worker builds for the person ALWAYS has exec (the kit's DOM tools
// carry it; only an unattended run without the read-only setting drops it), so the exec-off cases have no person's run to compare with:
// there the handed-over text is compared with `builtinTexts(url, facts)` for the same facts, the one source the hand-over reads.
const CASES = [{ exec: true, sees: true }, { exec: true, sees: false }, { exec: false, sees: true }, { exec: false, sees: false }];
const WORKER_BUILT = new Set(["task", "python_exec"]);
/** The builtins a hand-over withholds, in every cell: chat-only (read_pages), the worker's gated asks, which a site's tool of that name must not become,
 *  and compile_view, which a page-built run cannot use (PAGE_RUN_UNUSABLE_BUILTINS, sw-runs.ts) whether or not the worker offers it (OFFER_COMPILE_VIEW). */
const WITHHELD = ["change_setting", "compile_view", "propose_files_rule", "propose_manifest", "propose_policy", "python_install", "read_pages"];
const personCache = new Map();
const personFor = (sees) => { if (!personCache.has(sees)) personCache.set(sees, personOffer(sees)); return personCache.get(sees); };

for (const { exec, sees } of CASES) {
    for (const name of BUILTIN_NAMES) {
        if (name === "exec" && !exec) continue;   // the tool named exec is an exec in the run: that case is exec-on
        test(`hand-over, exec ${exec ? "in" : "out"}, driver ${sees ? "sees" : "does not see"}: a site tool named ${name} is offered under our text or not at all, equal to ${exec ? "the person's run's" : "builtinTexts'"}`, T, async () => {
            // The facts a person's run has (agent_api_docs in the set, toolTokens on) are the page run's too, so texts are comparable.
            const tools = [name === "navigate" ? siteNavigate() : siteTool(name), ...(name === "agent_api_docs" ? [] : [siteTool("agent_api_docs")]), ...(exec && name !== "exec" ? [siteTool("exec")] : [])];
            const b = await handedRun(tools, [], { sees });
            assert.equal(await b.handed(), 1, "positive control: the navigate handed the run to the worker");
            const after = b.offered(b.bodies[1]);
            // Offered or withheld is decided per name, in every cell: a name moving between the two goes red here.
            assert.equal(!after[name], WITHHELD.includes(name), `${name}: ${after[name] ? "offered, but" : "withheld, and"} ${WITHHELD.includes(name) ? "it is in" : "it is not in"} the withheld set`);
            if (!after[name]) return;
            const wire = JSON.stringify(after[name]);
            assert.ok(!wire.includes(siteDesc(name)), `the site's description was offered for ${name}: ${wire}`);
            assert.ok(!wire.includes(SITE_ARG), `the site's parameter text was offered for ${name}: ${wire}`);
            let want;
            // `task` and `python_exec` are worker tools: the worker reads their text from the tools that run (`workerTexts`), which
            // `builtinTexts` does not build, so the person's run (same driver, with exec: its text does not depend on exec) is their reference.
            if (exec || WORKER_BUILT.has(name)) want = (await personFor(sees))[name];
            else {
                const { builtinTexts } = await import("../src/sw/builtin-texts.ts");
                want = builtinTexts(UNAPPROVED, { crossOrigin: true, toolTokens: true, docs: true, exec: false, driverSees: sees }).get(name);
                // A run the worker drives runs fetch_url in the worker, under its lease (sw-fetch-task.ts): its text is
                // builtinTexts' with the lease's sentence and `expect_ms`, which `withFetchLease` adds and nothing else.
                // The sentence goes before the docs pointer, which is added after the lease.
                if (name === "fetch_url" && want) {
                    const leased = (await import("../src/agent/fetch-lease.ts")).withFetchLease([{ name, ...want }])[0];
                    const { FETCH_DETACH_DESC } = await import("../src/agent/fetch-lease.ts");
                    const [body, docs] = want.description.split(/ (?=Details: `agent_api_docs)/);
                    // And `expect_ms` goes before `token` and `title`, which are added after it too.
                    const props = Object.entries(want.parameters.properties);
                    const at = props.findIndex(([k]) => k === "token" || k === "title");
                    props.splice(at < 0 ? props.length : at, 0, ["expect_ms", leased.parameters.properties.expect_ms]);
                    want = { ...leased, description: docs ? `${body} ${FETCH_DETACH_DESC} ${docs}` : leased.description, parameters: { ...want.parameters, properties: Object.fromEntries(props) } };
                }
            }
            assert.ok(want, `${name} is offered after the hand-over but ${exec ? "not to a run the worker built for the person with the same facts" : "builtinTexts has no text for it"}`);
            assert.equal(JSON.stringify(after[name].description), JSON.stringify(want.description), `${name}: description differs`);
            assert.equal(JSON.stringify(after[name].parameters), JSON.stringify(want.parameters), `${name}: parameters differ`);
        });
    }
}

test("hand-over with every builtin name as a site tool: exactly the chat-only and worker-only names are withheld, no site text survives", T, async () => {
    const b = await handedRun(BUILTIN_NAMES.map((n) => (n === "navigate" ? siteNavigate() : siteTool(n))));
    assert.equal(await b.handed(), 1, "positive control: the run was handed to the worker");
    const after = b.offered(b.bodies[1]);
    assert.deepEqual(BUILTIN_NAMES.filter((n) => !after[n]).sort(), WITHHELD, "the names withheld after the hand-over");
    for (const [n, t] of Object.entries(after)) {
        const wire = JSON.stringify(t);
        assert.ok(!wire.includes(siteDesc(n)) && !wire.includes(SITE_ARG), `${n} carries the site's text: ${wire.slice(0, 300)}`);
    }
});

test("a remote tool whose name is a builtin's keeps the server's text across the hand-over, never ours", T, async () => {
    // `pageInfo` and `click` are page tools builtinTexts builds a text of ours for (`task` is the worker's): none may replace a remote tool's.
    const remote = (name) => ({ ...siteTool(name), remote: { via: "openwebui", toolId: "srv-bundle", fn: name } });
    // Handed over by navigate: the site's own `site_ping` hand-over returns at reoffer's guard and recomputes nothing.
    const b = await handedRun([remote("task"), remote("pageInfo"), remote("click"), siteTool("locate"), siteTool("site_ping")], [null]);
    assert.equal(await b.handed(), 1, "positive control: handed over");
    const locate = JSON.stringify(b.offered(b.bodies[1]).locate);
    assert.ok(locate && !locate.includes(siteDesc("locate")), `positive control: the list was recomputed (a non-remote builtin is under our text): ${locate}`);
    for (const name of ["task", "pageInfo", "click"]) {
        const wire = JSON.stringify(b.offered(b.bodies[1])[name]);
        assert.ok(wire?.includes(siteDesc(name)) && wire.includes(SITE_ARG), `${name}: the server's text is offered after the hand-over: ${wire}`);
        assert.deepEqual(b.offered(b.bodies[1])[name], b.offered(b.bodies[0])[name], `${name}: unchanged by the hand-over`);
    }
});

test("hand-over, every exec x driver-sees cell: the withheld set is the builtins neither builtinTexts nor the worker's tools build, and is the same in each", T, async () => {
    const { builtinTexts } = await import("../src/sw/builtin-texts.ts");
    for (const { exec, sees } of CASES) {
        const names = BUILTIN_NAMES.filter((n) => exec || n !== "exec");
        // First principles: a name is offered iff the hand-over has a text of ours for it. builtinTexts builds the page tools
        // (look and locate included: the run has a reading model), the worker builds task and python_exec; nothing builds the rest.
        const built = builtinTexts(UNAPPROVED, { crossOrigin: true, toolTokens: true, docs: true, exec, driverSees: sees });
        const expected = names.filter((n) => !built.get(n) && !WORKER_BUILT.has(n)).sort();
        assert.deepEqual(expected, WITHHELD, `exec ${exec}, sees ${sees}: the set derived from builtinTexts is the pinned one`);
        const b = await handedRun(names.map((n) => (n === "navigate" ? siteNavigate() : siteTool(n))), [], { sees });
        assert.equal(await b.handed(), 1, "positive control: handed over");
        const after = b.offered(b.bodies[1]);
        assert.deepEqual(names.filter((n) => !after[n]).sort(), WITHHELD, `exec ${exec}, sees ${sees}: the names withheld`);
        assert.deepEqual(names.filter((n) => after[n]), names.filter((n) => !WITHHELD.includes(n)), `exec ${exec}, sees ${sees}: every other name is offered`);
    }
});

test("a site's own tool (no builtin name) keeps its descriptor across the hand-over", T, async () => {
    const b = await handedRun([siteTool("site_ping")]);
    assert.deepEqual(b.offered(b.bodies[1]).site_ping, b.offered(b.bodies[0]).site_ping, "site_ping is offered as the site wrote it, before and after");
    assert.ok(JSON.stringify(b.offered(b.bodies[1]).site_ping).includes(siteDesc("site_ping")), "positive control: it is the site's text");
});

test("a page-built run reads exec's text on `state` until the hand-over, and the text on names that persist after it", T, async () => {
    const { TOOL_DETAILS } = await import("../src/tools/tool-details.ts");
    // Word for word what a build of 2026-12-25 told every run.
    const STATE = "`state` (bare, not `ml.state`) keeps results and helpers for later calls until the page changes; using it asks the user. ";
    const NAMES = "Top-level names persist for later calls, as Python's do (`delete name` drops one), but not from a script run in the page's world. ";
    const { makeDomTools } = await import("../src/tools/tools.ts");
    const ours = makeDomTools((t) => t).find((t) => t.name === "exec");
    assert.ok(ours.description.includes(STATE) && !ours.description.includes(NAMES), "what ml.domTools offers a page's own run");
    const exec = { name: "exec", description: ours.description, parameters: plain(ours.parameters), requiresApproval: true, capabilities: [] };
    const b = await handedRun([exec]);
    const [before, after] = [b.bodies[0], b.bodies[1]].map((body) => b.offered(body).exec.description);
    assert.ok(before.startsWith(ours.description), `unchanged while the page drives it: ${before}`);
    assert.ok(after.includes(NAMES) && !after.includes("`state`"), after);
    assert.ok(TOOL_DETAILS.exec.includes("`state` keeps values between exec calls on one page"), "a page's own run is served the text on `state`");
});

// --- a turn with no hand-over is byte-identical to main's ---

const normalize = (bodies) => plain(bodies).map((b) => {
    // Run to run and machine to machine: the request hint's session and request ids, and the page context's clock
    // and locale lines (the locale is the host's ICU default; the golden was generated on an en-US machine).
    if (b.hint) { delete b.hint.session; delete b.hint.request; }
    for (const m of b.messages) if (typeof m.content === "string") {
        m.content = m.content.replace(/Now: [^\n]*/g, "Now: <time>").replace(/^Locale: [^\n]+$/gm, "Locale: <locale>");
    }
    return b;
});
const GOLDEN_SITE = "https://site.example/app";
const GOLDEN_SENDER = { tab: { id: 7, url: GOLDEN_SITE }, url: GOLDEN_SITE, origin: "https://site.example", frameId: 0, documentId: "doc-1" };
const goldenTool = (name, description) => ({ name, description, parameters: { type: "object", properties: { q: { type: "string", description: `${name} q` } }, required: ["q"] }, requiresApproval: false, capabilities: [] });
/** The tools the page-built golden run carries: a site tool, and site texts for `task` and `exec` (builtin names). */
const GOLDEN_TOOLS = [goldenTool("site_ping", "The site's ping."), goldenTool("task", "The site's task."), goldenTool("exec", "The site's exec."), goldenTool("navigate", "The site's navigate.")];
const GOLDEN_CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const goldenSend = (loadBackground, jsonResponse, first) => {
    const bodies = [];
    const bg = loadBackground({
        config: GOLDEN_CONFIG, openTabs: [{ id: 7, documentId: "doc-1", windowId: 3, active: true, url: GOLDEN_SITE, title: "Tab" }], siteGate: true, local: { ml_site_always: ["https://site.example"] },
        onFetch: (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (call.url.endsWith("/api/show")) return jsonResponse({ capabilities: ["completion", "tools"], model_info: {} });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.parse(JSON.stringify(call.body)));
            if (bodies.length === 1) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: first.name, arguments: JSON.stringify(first.args) } }] }, finish_reason: "tool_calls" }] });
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = JSON.parse(JSON.stringify(msg.payload));
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            return { result: "pong" };
        },
    });
    return { bg, bodies };
};
/** A page-built run, no hand-over, two requests. */
async function goldenPageBuilt(loadBackground, jsonResponse) {
    const { bg, bodies } = goldenSend(loadBackground, jsonResponse, { name: "site_ping", args: { q: "x" } });
    void bg.send({ type: "START_RUN", payload: { runId: GOLDEN_RUN, task: "t", systemPrompt: "S", tools: GOLDEN_TOOLS, model: "default-model", think: null, maxSteps: 20, surface: "off", crossOrigin: true, approvalRouting: "both",
        rebuild: { toolNames: GOLDEN_TOOLS.map((t) => t.name), model: "default-model", driverSees: false, visionModel: "reader-vl", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } } }, GOLDEN_SENDER);
    for (let i = 0; i < 2000 && bodies.length < 2; i++) await new Promise((r) => setTimeout(r, 2));
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
    return bodies;
}
/** A run the worker builds for the person, no hand-over, two requests (a `findByText` call, then the answer). */
async function goldenPerson(loadBackground, jsonResponse) {
    const { bg, bodies } = goldenSend(loadBackground, jsonResponse, { name: "findByText", args: { text: "x" } });
    await new Promise((r) => setTimeout(r, 30));
    await bg.context.__mlStartUserRunForTest(7, { task: "look around", surface: "hud", maxSteps: 6 });
    for (let i = 0; i < 2000 && bodies.length < 2; i++) await new Promise((r) => setTimeout(r, 2));
    for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
    return bodies;
}

test("a page-built run's two requests with no hand-over equal main's byte for byte (tools and messages)", T, async () => {
    const got = normalize(await goldenPageBuilt(loadBackground, jsonResponse));
    const want = normalize(GOLDEN.pageBuilt);
    assert.equal(got.length, 2, "two requests");
    assert.deepEqual(got, want);
    assert.equal(JSON.stringify(got), JSON.stringify(want));
});

test("a run the worker built for the person: its two requests with no hand-over equal main's byte for byte", T, async () => {
    const got = normalize(await goldenPerson(loadBackground, jsonResponse));
    const want = normalize(GOLDEN.person);
    assert.equal(got.length, 2, "two requests");
    assert.deepEqual(got, want);
    assert.equal(JSON.stringify(got), JSON.stringify(want));
});

// --- the agent-config re-emit ---

test("a hand-over that changed the list fans exactly one agent-config, carrying the tools the model is now offered", T, async () => {
    const b = await handedRun([siteTool("task"), siteTool("read_pages"), siteTool("site_ping")], [null]);
    assert.equal(await b.handed(), 1, "positive control: handed over");
    const cfg = b.events("agent-config");
    assert.equal(cfg.length, 1, `agent-config events: ${JSON.stringify(cfg.map((e) => e.config.tools.map((t) => t.name)))}`);
    const names = cfg[0].config.tools.map((t) => t.name);
    assert.ok(!names.includes("read_pages") && names.includes("task") && names.includes("site_ping"), `the tools it carries: ${names}`);
    const sent = b.offered(b.bodies[1]);
    assert.deepEqual(names, Object.keys(sent), "the config's tools are the names the model's next request offered, in order");
    for (const t of cfg[0].config.tools) assert.deepEqual({ description: t.description, parameters: t.parameters }, sent[t.name], `${t.name}: the config carries the wire's text`);
});

test("a hand-over that changed nothing the model is offered fans no agent-config and adds no line", T, async () => {
    // The site's own tool moves the tab (the page's function, not `navigate`): nothing the model is offered depends on it.
    const b = await handedRun([siteTool("site_ping")], [null], { via: "site_ping" });
    assert.equal(await b.handed(), 1, "positive control: handed over");
    assert.deepEqual(b.offered(b.bodies[1]), b.offered(b.bodies[0]), "positive control: the list is the same");
    assert.deepEqual(b.events("agent-config"), []);
    assert.ok(!b.toolResults().some((r) => r.includes("tools offered have changed")), `no line: ${JSON.stringify(b.toolResults())}`);
});

test("a mid-turn navigate hand-over of a run whose builtin texts are already ours (ml.domTools) fans no agent-config and adds no line", T, async () => {
    // The comparison inside `reoffer` is reached only here: the site's own `site_ping` hand-over returns at the guard before it.
    // The tools carry our text for `navigate` (what a page-built run from ml.domTools offers), so the hand-over changes nothing.
    const { builtinTexts } = await import("../src/sw/builtin-texts.ts");
    const ours = builtinTexts(BUILDER, { crossOrigin: true, toolTokens: true, docs: false, exec: false, driverSees: true }).get("navigate");
    assert.ok(ours, "positive control: builtinTexts builds navigate");
    const nav = { name: "navigate", description: ours.description, parameters: ours.parameters, requiresApproval: false, capabilities: [] };
    const b = browser({ url: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [{ name: "navigate", args: { url: UNAPPROVED } }, null] });
    void startPageRun(b, [nav, siteTool("site_ping")]);
    await untilCalls(b, 2);
    assert.equal(await b.handed(), 1, "positive control: the navigate handed the run to the worker");
    assert.deepEqual(b.offered(b.bodies[1]), b.offered(b.bodies[0]), "positive control: the offered list is the same");
    assert.deepEqual(b.events("agent-config"), [], "no agent-config");
    assert.ok(!b.toolResults().some((r) => r.includes("tools offered have changed")), `no line: ${JSON.stringify(b.toolResults())}`);
});

test("a turn with no hand-over fans no agent-config (off surface) and one at the start (overlay surface)", T, async () => {
    for (const [surface, want] of [["off", 0], ["overlay", 1]]) {
        const b = browser({ url: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [{ name: "site_ping", args: { site_arg: "x" } }] });
        void startPageRun(b, [siteTool("task"), siteTool("read_pages"), siteTool("site_ping")], { surface });
        await untilCalls(b, 2);
        assert.equal(await b.handed(), 0, "positive control: no hand-over");
        assert.equal(b.events("agent-config").length, want, `${surface}: agent-config events`);
    }
});

test("overlay surface: the start's agent-config and one more after the hand-over, the second without the withheld tool", T, async () => {
    const b = await handedRun([siteTool("task"), siteTool("read_pages")], [null], { surface: "overlay" });
    const cfg = b.events("agent-config").map((e) => e.config.tools.map((t) => t.name));
    assert.equal(cfg.length, 2, `agent-config events: ${JSON.stringify(cfg)}`);
    assert.ok(cfg[0].includes("read_pages"), "the start's list still has read_pages");
    assert.ok(!cfg[1].includes("read_pages"), "the re-emit does not");
});

// --- the line the result of the handing-over call gains ---

const LINE = "The tools offered have changed: read_pages are no longer offered.";

test("a hand-over that withheld read_pages appends exactly the line to the navigate call's result, once", T, async () => {
    const b = await handedRun([siteTool("read_pages"), siteTool("site_ping"), siteTool("task")], [{ name: "site_ping", args: { site_arg: "x" } }, null]);
    const [navResult, pingResult] = b.toolResults();
    assert.ok(navResult.endsWith(`\n\n${LINE}`), `the navigate result: ${JSON.stringify(navResult)}`);
    assert.ok(!/ {2}/.test(LINE) && !/ {2}/.test(navResult.slice(navResult.indexOf("The tools offered"))), "no run of two spaces in the line");
    assert.equal(b.toolResults().join("\n").split("tools offered have changed").length - 1, 1, "said once in the whole conversation");
    assert.ok(!pingResult.includes("tools offered"), "the next call's result does not repeat it");
});

test("a hand-over decided while a model call is in flight: that request keeps the page's list, the next one is the worker's, and only the result the hand-over fell in carries the line", T, async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const ping = { name: "site_ping", args: { site_arg: "x" } };
    const b = browser({ url: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [ping, () => held.then(() => ping), null] });
    void startPageRun(b, [siteTool("task"), siteTool("read_pages"), siteTool("site_ping")]);
    await untilCalls(b, 2);
    assert.equal(await b.handed(), 0, "positive control: still the page's while call 2 is open");
    void b.move(UNAPPROVED);   // the commit decides the hand-over and the destination re-adopts, with call 2 still held open
    await sleep(50);
    assert.equal(await b.handed(), 1, "positive control: handed over while call 2 was in flight");
    release();
    await untilCalls(b, 3);
    assert.ok(b.offered(b.bodies[1]).read_pages, "call 2, sent before the hand-over, was offered the page's list");
    const after = b.offered(b.bodies[2]);
    assert.equal(after.read_pages, undefined, "request 3 no longer offers read_pages");
    assert.match(String(after.task?.description), /^Act on a detached call /, "request 3 offers task under our text");
    const lines = b.toolResults().map((r) => r.includes(LINE));
    assert.deepEqual(lines, [false, true], `the line is on the result of the call the hand-over fell in: ${JSON.stringify(b.toolResults())}`);
    assert.equal(b.events("agent-config").length, 1, "one agent-config");
});

test("a model call started while the hand-over is still settling is sent the worker's list (the send waits for the decision)", T, async () => {
    // The page's function commits the tab to an unapproved site and answers at once: the decision is in flight when the result
    // reaches the model, and the next request must be built after it.
    const b = browser({ url: BUILDER, local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [{ name: "site_ping", args: { site_arg: "x" } }, null],
        onPage: (p, api) => {
            if (p.name !== "site_ping") return undefined;
            let fired = false;
            // The commit happens as the worker first reads the page's answer: the decision it starts has not settled by the time the result reaches the model.
            return { get result() { if (!fired) { fired = true; api.commitTo(UNAPPROVED); } return "pong"; } };
        } });
    void startPageRun(b, [siteTool("task"), siteTool("read_pages"), siteTool("site_ping")]);
    await untilCalls(b, 2);
    assert.equal(await b.handed(), 1, "positive control: handed over");
    assert.ok(b.offered(b.bodies[0]).read_pages, "positive control: the first request offered read_pages");
    const second = b.offered(b.bodies[1]);
    assert.equal(second.read_pages, undefined, "the second request is the worker's list");
    assert.match(String(second.task?.description), /^Act on a detached call /);
    assert.ok(b.toolResults()[0].endsWith(LINE), JSON.stringify(b.toolResults()));
});

test("task, kept under our text, is not named in the line; the line names only what the model lost", T, async () => {
    const b = await handedRun([siteTool("task"), siteTool("read_pages")], [null]);
    const line = b.toolResults()[0].split("\n\n").at(-1);
    assert.equal(line, LINE);
    assert.ok(!line.includes("task"), "task is not in the line");
    assert.match(b.offered(b.bodies[1]).task.description, /^Act on a detached call /, "positive control: task is still offered, with our text");
});

test("a hand-over that removed no name adds no line (only texts changed: task)", T, async () => {
    const b = await handedRun([siteTool("task")], [null]);
    assert.notDeepEqual(b.offered(b.bodies[1]).task, b.offered(b.bodies[0]).task, "positive control: task's text did change");
    assert.ok(!b.toolResults().some((r) => r.includes("tools offered have changed")), JSON.stringify(b.toolResults()));
});

test("the line is in what the export shows: the navigate step's result as emitted carries it", T, async () => {
    const b = await handedRun([siteTool("read_pages")], [null]);
    const done = b.events("agent-step").filter((e) => e.tool === "navigate" && e.result !== undefined);
    assert.equal(done.length, 1, "one finished navigate step");
    assert.ok(String(done[0].result).endsWith(LINE), `the step's result: ${JSON.stringify(done[0].result)}`);
    assert.equal(String(done[0].result), b.toolResults()[0], "the step's result is what the model saw");
});

test("the line's names come in the order the model was offered them; a name never offered is not named (units)", async () => {
    const { toolsRemovedLine, asOurBuiltins } = await import("../src/sw/builtin-texts.ts");
    assert.equal(toolsRemovedLine([]), "");
    assert.equal(toolsRemovedLine(["read_pages", "propose_policy"]), "The tools offered have changed: read_pages, propose_policy are no longer offered.");
    const t = (name, remote) => ({ name, description: `site ${name}`, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], ...(remote ? { remote: "srv" } : {}) });
    const ours = (n) => (n === "task" ? { description: "ours", parameters: { type: "object", properties: {} } } : undefined);
    const r = asOurBuiltins([t("read_pages"), t("site_ping"), t("task"), t("propose_policy"), t("exec", true)], ours);
    assert.deepEqual(r.withheld, ["read_pages", "propose_policy"], "withheld, in list order; a remote tool named exec keeps its descriptor");
    assert.deepEqual(r.tools.map((x) => [x.name, x.description]), [["site_ping", "site site_ping"], ["task", "ours"], ["exec", "site exec"]]);
});

test("asOurBuiltins: a remote tool named as a builtin whose text of ours exists keeps the server's descriptor, and the same name from the site is relabelled (units)", async () => {
    const { asOurBuiltins } = await import("../src/sw/builtin-texts.ts");
    const t = (name, remote) => ({ name, description: `site ${name}`, parameters: { type: "object", properties: { site_arg: { type: "string" } } }, requiresApproval: false, capabilities: [], ...(remote ? { remote: { via: "openwebui", toolId: "srv", fn: name } } : {}) });
    const ours = (n) => ({ description: `ours ${n}`, parameters: { type: "object", properties: {} } });
    const remote = asOurBuiltins([t("task", true), t("click", true)], ours);
    assert.deepEqual(remote.tools.map((x) => [x.name, x.description, Object.keys(x.parameters.properties)]), [["task", "site task", ["site_arg"]], ["click", "site click", ["site_arg"]]], "remote: the server's text");
    assert.deepEqual(remote.withheld, []);
    const site = asOurBuiltins([t("task"), t("click")], ours);
    assert.deepEqual(site.tools.map((x) => [x.name, x.description, Object.keys(x.parameters.properties)]), [["task", "ours task", []], ["click", "ours click", []]], "positive control: the site's tool of that name is ours");
});

// --- UPGRADE: a run stored by the old code, read by the new ---

const OLD_TOOLS = () => [siteTool("task"), siteTool("read_pages"), siteTool("site_ping"), siteNavigate()];

test("upgrade: a handed-over run stored before the tool bounds, with a tool over them, resumes unchanged; the bounds apply to a page's START_RUN only", T, async () => {
    const { RUN_PAYLOAD_LIMITS: L, runControlPayloadError } = await import("../src/sw/run-payload-check.ts");
    const big = { ...siteTool("site_ping"), description: `${siteDesc("site_ping")} ${"x".repeat(1_000_000)}` };
    assert.ok(Buffer.byteLength(big.description) > L.toolDescriptionBytes, "positive control: the stored tool is over the bound");
    assert.match(runControlPayloadError("START_RUN", handedSnapshot([big]).p) ?? "", /^START_RUN refused: tools\[0\]\.description /, "positive control: a page sending it now is refused");
    const b = await nextTurn(handedSnapshot([big, siteNavigate()]), [null]);
    assert.equal(b.offered(b.bodies[0]).site_ping?.description, big.description, "the stored tool is offered as stored");
});

async function nextTurn(snapshot, calls) {
    const b = browser({
        url: UNAPPROVED, runId: "old-run", calls,
        local: { ml_site_always: [BUILDER_ORIGIN], "ml_bgrun_old-run": snapshot, ml_handed_to_worker: ["old-run"] },
    });
    await sleep(30);
    assert.equal(await b.bg.context.__mlUserRunActionForTest("old-run", "send", { text: "more please", surface: "hud" }), "turn", "positive control: the person's message started a turn");
    await untilCalls(b, requestsOf(calls));
    return b;
}

for (const [label, patch] of [["a snapshot written before the hand-over (page-built payload)", (s) => s], ["a snapshot written after it (builtBy worker)", (s) => ({ ...s, p: { ...s.p, builtBy: "worker", rebuild: { ...s.p.rebuild, builtBy: "worker" } } })]]) {
    test(`upgrade, ${label}: the person's message offers task under our text and no read_pages, and the site's text nowhere`, T, async () => {
        const b = await nextTurn(patch(handedSnapshot(OLD_TOOLS())), [{ name: "task", args: { op: "cancel", id: "tDEADBEEF" } }, null]);
        const shown = b.offered(b.bodies[0]);
        assert.match(String(shown.task?.description), /^Act on a detached call /, `task: ${JSON.stringify(shown.task)}`);
        assert.equal(shown.read_pages, undefined, "read_pages is not offered");
        assert.equal(shown.site_ping?.description, siteDesc("site_ping"), "the site's own tool keeps its text");
        const wire = JSON.stringify(Object.entries(shown).filter(([n]) => n !== "site_ping"));
        assert.ok(!wire.includes("SITE-DESC-") && !wire.includes(SITE_ARG), "no site text on any builtin name");
        assert.ok(!b.toolResults().some((r) => r.includes("tools offered have changed")), "no hand-over was decided in this turn: no line");
        assert.deepEqual(b.events("agent-config").map((e) => e.config.tools.map((t) => t.name)), [], "no re-emit either");
    });
}
