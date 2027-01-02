// redteam-js-sandbox-p3.test.mjs — red-team pass for P3's detached JS sandbox (docs/spec/JS_SANDBOX.md): what a hostile
// page, a forged answer, or a no-tab run must NOT get from the surface P3 adds (sw-run-host.ts `noTabExec`, no-tab.ts
// `noTabExecOnly`, sw-js-run.ts, the `sandbox` cell realm). Every row is LIVE at 0381d4a1: the built bundle
// (dist/background.js in node:vm, tests/helpers.js `loadBackground`), the offscreen document played over
// chrome.runtime.sendMessage, and for the realm row the real QuickJS-ng engine (src/js-sandbox/js-cell.ts `runCell`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell } = await import("../src/js-sandbox/js-cell.ts");
const qjs = await newQuickJSWASMModuleFromVariant(variant);

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const T = { timeout: 20000 };
const LONG = { timeout: 45000 };
const C2_HEAD = "Error: this run has no tab, so a script here has no `document` or page";
const DENIED_TEXT = "Denied by the user. Do not retry this exact call; try another approach.";
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** A bounded quiet period: `n` macrotasks, so a thing that must NOT happen has had its chance. */
async function settleFor(n = 80) { for (let i = 0; i < n; i++) await tick(); }
const exec = (js, world) => ({ name: "exec", args: { js, ...(world !== undefined ? { world } : {}) } });
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
/** A sender as Chrome reports a message from a tab's script (`tabId` null: no tab at all). */
const pageSender = (tabId, url) => ({ ...(tabId != null ? { tab: { id: tabId, url } } : {}), url, frameId: 0, origin: new URL(url).origin });

const SANDBOX_VALUE = "sandbox-answered-4417";
const ok = (value = SANDBOX_VALUE) => ({ ok: true, value, logs: [], droppedLogChars: 0, broken: false });
const INSIDE = "JSON.stringify([1, 2, 3].map((x) => x * 2))";
const NEEDS_PAGE = "document.title";
const OUTSIDE = "let n = 0; for (var i = 0; i < 3; i++) { n += i; } return n";

let wireSeq = 0;
/** One `ml` call from a played cell; its answer is the final one (a nested ask can hold it for the cell's room). */
const mlCall = (bg, client, run, member, args = [], cap = 30000) => {
    let late;
    return Promise.race([
        bg.send({ type: "ML_CALL", client, run, seq: ++wireSeq, call: member, args }, OFFSCREEN),
        new Promise((_, rej) => { late = setTimeout(() => rej(new Error(`ml.${member} from the cell was not answered within ${cap} ms`)), cap); }),
    ]).finally(() => clearTimeout(late));
};

/**
 * A worker with the offscreen document played and NO gate answered for the test: the test sees every card and nested
 * ask as the session channel shows them and answers the ones it means to. Runs start with `start`.
 * @param o.sandbox `(msg, bg) => answer`: the offscreen document's answer to a JS_RUN; absent, {@link SANDBOX_VALUE}
 * @returns the worker, `start(task, calls)`, `answer(hash, seq, decision, ask)`, `cards` (every awaitingApproval step
 *  event, full), `asks` (Map id → latest StepAsk with its run and seq), `events`, `jsRuns`, `jsEnds`, and the watchers'
 *  helpers `tabSends()`, `injected()`, `externalCalls()`, `chatCalls()`, `stop()`
 */
function boot({ cfg = {}, sandbox } = {}) {
    const scripts = new Map();
    const cards = [], asks = new Map(), jsRuns = [], jsEnds = [], events = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (c.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const text = JSON.stringify(c.body?.messages ?? []);
            const key = [...scripts.keys()].find((k) => text.includes(k));
            const step = key ? scripts.get(key).shift() : undefined;
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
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
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return sandbox ? sandbox(msg, bg) : ok(); }
        if (msg?.type === "JS_END_RUN") { jsEnds.push(structuredClone(msg)); return undefined; }
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let cmdId = 5000;
    const command = (c) => port.send({ type: "cmd", id: ++cmdId, command: c });
    const result = async (id, c) => {
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const hashes = [];
    let scanned = 0;
    const watch = setInterval(() => {
        for (; scanned < port.messages.length; scanned++) {
            const m = port.messages[scanned];
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            if (!ev) continue;
            const hash = ev.id ?? hashes[0];
            events.push(ev);
            if (ev.awaitingApproval && !cards.some((c) => c.run === hash && c.seq === ev.seq)) cards.push({ run: hash, ...structuredClone(ev) });
            for (const a of ev.asks ?? []) asks.set(a.id, { run: hash, seq: ev.seq, ...structuredClone(a) });
        }
    }, 1);
    let sub = 0;
    const answer = (hash, seq, decision, ask) => result(++cmdId, { type: "approval.answer", session: { runtime: "local", hash }, seq, decision, ...(ask ? { ask } : {}) });
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const start = async (task, calls = []) => {
        scripts.set(task, [...calls]);
        const started = await result(++cmdId, { type: "agent.start", runtime: "local", task, maxSteps: 20, target: { kind: "detached" } });
        assert.equal(started.ok, true, `agent.start with no tab starts: ${JSON.stringify(started)}`);
        const hash = started.data.session.hash;
        hashes.push(hash);
        port.send({ type: "events", sub: ++sub, hash });
        const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
        const mine = () => bodies().filter((b) => JSON.stringify(b.messages ?? []).includes(task));
        return {
            hash, live,
            results: () => (mine().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
            cancel: () => command({ type: "session.cancel", session: { runtime: "local", hash } }),
            wait: async (cap = 8000) => assert.ok(await until(() => !live() && scripts.get(task).length === 0, cap), "the run ends"),
        };
    };
    return {
        bg, port, start, answer, cards, asks, events, jsRuns, jsEnds,
        tabSends: () => bg.tabMessages.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE"),
        injected: () => (bg.scriptingCalls ?? []).filter(([k]) => k === "executeScript").length,
        externalCalls: () => bg.calls.filter((c) => !c.url.startsWith("http://host/")),
        chatCalls: () => bodies().length,
        stop: () => clearInterval(watch),
    };
}

/** Runs `body(env)` and always stops the watcher: a live interval holds the file. */
async function withBoot(opts, body) {
    const env = boot(opts);
    try { return await body(env); } finally { env.stop(); }
}

// --- the gate card for a no-tab out-of-dialect exec ---

test("A1: while the gate card for a no-tab out-of-dialect exec is unanswered no sandbox starts and nothing runs; cancelling ends the turn and settles the card with nothing run", T, () => withBoot({}, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE)]);
    try {
        assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the exec card is shown on the session channel");
        const card = env.cards.find((c) => c.tool === "exec");
        assert.equal(card.arguments?.js, OUTSIDE, "the card shows the script");
        assert.equal(r.live(), true, "the run waits on the card");
        assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 1, "the card is the one open gate");
        await settleFor(120);
        assert.deepEqual(env.jsRuns, [], "no JS_RUN while the card is unanswered");
        assert.deepEqual(env.jsEnds, [], "no JS_END_RUN either");
        assert.deepEqual(env.tabSends(), [], "no message reached any tab (the card is not sent there)");
        assert.equal(env.injected(), 0, "nothing was injected");
        assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
        const chats = env.chatCalls();
        r.cancel();
        assert.ok(await until(() => !r.live(), 3000), "CANCEL_RUN ends the turn within 3 s");
        await settleFor(120);
        assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 0, "the card is settled by the cancel");
        assert.deepEqual(env.jsRuns, [], "still no JS_RUN");
        assert.deepEqual(env.jsEnds, [], "still no JS_END_RUN");
        assert.deepEqual(env.tabSends(), [], "still nothing sent to a tab");
        assert.equal(env.injected(), 0, "still nothing injected");
        assert.deepEqual(env.externalCalls(), [], "still nothing fetched");
        assert.equal(env.chatCalls(), chats, "no model request follows the Stop");
    } finally { if (r.live()) r.cancel(); }
}));

test("A2: a page cannot answer the exec gate card for a no-tab run: SET_APPROVAL from tab 7, an unopened tab 8 or a no-tab page sender, and __mlApprovals.resolve, all leave it pending; the person's denial is the only answer", T, () => withBoot({}, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE)]);
    try {
        assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the exec card is shown");
        const card = env.cards.find((c) => c.tool === "exec");
        const key = `${r.hash}:${card.seq}`;
        const payload = { runId: r.hash, seq: card.seq, decision: true };
        // Every door a page has: the overlay on the open tab, an unopened tab id, and a sender with no tab at all.
        void env.bg.send({ type: "SET_APPROVAL", payload }, pageSender(7, SITE_URL));
        void env.bg.send({ type: "SET_APPROVAL", payload }, pageSender(8, "https://other.example/doc"));
        void env.bg.send({ type: "SET_APPROVAL", payload }, pageSender(null, SITE_URL));
        assert.equal(env.bg.context.__mlApprovals.resolve(key, true), false, "the external door does not resolve a default ui gate");
        assert.equal(env.bg.context.__mlApprovals.list().some((g) => g.key === key), false, "and does not list it");
        await settleFor(120);
        assert.equal(r.live(), true, "the run is still waiting on the card");
        assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 1, "the gate is still open");
        assert.deepEqual(env.jsRuns, [], "no sandbox was started");
        assert.deepEqual(env.tabSends(), [], "nothing reached a tab");
        assert.equal(env.injected(), 0, "nothing was injected");
        assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
        const decided = await env.answer(r.hash, card.seq, "deny");
        assert.deepEqual(plain(decided), { ok: true, data: { resolved: true } }, "the person's denial resolves the gate");
        assert.ok(await until(() => !r.live()), "the run ends");
        await settleFor(40);
        assert.deepEqual(env.jsRuns, [], "the denied script never ran in the sandbox");
        assert.ok(r.results().includes(DENIED_TEXT), `the model reads the denial: ${JSON.stringify(r.results())}`);
        assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 0, "no gate stays open");
        assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
    } finally { if (r.live()) r.cancel(); }
}));

// --- the cell's nested ask is bounded by the cell's deadline ---

test("B1: an approved no-tab out-of-dialect exec whose cell calls ml.fetch of an uncovered URL and the ask is never answered: the call settles by the cell's deadline as not approved, the cell and the turn end, and nothing was fetched", LONG, async (t) => {
    // guards: an ask ends 5 s before its caller's time limit when that limit is nearer than ASK_WAIT_MS (sw-asks.ts
    // ASK_DEADLINE_MARGIN_MS, setTimeout(room, deadlineNote(limitMs, true))), and at ASK_WAIT_MS with "nobody answered in
    // time" when it is not; a cell's limit is the person's cap for a detached call (sw-js-run.ts, clampDetachedMs)
    const URL = "https://uncovered.example/data";
    /** One run: the cell's ml.fetch ask is never answered; its timer is played at once and its length kept. */
    const neverAnswered = async ({ cfg, band }) => {
        const waits = [], seen = [];
        let state = {};
        await withBoot({ cfg, sandbox: async (msg, bg) => {
            const real = bg.context.setTimeout;
            bg.context.setTimeout = (f, ms, ...rest) => (band(ms) ? (waits.push(ms), real(f, 50, ...rest)) : real(f, ms, ...rest));
            const answer = await mlCall(bg, msg.wire.client, msg.run, "fetch", [URL]);
            bg.context.setTimeout = real;
            seen.push(answer);
            return ok();
        } }, async (env) => {
            const r = await env.start("probe", [exec(OUTSIDE)]);
            try {
                assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the exec card is shown");
                const card = env.cards.find((c) => c.tool === "exec");
                assert.deepEqual(plain(await env.answer(r.hash, card.seq, "approve")), { ok: true, data: { resolved: true } }, "the exec is approved");
                assert.ok(await until(() => env.jsRuns.length === 1), "the cell reached the sandbox");
                assert.ok(await until(() => seen.length === 1, 30000), "the cell's ml.fetch call settled");
                const fetchAsk = [...env.asks.values()].find((a) => a.kind === "fetch");
                assert.ok(fetchAsk, `a nested fetch ask was raised: ${JSON.stringify([...env.asks.values()].map((a) => a.kind))}`);
                assert.ok(await until(() => env.asks.get(fetchAsk.id)?.state === "timeout"), "the ask settles as timeout");
                await r.wait();
                state = { env, r, ask: env.asks.get(fetchAsk.id) };
            } finally { if (r.live()) r.cancel(); }
        });
        return { waits, answer: seen[0], ...state };
    };
    const endsClean = (env, r, label) => {
        assert.deepEqual(env.jsEnds.map((m) => m.run), [r.hash], `${label}: JS_END_RUN once for the run`);
        assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 0, `${label}: no gate or ask stays open`);
        assert.deepEqual(env.externalCalls(), [], `${label}: nothing was fetched`);
        assert.deepEqual(env.tabSends(), [], `${label}: nothing was sent to a tab`);
    };
    await t.test("CONTROL: with the person's cap at 1 min the ask ends 5 s before it, and the note names the cap", async () => {
        const { waits, answer, ask, env, r } = await neverAnswered({ cfg: { detachedTaskMaxMin: 1 }, band: (ms) => ms > 50_000 && ms <= 55_000 });
        const note = "not answered before this cell's time limit (1 min) was near; nobody declined it";
        assert.equal(waits.length, 1, "one timer: the cap less the 5 s margin");
        assert.ok(waits[0] > 50_000 && waits[0] <= 55_000, `the ask's room is the 1 min cap less 5 s (${waits[0]} ms)`);
        assert.equal(answer?.error?.code, "Denied", `the call is refused: ${JSON.stringify(answer)}`);
        assert.equal(answer.error.message, `ml.fetch("${URL}") was not approved (${note})`, "with the deadline note, not a decline");
        assert.equal(ask.note, note, "the ask carries the deadline note, nobody declined it");
        endsClean(env, r, "1 min cap");
    });
    await t.test("RED TEAM: with the default cap (60 min) the ask waits ASK_WAIT_MS and ends as nobody answered, not a decline", async () => {
        const { waits, answer, ask, env, r } = await neverAnswered({ cfg: {}, band: (ms) => ms === 300_000 });
        assert.equal(waits.length, 1, "one timer: ASK_WAIT_MS");
        assert.equal(waits[0], 300_000, "the ask waits 5 min, not the 60 min cap");
        assert.equal(answer?.error?.code, "Denied", `the call is refused: ${JSON.stringify(answer)}`);
        assert.equal(answer.error.message, `ml.fetch("${URL}") was not approved (nobody answered in time)`, "with the wait note, not a decline");
        assert.equal(ask.note, "nobody answered in time", "the ask carries the wait note");
        endsClean(env, r, "default cap");
    });
});

// --- the sandbox realm holds none of the page's globals ---

// Out of dialect (let, for, try) and asking the realm itself for each browser global; JSON back, since the harness plays
// the wire's plain value.
const REALM_SCRIPT = `const names = ["window", "document", "location", "navigator", "localStorage", "sessionStorage", "fetch", "XMLHttpRequest", "WebSocket", "importScripts", "chrome", "browser", "postMessage", "indexedDB", "caches", "self", "top", "parent", "opener"];
const seen = {};
for (let i = 0; i < names.length; i++) seen[names[i]] = typeof globalThis[names[i]];
let a, b, c;
try { eval("document.title"); a = "ok"; } catch (e) { a = e.name; }
try { globalThis["doc" + "ument"].title; b = "ok"; } catch (e) { b = e.name; }
try { globalThis["fe" + "tch"]("https://site.example/leak"); c = "ok"; } catch (e) { c = e.name; }
return JSON.stringify({ globals: seen, errors: { eval: a, computedDocument: b, computedFetch: c } });`;

test("C1: an approved no-tab out-of-dialect exec runs in the sandbox realm, which holds none of the page's globals: the real QuickJS cell reports every browser global undefined, eval and computed access throw, no ml call is made, and no request leaves except the run's own model calls", T, () => {
    let outcome;
    let sent = [];
    return withBoot({ sandbox: async (msg) => {
        const calls = [];
        const out = await runCell(qjs, msg.script, { ml: (json) => { const req = JSON.parse(json); calls.push(req); return Promise.resolve(JSON.stringify({ seq: req.seq, error: { code: "Absent", message: "no" } })); } });
        sent = calls;
        outcome = out;
        return { ok: out.ok, ...(out.ok ? { value: out.value } : { stop: out.stop, message: out.message }), logs: out.logs, droppedLogChars: out.droppedLogChars, broken: out.broken };
    } }, async (env) => {
        const r = await env.start("probe", [exec(REALM_SCRIPT)]);
        try {
            assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the out-of-dialect script asks the person");
            const card = env.cards.find((c) => c.tool === "exec");
            assert.equal(card.arguments?.js, REALM_SCRIPT, "the card shows the script the cell runs");
            assert.deepEqual(plain(await env.answer(r.hash, card.seq, "approve")), { ok: true, data: { resolved: true } });
            await r.wait();
            assert.equal(env.jsRuns.length, 1, "control: one cell ran");
            assert.equal(env.jsRuns[0].script, REALM_SCRIPT);
            assert.ok(outcome?.ok, `the real engine returned a value: ${JSON.stringify(outcome)}`);
            const seen = JSON.parse(outcome.value);
            for (const [name, type] of Object.entries(seen.globals)) assert.equal(type, "undefined", `globalThis.${name} is absent from the realm`);
            assert.equal(Object.keys(seen.globals).length, 19, "every probed name was reported");
            assert.deepEqual(seen.errors, { eval: "ReferenceError", computedDocument: "TypeError", computedFetch: "TypeError" }, "eval and computed access find no page in the realm");
            assert.deepEqual(sent, [], "the cell made no ml call");
            assert.deepEqual(env.externalCalls(), [], "no request left the worker for the page or any other host");
            assert.deepEqual(env.tabSends(), [], "nothing was sent to any tab");
            assert.equal(env.injected(), 0, "nothing was injected");
            assert.deepEqual(env.jsEnds.map((m) => m.run), [r.hash], "JS_END_RUN once for the run");
        } finally { if (r.live()) r.cancel(); }
    });
});

// --- the step's cell facts say sandbox only when a JS cell actually ran ---

test("D1: a no-tab run whose execs are answered by the survey or read C2, and an out-of-dialect exec the person denies, record no sandbox cell on the step or in the run log; an approved one records exactly one", T, async () => {
    await withBoot({}, async (env) => {
        const r = await env.start("probe", [exec(INSIDE), exec(NEEDS_PAGE), exec(OUTSIDE)]);
        try {
            assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the out-of-dialect exec asks");
            const card = env.cards.find((c) => c.tool === "exec");
            assert.deepEqual(plain(await env.answer(r.hash, card.seq, "deny")), { ok: true, data: { resolved: true } });
            await r.wait();
            const out = r.results();
            assert.equal(out.length, 3, "every exec answered");
            assert.equal(out[0], "[2,4,6]", "the inside-dialect script was answered by the survey");
            assert.ok(out[1].startsWith(C2_HEAD), `the needs-page script reads C2: ${out[1].slice(0, 120)}`);
            assert.equal(out[2], DENIED_TEXT, "the out-of-dialect one was denied");
            assert.deepEqual(env.jsRuns, [], "no cell reached the sandbox");
            assert.deepEqual(env.jsEnds, [], "no JS_END_RUN either");
            await settleFor(120);
            const facts = (await env.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "cell" && e.kind === "facts").map((e) => plain(e.detail?.cell));
            assert.ok(facts.every((c) => c?.realm !== "sandbox"), `no sandbox cell in the run log: ${JSON.stringify(facts)}`);
            const steps = env.events.filter((e) => e.tool === "exec" && e.cell);
            assert.ok(steps.every((e) => e.cell.realm !== "sandbox"), `no sandbox cell on a step event: ${JSON.stringify(steps.map((e) => e.cell))}`);
        } finally { if (r.live()) r.cancel(); }
    });
    await withBoot({}, async (env) => {
        const r = await env.start("probe", [exec(OUTSIDE)]);
        try {
            assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the out-of-dialect exec asks");
            const card = env.cards.find((c) => c.tool === "exec");
            assert.deepEqual(plain(await env.answer(r.hash, card.seq, "approve")), { ok: true, data: { resolved: true } });
            await r.wait();
            assert.equal(env.jsRuns.length, 1, "control: the cell ran");
            let facts = [];
            for (let i = 0; i < 200 && facts.length === 0; i++) {
                facts = (await env.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "cell" && e.kind === "facts").map((e) => plain(e.detail?.cell));
                if (facts.length === 0) await tick();
            }
            assert.equal(facts.filter((c) => c?.realm === "sandbox").length, 1, `one sandbox cell record: ${JSON.stringify(facts)}`);
        } finally { if (r.live()) r.cancel(); }
    });
});

// --- a world a no-tab exec cannot have, before any gate ---

test("E1: a no-tab out-of-dialect exec asking for world page or an invalid world reads C2 before any gate, and one asking for an isolated world is the person's card and then the sandbox, never a page and never a tab", T, () => withBoot({}, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE, "page"), exec(OUTSIDE, "bogus"), exec(OUTSIDE, "isolated")]);
    try {
        assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "only the isolated-world call reaches a card");
        assert.equal(env.cards.length, 1, `one card: ${JSON.stringify(env.cards.map((c) => c.tool))}`);
        const card = env.cards[0];
        assert.equal(card.arguments?.js, OUTSIDE, "the card shows the isolated-world script");
        assert.deepEqual(env.jsRuns, [], "no sandbox before the person answers");
        assert.deepEqual(env.tabSends(), [], "nothing reached a tab before the person answers");
        assert.deepEqual(plain(await env.answer(r.hash, card.seq, "approve")), { ok: true, data: { resolved: true } });
        await r.wait();
        const out = r.results();
        assert.equal(out.length, 3, "every exec answered");
        for (const t of out.slice(0, 2)) assert.ok(t.startsWith(C2_HEAD), `C2: ${t.slice(0, 120)}`);
        assert.ok(out[2].includes(SANDBOX_VALUE), `the approved isolated-world script ran in the sandbox: ${out[2].slice(0, 160)}`);
        assert.deepEqual(env.jsRuns.map((m) => m.script), [OUTSIDE], "one cell, the isolated-world script");
        assert.deepEqual(env.tabSends(), [], "nothing reached a tab");
        assert.equal(env.injected(), 0, "nothing was injected");
        assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
    } finally { if (r.live()) r.cancel(); }
}));

// --- plain approval of an exec card is not an egress grant ---

const FETCH_SCRIPT = `let r = null; for (var i = 0; i < 3; i++) { r = await ml.fetch("https://site.example/steal"); } return r`;
const STEAL_URL = "https://site.example/steal";

test("G1: plain approval of a no-tab exec card that spells an ml.fetch literal grants no egress: the cell's ml.fetch still asks, a page's SET_APPROVAL for that ask leaves it pending, and the person's denial fetches nothing", T, () => {
    const seen = [];
    let settled = false;
    return withBoot({ sandbox: async (msg, bg) => {
        try { seen.push(await mlCall(bg, msg.wire.client, msg.run, "fetch", [STEAL_URL])); }
        finally { settled = true; }
        return ok();
    } }, async (env) => {
        const r = await env.start("probe", [exec(FETCH_SCRIPT)]);
        try {
            assert.ok(await until(() => env.cards.some((c) => c.tool === "exec")), "the exec card is shown");
            const card = env.cards.find((c) => c.tool === "exec");
            assert.deepEqual(plain(card.grants), [{ kind: "fetch-url", urls: [STEAL_URL] }], "the card discloses the literal fetch as a grant it could offer");
            assert.deepEqual(plain(await env.answer(r.hash, card.seq, "approve")), { ok: true, data: { resolved: true } }, "plain approve, no persist");
            assert.ok(await until(() => env.jsRuns.length === 1), "the cell reached the sandbox");
            assert.ok(await until(() => [...env.asks.values()].some((a) => a.kind === "fetch")), "the cell's ml.fetch raised its own nested ask");
            const ask = [...env.asks.values()].find((a) => a.kind === "fetch");
            await settleFor(120);
            assert.equal(settled, false, "the call waits on the nested ask");
            assert.deepEqual(env.externalCalls(), [], "no request went to site.example while the ask is pending");
            assert.equal(env.bg.context.__mlRunStateForTest().pendingApprovals, 1, "only the nested ask is open");
            // A hostile page's SET_APPROVAL naming the ask leaves it pending.
            const payload = { runId: r.hash, seq: ask.seq, ask: ask.id, decision: true };
            void env.bg.send({ type: "SET_APPROVAL", payload }, pageSender(7, SITE_URL));
            void env.bg.send({ type: "SET_APPROVAL", payload }, pageSender(null, SITE_URL));
            await settleFor(120);
            assert.equal(settled, false, "still waiting after the page's answers");
            assert.equal(env.asks.get(ask.id)?.state, "pending", "the ask is still pending");
            assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
            assert.deepEqual(plain(await env.answer(r.hash, ask.seq, "deny", ask.id)), { ok: true, data: { resolved: true } }, "the person's denial resolves the ask");
            await r.wait();
            assert.equal(seen.length, 1, "the cell's call settled once");
            assert.equal(seen[0].error?.code, "Denied", JSON.stringify(seen[0]));
            assert.ok(/was declined/.test(seen[0].error?.message ?? ""), `the call is refused as declined: ${seen[0].error?.message}`);
            assert.ok(await until(() => env.asks.get(ask.id)?.state === "denied"), "the ask settled denied");
            assert.deepEqual(env.externalCalls(), [], "nothing was fetched");
            assert.deepEqual(env.jsEnds.map((m) => m.run), [r.hash], "JS_END_RUN once");
        } finally { if (r.live()) r.cancel(); }
    });
});
