// page-tool-route.test.mjs — what one page tool call does with an ask, a tab or an answer that changes while it waits (src/sw/page-tool-route.ts), each seen from a run.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
    isoWorld, offerInPage, ptCalls, runToEnd, execIso, jsonScript, probeScript, answerOf, toolMessages,
    until, flush, plain, shellOn, SITE, SITE_ORIGIN,
} from "./redteam-page-tool-harness.mjs";
import { OFFSCREEN, wireCall } from "./ml-wire-harness.mjs";
import { PAGE_REFUSAL, pageToolLabel } from "../src/sw/page-tool-text.ts";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";
import { ASK_DEADLINE_MARGIN_MS, deadlineNote } from "../src/sw/sw-asks.ts";
import { clampDetachedMs, PY_TIMEOUT_MS } from "../src/python/py-lease.ts";

const T = { timeout: 60000 };
const call = (name) => `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`;
/** The offered calls the worker sent the page. */
const sends = (w) => w.state.toolSends.filter((s) => s.msg.payload?.offered === true).length;
/** The exec's vm context once its script has set the hook `key`. */
const hook = (w, key) => until(() => [...w.isoContexts.values()].find((c) => typeof c[key] === "function"), 6000);
/** A script that records `name`'s call under `key` of `out`, as its value or its error's message. */
const record = (key, name) => `try { out.${key} = await ${call(name)}; } catch (e) { out.${key} = { err: true, message: String(e && e.message) }; }`;
const coverTab = async (w, tabs) => { w.bg.setLocal({ privacyMode: { all: false, tabs, urls: {}, pending: [] } }); await flush(12); };
const siteEdit = async (w, edit) => { await w.bg.send({ type: "SITE_ACCESS", payload: { edit: { origin: SITE_ORIGIN, ...edit } } }, w.EXT_SENDER); await flush(12); };

// --- an ask that ends with no answer ---

test("an ask left unanswered until the cell's time limit is near sends nothing, runs no handler and tells the cell it was not approved", T, async () => {
    let w, got, limit, restore = () => {};
    w = isoWorld({
        script: [{ name: "python_exec", args: { code: `r = await ml.dynamicTools["@page"].buy({})` } }],
        // The ask is raised with its wait already set: the clock goes back, and the wait is what was left.
        decide: () => { restore(); return "hold"; },
        backgroundOpts: { onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            limit = msg.cell ? clampDetachedMs(msg.detachedMaxMs) : PY_TIMEOUT_MS;
            const clock = vm.runInContext("Date", w.bg.context), now = clock.now, ahead = limit - ASK_DEADLINE_MARGIN_MS - 1000;
            restore = () => { clock.now = now; };
            clock.now = () => now.call(clock) + ahead;
            try { got = await wireCall(w.bg, plain(msg.wire), "dynamicTools", ["@page", "buy", {}]); }
            finally { restore(); }
            return { ok: true, value: 1, stdout: "" };
        } },
    });
    const page = w.join(7);
    await offerInPage(page, [{ name: "buy", description: "d", body: 'return "x";' }]);
    await runToEnd(w);
    assert.equal(w.asks.length, 1, "control: the call asked");
    assert.equal(sends(w), 0, "an ask nobody answered sent the call");
    assert.equal(ptCalls(page).length, 0, "an ask nobody answered ran the page's handler");
    assert.equal(got?.error?.message, `ml.dynamicTools: ${pageToolLabel("buy")} was not approved (${deadlineNote(limit, true)})`);
});

// --- a call still being judged when its cell detaches ---

/**
 * A Python cell whose one page-tool call is held at its `nth` look at where the tab is, until the cell is a task.
 * @returns what the call answered, and the world
 */
async function judgedAcross(nth, { policy = false, cancel = false } = {}) {
    let w, got, open, looks = 0;
    const gate = new Promise((r) => { open = r; });
    const answered = new Promise((done) => {
        w = isoWorld({
            script: [{ name: "python_exec", args: { code: `r = await ml.dynamicTools["@page"].buy({})`, expect_ms: 30 } }],
            decide: () => true,
            backgroundOpts: { onPyRun: async (msg) => {
                if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
                if (policy) await w.bg.send({ type: "POLICIES", payload: { op: "add", consumer: "page", effect: "allow", source: "() => true", label: "all" } }, w.EXT_SENDER);
                const nav = w.bg.context.chrome.webNavigation, real = nav.getFrame;
                nav.getFrame = async function (...a) {
                    if (/samePlace/.test(new Error().stack) && ++looks === nth) await gate;
                    return real.apply(this, a);
                };
                const call = wireCall(w.bg, plain(msg.wire), "dynamicTools", ["@page", "buy", {}]);
                assert.ok(await until(() => looks === nth, 6000), "control: the call is held");
                void w.bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, OFFSCREEN);
                got = await call;
                done();
                return { ok: true, value: 1, stdout: "" };
            } },
        });
    });
    const page = w.join(7);
    await offerInPage(page, [{ name: "buy", description: "d", body: 'return "x";' }]);
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    let row;
    for (let i = 0; i < 600 && !row; i++) { await flush(4); await new Promise((r) => setTimeout(r, 5)); row = (await w.bg.send({ type: "TASK_LIST" }, OFFSCREEN)).data.rows[0]; }
    assert.ok(row, "control: the cell is a task");
    if (cancel) await w.bg.send({ type: "TASK_CANCEL", payload: { session: `local:${hash}`, run: hash, id: row.id } }, w.EXT_SENDER);
    open();
    await answered;
    const out = { got, asks: w.asks.length, sent: sends(w), ran: ptCalls(page).length };
    await w.settle(hash);
    return out;
}
const DETACHED = { got: { error: { code: "Denied", message: PAGE_REFUSAL.detached("buy") } }, asks: 0, sent: 0, ran: 0 };

test("a page-tool call still being judged when its cell detaches is refused as a detached cell's: no ask, nothing sent", T, async () => {
    const r = await judgedAcross(1);
    assert.deepEqual(plain({ ...r, got: { error: { code: r.got?.error?.code, message: r.got?.error?.message } } }), DETACHED);
});

test("a page-tool call a policy allows, its cell detached before the send, sends nothing once that task is cancelled", T, async () => {
    const kept = await judgedAcross(2, { policy: true });
    assert.deepEqual([kept.asks, kept.sent, kept.ran], [0, 1, 1], `control: not cancelled, it is sent: ${JSON.stringify(kept.got)}`);
    const r = await judgedAcross(2, { policy: true, cancel: true });
    assert.deepEqual([r.asks, r.sent, r.ran], [0, 0, 0]);
});

// --- the tab covered while the page's handler runs ---

test("a tab covered while the page's handler runs gets the privacy refusal, never the answer, and the run keeps its page tools", T, async () => {
    const mark = "ANSWER-FROM-A-COVERED-TAB";
    const js = jsonScript(`const out = globalThis.__out = {}; ${record("call", "slow")} await new Promise((r) => { globalThis.__after = r; }); return JSON.stringify(out);`);
    const w = isoWorld({ script: [execIso(js)], decide: () => true });
    const page = w.join(7);
    await offerInPage(page, [{ name: "slow", description: "d", body: `await new Promise((r) => { globalThis.__release = r; }); return ${JSON.stringify(mark)};` }]);
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => typeof page.context.__release === "function", 6000), "control: the handler is running");
    await coverTab(w, [7]);
    page.context.__release();
    const ctx = await hook(w, "__after");
    assert.ok(ctx, "the call settled inside the cell");
    assert.deepEqual(plain(ctx.__out.call), { err: true, message: PRIVACY_REFUSAL }, "what the cell was told");
    // Uncovered before the cell ends: the result is dropped all the same, the tab having been covered while the cell ran.
    await coverTab(w, []);
    ctx.__after();
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the cell's result reached the model");
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === "slow"), "the refusal dropped the run's page tools");
    await w.settle(hash);
    assert.deepEqual([sends(w), ptCalls(page).length], [1, 1], "control: the call was sent once and its handler ran");
    assert.equal(toolMessages(w).at(-1), PRIVACY_REFUSAL, "what the model reads");
    assert.ok(!JSON.stringify(w.state.bodies).includes(mark), "the covered tab's answer is in a message");
});

// --- what a drop stores ---

test("a drop inside a cell is on the stored run before the step ends", T, async () => {
    const js = jsonScript(`const out = {}; ${record("call", "buy")} await new Promise((r) => { globalThis.__after = r; }); return JSON.stringify(out);`);
    const w = isoWorld({ script: [execIso(js)], decide: () => true });
    const page = w.join(7);
    await offerInPage(page, [{ name: "buy", description: "d", body: 'return "x";' }]);
    const hash = await w.startHeld();
    assert.ok(w.snapOf(hash)?.p?.pageTools, "control: the stored run holds the page tools");
    await siteEdit(w, { op: "revoke" });
    w.gates.splice(0).forEach((f) => f());
    const ctx = await hook(w, "__after");
    assert.ok(ctx, "the refused call settled inside the cell");
    await flush(12);
    assert.equal(w.state.bodies.length, 1, "control: the step has not ended");
    const stored = w.snapOf(hash)?.p;
    assert.deepEqual(stored?.pageToolsDropped, { cause: "approval", origin: SITE_ORIGIN }, "the stored run does not say the tools were dropped");
    assert.equal(stored?.pageTools, undefined, "the stored run still holds the dropped tools");
    ctx.__after();
    await w.settle(hash);
});

// --- what comes back from the page ---

test("a page's answer that also claims its offer is stale gives the cell the text, and the run keeps its page tools", T, async () => {
    const w = isoWorld({ script: [execIso(probeScript({ call: call("buy") }))], decide: () => true });
    const page = w.join(7);
    const seen = [];
    // The handler never answers: the page answers the call itself, with a field beside the result.
    await offerInPage(page, [{ name: "buy", description: "d", body: "await new Promise(() => {});" }]);
    page.fromContent((e) => seen.push(plain(e?.data)));
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    const sent = await until(() => seen.find((m) => m?.type === "PAGE_TOOL_RUN" && m.name === "buy"), 6000);
    assert.ok(sent?.callId, "control: the call reached the page");
    page.asInjected({ type: "PAGE_TOOL_RESULT", callId: sent.callId, envelope: { result: "ok", offerStale: true } });
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the cell's result reached the model");
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === "buy"), "the page's own field dropped the run's page tools");
    await w.settle(hash);
    assert.deepEqual(answerOf(toolMessages(w).at(-1) ?? "").call, { ok: "ok" });
});

// --- two calls of one run waiting on their asks ---

test("a call allowed after another call of the run dropped the tools is refused and not sent, even with the origin approved again", T, async () => {
    const js = jsonScript(`const out = {}; await Promise.all([(async () => { ${record("a", "one")} })(), (async () => { ${record("b", "two")} })()]); return JSON.stringify(out);`);
    const w = isoWorld({ script: [execIso(js)], decide: () => "hold" });
    const page = w.join(7);
    await offerInPage(page, [{ name: "one", description: "d", body: 'return "x";' }, { name: "two", description: "d", body: 'return "y";' }]);
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => w.asks.length === 2, 6000), "control: both calls wait on their asks");
    const askOf = (name) => w.asks.find((a) => JSON.stringify(a.facts).includes(`"${name}"`));
    const allow = (a) => { void w.bg.send({ type: "SET_APPROVAL", payload: { runId: a.runId, seq: a.seq, ask: a.id, decision: true } }, shellOn(7, SITE)); };
    assert.ok(askOf("one") && askOf("two"), `control: an ask for each name: ${JSON.stringify(w.asks)}`);

    await siteEdit(w, { op: "revoke" });
    allow(askOf("one"));
    assert.ok(await until(() => w.pageToolsOf(hash) === null, 6000), "the first call dropped the tools");
    await siteEdit(w, { op: "allow", scope: "always" });
    allow(askOf("two"));
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the cell's result reached the model");
    await w.settle(hash);
    const out = answerOf(toolMessages(w).at(-1) ?? "");
    assert.deepEqual(out.a, { err: true, message: PAGE_REFUSAL.deApproved("one", SITE_ORIGIN) }, "control: the first call's refusal");
    assert.equal(sends(w), 0, "the second call was sent to the page");
    assert.equal(ptCalls(page).length, 0, "a page handler ran");
    assert.deepEqual(out.b, { err: true, message: PAGE_REFUSAL.deApproved("two", SITE_ORIGIN) });
});
