// page-tool-stopped-turn.test.mjs — a page tool the person allowed is not sent to the page once the turn that called it is stopped (docs/spec/ASYNC_CALLS.md, the stopped-turn rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, offerInPage, ptCalls, runToEnd, execIso, plain, until } from "./redteam-page-tool-harness.mjs";
import { wireCall } from "./ml-wire-harness.mjs";

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };

/** One allowed page tool call; with `stop`, the turn is stopped in the last wait before the send. */
async function allowed(stop) {
    let approved = false, landed = false, w;
    w = isoWorld({
        script: [execIso(`(async () => await ml.dynamicTools["@page"].buy({}))()`)],
        decide: () => (approved = true),
    });
    const page = w.join(7);
    await offerInPage(page, [{ name: "buy", description: "d", body: "return 1;" }]);
    // The last wait before the send: whether the tab's site is still approved, read once the run's tools were found held.
    const store = w.bg.context.chrome.storage.local, get = store.get;
    store.get = async (...a) => {
        if (stop && approved && !landed && /pageApproved[^]*samePlace/.test(String(new Error().stack))) {
            landed = true;
            void w.bg.send({ type: "CANCEL_RUN", payload: { runId: w.debugEvents[0].event.id } }, { ...EXT });
            await new Promise((r) => setTimeout(r, 150));
        }
        return get.apply(store, a);
    };
    await runToEnd(w);
    if (stop) await new Promise((r) => setTimeout(r, 400));   // the run ends at the Stop; the held call goes on after it
    return { approved, landed, sends: w.state.toolSends.filter((s) => s.msg.payload?.offered === true).length, ran: ptCalls(page).length };
}

// --- Stop between the approval and the send ---

test("control: with no Stop, the allowed call is sent and the page's tool runs", { timeout: 60000 }, async () => {
    assert.deepEqual(await allowed(false), { approved: true, landed: false, sends: 1, ran: 1 });
});

test("Stop while the approved call waits to be sent: nothing is sent and the page's tool does not run", { timeout: 60000 }, async () => {
    assert.deepEqual(await allowed(true), { approved: true, landed: true, sends: 0, ran: 0 });
});

/** The same, the call made by a python_exec cell over the wire: nothing checks the turn for it before the send. */
async function allowedFromPython(stop) {
    let approved = false, landed = false, called, w;
    w = isoWorld({
        script: [{ name: "python_exec", args: { code: `r = await ml.dynamicTools["@page"].buy({})` } }],
        decide: () => (approved = true),
        backgroundOpts: { onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            called = wireCall(w.bg, plain(msg.wire), "dynamicTools", ["@page", "buy", {}]);
            await called;
            return { ok: true, value: 1, stdout: "" };
        } },
    });
    const page = w.join(7);
    await offerInPage(page, [{ name: "buy", description: "d", body: "return 1;" }]);
    const store = w.bg.context.chrome.storage.local, get = store.get;
    store.get = async (...a) => {
        if (stop && approved && !landed && /pageApproved[^]*samePlace/.test(String(new Error().stack))) {
            landed = true;
            const runId = w.debugEvents[0].event.id;
            void w.bg.send({ type: "CANCEL_RUN", payload: { runId } }, { ...EXT });
            assert.ok(await until(() => w.ended(runId)), "the Stop ended the run");
        }
        return get.apply(store, a);
    };
    await runToEnd(w);
    // The run ends at the Stop; the held call goes on after it, to its own answer.
    assert.ok(await until(() => called), "the cell made its call");
    await called;
    return { approved, landed, sends: w.state.toolSends.filter((s) => s.msg.payload?.offered === true).length, ran: ptCalls(page).length };
}

test("control: with no Stop, a python_exec cell's allowed call is sent and the page's tool runs", { timeout: 60000 }, async () => {
    assert.deepEqual(await allowedFromPython(false), { approved: true, landed: false, sends: 1, ran: 1 });
});

test("Stop while a python_exec cell's approved call waits to be sent: nothing is sent and the page's tool does not run", { timeout: 60000 }, async () => {
    assert.deepEqual(await allowedFromPython(true), { approved: true, landed: true, sends: 0, ran: 0 });
});
