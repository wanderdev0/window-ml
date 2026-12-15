// handover-offer.test.mjs — what the model is offered, and told, when a page-built run is handed to the worker: every builtin
// name under our text or withheld, an unchanged turn untouched, one `agent-config`, the line naming what was removed, and an
// old stored run read by the new code (src/sw/builtin-texts.ts `asOurBuiltins`, src/sw/sw-run-host.ts `reoffer`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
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
function browser({ calls, local = {}, url = BUILDER, runId = "offer-run", via = "navigate", sees = true, ocrModel = "" }) {
    const bodies = [];
    const tab = { id: 7, windowId: 3, active: true, url, title: "Tab" };
    let bg;
    bg = loadBackground({
        config: { ...config, ocrModel }, openTabs: [tab], siteGate: true, local,
        onFetch: (call) => {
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
            if (p.name === via) {
                setTimeout(async () => {
                    tab.url = p.args.url;
                    bg.commit(7, { documentId: "doc-2", url: p.args.url });
                    const s = { tab: { id: 7, url: p.args.url }, url: p.args.url, origin: new URL(p.args.url).origin, frameId: 0, documentId: "doc-2" };
                    await bg.send({ type: "CONTENT_READY" }, s);
                    await bg.send({ type: "RUN_READOPTED", payload: { runId, pageInfo: `You are on ${p.args.url}` } }, s);
                }, 5);
                return { result: `Navigating to ${p.args.url}` };
            }
            return { result: `SITE-RAN ${p.name}` };
        },
    });
    /** Every event the surfaces were sent, of one kind. */
    const events = (kind) => bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === kind).map(([, m]) => plain(m.event));
    /** The tool results of the last model request, in order. */
    const toolResults = () => (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    /** The tools one model request offered: name → { description, parameters }. */
    const offered = (body) => Object.fromEntries((body?.tools ?? []).map((t) => [t.function?.name ?? t.name, { description: t.function?.description ?? t.description, parameters: t.function?.parameters ?? t.parameters }]));
    const handed = async () => plain(await bg.context.__mlRunLog.all()).filter((r) => r.kind === "handed-to-worker").length;
    return { get bg() { return bg; }, bodies, events, toolResults, offered, handed };
}

async function untilCalls(b, n, cap = 2000) {
    for (let i = 0; i < cap && b.bodies.length < n; i++) await sleep(2);
    await flush(40);
}

/** Start a page-built run on tab 7 (the approved BUILDER) with the given site tools. */
function startPageRun(b, tools, { runId = "offer-run", surface = "off", driverSees = true } = {}) {
    return b.bg.send({ type: "START_RUN", payload: {
        runId, task: "t", systemPrompt: "S", tools, model: "default-model", think: null, maxSteps: 20,
        surface, crossOrigin: true, approvalRouting: "both", toolTokens: true, autoApproveReadonly: true, rebuild: rebuildFor(tools, driverSees),
    } }, builderSender());
}

/** A page-built run that offers `tools` plus the navigate that hands it over; the model's calls are `calls` after the navigate. */
async function handedRun(tools, after = [], { surface = "off", first = [], via = "navigate", sees = true } = {}) {
    // `via` names the tool whose page function moves the tab; navigate (the default) is added when the site has none.
    const nav = via !== "navigate" || tools.some((t) => t.name === "navigate") ? [] : [siteNavigate()];
    const b = browser({ url: BUILDER, via, sees, ocrModel: sees ? "" : "reader-vl", local: { ml_site_always: [BUILDER_ORIGIN] }, calls: [...first, { name: via, args: { url: UNAPPROVED, site_arg: "x" } }, ...after] });
    void startPageRun(b, [...tools, ...nav], { surface, driverSees: sees });
    await untilCalls(b, first.length + 1 + after.length + 1);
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
            }
            assert.ok(want, `${name} is offered after the hand-over but ${exec ? "not to a run the worker built for the person with the same facts" : "builtinTexts has no text for it"}`);
            assert.equal(JSON.stringify(after[name].description), JSON.stringify(want.description), `${name}: description differs`);
            assert.equal(JSON.stringify(after[name].parameters), JSON.stringify(want.parameters), `${name}: parameters differ`);
        });
    }
}

const WITHHELD = ["change_setting", "propose_files_rule", "propose_manifest", "propose_policy", "python_install", "read_pages"];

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

test("a site's own tool (no builtin name) keeps its descriptor across the hand-over", T, async () => {
    const b = await handedRun([siteTool("site_ping")]);
    assert.deepEqual(b.offered(b.bodies[1]).site_ping, b.offered(b.bodies[0]).site_ping, "site_ping is offered as the site wrote it, before and after");
    assert.ok(JSON.stringify(b.offered(b.bodies[1]).site_ping).includes(siteDesc("site_ping")), "positive control: it is the site's text");
});

// --- a turn with no hand-over is byte-identical to main's ---

const normalize = (bodies) => plain(bodies).map((b) => {
    // Run to run: the request hint's session and request ids, and the page context's clock line.
    if (b.hint) { delete b.hint.session; delete b.hint.request; }
    for (const m of b.messages) if (typeof m.content === "string") m.content = m.content.replace(/Now: [^\n]*/g, "Now: <time>");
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
        config: GOLDEN_CONFIG, openTabs: [{ id: 7, windowId: 3, active: true, url: GOLDEN_SITE, title: "Tab" }], siteGate: true, local: { ml_site_always: ["https://site.example"] },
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
    void bg.send({ type: "START_RUN", payload: { runId: "golden-page", task: "t", systemPrompt: "S", tools: GOLDEN_TOOLS, model: "default-model", think: null, maxSteps: 20, surface: "off", crossOrigin: true, approvalRouting: "both",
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
    assert.equal(got.length, 2, "two requests");
    assert.deepEqual(got, GOLDEN.pageBuilt);
    assert.equal(JSON.stringify(got), JSON.stringify(GOLDEN.pageBuilt));
});

test("a run the worker built for the person: its two requests with no hand-over equal main's byte for byte", T, async () => {
    const got = normalize(await goldenPerson(loadBackground, jsonResponse));
    assert.equal(got.length, 2, "two requests");
    assert.deepEqual(got, GOLDEN.person);
    assert.equal(JSON.stringify(got), JSON.stringify(GOLDEN.person));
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

// --- UPGRADE: a run stored by the old code, read by the new ---

const OLD_TOOLS = () => [siteTool("task"), siteTool("read_pages"), siteTool("site_ping"), siteNavigate()];

async function nextTurn(snapshot, calls) {
    const b = browser({
        url: UNAPPROVED, runId: "old-run", calls,
        local: { ml_site_always: [BUILDER_ORIGIN], "ml_bgrun_old-run": snapshot, ml_handed_to_worker: ["old-run"] },
    });
    await sleep(30);
    assert.equal(await b.bg.context.__mlUserRunActionForTest("old-run", "send", { text: "more please", surface: "hud" }), "turn", "positive control: the person's message started a turn");
    await untilCalls(b, calls.length + 1);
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
