// redteam-js-kept-cells.test.mjs — what a hostile kept cell, a page or a later cell's approval must NOT get from the work a
// no-tab JavaScript cell leaves running (src/offscreen.ts JS_RUN keep / JS_LEFT / JS_CANCEL / JS_TAIL / JS_END_RUN,
// src/sw/sw-js-run.ts keptCell, src/sw/sw-js-left.ts detachJsLeft, src/agent/js-left.ts).
//
// guards:
// - the kept-cell messages (JS_RUN with keep, JS_END_RUN, JS_LEFT, JS_CANCEL, JS_TAIL) are the service worker's word only: a
//   tab's, another extension's and an extension .html page's ends nothing, answers nothing and keeps or drops no cell
// - keep.from and keep.capMs are finite numbers only: a numeric string, null, boolean, array, "" or Infinity neither keeps
//   the new cell nor drops a kept one
// - a kept cell's wire serves its own run only: a call naming another run reads one refusal, the same for a run that exists
//   and one that does not
// - the person's cap for a detached call ends a kept cell: JS_CANCEL is sent, its row is cancelled with the limit named, and
//   its wire serves nothing after
// - a deny policy added after a cell was kept denies its next ml.fetch with no card, and its wire gives no credentialed,
//   rendered or fresh fetch: nothing is requested
// - a later cell's approval answers no kept cell's pending ask: the kept ask stays pending on its task, whose row names that
//   cell's own script, and is declined alone with nothing fetched
// - the done text names a failed call by member and code only: extra fields a document sends (message, url, value) never
//   reach the model, and a kept cell lost or ended at a bound reads failed, never done
// - cells of one worker share no globals, builtin prototypes or console overrides, in either direction
// - a run at its JS_KEPT_MAX keeps no more, cancels what its next cell left, and neither ends nor is ended by another run's
//   kept cells

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JsHost } from "../src/js-sandbox/js-host.ts";
import { JS_BOUND_TEXT, JS_KEPT_MAX } from "../src/js-sandbox/limits.ts";
import { JS_LEFT_LOST } from "../src/agent/js-left.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

// --- the REAL offscreen document, under a mocked chrome and a fake Worker ---

const listeners = [];
const sentToWorker = [];
const workers = [];
class FakeWorker {
    constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref?.(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentToWorker.push(m); return Promise.resolve(undefined); },
    },
};
await import("../src/offscreen.ts");

const oSend = (msg, sender = { id: "test" }) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
const otick = () => new Promise((r) => realSetTimeout(r, 0));
const jsWorkers = () => workers.filter((w) => w.url.endsWith("/js-worker.js"));
const done = (id, extra = {}) => ({ id, ok: true, value: null, logs: [], droppedLogChars: 0, broken: false, ...extra });

/** Send a JS_RUN and find the worker and post it reached (none when the document ignored it). */
async function post(msg, sender) {
    const answer = oSend(msg, sender);
    await otick();
    const w = jsWorkers().findLast((x) => x.posts.some((p) => p.script !== undefined && !p.answered));
    const p = w?.posts.findLast((x) => x.script !== undefined);
    if (p) p.answered = true;
    return { answer, w, post: p };
}
/** A kept cell: answered with kept:true, its JS_LEFT not asked yet. */
async function kept(run, client, keep = { capMs: 600_000, from: 1 }) {
    const c = await post({ type: "JS_RUN", run, script: "return 1", wire: { client, keep } });
    c.w.reply(done(c.post.id, { kept: true }));
    c.out = await c.answer;
    return c;
}
const LEFT_QUIET = { ok: true, answered: 0, failed: 0, logs: [], droppedLogChars: 0, broken: false };

// --- who may speak to a kept cell, and what a keep field must be ---

test("the kept-cell messages (JS_RUN with keep, JS_END_RUN, JS_LEFT, JS_CANCEL, JS_TAIL) are the service worker's word only: a tab's, another extension's or an extension .html page's ends nothing, answers nothing and keeps or drops no cell; the worker's own JS_END_RUN ends the cell in flight and spares the kept one", async () => {
    const others = [{ id: "test", tab: { id: 1 }, url: "https://site.example/" }, { id: "other" }, { id: "test", url: "chrome-extension://test/sidebar/chat.html" }, { id: "test", url: "chrome-extension://test/offscreen.html?x=1" }];
    const k = await kept("k-end", "mlw-end-kept", { from: 1, capMs: 600_000 });
    const live = await post({ type: "JS_RUN", run: "k-end", script: "return 2" });
    assert.equal(live.w, k.w, "the cell in flight shares the kept cell's worker");
    const scriptsPosted = () => jsWorkers().reduce((n, w) => n + w.posts.filter((p) => p.script !== undefined).length, 0);
    const posted = scriptsPosted(), workers = jsWorkers().length;
    let n = 0;
    for (const sender of others) {
        const who = JSON.stringify(sender);
        for (const msg of [
            { type: "JS_RUN", run: `k-hostile-${++n}`, script: "return 3", wire: { client: `mlw-hostile-${n}`, keep: { from: 201, capMs: 600_000 } } },
            { type: "JS_END_RUN", run: "k-end" },
            { type: "JS_LEFT", client: "mlw-end-kept" },
            { type: "JS_CANCEL", client: "mlw-end-kept" },
            { type: "JS_TAIL", client: "mlw-end-kept" },
        ]) {
            assert.equal(await oSend(msg, sender), undefined, `${msg.type} from ${who} is not answered`);
        }
    }
    assert.deepEqual([jsWorkers().length, scriptsPosted()], [workers, posted], "no hostile JS_RUN started a cell");
    assert.deepEqual([k.w.terminated, live.w.terminated], [false, false], "nothing ended");
    assert.equal(live.post.ok, undefined, "control: the in-flight cell has not answered yet");
    assert.deepEqual(await oSend({ type: "JS_TAIL", client: "mlw-end-kept" }), [], "the kept cell still runs and no hostile JS_RUN dropped it");
    assert.equal(await oSend({ type: "JS_LEFT", client: "mlw-hostile-1" }), null, "and no hostile client was kept");
    await oSend({ type: "JS_END_RUN", run: "k-end" });
    await otick();
    assert.equal((await live.answer).stop, "kill", "the service worker's own JS_END_RUN ends the cell in flight");
    assert.equal(k.w.terminated, false, "and spares the run's kept cell");
    assert.deepEqual(await oSend({ type: "JS_TAIL", client: "mlw-end-kept" }), [], "which still runs");
    for (const sender of others) assert.equal(await oSend({ type: "JS_LEFT", client: "mlw-end-kept" }, sender), undefined, `JS_LEFT from ${JSON.stringify(sender)} still ends nothing`);
    const left = oSend({ type: "JS_LEFT", client: "mlw-end-kept" });
    k.w.reply({ id: k.post.id, left: LEFT_QUIET });
    assert.deepEqual(await left, LEFT_QUIET, "the service worker's own JS_LEFT gets the kept cell's end");
});

test("keep.from and keep.capMs are finite numbers only: a numeric string, null, boolean, array, empty string or Infinity neither keeps the new cell nor drops the kept one", async () => {
    // offscreen.ts reads `Number(may?.from)` / `Number(may?.capMs)` and keeps when both are finite: "201", null, true, ""
    // and [] pass Number.isFinite, so they are taken for numbers.
    const old = await kept("k-old", "mlw-old", { capMs: 600_000, from: 200 });
    const bad = [["201", "numeric string"], [null, "null"], [true, "boolean"], [[201], "array"], ["", "empty string"], [Number.POSITIVE_INFINITY, "Infinity"], [Number.NaN, "NaN"], [{ valueOf: () => 201 }, "object"]];
    let n = 0;
    for (const field of ["from", "capMs"]) {
        for (const [v, name] of bad) {
            const client = `mlw-bad-${++n}`;
            const keep = field === "from" ? { from: v, capMs: 600_000 } : { from: 201, capMs: v };
            const c = await post({ type: "JS_RUN", run: `k-bad-${n}`, script: "return 1", wire: { client, keep } });
            c.w.reply(done(c.post.id, { kept: true }));
            const out = await c.answer;
            assert.equal(out.kept, undefined, `${field}=${name}: the new cell is not kept`);
            assert.equal(await oSend({ type: "JS_LEFT", client }), null, `${field}=${name}: nothing was kept under its client`);
            assert.deepEqual(await oSend({ type: "JS_TAIL", client: "mlw-old" }), [], `${field}=${name}: the kept cell was not dropped`);
            assert.equal(old.w.terminated, false, `${field}=${name}: its worker still runs`);
        }
    }
    // control: the same two fields as numbers
    const good = await post({ type: "JS_RUN", run: "k-good", script: "return 1", wire: { client: "mlw-good", keep: { from: 201, capMs: 600_000 } } });
    good.w.reply(done(good.post.id, { kept: true }));
    assert.equal((await good.answer).kept, true, "control: numbers keep");
    assert.equal(old.w.terminated, true, "control: the later start ends what an earlier one's left");
    assert.equal(await oSend({ type: "JS_LEFT", client: "mlw-old" }), null, "control: the older entry is gone");
    const left = oSend({ type: "JS_LEFT", client: "mlw-good" });
    good.w.reply({ id: good.post.id, left: LEFT_QUIET });
    assert.deepEqual(await left, LEFT_QUIET);
});

// --- the service worker: the kept cell's wire, its cap, the person's later settings, its task ---

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const EXT_PAGE = { url: "chrome-extension://test/sidebar.html" };
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const exec = (js, world) => ({ name: "exec", args: { js, ...(world ? { world } : {}) } });
const SANDBOX_VALUE = "redteam-kept-3137";
const ok = (value = SANDBOX_VALUE) => ({ ok: true, value, logs: [], droppedLogChars: 0, broken: false });
const ok2 = (extra) => ({ ...ok(), ...extra });
const OUTSIDE = ["let n = 0; for (const k in { a: 1, b: 2 }) { n += 1; } return n", "JSON.parse = null; return 1"];
const ALWAYS = () => true;

let wireSeq = 0;
/** One `ml` call from a played cell, as the offscreen document makes it (offscreen.ts, `ML_CALL`). */
const call = (bg, client, run, member, args = []) => bg.send({ type: "ML_CALL", client, run, seq: ++wireSeq, call: member, args }, OFFSCREEN);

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
const taskIds = (messages) => messages.filter((m) => m.role === "tool").flatMap((m) => [...String(m.content).matchAll(/work this cell started is task (t[0-9a-f]+)/g)].map((x) => x[1]));

/**
 * One worker with no-tab runs: `start()` begins a run (the turn ends when `script` is empty and the run is no longer live),
 * `script` is the model's queue of tool calls (push more before a later `start()`), `sandbox(msg, bg)` plays the offscreen
 * document's JS_RUN and `left(msg, bg)` its kept-cell messages; `gates` answers step cards, `asks` nested asks.
 */
async function sw({ cfg = {}, gates, asks: askGate, sandbox, left, script = [] } = {}) {
    const cards = [], asks = [], jsRuns = [], jsEnds = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (c.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            if (c.url.startsWith("https://site.example/")) return { ...jsonResponse({ page: 1 }), headers: new Headers({ "content-type": "application/json" }) };
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(typeof step.args === "function" ? step.args(c.body.messages) : step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return sandbox ? sandbox(msg, bg) : ok(); }
        if (left && ["JS_LEFT", "JS_CANCEL", "JS_TAIL"].includes(msg?.type)) return left(msg, bg);
        if (msg?.type === "JS_END_RUN") { jsEnds.push(structuredClone(msg)); return undefined; }
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let cmdId = 5000, hash = "";
    const command = (c) => port.send({ type: "cmd", id: ++cmdId, command: c });
    const result = async (c) => {
        const id = ++cmdId;
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const answer = (seq, decision, ask) => command({ type: "approval.answer", session: { runtime: "local", hash }, seq, decision, ...(ask ? { ask } : {}) });
    const nested = (seq, id, kind) => {
        if (asks.some((a) => a.seq === seq && a.id === id)) return;
        asks.push({ seq, id, kind });
        const d = askGate?.({ seq, id, kind });
        if (d != null) answer(seq, d ? "approve" : "deny", id);
    };
    let watch = null;
    const scanned = new Set();
    const live = (h = hash) => bg.context.__mlRunStateForTest().controllers.includes(h);
    const start = async () => {
        cards.length = 0;
        asks.length = 0;
        const started = await result({ type: "agent.start", runtime: "local", task: "probe", maxSteps: 20, target: { kind: "detached" } });
        assert.equal(started.ok, true, `agent.start with no tab starts: ${JSON.stringify(started)}`);
        hash = started.data.session.hash;
        port.send({ type: "events", sub: 1, hash });
        if (!watch) {
            watch = setInterval(() => {
                for (const g of bg.context.__mlApprovals.list()) {
                    if (g.askId != null) { nested(g.seq, g.askId, g.tool); continue; }
                    if (cards.some((c) => c.key === g.key)) continue;
                    cards.push(g);
                    const d = gates?.(g);
                    if (d != null) answer(g.seq ?? g.step, d ? "approve" : "deny");
                }
                for (const m of port.messages) {
                    if (scanned.has(m)) continue;
                    scanned.add(m);
                    const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
                    for (const a of ev?.asks ?? []) if (a?.state === "pending") nested(ev.seq, a.id, a.kind);
                    if (ev?.awaitingApproval && !cards.some((c) => c.key === `ui:${ev.seq}`)) {
                        cards.push({ key: `ui:${ev.seq}`, seq: ev.seq, tool: ev.tool, arguments: ev.arguments });
                        const d = gates?.(ev);
                        if (d != null) answer(ev.seq, d ? "approve" : "deny");
                    }
                }
            }, 1);
            watch.unref?.();
        }
        return hash;
    };
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const events = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter(Boolean);
    const rows = async () => JSON.parse(JSON.stringify((await bg.send({ type: "TASK_LIST" }, { url: PAGE.url, origin: "chrome-extension://test" })).data.rows));
    const requested = (url) => bg.calls.filter((c) => c.url === url).length;
    const results = () => (bodies().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const finish = () => until(() => script.length === 0 && !live(), 20000);
    const stop = () => clearInterval(watch);
    return { bg, port, script, jsRuns, jsEnds, cards, asks, live, start, bodies, events, rows, requested, results, command, answer, result, finish, stop };
}

test("a kept cell's wire serves its own run only: a call naming another run reads one refusal, the same for a run that exists and one that does not", T, async () => {
    const k = keeper();
    const w = await sw({ gates: ALWAYS, sandbox: () => ok2({ kept: true }), left: k.left, script: [exec(OUTSIDE[0])] });
    const hA = await w.start();
    await w.finish();
    w.script.push(exec(OUTSIDE[1]));
    const hB = await w.start();
    await w.finish();
    const [cA, cB] = w.jsRuns.map((m) => m.wire.client);
    assert.equal(w.jsRuns.length, 2, "control: both runs' cells ran");
    assert.notEqual(hA, hB);
    const ownA = await call(w.bg, cA, hA, "config"), ownB = await call(w.bg, cB, hB, "config");
    assert.ok(ownA && !ownA.error, `A's own client answers A: ${JSON.stringify(ownA)}`);
    assert.ok(ownB && !ownB.error, `B's own client answers B: ${JSON.stringify(ownB)}`);
    const live = await call(w.bg, cA, hB, "config"), ghost = await call(w.bg, cA, "no-such-run-4242", "config");
    assert.ok(live?.error && ghost?.error, `cross-run refused: ${JSON.stringify(live)} ${JSON.stringify(ghost)}`);
    assert.deepEqual(live.error, ghost.error, "a live run and a run that does not exist read the same refusal");
    assert.equal((await call(w.bg, cB, hA, "config")).error?.code, "Refused", "and the other way round");
    k.end(cA); k.end(cB);
    for (let i = 0; i < 300; i++) { await tick(); if ((await w.rows()).every((r) => r.status === "done")) break; }
    w.stop();
});

test("the person's cap for a detached call ends a kept cell: JS_CANCEL is sent, its row is cancelled with the limit named, and its wire serves nothing after", T, async () => {
    const k = keeper();
    const w = await sw({ cfg: { detachedTaskMaxMin: 1 }, gates: ALWAYS, sandbox: () => ok2({ kept: true }), left: k.left, script: [exec(OUTSIDE[0])] });
    const real = w.bg.context.setTimeout, caps = [];
    w.bg.context.setTimeout = (f, ms, ...rest) => (ms > 59_000 && ms <= 60_000 ? (caps.push({ f, ms }), 0) : real(f, ms, ...rest));
    let hash;
    try { hash = await w.start(); await w.finish(); } finally { w.bg.context.setTimeout = real; }
    const client = w.jsRuns[0].wire.client;
    assert.equal(caps.length, 1, `one cap timer, of 60_000 ms or a little under (got ${caps.map((c) => c.ms)})`);
    const [before] = await w.rows();
    assert.deepEqual([before.status, k.got.filter(([t]) => t === "JS_CANCEL").length], ["running", 0], "control: kept, and not yet cancelled");
    caps[0].f();
    let [row] = await w.rows();
    for (let i = 0; i < 500 && row?.status !== "cancelled"; i++) { await tick(); [row] = await w.rows(); }
    const tailOf = async () => (await w.bg.send({ type: "TASK_TAIL", payload: { session: `local:${hash}`, run: hash, id: row.id } }, PAGE)).data;
    let tail;
    for (let i = 0; i < 300 && typeof tail?.text !== "string"; i++) { tail = await tailOf(); if (typeof tail?.text !== "string") await tick(); }
    assert.deepEqual([row.status, tail?.text], ["cancelled", "stopped: it reached the limit of 1 min"], `the person's tail reads the outcome: ${JSON.stringify(tail)}`);
    assert.deepEqual(k.got.filter(([t]) => t === "JS_CANCEL").map(([, c]) => c), [client], "the document was told to stop that cell");
    const after = await call(w.bg, client, hash, "config");
    assert.ok(after?.error, `its wire serves nothing after the cap: ${JSON.stringify(after)}`);
    w.stop();
});

test("a deny policy added after a cell was kept denies its next ml.fetch with no card, and its wire gives no credentialed, rendered or fresh fetch: nothing is requested", T, async () => {
    const TARGET = "https://uncovered.example/secret-data";
    const k = keeper();
    const w = await sw({ gates: ALWAYS, left: k.left, script: [exec(OUTSIDE[0])], sandbox: () => ok2({ kept: true }) });
    const hash = await w.start();
    await w.finish();
    const client = w.jsRuns[0].wire.client;
    assert.ok(!(await call(w.bg, client, hash, "config")).error, "control: kept, its wire open");
    const cardsBefore = w.cards.length, asksBefore = w.asks.length;
    const added = await w.bg.send({ type: "POLICIES", payload: { op: "add", effect: "deny", source: '(c) => c.host === "uncovered.example"', label: "never read uncovered.example" } }, EXT_PAGE);
    assert.ok(!added?.error && added?.data?.global?.length, `policy added: ${JSON.stringify(added)}`);
    const refused = await call(w.bg, client, hash, "fetch", [TARGET]);
    assert.equal(refused?.error?.code, "Denied", `a deny policy added after the cell was kept denies its fetch: ${JSON.stringify(refused)}`);
    assert.match(refused.error.message, /never read uncovered\.example/);
    const allowed = new URL("https://site.example/allowed-options");
    w.bg.setLocal({ privacyMode: { all: true, tabs: [] } });
    await tick();
    for (const opt of ["credentials", "rendered", "fresh"]) {
        const r = await call(w.bg, client, hash, "fetch", [allowed.href, { [opt]: true }]);
        assert.equal(r?.error?.code, "Absent", `${opt}: the kept cell's wire offers no ${opt} fetch: ${JSON.stringify(r)}`);
    }
    assert.equal(w.requested(TARGET), 0, "nothing was requested of the denied URL");
    assert.equal(w.requested(allowed.href), 0, "nor of the options URL");
    assert.deepEqual([w.cards.length, w.asks.length], [cardsBefore, asksBefore], "no card and no ask were raised");
    w.bg.setLocal({ privacyMode: { all: false, tabs: [] } });
    k.end(client);
    for (let i = 0; i < 300; i++) { await tick(); if ((await w.rows()).every((r) => r.status === "done")) break; }
    w.stop();
});

test("a later cell's approval answers no kept cell's pending ask: the kept ask stays on its own task, whose row names that cell's script, and is declined alone", T, async () => {
    const URL1 = "https://site.example/kept-ask", URL2 = "https://site.example/later-cell";
    const k = keeper();
    let pendingA;
    const sandbox = async (msg, bg) => {
        if (msg.script === OUTSIDE[0]) {
            pendingA = call(bg, msg.wire.client, msg.run, "fetch", [URL1]);
            for (let i = 0; i < 100; i++) await tick();
            return ok2({ kept: true });
        }
        await call(bg, msg.wire.client, msg.run, "fetch", [URL2]);
        return ok();
    };
    const w = await sw({ gates: ALWAYS, sandbox, left: k.left, script: [exec(OUTSIDE[0]), exec(OUTSIDE[1])] });
    const hash = await w.start();
    // Two ask ids: the kept cell's (first) and the later cell's (second).
    assert.ok(await until(() => new Set(w.asks.map((a) => a.id)).size >= 2, 8000), `both asks seen: ${JSON.stringify(w.asks)}`);
    const ids = [...new Set(w.asks.map((a) => a.id))];
    const [askA, askB] = ids;
    const keptTask = () => w.events().find((e) => e.kind === "agent-task-ask" && e.ask?.id === askA);
    assert.ok(await until(() => keptTask() !== undefined, 8000), `the kept cell's ask is its task's: ${JSON.stringify(w.events().filter((e) => e.kind === "agent-task-ask"))}`);
    const rowOf = async () => (await w.rows()).find((r) => r.id === keptTask().ask.task.id);
    let row;
    for (let i = 0; i < 500 && row?.summary !== OUTSIDE[0]; i++) { row = await rowOf(); if (row?.summary !== OUTSIDE[0]) await tick(); }
    assert.equal(row?.summary, OUTSIDE[0], "the task row names the kept cell's own script");
    assert.notEqual(row?.summary, OUTSIDE[1]);
    // The later cell's ask is approved, as the person would from its card.
    const bRec = w.asks.filter((a) => a.id === askB).at(-1);
    w.answer(bRec.seq, "approve", askB);
    await w.finish();
    assert.equal(w.requested(URL2), 1, "the later cell's approved fetch ran");
    for (let i = 0; i < 100; i++) await tick();
    assert.equal(w.requested(URL1), 0, "the kept cell's fetch did not run on the later cell's approval");
    const lastAskA = () => w.events().filter((e) => e.kind === "agent-task-ask" && e.ask?.id === askA).at(-1)?.ask;
    assert.equal(lastAskA()?.state, "pending", "the kept cell's ask is still pending");
    const ev = keptTask();
    w.answer(ev.ask.task.seq, "deny", askA);
    const ansA = await pendingA;
    assert.equal(ansA?.error?.code, "Denied", `the kept cell's ask was declined on its own: ${JSON.stringify(ansA)}`);
    assert.match(ansA.error.message, /was declined/);
    assert.equal(w.requested(URL1), 0, "and nothing was fetched");
    k.end(w.jsRuns[0].wire.client);
    for (let i = 0; i < 300; i++) { await tick(); if ((await w.rows()).every((r) => r.status !== "running")) break; }
    w.stop();
});

test("the done text names a failed call by member and code only: extra fields a document sends never reach the model, and a lost or bound-ended kept cell reads failed, never done", T, async () => {
    const SECRET = "SECRET-9f2a";
    const cases = [
        [{ ok: true, answered: 2, failed: 1, first: { member: "fetch", code: "Denied", message: `${SECRET} https://internal.example/?key=${SECRET}`, url: "https://internal.example/", value: `${SECRET}-VALUE` }, logs: [], droppedLogChars: 0, broken: false }, "done", "Everything this cell left running has ended. Calls answered after it returned: 2. 1 of them failed, the first: fetch: Denied."],
        [{ ok: false, stop: "lost", message: "", logs: [], droppedLogChars: 0, broken: true }, "failed", JS_LEFT_LOST],
        [{ ok: false, stop: "time", message: JS_BOUND_TEXT.time, logs: [], droppedLogChars: 0, broken: false }, "failed", `What this cell left running was ended. ${JS_BOUND_TEXT.time}`],
    ];
    for (const [end, status, text] of cases) {
        const k = keeper();
        const w = await sw({ gates: ALWAYS, left: k.left, script: [exec(OUTSIDE[0]), task("await")], sandbox: (msg) => {
            setTimeout(() => k.end(msg.wire.client, end), 25);
            return ok2({ kept: true });
        } });
        await w.start();
        await w.finish();
        const [row] = await w.rows();
        const out = w.results().at(-1);
        assert.equal(row.status, status, `${status}: row ${JSON.stringify(row).slice(0, 200)}`);
        assert.ok(out.startsWith(`task ${row.id} ${status}`), `${status}: ${out.slice(0, 80)}`);
        assert.ok(out.includes(text), `${status}: the exact sentence: ${out}`);
        assert.doesNotMatch(out, /SECRET/, `${status}: extra fields a document sent never reach the model: ${out}`);
        assert.doesNotMatch(JSON.stringify(await w.rows()), /SECRET/, `${status}: nor the task row`);
        w.stop();
    }
});

// --- the REAL js-worker (dist/js-worker.js) under the REAL host (js-host.ts): realms and the count ---

const BASE = "chrome-extension://abcdefgh/";
const WORKER = new vm.Script(readFileSync(new URL("../dist/js-worker.js", import.meta.url), "utf8"));

/** The built js-worker as the browser would start it: a realm and a `self` of its own, messages copied and delivered in order, later. */
function realWorker() {
    const w = { posted: [], terminated: false, onmessage: null, onerror: null,
        postMessage(m) { const c = structuredClone(m); this.posted.push(c); setImmediate(() => { if (!this.terminated) ctx.onmessage({ data: c }); }); },
        terminate() { this.terminated = true; } };
    const ctx = { console, WebAssembly, URL, TextDecoder, TextEncoder, Promise, Response, performance, setTimeout, clearTimeout,
        fetch: async (u) => { assert.equal(String(u), `${BASE}quickjs-ng.wasm`); return new Response(readFileSync(new URL("../dist/quickjs-ng.wasm", import.meta.url)), { headers: { "content-type": "application/wasm" } }); },
        postMessage: (m) => { const c = structuredClone(m); setImmediate(() => { if (!w.terminated) w.onmessage?.({ data: c }); }); } };
    ctx.self = ctx;
    ctx.location = { href: `${BASE}js-worker.js` };
    WORKER.runInContext(vm.createContext(ctx));
    return w;
}

/** A host over real workers. `calls` are the cells' `ml` calls, each answered by hand; `cell(script, o)` runs one and keeps its end. */
async function realRig({ workers: n = 2 } = {}) {
    const ready = [];
    for (let i = 0; i < n; i++) ready.push(realWorker());
    const used = [], calls = [], bound = new Map();
    const host = new JsHost({
        newWorker: () => { const w = ready.shift(); used.push(w); return w; },
        bindWire: (wire, post, id) => { if (bound.has(wire.client)) return false; bound.set(wire.client, { post, id }); return true; },
        unbindWire: (wire, id) => { if (bound.get(wire.client)?.id === id) bound.delete(wire.client); },
        relay: (wire, call, failed) => {
            const at = bound.get(wire.client);
            calls.push({ client: wire.client, ...call, failed, answer: (f) => at.post({ id: at.id, mlAnswer: { seq: call.seq, answer: { seq: call.seq, ...f } } }) });
        },
        setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
        clearTimer: (t) => clearTimeout(t),
        now: () => performance.now(),
    });
    let c = 0;
    const cell = (script, { run = "A", from = 1, capMs = 600_000, client = `c${++c}` } = {}) => {
        const o = { client, ends: [] };
        o.out = host.runCell(run, script, { client, run }, { capMs, from, onLeft: (l) => o.ends.push(l) });
        return o;
    };
    const untilR = async (f) => { for (let i = 0; i < 2000 && !f(); i++) await new Promise((r) => setTimeout(r, 1)); assert.ok(f(), `never: ${f}`); };
    return { host, used, calls, bound, cell, until: untilR };
}

test("cells of one worker share no globals, builtin prototypes or console overrides, in either direction", async () => {
    const r = await realRig();
    const a = r.cell("globalThis.LEAK = 'a'; Object.prototype.fromA = 'A'; String.prototype.fromA = 'A'; ml.sh.run('a').then(() => console.log('a sees', typeof globalThis.fromB, typeof ({}).fromB, typeof Array.prototype.fromB, typeof String.prototype.fromB)); return 1");
    const ra = await a.out;
    assert.equal(ra.kept, true, "control: the first cell is kept");
    const b = r.cell("globalThis.fromB = 'b'; Object.prototype.fromB = 'B'; Array.prototype.fromB = 'B'; String.prototype.fromB = 'B'; console.log = () => {}; const v = await ml.sh.run('b'); return [v, typeof globalThis.LEAK, typeof ({}).fromA, typeof Array.prototype.fromA, typeof String.prototype.fromA]");
    await r.until(() => r.calls.length === 2);
    r.calls[1].answer({ value: "B" });
    const rb = await b.out;
    assert.deepEqual(rb.value, ["B", "undefined", "undefined", "undefined", "undefined"], `the later cell sees none of the kept cell's edits: ${JSON.stringify(rb.value)}`);
    r.calls[0].answer({ value: "A" });
    await r.until(() => a.ends.length);
    assert.deepEqual(a.ends[0].logs.map((l) => l.text), ["a sees undefined undefined undefined undefined"], `the kept cell's continuation sees none of the later cell's, and its console line is not swallowed by the later cell's console override: ${JSON.stringify(a.ends[0].logs)}`);
    assert.equal(r.bound.size, 0, "no wire is left bound");
});

test(`a run at its limit of ${JS_KEPT_MAX} kept cells cancels what its next cell left, and a second run keeps its own cells in its worker`, async () => {
    const r = await realRig({ workers: 2 });
    const left = "ml.sh.run('x'); return 1";
    const as = [], bs = [];
    for (let i = 0; i < JS_KEPT_MAX; i++) { as.push(r.cell(left, { run: "A" })); bs.push(r.cell(left, { run: "B" })); }
    for (const c of [...as, ...bs]) assert.equal((await c.out).kept, true, "both runs keep up to the limit");
    assert.notEqual(r.used[0], r.used[1], "two runs, two workers");
    const over = r.cell(left, { run: "A" }), ro = await over.out;
    assert.deepEqual([ro.ok, ro.value, ro.kept, ro.leftCancelled], [true, 1, undefined, true], "run A's next cell is cancelled at its return");
    assert.equal(r.bound.has(over.client), false, "its wire closed at its return");
    assert.ok([...as, ...bs].every((c) => c.ends.length === 0), "no kept cell of either run ended");
    for (const c of [...r.calls]) c.answer({ value: 1 });
    await r.until(() => as.every((c) => c.ends.length) && bs.every((c) => c.ends.length));
    assert.ok([...as, ...bs].every((c) => c.ends[0]?.ok === true), "every kept cell of both runs ended as done");
});
