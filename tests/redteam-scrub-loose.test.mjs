// redteam-scrub-loose.test.mjs — the red-team pass on the whitespace-tolerant registry match for page results: a
// registered value whose characters are separated by whitespace in a page result is cut whole in what the model reads
// and in the person's key, its span replaced by one `[REDACTED:<NAME>]` with the surrounding whitespace kept, and the
// `tool/scrubbed` record says when a cut was found only in that form. A call whose result did not come from the page (a
// no-tab exec, a remote server tool, a worker- or loop-realm builtin) is matched on the exact value only. Each row is
// a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`); registered values are
// generated per run, so no literal secret appears in the source.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const NAME = "ACME_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const N_PAGE = 12000;
const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await tick(); };

// A generated value uses 24 upper-case letters from an alphabet disjoint from every upper-case letter of the fixtures'
// fixed text (the markers `[REDACTED:ACME_TOKEN]`, the count line, and the fixed words a result carries). Any 4-character
// window of the value is then never a fixed word of a result by chance, and leaks() still flags any 4+ character
// fragment of the value that appears anywhere.
const ALPHABET = "BFGHJLPQSUVWXYZ";
/** A random value (24 characters), long enough for the registry's minimum. */
function freshValue(len = 24) {
    return Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
}
/** `value` with `ws` inserted at `at`: the same characters in the same order, separated by whitespace. */
const splitAt = (value, at, ws) => `${value.slice(0, at)}${ws}${value.slice(at)}`;
/** Whether any 4+ consecutive characters of `value` appear anywhere in `text`. */
function leaks(text, value, min = 4) {
    const t = String(text ?? "");
    for (let i = 0; i + min <= value.length; i++) if (t.includes(value.slice(i, i + min))) return true;
    return false;
}
/** The storage.local the worker reads the registry from: one entry, as Settings stores it. */
const registered = (value, name = NAME) => ({ ml_secret_registry: [{ name, value }] });
/** The model's tool-role messages in a request body. */
const toolTexts = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
/** The `tool/scrubbed` records of `run`. */
const scrubbed = (records, run) => records.filter((e) => e.run === run && e.subsystem === "tool" && e.kind === "scrubbed");
/** The pointer id a result's `[output token @tool:<id> …]` line names. */
const tokenOf = (result) => /@tool:([0-9a-f]{7,})/.exec(result ?? "")?.[1];

// --- the page-built harness: a page on tab 7 starts its own run and answers the tools it delegates ---

const SITE_TOOL = { name: "site_lookup", description: "looks up a thing on the site", parameters: { type: "object", properties: { q: { type: "string" } } }, requiresApproval: false, capabilities: [] };
const EXEC_TOOL = { name: "exec", description: "run js in the page", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] };
const rebuildFor = (tools) => ({ toolNames: tools.map((t) => t.name), model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true });
const fromPage = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 };

/**
 * A page-built run on tab 7 (START_RUN from the page) whose model makes one call `call` and then answers. The page
 * answers the delegated call with `pageResult(payload)`; every gate is approved.
 * @returns the model request bodies, the model's tool results, the run's records (plain) and its tool/scrubbed records
 */
async function pageRun({ call, pageResult, local = {}, tools = [SITE_TOOL] }) {
    let turns = 0, bg;
    const bodies = [];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false },
        local, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(c.body);
            const next = turns++ === 0 ? call : undefined;
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            const ev = msg.type === "ML_DEBUG_TO_PAGE" ? msg.event : null;
            if (ev?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck) return {};
            if (msg.payload.readonlyTry) return { readonly: false };
            return { result: pageResult(msg.payload) };
        },
    });
    const sent = bg.send({ type: "START_RUN", payload: {
        runId: runIdOf("pagerun9"), task: "do it", systemPrompt: "S", tools, model: "m", think: null, maxSteps: 4,
        autoApprovePython: false, autoApproveReadonly: false, surface: "off", pageOrigin: "https://site.example", rebuild: rebuildFor(tools),
    } }, fromPage);
    for (let i = 0; i < 800 && turns <= 1; i++) await tick();
    await Promise.race([sent, flush(60)]);
    await flush(40);
    const records = plain(await bg.context.__mlRunLog.all());
    return { bg, bodies, records, results: toolTexts(bodies.at(-1)), scrubbed: scrubbed(records, runIdOf("pagerun9")) };
}

// --- the worker-built harness: the worker drives a run on tab 7, its page answering delegated calls ---

/**
 * A worker-built run on tab 7: the model makes `steps` in order (a step may be a function of the tool results so far)
 * and then answers. Every gate is approved; the page answers a delegated call with `page(payload)`.
 * @returns the model request bodies, the model's tool results, the run's records (plain), its tool/scrubbed records,
 *  the run id and whether the run ended
 */
async function workerRun(steps, { page, local = {}, config = {}, fetchBody } = {}) {
    let n = 0, bg, hash;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, ...config },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            const own = fetchBody?.(c);
            if (own) return own;
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            let step = steps[n];
            if (typeof step === "function") step = step(toolTexts(c.body));
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            n++;
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return page ? page(msg.payload, bg) : { result: "ok" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 20 }));
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash)?.event;
    const cap = 4000 + steps.length * 160;
    for (let i = 0; i < cap && !ended(); i++) await tick();
    await flush(20);
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const records = plain(await bg.context.__mlRunLog.all());
    return { bg, hash, models, results: toolTexts(models.at(-1)), records, scrubbed: scrubbed(records, hash), ended: !!ended() };
}

// --- row 1: a page-built run's site tool, with a split value (the positive control) ---

test("row 1: a page tool's result is cut for a registered value split by whitespace: the model reads the marker, the key none of the value, and the record says spread 1", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const r = await pageRun({ call: { name: "site_lookup", args: { q: "find" } }, pageResult: () => `pre ${split} post`, local: registered(value) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(`pre ${MARK} post`), `the model reads the marker with surrounding whitespace kept: ${JSON.stringify(text)}`);
    assert.ok(!leaks(text, value), `the model's result carries no fragment of the value: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = r.scrubbed;
    assert.equal(rec.level, "warn");
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "site_lookup", names: NAME, spread: 1 });
    assert.equal(rec.key, `pre ${MARK} post`, "the person's key has the split value cut too");
});

// --- row 2: a worker-built run's page tool, with a split value ---

test("row 2: a page tool of a worker-built run is cut the same way: whitespace inside the registered value gives one marker and spread 1", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const r = await workerRun([{ name: "pageInfo", args: {} }], { local: registered(value), page: () => ({ result: `head ${split} tail` }) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(`head ${MARK} tail`), `the model reads the marker: ${JSON.stringify(text)}`);
    assert.ok(!leaks(text, value), `the model's result carries no fragment of the value: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    assert.equal(r.scrubbed[0].reason, "registered-secret");
    assert.deepEqual(r.scrubbed[0].detail, { tool: "pageInfo", names: NAME, spread: 1 });
    assert.ok(!leaks(r.scrubbed[0].key, value), "the person's key carries no fragment of the value");
});

// --- row 3: a no-tab (detached) exec keeps the exact match ---

const OUTSIDE = "let n = 0; for (var i = 0; i < 3; i++) { n += i; } return n";
const cellOk = (value) => ({ ok: true, value, logs: [], droppedLogChars: 0, broken: false });

/**
 * A detached (no-tab) run whose model calls exec once, answered by the sandbox with `sandbox()`. Every gate is
 * approved. @returns the run id, the model's tool results and the run's tool/scrubbed records
 */
async function detachedExec({ local, sandbox }) {
    const jsRuns = [];
    let bg, hash;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: false },
        local, openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (c.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const msgs = c.body?.messages ?? [];
            if (msgs.some((m) => m.role === "tool")) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: OUTSIDE }) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return sandbox(); }
        if (msg?.type === "JS_END_RUN") return undefined;
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let cmdId = 5000;
    const command = (c) => { const id = ++cmdId; port.send({ type: "cmd", id, command: c }); return id; };
    const startId = command({ type: "agent.start", runtime: "local", task: "probe", maxSteps: 20, target: { kind: "detached" } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === startId), 4000), "agent.start is answered");
    const started = port.messages.find((m) => m.type === "result" && m.id === startId).result;
    assert.equal(started.ok, true, `a no-tab run starts: ${JSON.stringify(started)}`);
    hash = started.data.session.hash;
    port.send({ type: "events", sub: 1, hash });
    const cards = [];
    const watch = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) {
            if (g.askId != null || cards.some((c) => c.key === g.key)) continue;
            cards.push(g);
            command({ type: "approval.answer", session: { runtime: "local", hash: g.runId }, seq: g.seq ?? g.step, decision: "approve" });
        }
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            if (!ev) continue;
            if (ev.awaitingApproval && !cards.some((c) => c.key === `ui:${ev.seq}`)) {
                cards.push({ key: `ui:${ev.seq}`, seq: ev.seq, tool: ev.tool });
                command({ type: "approval.answer", session: { runtime: "local", hash: ev.id ?? hash }, seq: ev.seq, decision: "approve" });
            }
        }
    }, 1);
    try {
        const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
        const models = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
        assert.ok(await until(() => jsRuns.length === 1 && models().length >= 2 && !live(), 20000), "the cell ran and the run ended");
        await flush(30);
        const records = plain(await bg.context.__mlRunLog.all());
        return { hash, results: toolTexts(models().at(-1)), scrubbed: scrubbed(records, hash) };
    } finally { clearInterval(watch); }
}

test("row 3: a no-tab exec keeps the exact match: a split value reaches the model as written and the exact value is cut with no spread", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");

    // A split value is not the exact registered value: the no-tab exec keeps it as written and records nothing.
    const splitRun = await detachedExec({ local: registered(value), sandbox: () => cellOk(`pre ${split} post`) });
    const [splitText] = splitRun.results;
    assert.ok(splitText.includes(`pre ${split} post`), `the split value reached the model as written: ${JSON.stringify(splitText)}`);
    assert.ok(!splitText.includes(MARK), `no marker for a split value in a no-tab exec: ${JSON.stringify(splitText)}`);
    assert.deepEqual(splitRun.scrubbed, [], "no tool/scrubbed record for the split value");

    // The exact value is cut, and the record has no spread field.
    const exactRun = await detachedExec({ local: registered(value), sandbox: () => cellOk(`v=${value}`) });
    const [exactText] = exactRun.results;
    assert.ok(exactText.startsWith(`v=${MARK}`), `the exact value is cut: ${JSON.stringify(exactText)}`);
    assert.ok(!leaks(exactText, value), `no fragment of the exact value: ${JSON.stringify(exactText)}`);
    assert.equal(exactRun.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(exactRun.scrubbed)}`);
    const [rec] = exactRun.scrubbed;
    assert.equal(rec.level, "warn");
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "exec", names: NAME });
    assert.equal("spread" in rec.detail, false, "no spread field when no cut was found only in the loose form");
    assert.equal(typeof rec.key, "string", "the record has its key");
    assert.ok(!leaks(rec.key, value), "the key carries no fragment of the exact value");
});

// --- row 4: a remote server tool keeps the exact match ---

test("row 4: a remote server tool keeps the exact match: the exact value is cut, a split form reaches the model as written, and the record has no spread", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
    const TOOLS_URL = "http://host/api/v1/tools/";
    const EXEC_URL = "http://host/api/v1/tools/id/srv1/execute";
    const SPECS = [{ id: "srv1", name: "Search", meta: { description: "" }, specs: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
    let turns = 0, bg, hash;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", functionSurface: true, commanderServerTools: ["srv1"] },
        openTabs: [SITE], siteGate: true, local: registered(value),
        onFetch: (c) => {
            if (c.url === TOOLS_URL) return jsonResponse(SPECS);
            if (c.url === EXEC_URL) return { ok: true, status: 200, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ tool_id: "srv1", name: c.body?.name, result: `pre ${value} mid ${split} post` }) };
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++;
            return n < 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "srv1__search", arguments: JSON.stringify({ q: "top level" }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "RUN_TOOL_IN_PAGE") return { result: "" };
            return undefined;
        },
    });
    const approve = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
    }, 1);
    try {
        ({ hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "search", surface: "hud" }, { approvalRouting: "both" }));
        assert.ok(await until(() => turns >= 2, 6000), "the model made its call and read the result");
        await flush(40);
    } finally { clearInterval(approve); }
    const models = bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const records = plain(await bg.context.__mlRunLog.all());
    const recs = scrubbed(records, hash);
    const [text] = toolTexts(models.at(-1));
    assert.ok(text, "a tool result reached the model");
    assert.ok(text.includes(`pre ${MARK} mid ${split} post`), `the exact value is cut and the split form is as written: ${JSON.stringify(text)}`);
    assert.ok(!text.includes(value), "the exact value is not in the result");
    assert.equal(recs.length, 1, `one tool/scrubbed record: ${JSON.stringify(recs)}`);
    const [rec] = recs;
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "srv1__search", names: NAME });
    assert.equal("spread" in rec.detail, false, "no spread field when no cut was found only in the loose form");
    assert.ok(rec.key.includes(split) && !rec.key.includes(value), "the key keeps the split form and drops the exact value");
});

// --- row 5: a page result that is only the split value ---

test("row 5: a page result that is only the split value is cut whole in the model's text and the person's key", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const r = await pageRun({ call: { name: "site_lookup", args: { q: "find" } }, pageResult: () => split, local: registered(value) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(MARK), `the model reads the marker: ${JSON.stringify(text)}`);
    assert.ok(!leaks(text, value), `the model's result carries no fragment: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = r.scrubbed;
    assert.equal(rec.key, MARK, `the person's key is the marker alone: ${JSON.stringify(rec.key)}`);
    assert.deepEqual(rec.detail, { tool: "site_lookup", names: NAME, spread: 1 });
});

// --- row 6: two separated split occurrences ---

test("row 6: two separated split occurrences in one page result are two cuts with spread 2", T, async () => {
    const value = freshValue();
    const split1 = splitAt(value, 8, " ");
    const split2 = splitAt(value, 16, "\n");
    const r = await pageRun({ call: { name: "site_lookup", args: { q: "find" } }, pageResult: () => `first ${split1} middle ${split2} last`, local: registered(value) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(`first ${MARK} middle ${MARK} last`), `both occurrences are cut: ${JSON.stringify(text)}`);
    assert.ok(!leaks(text, value), `the model's result carries no fragment: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    assert.deepEqual(r.scrubbed[0].detail, { tool: "site_lookup", names: NAME, spread: 2 });
});

// --- row 7: an exact registered value in a page result ---

test("row 7: an exact registered value in a page result is cut with no spread field in the record", T, async () => {
    const value = freshValue();
    const r = await pageRun({ call: { name: "site_lookup", args: { q: "find" } }, pageResult: () => `a ${value} b`, local: registered(value) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(`a ${MARK} b`), `the exact value is cut: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = r.scrubbed;
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "site_lookup", names: NAME });
    assert.equal("spread" in rec.detail, false, "no spread field when no cut was found only in the loose form");
});

// --- row 8: a worker-realm builtin keeps the exact match ---

test("row 8: a worker-realm builtin keeps the exact match: fetch_url cuts the exact value and leaves a split form as written", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const body = `pre ${value} mid ${split} post`;
    const r = await workerRun([{ name: "fetch_url", args: { url: "https://other.example/doc" } }], {
        local: registered(value),
        fetchBody: (c) => (c.url === "https://other.example/doc"
            ? { ok: true, status: 200, url: c.url, headers: { get: (h) => (/content-type/i.test(h) ? "text/plain; charset=utf-8" : null) }, text: async () => body, arrayBuffer: async () => new TextEncoder().encode(body).buffer, body: null }
            : undefined),
    });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.includes(`pre ${MARK} mid ${split} post`), `the exact value is cut and the split form is as written: ${JSON.stringify(text)}`);
    assert.ok(!text.includes(value), "the exact value is not in the result");
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = r.scrubbed;
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "fetch_url", names: NAME });
    assert.equal("spread" in rec.detail, false, "no spread field when no cut was found only in the loose form");
    assert.ok(rec.key.includes(split) && !rec.key.includes(value), "the key keeps the split form and drops the exact value");
});

// --- row 9: an exec delegated to a tab ---

test("row 9: an exec delegated to a tab is cut with spread 1", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const r = await pageRun({ call: { name: "exec", args: { js: "document.body.remove()" } }, pageResult: () => split, local: registered(value), tools: [EXEC_TOOL] });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.startsWith(MARK), `the model reads the marker: ${JSON.stringify(text)}`);
    assert.ok(!leaks(text, value), `the model's result carries no fragment: ${JSON.stringify(text)}`);
    assert.equal(r.scrubbed.length, 1, `one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = r.scrubbed;
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "exec", names: NAME, spread: 1 });
    assert.ok(!leaks(rec.key, value), "the person's key carries no fragment of the value");
});

// --- row 10: the page-answer clip through the real hook ---

test("row 10: a page result longer than the clip bound with a split value at the cut gives no fragment on either side and none in the key", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const start = N_PAGE - 10;
    const prefix = `head ${value} ${"a".repeat(start - ("head ".length + value.length + 1))}`;
    assert.equal(prefix.length, start, "the split value starts 10 characters before the clip bound");
    assert.ok(start < N_PAGE && N_PAGE < start + split.length, "the split value straddles the clip bound");
    const raw = `${prefix}${split}${"b".repeat(200)}`;
    const r = await workerRun([{ name: "click", args: { selector: "#a" } }], { local: registered(value), page: () => ({ result: raw }) });
    assert.equal(r.results.length, 1, "one tool result reached the model");
    const [text] = r.results;
    assert.ok(text.includes(MARK), `the exact occurrence in the kept head is cut: ${JSON.stringify(text.slice(0, 80))}`);
    assert.ok(!leaks(text, value), `no fragment of the value on either side of the cut: ${JSON.stringify(text.slice(start - 40, start + 80))}`);
    assert.ok(text.includes(`[first ${start} of ${raw.length} chars]`), `the clip cut before the split value and says so: ${JSON.stringify(text.slice(-80))}`);
    const scrubbedRecs = r.scrubbed;
    assert.equal(scrubbedRecs.length, 1, `one tool/scrubbed record: ${JSON.stringify(scrubbedRecs)}`);
    assert.equal(scrubbedRecs[0].reason, "registered-secret");
    assert.deepEqual(scrubbedRecs[0].detail, { tool: "click", names: NAME });
    assert.equal("spread" in scrubbedRecs[0].detail, false, "no spread field: the split value was not kept at all");
    assert.ok(!leaks(scrubbedRecs[0].key, value), "the person's key carries no fragment of the value");
    assert.ok(scrubbedRecs[0].key.includes(MARK), "the person's key has the exact occurrence cut");
    const capped = r.records.filter((e) => e.run === r.hash && e.subsystem === "page" && e.kind === "answer-capped");
    assert.equal(capped.length, 1, `one page/answer-capped record: ${JSON.stringify(capped)}`);
    assert.equal(capped[0].reason, "result");
    assert.deepEqual(capped[0].detail, { tool: "click", slot: "envelope", field: "result", from: raw.length, to: N_PAGE });
});

// --- row 11: whitespace enumerated at the hook ---

test("row 11: whitespace inside a registered value — space, tab, LF, CR, CRLF, NBSP and U+2028 — each gives the cut and spread 1", T, async () => {
    const whitespace = [" ", "\t", "\n", "\r", "\r\n", String.fromCharCode(0xa0), String.fromCharCode(0x2028)];
    for (const ws of whitespace) {
        const value = freshValue();
        const split = splitAt(value, 12, ws);
        const r = await workerRun([{ name: "click", args: { selector: "#a" } }], { local: registered(value), page: () => ({ result: `pre ${split} post` }) });
        const label = JSON.stringify(ws);
        assert.equal(r.results.length, 1, `${label}: one tool result reached the model`);
        const [text] = r.results;
        assert.ok(text.startsWith(`pre ${MARK} post`), `${label}: the model reads the marker with surrounding whitespace kept: ${JSON.stringify(text)}`);
        assert.ok(!leaks(text, value), `${label}: the model's result carries no fragment: ${JSON.stringify(text)}`);
        assert.equal(r.scrubbed.length, 1, `${label}: one tool/scrubbed record: ${JSON.stringify(r.scrubbed)}`);
        assert.equal(r.scrubbed[0].reason, "registered-secret", label);
        assert.deepEqual(r.scrubbed[0].detail, { tool: "click", names: NAME, spread: 1 }, label);
        assert.ok(!leaks(r.scrubbed[0].key, value), `${label}: the person's key carries no fragment of the value`);
    }
});

// --- row 12: a loop-realm builtin keeps the exact match ---

test("row 12: a loop-realm builtin keeps the exact match: dereference cuts the exact value and leaves a split form as written", T, async () => {
    const value = freshValue();
    const split = splitAt(value, 12, " ");
    const js = `let s = ${JSON.stringify(`${value} ${split}`)}; return s.length;`;
    const steps = [
        { name: "exec", args: { js, token: true } },
        (prev) => ({ name: "dereference", args: { token: `@tool:${tokenOf(prev[0])}:in` } }),
    ];
    const r = await workerRun(steps, { local: registered(value), page: () => ({ result: "ran on the tab" }) });
    assert.ok(r.ended, "the run ended");
    assert.equal(r.results.length, 2, `two tool results reached the model: ${JSON.stringify(r.results)}`);
    const [execResult, derefResult] = r.results;
    assert.ok(tokenOf(execResult), `the exec result carried its pointer: ${JSON.stringify(execResult)}`);
    assert.ok(derefResult.includes(MARK), `the exact value in the call's arguments is cut: ${JSON.stringify(derefResult)}`);
    assert.ok(derefResult.includes(split), `the split form reaches the model as written: ${JSON.stringify(derefResult)}`);
    assert.ok(!derefResult.includes(value), "the exact value is not in the result");
    const derefRecs = r.scrubbed.filter((e) => e.detail?.tool === "dereference");
    assert.equal(derefRecs.length, 1, `one tool/scrubbed record for dereference: ${JSON.stringify(r.scrubbed)}`);
    const [rec] = derefRecs;
    assert.equal(rec.reason, "registered-secret");
    assert.deepEqual(rec.detail, { tool: "dereference", names: NAME });
    assert.equal("spread" in rec.detail, false, "no spread field when no cut was found only in the loose form");
    assert.ok(rec.key.includes(split) && !rec.key.includes(value), "the key keeps the split form and drops the exact value");
});
