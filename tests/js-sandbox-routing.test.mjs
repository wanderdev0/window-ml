// js-sandbox-routing.test.mjs — where an `exec` of a run with NO tab goes once the JS sandbox is routed (tier 2 P3,
// docs/spec/JS_SANDBOX.md, "What happens to tier 1's refusal" and "Rows"): inside the dialect, the worker's survey
// answers; a script that needs the page reads C2 before any gate; anything else asks, and once approved runs in the
// sandbox; with `autoApproveReadonly` off every exec asks first and the survey still classifies after the approval.
//
// Written before the routing (the finder lane's rows, R): a row the routing must turn is `{ todo }`, naming what is
// open, so the suite stays green and the row reports its failure until P3 removes the `todo`. A row that holds today
// (tier 1's answered and C2 routes, which P3 keeps) is a plain row.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), started
// over the session channel as the start form's "No tab" does. The offscreen document is played here: `JS_RUN` and
// `JS_END_RUN` are recorded, and a cell is answered by `sandbox(msg, bg)`, which may make the cell's `ml` calls over
// the real ML_CALL handler first, as the offscreen document would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SETTING_TEXT } from "../src/setting-text.ts";
import { JS_BOUND_TEXT } from "../src/js-sandbox/limits.ts";
import { UNREADABLE } from "../src/js-sandbox/js-cell.ts";
import { OUTPUT_CAP } from "../src/contract/contract-pointers.ts";
import { deadlineNote } from "../src/sw/sw-asks.ts";
import { JS_CELL_MS, JS_KILL_MS } from "../src/js-sandbox/limits.ts";
import { readFileSync } from "node:fs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** An exec call of `js`, with `world` when given. */
const exec = (js, world) => ({ name: "exec", args: { js, ...(world ? { world } : {}) } });

/** What the routing owes, named once for every `todo` row. */
const OPEN = "open until P3 routes an approved no-tab exec to the sandbox (JS_SANDBOX.md, P3)";
const OPEN_END = "open until P3 calls endJsRun at the run's end (the coordinator's condition, 2026-12-14)";

/** The value a played cell returns, so a row can tell the sandbox's answer from any other. */
const SANDBOX_VALUE = "sandbox-answered-4417";
/** The same answer with fields of its own. */
const ok2 = (extra) => ({ ...ok(), ...extra });
const ok = (value = SANDBOX_VALUE) => ({ ok: true, value, logs: [], droppedLogChars: 0, broken: false });

/** What the played server and config hold for the plain `ml` members, each a value nothing else in the harness says. */
const SERVED = { model: "served-model-6131", listed: "listed-by-server-2207", cap: "cap-from-server-8812", loaded: "loaded-on-server-6620", tool: "tool-from-server-4471", ocr: "ocr-model-in-config-3307" };
/** The config a `served` run starts with: its model and OCR model (read by nothing in these runs) are the ones only {@link SERVED} names. */
const SERVED_CFG = { model: SERVED.model, ocrModel: SERVED.ocr };

/**
 * The played server's answer, for a `served` run, to a request one of the plain members makes; undefined for any other.
 * @param call the request, as `onFetch` gets it
 */
function servedAnswer(call) {
    if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: SERVED.model }, { id: SERVED.listed }] });
    if (call.url.endsWith("/api/show") && call.body?.model === SERVED.model) return jsonResponse({ capabilities: ["completion", SERVED.cap] });
    if (call.url.endsWith("/api/ps")) return jsonResponse({ models: [{ name: SERVED.loaded, model: SERVED.loaded, size: 1 }] });
    if (call.url.endsWith("/api/v1/tools/")) return jsonResponse([{ id: SERVED.tool, name: SERVED.tool, specs: [] }]);
    return undefined;
}

/**
 * A run with no tab, its model calling `calls` in order and then answering "done".
 * @param o.cfg settings added to the defaults
 * @param o.local stored values the worker starts with (a secret registry, say)
 * @param o.gates `(gate) => boolean | null`: how the person answers a step's own gate; null leaves it
 * @param o.asks `({ seq, id, kind }) => boolean | null`: how the person answers a nested ask; absent, none is answered
 * @param o.sandbox `(msg, bg) => answer`: the offscreen document's answer to a JS_RUN; absent, the cell returns
 *  {@link SANDBOX_VALUE}
 * @param o.left `(msg, bg) => answer`: the document's answer about a kept cell (`JS_LEFT`, `JS_CANCEL`, `JS_TAIL`)
 * @param o.wait false to return as soon as the run starts (a row that stops it itself)
 * @param o.onNative the native host, played (tests/fake-native-host.mjs)
 * @param o.indexedDB the store the worker starts with
 * @param o.resume a saved session's hash: instead of starting a run, resume it with no tab and send it a message
 * @param o.served true to play a server that holds {@link SERVED} (with `cfg: SERVED_CFG`): each plain member then
 *  answers a value only that server, or that config, could have given
 * @returns the worker, the run's hash, `results()` (what the model read back for each tool call, in order), `cards`
 *  (every step gate shown), `asks` (every nested ask seen), `jsRuns`, `jsEnds`, `bodies()` (every request to the model),
 *  `tabSends()`, `injected()`, `port`, `live()`, `cancel()`, `stop()`
 */
async function run({ calls = [], cfg = {}, local, gates, asks: askGate, sandbox, wait = true, onNative, indexedDB, resume, session, served = false, left } = {}) {
    const script = [...calls];
    const cards = [], asks = [], jsRuns = [], jsEnds = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        ...(local ? { local } : {}),
        ...(onNative ? { onNative } : {}),
        ...(indexedDB ? { indexedDB } : {}),
        onFetch: async (call) => {
            if (served) { const a = servedAnswer(call); if (a) return a; }
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            // An Ollama behind the server with no model loaded, so ml.ps reads an answer (sw-llm.ts `findOllamaBase`).
            if (call.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            // The page a cell's ml.fetch reads, served as a real response is: with headers (sw-ml-fetch.ts reads its content type).
            if (call.url.startsWith("https://site.example/")) return { ...jsonResponse({ page: 1 }), headers: new Headers({ "content-type": "application/json" }) };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(typeof step.args === "function" ? step.args(call.body.messages) : step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    if (session) await bg.context.chrome.storage.session.set(session);
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    // The offscreen document's JS host, played: the cell's message is kept, and answered by `sandbox`.
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return sandbox ? sandbox(msg, bg) : ok(); }
        if (left && ["JS_LEFT", "JS_CANCEL", "JS_TAIL"].includes(msg?.type)) return left(msg, bg);
        if (msg?.type === "JS_END_RUN") { jsEnds.push(structuredClone(msg)); return undefined; }
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const result = async (id, c) => {
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    let hash = resume;
    if (resume) {
        const session = { runtime: "local", hash: resume };
        const listed = () => port.messages.some((m) => m.type === "index" && (m.update.type === "snapshot" ? m.update.sessions : [m.update.session]).some((x) => x?.id?.hash === resume));
        assert.ok(await until(listed), "the saved session is listed by the new worker");
        const resumed = await result(901, { type: "session.resume", session, target: { kind: "detached" } });
        assert.equal(resumed.ok, true, `session.resume with no tab: ${JSON.stringify(resumed)}`);
        const sent = await result(902, { type: "session.send", session, text: "go on" });
        assert.equal(sent.ok, true, `session.send: ${JSON.stringify(sent)}`);
    } else {
        const started = await result(900, { type: "agent.start", runtime: "local", task: "probe", maxSteps: 20, target: { kind: "detached" } });
        assert.equal(started.ok, true, `agent.start with no tab starts: ${JSON.stringify(started)}`);
        hash = started.data.session.hash;
    }
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    let cmdId = 5000;
    const command = (c) => port.send({ type: "cmd", id: ++cmdId, command: c });
    const answer = (seq, decision, ask) => command({ type: "approval.answer", session: { runtime: "local", hash }, seq, decision, ...(ask ? { ask } : {}) });
    /** A nested ask seen for the first time (from the external list or the step's event): kept, and answered by `askGate`. */
    const nested = (seq, id, kind) => {
        if (asks.some((a) => a.seq === seq && a.id === id)) return;
        asks.push({ seq, id, kind });
        const d = askGate?.({ seq, id, kind });
        if (d != null) answer(seq, d ? "approve" : "deny", id);
    };
    const watch = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) {
            if (g.askId != null) { nested(g.seq, g.askId, g.tool); continue; }
            if (cards.some((c) => c.key === g.key)) continue;
            cards.push(g);
            const d = gates?.(g);
            if (d != null) answer(g.seq ?? g.step, d ? "approve" : "deny");
        }
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            for (const a of ev?.asks ?? []) if (a?.state === "pending") nested(ev.seq, a.id, a.kind);
            if (ev?.awaitingApproval && !cards.some((c) => c.key === `ui:${ev.seq}`)) {
                cards.push({ key: `ui:${ev.seq}`, seq: ev.seq, tool: ev.tool, arguments: ev.arguments });
                const d = gates?.(ev);
                if (d != null) answer(ev.seq, d ? "approve" : "deny");
            }
        }
    }, 1);
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const r = {
        bg, hash, script, port, live, cards, asks, jsRuns, jsEnds, bodies,
        results: () => (bodies().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
        tabSends: () => bg.tabMessages.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE"),
        injected: () => (bg.scriptingCalls ?? []).filter(([k]) => k === "executeScript"),
        cancel: () => command({ type: "session.cancel", session: { runtime: "local", hash } }),
        stop: () => clearInterval(watch),
    };
    if (wait) { await until(() => script.length === 0 && !live(), 20000); r.stop(); }
    return r;
}

/** Asserts that nothing of the run reached a tab or a world. */
function reachedNoTab(r, what) {
    assert.deepEqual(r.tabSends().map(([t, m]) => `${t}:${m.type}`), [], `${what}: nothing was sent to a tab`);
    assert.equal(r.injected().length, 0, `${what}: no script was injected into any world`);
    for (const t of r.results()) assert.doesNotMatch(t, /ran on the tab/, `${what}: a tab answered`);
}

const ALWAYS = () => true;
const NEVER = () => false;

// What the model reads, as move-run's src/sw/no-tab.ts builds it today: C2 stays; C3 and C4 are retired by P3.
// C2's head up to "page": P3 goes on after it (", and `exec` runs only scripts that use neither."), tier 1 ends it there.
const C2_HEAD = "Error: this run has no tab, so a script here has no `document` or page";
const C3_HEAD = "Error: with no tab, `exec` runs only a read-only script, and this one is not: ";
const C4_HEAD = "Error: with no tab, `exec` runs only read-only scripts, and \"";
const SETTING = SETTING_TEXT.autoApproveReadonly.name;

// The routing's inputs, each as a script: answered by the survey, needing the page, and outside the dialect (not
// read-only, but reaching no page).
const INSIDE = "JSON.stringify([1, 2, 3].map((x) => x * 2))";
const NEEDS_PAGE = ["document.title", "document.querySelectorAll('a').length", "document.body.remove()"];
const OUTSIDE = [
    "let n = 0; for (var i = 0; i < 3; i++) { n += i; } return n",
    "JSON.parse = null; return 1",
    "return eval('1')",
    "return new Function('return 1')()",
];

// --- the todo rows' sharper checks, and a stub P3 each one rejects while the old row accepted it ---

/** Each script is on its own card's arguments exactly once, in order: a card that shows another script, or none, fails. */
function eachScriptOnItsCard(cards, scripts) {
    assert.equal(cards.length, scripts.length, "one card a script");
    scripts.forEach((js, i) => {
        const shown = JSON.stringify(cards[i]?.arguments ?? null);
        assert.equal(shown.split(js).length - 1, 1, `card ${i} carries its own script once: ${shown.slice(0, 200)}`);
    });
}

/** A long output was cut AT the cap, not emptied or replaced: at most the cap of it, and at least half of it, reached the model. */
function cutNearCap(long, cap) {
    assert.ok(!long.includes("x".repeat(cap + 1)), `the model read more than the cap: ${long.length} characters`);
    assert.ok(long.includes("x".repeat(Math.ceil(cap / 2))), `positive control: the output was cut near the cap, not dropped: ${long.slice(0, 200)}`);
}

/** `value` was read by nobody: in no request the run made to the model, and nowhere in what the session stream carried. */
function readByNobody(value, bodies, stream) {
    assert.ok(bodies.length > 0, "control: the run made a request");
    bodies.forEach((b, i) => assert.ok(!JSON.stringify(b).includes(value), `request ${i} carries the late value`));
    assert.ok(!JSON.stringify(stream).includes(value), "the session's stream (its history) carries the late value");
}

/** One ml.fetch call, answered with a value: no error and no `ask`. */
function fetchAnswered(seen) {
    assert.deepEqual(seen.map(([m]) => m), ["fetch"], "exactly one answer");
    const [[, a]] = seen;
    assert.ok(a && !a.error && !("ask" in a) && "value" in a, `ml.fetch answers with a value: ${JSON.stringify(a).slice(0, 200)}`);
}

/**
 * Each plain `ml` member: the arguments a cell calls it with, and whether a value is the one only the played server or
 * config of a `served` run could have given ({@link SERVED}), so that a constant answer fails.
 */
const PLAIN = {
    getModel: { args: [], holds: (v) => v === SERVED.model },
    config: { args: [], holds: (v) => v?.model === SERVED.model },
    models: { args: [], holds: (v) => Array.isArray(v) && v.includes(SERVED.listed) },
    capabilities: { args: [SERVED.model], holds: (v) => Array.isArray(v) && v.includes(SERVED.cap) },
    ps: { args: [], holds: (v) => Array.isArray(v) && v.some((m) => m?.model === SERVED.loaded) },
    serverTools: { args: [], holds: (v) => Array.isArray(v) && v.some((t) => t?.id === SERVED.tool) },
    settings: { args: [], holds: (v) => v?.ocrModel?.value === SERVED.ocr },
};

/** A plain member's wire answer is a value, and the server's own: no error, and what only {@link SERVED} holds. */
function plainAnswered(member, a) {
    assert.ok(a && !a.error && "value" in a, `ml.${member} answers with a value: ${JSON.stringify(a)?.slice(0, 200)}`);
    assert.ok(PLAIN[member].holds(a.value), `ml.${member} answers the server's own value, not a constant: ${JSON.stringify(a.value)?.slice(0, 200)}`);
}

test("the todo rows' sharper checks reject a stub P3 the old assertions accepted, and pass a right one", () => {
    // Card row: a stub that asks once per script with an exec card that shows the first script on every card.
    const stubCards = OUTSIDE.map(() => ({ tool: "exec", arguments: { js: OUTSIDE[0] } }));
    assert.equal(stubCards.length, OUTSIDE.length); for (const c of stubCards) assert.equal(c.tool, "exec");   // the old row's checks hold
    assert.throws(() => eachScriptOnItsCard(stubCards, OUTSIDE), /card 1 carries its own script once/);
    assert.throws(() => eachScriptOnItsCard(OUTSIDE.map(() => ({ tool: "exec" })), OUTSIDE), /card 0/, "a card with no arguments");
    eachScriptOnItsCard(OUTSIDE.map((js) => ({ tool: "exec", arguments: { js } })), OUTSIDE);

    // Cap row: a stub that drops a long output, or answers it with an error, reads under the cap as the old row asked.
    const cap = OUTPUT_CAP.exec.default;
    for (const stub of ["", "Error: the output was too long", `${C3_HEAD}x`]) {
        assert.ok(!stub.includes("x".repeat(cap + 1)));   // the old row's check holds
        assert.throws(() => cutNearCap(stub, cap), /cut near the cap/);
    }
    assert.throws(() => cutNearCap("x".repeat(cap + 1), cap), /more than the cap/);
    cutNearCap(`${"x".repeat(cap)}…(${cap * 3} more characters)`, cap);

    // Cancel row: a stub that never sends the model another request but keeps the late value in the session's history.
    const before = { messages: [{ role: "user", content: "probe" }] };
    const lateInHistory = [{ type: "stream", message: { type: "event", event: { tool: "exec", result: SANDBOX_VALUE } } }];
    assert.ok(!(before.messages.filter((m) => m.role === "tool").some((m) => String(m.content).includes(SANDBOX_VALUE))));   // the old row's check holds
    assert.throws(() => readByNobody(SANDBOX_VALUE, [before], lateInHistory), /stream \(its history\)/);
    assert.throws(() => readByNobody(SANDBOX_VALUE, [before, { messages: [{ role: "tool", content: SANDBOX_VALUE }] }], []), /request 1/);
    readByNobody(SANDBOX_VALUE, [before], [{ type: "stream", message: { type: "event", event: { tool: "exec", cancelled: true } } }]);

    // ml.fetch row: a stub whose member is served but refuses, or asks first, is "not Absent" as the old row asked.
    for (const stub of [[["fetch", { seq: 1, error: { code: "Denied", message: "needs approval" } }]], [["fetch", { seq: 1, ask: { card: "fetch" } }]], [["fetch", { seq: 1, value: {} }], ["fetch", { seq: 2, value: {} }]]]) {
        assert.notEqual(stub[0][1]?.error?.code, "Absent");   // the old row's check holds
        assert.throws(() => fetchAnswered(stub));
    }
    fetchAnswered([["fetch", { seq: 1, value: { url: SITE_URL, status: 200, ok: true } }]]);

    // Plain-member row, every member of SERVED_PLAIN: a stub whose member answers a constant, whether the default
    // harness's own answer or an empty one, is "an answer with no error" as the old row asked.
    assert.deepEqual(Object.keys(PLAIN), SERVED_PLAIN, "every plain member has its server value");
    const harnessDefault = { getModel: "m", config: { model: "m" }, models: ["m"], capabilities: null, ps: [], serverTools: [], settings: { model: { value: "m" } } };
    const right = {
        getModel: SERVED.model, config: { model: SERVED.model }, models: [SERVED.model, SERVED.listed], capabilities: ["completion", SERVED.cap],
        ps: [{ model: SERVED.loaded }], serverTools: [{ id: SERVED.tool }], settings: { ocrModel: { value: SERVED.ocr } },
    };
    for (const m of SERVED_PLAIN) {
        for (const value of [harnessDefault[m], null, "", [], {}, right[SERVED_PLAIN[(SERVED_PLAIN.indexOf(m) + 1) % SERVED_PLAIN.length]]]) {
            const stub = { seq: 1, value };
            assert.ok(stub && !stub.error);   // the old row's check holds
            assert.throws(() => plainAnswered(m, stub), /not a constant/, `ml.${m} answering ${JSON.stringify(value)}`);
        }
        assert.throws(() => plainAnswered(m, { seq: 1, error: { code: "Denied", message: "no" } }), /with a value/);
        plainAnswered(m, { seq: 1, value: right[m] });
    }
});

// --- autoApproveReadonly on: what P3 keeps ---

test("inside the dialect, a no-tab exec is answered by the survey: no card, and no cell reaches the sandbox", T, async () => {
    const r = await run({ calls: [exec(INSIDE)] });
    assert.deepEqual(r.results(), ["[2,4,6]"]);
    assert.deepEqual(r.cards.map((c) => c.key), [], "nothing asked");
    assert.deepEqual(r.jsRuns, [], "the sandbox never sees a script the survey answers");
    reachedNoTab(r, "inside");
});

test("a script that needs the page, or asks for the page's world, reads C2 before any gate: no card, no sandbox", T, async () => {
    const r = await run({ calls: [...NEEDS_PAGE.map((js) => exec(js)), exec("1 + 1", "page")], gates: ALWAYS });
    const out = r.results();
    assert.equal(out.length, NEEDS_PAGE.length + 1, "every exec answered");
    for (const t of out) assert.ok(t.startsWith(C2_HEAD), `C2: ${t.slice(0, 120)}`);
    assert.deepEqual(r.cards.map((c) => c.key), [], "no person is asked about a script that cannot work with no page");
    assert.deepEqual(r.jsRuns, []);
    reachedNoTab(r, "needs-page");
});

// --- a script that uses a name the sandbox lacks ---

const LACKS_HEAD = "Error: this run has no tab, so this script would run in a sandbox that has no ";
const LACKING = ["class A {} return new URL('https://a.example/').host", "let n = 0; for (var i = 0; i < 3; i++) { n += i; } return new Intl.NumberFormat().format(n)"];

test("a script outside the dialect that uses a name the sandbox lacks is refused before any gate: no card, no sandbox", T, async () => {
    const r = await run({ calls: LACKING.map((js) => exec(js)), gates: ALWAYS });
    const out = r.results();
    assert.equal(out.length, LACKING.length, "every exec answered");
    assert.ok(out[0].startsWith(`${LACKS_HEAD}\`URL\`. Nothing ran.`), out[0]);
    assert.ok(out[1].startsWith(`${LACKS_HEAD}\`Intl\`. Nothing ran.`), out[1]);
    assert.deepEqual(r.cards.map((c) => c.key), [], "no person is asked about a script that cannot work");
    assert.deepEqual(r.jsRuns, []);
    reachedNoTab(r, "missing name");
});

test("a read-only script holding such a name is still the survey's, and one that tests for it still asks", T, async () => {
    const tests = "class A {} return typeof URL === 'undefined' ? 'none' : new URL('https://a.example/').host";
    const r = await run({ calls: [exec("({ URL: 'URL' }).URL"), exec(tests)], gates: ALWAYS });
    assert.equal(r.results()[0], "URL");
    assert.deepEqual(r.jsRuns.map((m) => m.script), [tests]);
    assert.equal(r.cards.length, 1);
});

test("with autoApproveReadonly off, such a script is refused after its approval and reaches no sandbox", T, async () => {
    const r = await run({ cfg: { autoApproveReadonly: false }, calls: [exec(LACKING[0])], gates: ALWAYS });
    assert.equal(r.cards.length, 1, "every exec asks with the setting off");
    assert.ok(r.results()[0].startsWith(LACKS_HEAD), r.results()[0]);
    assert.deepEqual(r.jsRuns, []);
});

// --- a script outside the dialect that uses a page name ---

const PAGE_USES = ["document.title", "window.name", "location.href"].map((e) => `class A {} return ${e}`);
const BOTH = "class A {} return new URL(location.href).host";

test("a script outside the dialect that uses document, window or location reads C2 before any gate, alone when it also uses a lacking name", T, async () => {
    const r = await run({ calls: [...PAGE_USES, BOTH].map((js) => exec(js)), gates: ALWAYS });
    const out = r.results();
    assert.equal(out.length, PAGE_USES.length + 1, "every exec answered");
    for (const t of out) assert.ok(t.startsWith(C2_HEAD) && !t.includes("sandbox"), t);
    assert.deepEqual(r.cards.map((c) => c.key), [], "no person is asked about a script that cannot work");
    assert.deepEqual(r.jsRuns, []);
    reachedNoTab(r, "page name");
});

test("a page name declared, assigned, a property, a key, a string, a comment or tested with typeof still asks and runs", T, async () => {
    const fine = ["const location = 'a'; return location", "location = 'a'; return location", "return ({ a: 1 }).window", "return { document: 1 }",
        "return 'document'", "return 1 // window", "return typeof document === 'undefined' ? 0 : document.title"].map((s) => `class A {} ${s}`);
    const r = await run({ calls: fine.map((js) => exec(js)), gates: ALWAYS });
    assert.deepEqual(r.jsRuns.map((m) => m.script), fine);
    assert.equal(r.cards.length, fine.length);
});

test("with autoApproveReadonly off, such a script reads C2 after its approval and reaches no sandbox", T, async () => {
    const r = await run({ cfg: { autoApproveReadonly: false }, calls: [exec(PAGE_USES[0])], gates: ALWAYS });
    assert.equal(r.cards.length, 1, "every exec asks with the setting off");
    assert.ok(r.results()[0].startsWith(C2_HEAD), r.results()[0]);
    assert.deepEqual(r.jsRuns, []);
});

// --- autoApproveReadonly on: a script outside the dialect asks, then runs in the sandbox ---

test("outside the dialect, a no-tab exec asks the person, once per script, with the script on the card", T, async () => {
    const r = await run({ calls: OUTSIDE.map((js) => exec(js)), gates: NEVER });
    assert.equal(r.cards.length, OUTSIDE.length, `one card a script: ${JSON.stringify(r.cards.map((c) => c.tool))}`);
    for (const c of r.cards) assert.equal(c.tool, "exec");
    eachScriptOnItsCard(r.cards, OUTSIDE);
    for (const t of r.results()) assert.ok(!t.startsWith(C3_HEAD), `C3 is retired: ${t.slice(0, 120)}`);
});

test("approved, each out-of-dialect script runs in the sandbox exactly once, as written, for its own run, and the model reads its value", T, async () => {
    const r = await run({ calls: OUTSIDE.map((js) => exec(js)), gates: ALWAYS });
    assert.deepEqual(r.jsRuns.map((m) => m.script), OUTSIDE, "one JS_RUN a script, its text unchanged");
    for (const m of r.jsRuns) {
        assert.equal(m.run, r.hash, "the cell is the run's own");
        assert.match(String(m.wire?.client), /^mlw-/, "the cell carries its own wire client");
    }
    assert.equal(new Set(r.jsRuns.map((m) => m.wire.client)).size, OUTSIDE.length, "a fresh client each cell");
    const out = r.results();
    assert.equal(out.length, OUTSIDE.length);
    for (const t of out) assert.ok(t.includes(SANDBOX_VALUE), `the sandbox's value reached the model: ${t.slice(0, 120)}`);
    reachedNoTab(r, "approved, sandbox");
});

test("denied, an out-of-dialect script runs nowhere: no sandbox, no tab, and the model reads no value", T, async () => {
    const r = await run({ calls: OUTSIDE.map((js) => exec(js)), gates: NEVER });
    assert.equal(r.cards.length, OUTSIDE.length, "each was asked");
    assert.deepEqual(r.jsRuns, [], "a denied script never reaches the sandbox");
    for (const t of r.results()) assert.ok(!t.includes(SANDBOX_VALUE), t.slice(0, 120));
    reachedNoTab(r, "denied");
});

// --- autoApproveReadonly off: every exec asks, and the survey still classifies after the approval ---

const OFF = { autoApproveReadonly: false };

test("with autoApproveReadonly off, every no-tab exec asks first: inside, needs-page and outside alike", T, async () => {
    const calls = [exec(INSIDE), exec(NEEDS_PAGE[0]), exec(OUTSIDE[0])];
    const r = await run({ cfg: OFF, calls, gates: NEVER });
    assert.equal(r.cards.length, calls.length, "a card for each");
    for (const t of r.results()) assert.ok(!t.startsWith(C4_HEAD), `C4 is retired: ${t.slice(0, 120)}`);
    assert.ok(!r.results().some((t) => t.includes(SETTING)), "no answer tells the model the setting is off");
    assert.deepEqual(r.jsRuns, []);
});

test("with autoApproveReadonly off, an APPROVED script inside the dialect is answered by the survey, not the sandbox", T, async () => {
    const r = await run({ cfg: OFF, calls: [exec(INSIDE)], gates: ALWAYS });
    assert.equal(r.cards.length, 1);
    assert.deepEqual(r.results(), ["[2,4,6]"]);
    assert.deepEqual(r.jsRuns, []);
});

test("with autoApproveReadonly off, an APPROVED script that needs the page reads C2 without running anywhere (the ruled case)", T, async () => {
    const r = await run({ cfg: OFF, calls: NEEDS_PAGE.map((js) => exec(js)), gates: ALWAYS });
    assert.equal(r.cards.length, NEEDS_PAGE.length, "each asked, as every exec does with the setting off");
    const out = r.results();
    assert.equal(out.length, NEEDS_PAGE.length);
    for (const t of out) assert.ok(t.startsWith(C2_HEAD), `C2 after the approval: ${t.slice(0, 120)}`);
    assert.deepEqual(r.jsRuns, [], "approval does not send a page script to a realm with no page");
    reachedNoTab(r, "approved needs-page");
});

test("with autoApproveReadonly off, an APPROVED out-of-dialect script runs in the sandbox", T, async () => {
    const r = await run({ cfg: OFF, calls: [exec(OUTSIDE[1])], gates: ALWAYS });
    assert.deepEqual(r.jsRuns.map((m) => m.script), [OUTSIDE[1]]);
    assert.ok(r.results()[0]?.includes(SANDBOX_VALUE), r.results()[0]);
    reachedNoTab(r, "off, approved, sandbox");
});

// --- what the model reads when a cell stops ---

test("each way a cell stops reads its own fixed text, and nothing the engine did not say", T, async () => {
    const STOPS = [
        { ok: false, stop: "time", message: JS_BOUND_TEXT.time },
        { ok: false, stop: "memory", message: JS_BOUND_TEXT.memory },
        { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed, broken: true },
        { ok: false, stop: "kill", message: JS_BOUND_TEXT.kill, broken: true },
        { ok: false, stop: "threw", message: UNREADABLE },
        { ok: false, stop: "threw", message: "TypeError: x is not a function" },
    ];
    let i = 0;
    const r = await run({ calls: STOPS.map(() => exec(OUTSIDE[0])), gates: ALWAYS, sandbox: () => ({ logs: [], droppedLogChars: 0, broken: false, ...STOPS[i++] }) });
    const out = r.results();
    assert.equal(out.length, STOPS.length);
    for (const [k, t] of out.entries()) {
        assert.ok(t.includes(STOPS[k].message), `${STOPS[k].stop}: ${t.slice(0, 160)}`);
        assert.ok(!t.includes(SANDBOX_VALUE), "a stopped cell has no value");
    }
});

test("a cell that called a field of an ml.fetch result as a method is told to read it; the same error elsewhere is not", T, async () => {
    const message = "TypeError: r.json is not a function";
    const scripts = [`${OUTSIDE[0]}\n// ml.fetch('https://a.example/x')`, OUTSIDE[0]];
    const r = await run({ calls: scripts.map((js) => exec(js)), gates: ALWAYS, sandbox: () => ({ ok: false, stop: "threw", message, logs: [], droppedLogChars: 0, broken: false }) });
    const [told, not] = r.results();
    assert.ok(told.includes(`${message} If this is an ml.fetch result, json is already the value`), told);
    assert.ok(not.includes(message) && !not.includes("ml.fetch result"), not);
});

test("a cell's printed lines reach the model, and an output past exec's cap is cut there", T, async () => {
    const cap = OUTPUT_CAP.exec.default;
    const r = await run({ calls: [exec(OUTSIDE[0]), exec(OUTSIDE[0])], gates: ALWAYS, sandbox: (() => { let n = 0; return () => (n++ === 0
        ? { ...ok("v"), logs: [{ level: "log", text: "printed-line-61" }] }
        : ok("x".repeat(cap * 4))); })() });
    const [printed, long] = r.results();
    assert.ok(printed.includes("printed-line-61"), printed);
    cutNearCap(long, cap);
});

// --- builder adversarial rows, the builder's own (the security pass over P3 is separate and still owed): a secret at the cut (the tier 1 lesson: scrub, then cut, with the secret slid across the boundary) ---

test("builder adversarial: a registered secret a cell returns ACROSS exec's output cut leaves no prefix of itself, at every offset", T, async () => {
    const VALUE = "Zq9SecretValue7731";
    const cap = OUTPUT_CAP.exec.default;
    // The formatting around the value is P3's, so the sweep is wide: every offset from well before the cap to past it.
    const ks = Array.from({ length: VALUE.length + 24 }, (_, i) => i - 12);
    for (let at = 0; at < ks.length; at += 11) {
        const part = ks.slice(at, at + 11);
        let i = 0;
        const r = await run({ local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: VALUE }] }, calls: part.map(() => exec(OUTSIDE[0])), gates: ALWAYS,
            sandbox: () => ok("c".repeat(cap - 2 - part[i++]) + VALUE + "d".repeat(50)) });
        const out = r.results();
        assert.equal(out.length, part.length, "every exec answered");
        for (const [j, t] of out.entries()) {
            assert.ok(t.includes("cccc"), `control, k=${part[j]}: the value is in the answer: ${t.slice(0, 80)}`);
            assert.ok(!t.includes(VALUE.slice(0, 4)), `k=${part[j]}: a prefix of the registered value reached the model: …${t.slice(-80)}`);
        }
    }
});

test("builder adversarial: a registered secret in a cell's printed line never reaches the model, at the start or across the cut", T, async () => {
    const VALUE = "Zq9SecretValue7731";
    const cap = OUTPUT_CAP.exec.default;
    const lines = ["ffff" + VALUE, "ffff" + "e".repeat(cap - 10) + VALUE, "ffff" + "e".repeat(cap - 6) + VALUE];
    let i = 0;
    const r = await run({ local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: VALUE }] }, calls: lines.map(() => exec(OUTSIDE[0])), gates: ALWAYS,
        sandbox: () => ({ ...ok("v"), logs: [{ level: "log", text: lines[i++] }] }) });
    assert.equal(r.jsRuns.length, lines.length, "control: every cell ran in the sandbox");
    for (const t of r.results()) {
        assert.ok(t.includes("ffff"), `control: the printed line reached the model: ${t.slice(0, 80)}`);
        assert.ok(!t.includes(VALUE.slice(0, 4)), t.slice(-120));
    }
});

// --- the run's end leaves no engine state ---

test("a run that ran a sandbox cell tells the offscreen document JS_END_RUN for that run when it ends", T, async () => {
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS });
    assert.equal(r.jsRuns.length, 1, "control: the cell ran");
    assert.ok(await until(() => r.jsEnds.length > 0, 2000), "JS_END_RUN was sent");
    assert.deepEqual(r.jsEnds.map((m) => m.run), [r.hash]);
});

test("a run cancelled while its cell runs tells the offscreen document JS_END_RUN, and the model never reads the late value", T, async () => {
    let release;
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, wait: false, sandbox: () => new Promise((res) => { release = () => res(ok()); }) });
    // The run is not awaited here, so its watcher is stopped whatever an assertion does: a live interval holds the file.
    try {
        assert.ok(await until(() => r.jsRuns.length === 1, 8000), "the cell started");
        r.cancel();
        assert.ok(await until(() => r.jsEnds.some((m) => m.run === r.hash), 8000), "JS_END_RUN was sent on cancel");
        for (let i = 0; i < 3; i++) await tick();   // past the turn of the Stop, in which an answer still counts (the row below)
        release?.();
        await until(() => !r.live(), 8000);
        for (let i = 0; i < 200; i++) await tick();   // room for a late write of the released value to land
    } finally {
        r.stop();
        release?.();
    }
    readByNobody(SANDBOX_VALUE, r.bodies(), r.port.messages);
});

test("a cell that answers in the very turn Stop lands finished: its step shows the answer, not a call that was cut, and no request is made after it", T, async () => {
    let release;
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, wait: false, sandbox: () => new Promise((res) => { release = () => res(ok()); }) });
    let asked;
    try {
        assert.ok(await until(() => r.jsRuns.length === 1, 8000), "the cell started");
        asked = r.bodies().length;
        r.cancel();
        release();
        await until(() => !r.live(), 8000);
        for (let i = 0; i < 200; i++) await tick();
    } finally {
        r.stop();
        release?.();
    }
    const ends = r.port.messages.map((m) => m.message?.event).filter((e) => e?.tool === "exec" && e.result !== undefined);
    assert.deepEqual(ends.map((e) => [e.result, e.stoppedMidCall]), [[SANDBOX_VALUE, undefined]]);
    assert.equal(r.bodies().length, asked, "the model is sent nothing after Stop");
});

// --- the cell's ml: each served member answers, each absent one fails with the wire's own code ---

let wireSeq = 0;
/** One `ml` call from a played cell, as the offscreen document makes it (offscreen.ts, `ML_CALL`). */
const call = (bg, client, run, member, args = []) => bg.send({ type: "ML_CALL", client, run, seq: ++wireSeq, call: member, args }, OFFSCREEN);

/** A cell that makes `calls` (`[member, args]`) in order over its own client and returns; the answers land in `into`. */
const caller = (calls, into) => async (msg, bg) => {
    for (const [member, args] of calls) into.push([member, await call(bg, msg.wire.client, msg.run, member, args)]);
    return ok();
};

// JS_SANDBOX.md, "Its `ml`": the members the wire serves this cell, as served to a Python client today. Those that read
// the server answer outright; the pointer, table and shell members are reached and fail with their OWN code on
// arguments naming nothing, never `Absent`.
const SERVED_PLAIN = ["getModel", "config", "models", "capabilities", "ps", "serverTools", "settings"];
const SERVED_REACHED = [["dereference", ["@tool:nothing"]], ["range", ["@tool:nothing", 0, 1]], ["info", ["@tool:nothing"]], ["schema", ["@tool:nothing"]],
    ["table", ["/files/nothing.csv"]], ["sh.read", ["no-such-output"]], ["sh.run", [["true"]]], ["sh.put", ["@file:nothing", "x"]]];
// Not on the wire, at first or ever: each fails as `Absent`, the wire's own code for a member the client lacks.
const ABSENT = ["current", "fs", "queryAll", "a11y", "answer", "click", "chat"];

test("control for the plain-member row: a served run's own survey reads each member's server value, and an unserved run's does not", T, async () => {
    // The value each member must carry, as the model reads it back from the survey's JSON.
    const mark = { getModel: SERVED.model, config: SERVED.model, models: SERVED.listed, capabilities: SERVED.cap, ps: SERVED.loaded, serverTools: SERVED.tool, settings: SERVED.ocr };
    assert.deepEqual(Object.keys(mark), SERVED_PLAIN);
    const surveys = SERVED_PLAIN.map((m) => exec(`ml.${m}(${PLAIN[m].args.map((a) => JSON.stringify(a)).join(", ")})`));
    const r = await run({ calls: surveys, served: true, cfg: SERVED_CFG });
    assert.deepEqual(r.cards.map((c) => c.key), [], "each read is answered by the survey, unasked");
    assert.equal(r.results().length, SERVED_PLAIN.length, "one result a member");
    SERVED_PLAIN.forEach((m, i) => assert.ok(r.results()[i].includes(mark[m]), `ml.${m} reads the served value ${mark[m]}: ${r.results()[i].slice(0, 300)}`));
    const plain = await run({ calls: surveys });
    SERVED_PLAIN.forEach((m, i) => assert.ok(!plain.results()[i]?.includes(mark[m]), `unserved, ml.${m} reads no served value: ${plain.results()[i]?.slice(0, 300)}`));
});

test("each ml member the wire serves a sandbox cell answers it: the server's members outright, the pointer, table and shell members with their own code", T, async () => {
    const seen = [];
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, served: true, cfg: SERVED_CFG, sandbox: caller([...SERVED_PLAIN.map((m) => [m, PLAIN[m].args]), ...SERVED_REACHED], seen) });
    assert.equal(r.jsRuns.length, 1, "control: the cell ran");
    assert.deepEqual(seen.map(([m]) => m), [...SERVED_PLAIN, ...SERVED_REACHED.map(([m]) => m)], "every call was answered");
    // Each plain member answers what only the played server or config holds, so a constant answer fails the row.
    for (const [m, a] of seen.slice(0, SERVED_PLAIN.length)) plainAnswered(m, a);
    for (const [m, a] of seen.slice(SERVED_PLAIN.length)) assert.notEqual(a?.error?.code, "Absent", `ml.${m} is served: ${JSON.stringify(a).slice(0, 200)}`);
});

test("each ml member the wire does not serve a sandbox cell fails with the wire's own code, Absent", T, async () => {
    const seen = [];
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, sandbox: caller(ABSENT.map((m) => [m, []]), seen) });
    assert.equal(r.jsRuns.length, 1, "control: the cell ran");
    assert.deepEqual(seen.map(([m, a]) => [m, a?.error?.code]), ABSENT.map((m) => [m, "Absent"]));
    // Control: the same client is open, so Absent is about the member, not a closed or refused client.
    assert.ok(seen.every(([, a]) => !/cannot call ml over the wire/.test(a?.error?.message ?? "")), "the client was open");
});

test("ml.fetch, the new wire member, is served to a sandbox cell: an uncovered URL asks on the step; denied, it reads Denied and nothing is requested; approved, one request and a value", T, async () => {
    // With no page nothing is free, so the cell's fetch of SITE_URL raises a nested ask on the step that started it
    // (sw-ml-fetch.ts). Each arm answers that ask at once; the timing says it was answered, not waited out to the cell's
    // ask deadline (about 10 s), whose refusal is also not Absent.
    const requested = (r) => r.bg.calls.filter((c) => c.url.startsWith("https://site.example/")).length;
    for (const allow of [false, true]) {
        const seen = [];
        let tookMs = -1;
        const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, asks: () => allow, sandbox: async (msg, bg) => {
            const t0 = Date.now();
            seen.push(["fetch", await call(bg, msg.wire.client, msg.run, "fetch", [SITE_URL])]);
            tookMs = Date.now() - t0;
            return ok();
        } });
        const arm = allow ? "approved" : "denied";
        assert.equal(r.jsRuns.length, 1, `${arm}, control: the cell ran`);
        assert.deepEqual(r.asks.map((a) => a.kind), ["fetch"], `${arm}: one nested ask, for the fetch`);
        assert.ok(tookMs >= 0 && tookMs < 2000, `${arm}: answered by the person, not the deadline: ${tookMs} ms`);
        if (allow) {
            fetchAnswered(seen);
            assert.equal(requested(r), 1, "approved: one request to the URL");
        } else {
            const [[, a]] = seen;
            assert.equal(a?.error?.code, "Denied", JSON.stringify(a).slice(0, 200));
            assert.match(a.error.message, /was declined/, "the person's no, not the deadline's");
            assert.equal(requested(r), 0, "denied: nothing was requested");
        }
    }
});

// --- a cell waiting on the person: the nested ask ends by its deadline, before the cell's kill ---

test("control for the rows that answer a nested ask: the harness answers one both ways, here an ml.sh call from a read-only exec", async () => {
    for (const allow of [false, true]) {
        const host = fakeNativeHost();
        const r = await run({ calls: [exec('ml.sh.run(["python3", "x.py"])')], gates: ALWAYS, asks: () => allow, onNative: host.onNative, cfg: { shellEnabled: true, shellRoots: ["/w/proj"] } });
        assert.deepEqual(r.asks.map((a) => a.kind), ["sh"], "one nested ask, for the shell call");
        const [out] = r.results();
        if (allow) assert.ok(host.calls.some((c) => c.call === "start"), `approved: the process started: ${out.slice(0, 160)}`);
        else {
            assert.match(out, /the person declined/, out.slice(0, 160));
            assert.ok(!host.calls.some((c) => c.call === "start"), "denied: nothing started");
        }
    }
});

test("a cell whose ml.sh call asks and is never answered waits to 5 s before the person's cap, past the cell's engine time: Denied, nobody declined, nothing started", { timeout: 90000 }, async () => {
    const host = fakeNativeHost();
    const seen = [];
    const waits = [];
    // `python3 x.py` under the root is decided by no policy, so the call asks (tests/ask-deadline-wire.test.mjs).
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, onNative: host.onNative, cfg: { shellEnabled: true, shellRoots: ["/w/proj"], detachedTaskMaxMin: 1 },
        sandbox: async (msg, bg) => {
            // The ask's own timer is the one just under the cap; it is played at once and its length kept.
            const real = bg.context.setTimeout;
            bg.context.setTimeout = (f, ms, ...rest) => (ms > 50_000 && ms <= 55_000 ? (waits.push(ms), real(f, 50, ...rest)) : real(f, ms, ...rest));
            seen.push(await call(bg, msg.wire.client, msg.run, "sh.run", [["python3", "x.py"]]));
            bg.context.setTimeout = real;
            return ok();
        } });
    assert.equal(r.jsRuns.length, 1, "control: the cell ran");
    const [a] = seen;
    assert.equal(a?.error?.code, "Denied", JSON.stringify(a));
    assert.match(a.error.message, /not answered before this cell's time limit \(.*\) was near; nobody declined it/, `the deadline's text (${deadlineNote(60_000, true)})`);
    assert.equal(waits.length, 1, "one timer, of the cap less 5 s");
    assert.ok(waits[0] > JS_CELL_MS + JS_KILL_MS);
    assert.ok(!host.calls.some((c) => c.call === "start"), "nothing was started");
});

// --- what a cell left running ---

/** A played document that keeps every cell: `end(client, x)` ends one, `got` is what was asked about them. */
function keeper() {
    const got = [], ends = new Map();
    const end = (client, x) => ends.get(client)?.({ ok: true, answered: 1, failed: 0, logs: [], droppedLogChars: 0, broken: false, ...x });
    return { got, end, left: (msg) => {
        got.push([msg.type, msg.client]);
        if (msg.type === "JS_LEFT") return new Promise((res) => ends.set(msg.client, res));
        if (msg.type === "JS_CANCEL") { end(msg.client, { ok: false, stop: "cancelled", message: "" }); return true; }
        return ["printed later"];
    } };
}
const task = (op, which = 0) => ({ name: "task", args: (messages) => ({ op, id: taskIds(messages)[which], ...(op === "await" ? { timeout_ms: 5000 } : {}) }) });
/** The Tasks tab's rows, as plain objects of this realm. */
const taskRows = async (bg) => JSON.parse(JSON.stringify((await bg.send({ type: "TASK_LIST" }, { url: PAGE.url, origin: "chrome-extension://test" })).data.rows));
/** The ids of the tasks the model was told of, in order. */
const taskIds = (messages) => messages.filter((m) => m.role === "tool").flatMap((m) => [...String(m.content).matchAll(/work this cell started is task (t[0-9a-f]+)/g)].map((x) => x[1]));
const STILL = /\n\nStill running: work this cell started is task t[0-9a-f]{6}\. It runs on after your answer\. `task` can await or cancel it\.$/;

test("a cell that left calls open answers with its value and the task's id; the model tails it, awaits it and reads its end and its lines", T, async () => {
    const k = keeper();
    const r = await run({ calls: [exec(OUTSIDE[0]), task("tail"), task("await")], gates: ALWAYS, sandbox: () => ok2({ kept: true }), left: (m) => {
        if (m.type === "JS_TAIL") setTimeout(() => k.end(m.client, { answered: 2, failed: 1, first: { member: "sh.run", code: "Denied" }, logs: [{ level: "log", text: "printed later" }] }), 50);
        return k.left(m);
    } });
    const [cell, tail, end] = r.results();
    assert.ok(cell.startsWith(SANDBOX_VALUE), cell);
    assert.match(cell, STILL);
    assert.match(tail, /printed later/);
    assert.match(end, /Everything this cell left running has ended\. Calls answered after it returned: 2\. 1 of them failed, the first: sh\.run: Denied\.\n\nconsole:\nprinted later/);
    assert.match(end, /^task t[0-9a-f]{6} done/);
});

test("a script that threw with a call open reads its error, then that the rest still runs", T, async () => {
    const k = keeper();
    const r = await run({ calls: [exec(OUTSIDE[0]), task("cancel")], gates: ALWAYS, sandbox: () => ok2({ ok: false, stop: "threw", message: "Error: boom", kept: true }), left: k.left });
    assert.match(r.results()[0], /^Error: Error: boom/);
    assert.match(r.results()[0], STILL);
});

test("at the count bound the cell's answer says its calls were cancelled, and no task is made", T, async () => {
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, sandbox: () => ok2({ leftCancelled: true }) });
    assert.equal(r.results()[0], `${SANDBOX_VALUE}\n\nIts unfinished calls were cancelled: this run already keeps 2 cells running in the background.`);
});

test("the model's cancel ends the cell in the document, and a call of it after that is refused", T, async () => {
    const k = keeper();
    const r = await run({ calls: [exec(OUTSIDE[0]), task("cancel")], gates: ALWAYS, sandbox: () => ok2({ kept: true }), left: k.left });
    const { client } = r.jsRuns[0].wire;
    assert.deepEqual(k.got, [["JS_LEFT", client], ["JS_CANCEL", client]]);
    assert.match(r.results()[1], /^task t[0-9a-f]{6}: the cell and everything it left running have stopped\. Calls it had already made are not undone\.$/);
    assert.ok((await call(r.bg, client, r.hash, "config")).error, "its wire is closed");
});

test("the turn's end leaves a kept cell running and its calls served; its end is then a finished task of the run", T, async () => {
    const k = keeper();
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, sandbox: () => ok2({ kept: true }), left: k.left });
    const { client } = r.jsRuns[0].wire;
    assert.ok(!r.live(), "the turn is over");
    assert.deepEqual(k.got, [["JS_LEFT", client]], "nothing cancelled it");
    const served = await call(r.bg, client, r.hash, "config");
    assert.ok(served && !served.error, JSON.stringify(served));
    const rows = () => taskRows(r.bg);
    assert.deepEqual((await rows()).map((t) => [t.kind, t.status, t.owner.run]), [["exec", "running", r.hash]]);
    k.end(client);
    let row;
    for (let i = 0; i < 500 && row?.status !== "done"; i++) { await tick(); [row] = await rows(); }
    assert.equal(row.status, "done");
    assert.ok((await call(r.bg, client, r.hash, "config")).error, "and its wire is closed");
});

test("a cell that was stopped while it ran keeps nothing: what it left is cancelled, and the run gets no task", T, async () => {
    const k = keeper();
    let release;
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, wait: false, sandbox: () => new Promise((res) => { release = () => res(ok2({ kept: true })); }), left: k.left });
    try {
        assert.ok(await until(() => r.jsRuns.length === 1, 8000), "the cell started");
        r.cancel();
        assert.ok(await until(() => r.jsEnds.length > 0, 8000), "the Stop reached the document");
        release();
        assert.ok(await until(() => k.got.some(([t]) => t === "JS_CANCEL"), 8000), "what it left is cancelled");
    } finally { r.stop(); release?.(); }
    assert.deepEqual(await taskRows(r.bg), []);
});

// The call is made, and the cell returns that many turns later: before its ask is raised, while its facts are kept, after.
for (const ticks of [0, 1, 3, 10, 30, 200]) test(`an ask of a cell's call waits as its task's, and the approval starts the call, when the cell returned ${ticks} turns after the call`, T, async () => {
    const host = fakeNativeHost(), k = keeper();
    let answered;
    const r = await run({ calls: [exec(OUTSIDE[0]), task("await")], gates: ALWAYS, asks: () => null, onNative: host.onNative, cfg: { shellEnabled: true, shellRoots: ["/w/proj"] }, left: k.left, wait: false,
        sandbox: async (msg, bg) => {
            answered = call(bg, msg.wire.client, msg.run, "sh.run", [["python3", "x.py"]]);
            for (let i = 0; i < ticks; i++) await tick();
            return ok2({ kept: true });
        } });
    try {
        assert.ok(await until(() => r.results().length >= 1 || r.script.length === 0, 8000), "the cell's answer reached the model while its ask waits");
        const events = () => r.port.messages.map((m) => m.message?.event).filter((e) => e?.kind === "agent-task-ask");
        assert.ok(await until(() => events().length > 0, 8000), "the ask is the task's now");
        const ev = events().at(-1);
        assert.ok(!host.calls.some((c) => c.call === "start"), "control: nothing started before the answer");
        r.port.send({ type: "cmd", id: 7001, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: ev.ask.task.seq, decision: "approve", ask: ev.ask.id } });
        assert.ok(await until(() => host.calls.some((c) => c.call === "start"), 8000), `approved, the process starts: ${JSON.stringify(ev).slice(0, 300)}`);
        k.end(r.jsRuns[0].wire.client);
        await until(() => r.script.length === 0 && !r.live(), 20000);
        assert.equal(answered === undefined, false);
    } finally { r.stop(); r.cancel(); }
});

test("a call still being judged when its cell returned starts nothing once the cell's task is cancelled, a policy's allow included", T, async () => {
    const started = {};
    for (const cancel of [false, true]) {
        const host = fakeNativeHost(), k = keeper();
        let go, asked = false;
        const gate = new Promise((res) => { go = res; });
        // The first thing the host is asked of the call waits, answer and all, until the gate opens.
        const onNative = (name, e) => {
            const to = host.onNative(name, e);
            return to && ((msg) => { if (!asked && JSON.stringify(msg).includes("x.py")) { asked = true; void gate.then(() => to(msg)); } else to(msg); });
        };
        const r = await run({ calls: [exec(OUTSIDE[0]), task("await")], gates: ALWAYS, asks: () => null, onNative, cfg: { shellEnabled: true, shellRoots: ["/w/proj"] }, left: k.left, wait: false,
            sandbox: async (msg, bg) => {
                await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "sh", effect: "allow", source: "() => true", label: "sh" } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
                void call(bg, msg.wire.client, msg.run, "sh.run", [["python3", "x.py"]]);
                assert.ok(await until(() => asked, 8000), "the host was asked about the call");
                return ok2({ kept: true });
            } });
        try {
            let row;
            for (let i = 0; i < 2000 && !row; i++) { await tick(); row = (await taskRows(r.bg))[0]; }
            assert.ok(row, "the cell is a task");
            if (cancel) await r.bg.send({ type: "TASK_CANCEL", payload: { session: `local:${r.hash}`, run: r.hash, id: row.id } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
            go();
            started[cancel] = await until(() => host.calls.some((c) => c.call === "start"), cancel ? 1500 : 8000);
            k.end(r.jsRuns[0].wire.client);
        } finally { r.stop(); r.cancel(); }
    }
    assert.deepEqual(started, { false: true, true: false }, "control: not cancelled, it starts");
});

// --- the cell's wire is bound to its run and its cell ---

test("the cell's ml client answers for its own run only, and is closed once the cell has ended", T, async () => {
    const seen = [];
    const r = await run({ calls: [exec(OUTSIDE[0])], gates: ALWAYS, sandbox: async (msg, bg) => {
        seen.push(["own", await call(bg, msg.wire.client, msg.run, "config")]);
        seen.push(["other run", await call(bg, msg.wire.client, "someone-else", "config")]);
        return ok();
    } });
    assert.equal(r.jsRuns.length, 1);
    const [[, own], [, other]] = seen;
    assert.ok(own && !own.error, `the run's own call is answered: ${JSON.stringify(own)}`);
    assert.ok(other?.error, `a call naming another run is refused: ${JSON.stringify(other)}`);
    const late = await call(r.bg, r.jsRuns[0].wire.client, r.hash, "config");
    assert.ok(late?.error, `a call after the cell ended is refused: ${JSON.stringify(late)}`);
});

// --- UPGRADE: a session tier 1 saved, with a refused exec in its history, resumes onto the new route ---

/**
 * A store and local storage as tier 1 left them (tests/fixtures/js-sandbox/tier1-c3-session.json, written by its
 * make-tier1-session.mjs from main before P3): one turn, whose out-of-dialect exec read C3.
 */
async function tier1Store() {
    const f = JSON.parse(readFileSync(new URL("./fixtures/js-sandbox/tier1-c3-session.json", import.meta.url), "utf8"));
    const idb = new IDBFactory();
    for (const d of f.databases) {
        await new Promise((resolve, reject) => {
            const o = idb.open(d.name, d.version);
            o.onupgradeneeded = () => {
                for (const s of d.stores) {
                    const os = o.result.createObjectStore(s.name, { ...(s.keyPath != null ? { keyPath: s.keyPath } : {}), autoIncrement: s.autoIncrement });
                    for (const i of s.indexes) os.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
                }
            };
            o.onerror = () => reject(o.error);
            o.onsuccess = () => {
                const db = o.result;
                if (!d.stores.length) { db.close(); resolve(); return; }
                const tx = db.transaction(d.stores.map((s) => s.name), "readwrite");
                for (const s of d.stores) for (const { key, value } of s.records) tx.objectStore(s.name).put(value, s.keyPath != null ? undefined : key);
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); reject(tx.error); };
            };
        });
    }
    return { idb, local: f.local, hash: f.hash, script: f.script };
}

test("UPGRADE: a session tier 1 saved with a C3 refusal in its history resumes with no tab, and its next out-of-dialect exec asks and runs in the sandbox", T, async () => {
    const t1 = await tier1Store();
    // The stored script loops with `for (let …)`, which the dialect has read since; with `var` it is still outside.
    const script = t1.script.replace("for (let", "for (var");
    assert.notEqual(script, t1.script);
    const r = await run({ indexedDB: t1.idb, local: t1.local, resume: t1.hash, calls: [exec(script), exec(t1.script)], gates: ALWAYS });
    const read = (r.bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body.messages ?? []).map((m) => String(m.content ?? ""));
    assert.ok(read.some((t) => t.startsWith(C3_HEAD)), "control: the model reads the old refusal, as it was stored");
    assert.equal(r.cards.length, 1, "the script outside the dialect asks; the stored one runs with no card");
    assert.deepEqual(r.jsRuns.map((m) => m.script), [script], "and once approved runs in the sandbox");
    assert.equal(r.jsRuns[0].run, t1.hash, "for the resumed run");
    assert.equal(r.results().at(-1), "3", "the stored script's own value, from the read-only survey, with no card and no sandbox");
    assert.ok(r.results().at(-2)?.includes(SANDBOX_VALUE), `the model reads the cell's value: ${r.results().at(-2)?.slice(0, 120)}`);
    reachedNoTab(r, "upgrade");
});

// --- names an earlier exec left (docs/spec/ONE_EXECUTOR.md section 9) ---

test("with no tab, read-only execs share their names, and an approved one that uses a name is refused with nothing run", T, async () => {
    const outside = "class A {}; rows.length";
    const r = await run({ calls: [exec("const rows = [1, 2]; rows.length"), exec("rows.push(3); rows.length"), exec(outside), exec("class B {}; 'fresh'")], gates: ALWAYS });
    const said = r.results();
    assert.deepEqual(said.slice(0, 2), ["2", "3"]);
    assert.equal(said[2], "Error: `rows` is from an earlier exec, and an approved exec in a run with no tab has no such names. Nothing ran. Declare it again.");
    assert.equal(r.jsRuns.length, 1, "only the script that uses no name reached the sandbox");
    assert.match(said[3], new RegExp(SANDBOX_VALUE));
});

test("with no tab, a script that uses an earlier exec's name and the page or a lacking name reads the name's refusal, asking nobody", T, async () => {
    const scripts = ["class A {} return [rows, document.title]", "class A {} return [rows, new URL('https://a.example/')]"];
    const kept = await run({ calls: [exec("const rows = [1, 2]; rows.length"), ...scripts.map((js) => exec(js))], gates: ALWAYS });
    for (const t of kept.results().slice(1)) assert.equal(t, "Error: `rows` is from an earlier exec, and an approved exec in a run with no tab has no such names. Nothing ran. Declare it again.");
    // The same for a name that is gone, held as its run lost it.
    const t1 = await tier1Store();
    const lost = { v: 1, names: {}, lost: { rows: "page" }, untold: [], page: [], unkept: [], stale: [] };
    const gone = await run({ indexedDB: t1.idb, local: t1.local, resume: t1.hash, session: { [`ml_js_names:${t1.hash}`]: lost }, calls: scripts.map((js) => exec(js)), gates: ALWAYS });
    assert.deepEqual(gone.results().slice(-2), scripts.map(() => "Error: `rows` from an earlier exec is gone: the page changed. Nothing ran. Declare it again."));
    for (const r of [kept, gone]) { assert.deepEqual(r.cards.map((c) => c.key), []); assert.deepEqual(r.jsRuns, []); }
});
