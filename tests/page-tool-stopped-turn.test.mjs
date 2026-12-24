// page-tool-stopped-turn.test.mjs — a page tool the person allowed is not sent to the page once the turn that called it is stopped (docs/spec/ASYNC_CALLS.md, the stopped-turn rule).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, offerInPage, ptCalls, runToEnd, execIso } from "./redteam-page-tool-harness.mjs";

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
