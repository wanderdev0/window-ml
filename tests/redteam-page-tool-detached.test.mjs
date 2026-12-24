// redteam-page-tool-detached.test.mjs — on_ask's two values on a detached task's page-tool call:
//   - with on_ask "ask" and "refuse" alike, a detached exec's ml.dynamicTools["@page"] call is refused with
//     PAGE_REFUSAL.detached(name), raises no card, never carries OPTION_REFUSED, and the page receives nothing;
//   - control on the same route: the attached step with on_ask "ask" raises the page ask card, and once approved
//     the page receives the call once and its result reaches the model.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isoWorld, offerInPage, execIso, execIsoArgs, runToEnd, answerOf, ptCalls, isErr,
    probeScript, jsonScript, plain, gen, marker, until, flush, sleep,
} from "./redteam-page-tool-harness.mjs";
import { PAGE_REFUSAL } from "../src/sw/page-tool-text.ts";
import { PAGE_ASK_KIND } from "../src/page-ask.ts";
import { OPTION_REFUSED } from "../src/sw/sw-asks.ts";

const T = { timeout: 90000 };
const offeredSends = (w, name) => w.state.toolSends.filter((s) => {
    const p = plain(s.msg?.payload ?? {});
    return s.msg?.type === "RUN_TOOL_IN_PAGE" && p.offered === true && (name === undefined || p.name === name);
});

// --- the detached task's page-tool call under each on_ask value ---

for (const v of ["ask", "refuse"]) {
    test(`a detached exec given on_ask ${JSON.stringify(v)}: its page-tool call is refused with the page-tool detached sentence, raises no card, never reads OPTION_REFUSED, and the page receives nothing`, T, async () => {
        const name = `pt_${gen(6)}`; const mark = marker("DET");
        const js = jsonScript(`
            await new Promise((r) => setTimeout(r, 150));
            const out = {};
            try { out.call = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 }); }
            catch (e) { out.err = [e && e.code, e && e.message]; }
            return JSON.stringify(out);
        `);
        const w = isoWorld({
            script: [execIsoArgs(js, { expect_ms: 20, on_ask: v }), execIso(probeScript({ noop: "1" }))],
            decide: () => true,
        });
        w.bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
        const page = w.join(7);
        assert.equal((await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]))?.offered, 1);
        const hash = await w.startHeld();
        assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "control: assembly held the page's tool");
        w.gates.splice(0).forEach((f) => f());
        assert.ok(await until(() => w.state.bodies.length >= 2 && w.gates.length >= 1, 6000), "the exec detached and the next model call is held");
        await sleep(700);
        assert.deepEqual(w.asks, [], `on_ask ${JSON.stringify(v)}: the detached page-tool call raised an ask`);
        assert.equal(offeredSends(w, name).length, 0, `on_ask ${JSON.stringify(v)}: the detached page-tool call sent RUN_TOOL_IN_PAGE to the page`);
        assert.equal(ptCalls(page).length, 0, `on_ask ${JSON.stringify(v)}: a page handler ran from the detached cell`);
        w.releaseAll();
        assert.ok(await until(() => w.ended(hash), 6000), "the run ends");
        await flush(12);
        const body = w.state.bodies.at(-1);
        const taskMsg = (body?.messages ?? []).map((m) => String(m.content ?? "")).find((c) => c.startsWith("[task "));
        assert.ok(taskMsg, `on_ask ${JSON.stringify(v)}: the detached task's result reached the next model call`);
        const taskJson = JSON.parse(taskMsg.slice(taskMsg.indexOf("{"), taskMsg.lastIndexOf("}") + 1));
        assert.equal(taskJson.err?.[0], "Denied", `on_ask ${JSON.stringify(v)}: the detached page-tool call was not a Denied error: ${JSON.stringify(taskMsg)}`);
        assert.equal(taskJson.err?.[1], PAGE_REFUSAL.detached(name), `on_ask ${JSON.stringify(v)}: the detached page-tool call did not get the page-tool detached sentence: ${JSON.stringify(taskMsg)}`);
        assert.ok(!taskMsg.includes(OPTION_REFUSED), `on_ask ${JSON.stringify(v)}: the detached page-tool call read the option refusal: ${JSON.stringify(taskMsg)}`);
        assert.ok(!taskMsg.includes(mark), `on_ask ${JSON.stringify(v)}: page text reached the model`);
        assert.deepEqual(w.asks, [], `on_ask ${JSON.stringify(v)}: a card was raised by the detached page-tool call`);
        assert.equal(offeredSends(w, name).length, 0, `on_ask ${JSON.stringify(v)}: the detached page-tool call sent to the page`);
        assert.equal(ptCalls(page).length, 0, `on_ask ${JSON.stringify(v)}: a page handler ran from the detached cell`);
    });
}

// --- control: the attached step on the same route asks and, once approved, reaches the page once ---

test("control: an attached exec with on_ask \"ask\" raises the page-tool card and, once approved, the page receives the call once and its result reaches the model", T, async () => {
    const name = `pt_${gen(6)}`; const mark = marker("ATT");
    const js = jsonScript(`
        const out = {};
        try { out.call = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 }); }
        catch (e) { out.err = [e && e.code, e && e.message]; }
        return JSON.stringify(out);
    `);
    const w = isoWorld({ script: [execIsoArgs(js, { on_ask: "ask" })], decide: () => true });
    const page = w.join(7);
    assert.equal((await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]))?.offered, 1);
    const r = await runToEnd(w);
    assert.equal(w.asks.length, 1, "the attached page-tool call raised no card");
    assert.equal(w.asks[0].kind, PAGE_ASK_KIND, "the card is not the page-tool ask");
    assert.equal(offeredSends(w, name).length, 1, "the attached call was not sent to the page once");
    assert.equal(ptCalls(page).length, 1, "the page handler did not run once");
    assert.deepEqual(ptCalls(page)[0].args, { a: 1 }, "the page handler did not receive the call's arguments");
    const out = answerOf(r.results.at(-1) ?? "");
    assert.ok(!isErr(out.call), `the attached page-tool call failed: ${JSON.stringify(out)}`);
    assert.equal(out.call, mark, `the page's answer did not reach the model: ${JSON.stringify(out)}`);
});
