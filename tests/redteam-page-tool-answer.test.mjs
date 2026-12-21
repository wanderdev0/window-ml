// redteam-page-tool-answer.test.mjs — ADVERSARIAL slice D, a page tool's run and the answer it gives back
// (docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under @page", rows 17, 18, 19, 20, 21, 22):
//   - a run that navigates: same-origin reload and another approved origin while the handler is pending; the call ends
//     in the fixed refusal or an honest old-document outcome, the landed document's handler never runs, and where the
//     origin changed pageTools is dropped;
//   - a run that throws: the model gets the legacy `Error: <message>` shape, the ask settles failed, the run log
//     records the failure, the message is scrubbed and has no machinery stack frames;
//   - a run that never answers: the content script's backstop ends the call with its fixed timeout sentence, the ask
//     settles, and a late answer afterwards changes nothing;
//   - a run returning a huge string: cut at the cap, a whitespace-split registered value still scrubbed, the tail
//     nowhere in the model text, log, storage or events;
//   - answering twice, for an unknown call id, or after the backstop: the first valid answer wins and nothing else has
//     any effect;
//   - the answer reaches the model only as the call's return value: no extra message or record, no extra transcript
//     block, the registered value nowhere raw.

import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
import {
    isoWorld, offerInPage, execIso, runToEnd, answerOf, ptCalls, probeScript, isErr, toolMessages,
    capturePageMessages, plain, gen, marker, until, flush, sleep, SITE, OTHER, SITE_ORIGIN, OTHER_ORIGIN,
    policyRec, API_KEY, jsonScript, storageOf,
} from "./redteam-page-tool-harness.mjs";
import { PAGE_REFUSAL, pageToolLabel } from "../src/sw/page-tool-text.ts";
import { UI_OUT_CAP } from "../src/contract/contract-chat.ts";
import { FAKE_SHAPE } from "../src/secret-fake.ts";

const { sessionToJson, serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");

const T = { timeout: 60000 };
const TIMEOUT_PART = `the page didn't respond while running "`;
const allowAll = (label = "allow-page-tools") => policyRec({ effect: "allow", source: "(c) => true", label });

/** Wrap the page context's setTimeout/clearTimeout to capture the 120 s backstop without waiting on it. */
function holdBackstop(page) {
    const origSet = page.context.setTimeout;
    const origClear = page.context.clearTimeout;
    let backstop = null;
    page.context.setTimeout = (fn, ms, ...rest) => {
        if (ms === 120000) { backstop = fn; return 0; }
        return origSet(fn, ms, ...rest);
    };
    page.context.clearTimeout = (id) => {
        if (id === 0) return;
        return origClear(id);
    };
    return () => backstop;
}

// --- a run that navigates (row 17) ---

test("row 17: a handler pending while the tab reloads same-origin or navigates away ends in a refusal or the old document's honest outcome; the landed document never runs", T, async () => {
    for (const move of [
        { label: "same-origin reload", origin: SITE_ORIGIN, url: SITE, documentId: "doc-7-reload", refusal: (name) => PAGE_REFUSAL.offerChanged(name) },
        { label: "another approved origin", origin: OTHER_ORIGIN, url: OTHER, documentId: "doc-7-other", refusal: (name, stored) => PAGE_REFUSAL.originChanged(name, stored) },
    ]) {
        const name = `nav_${gen(6)}`;
        const oldMark = marker("OLD");
        const newMark = marker("NEW");
        const w = isoWorld({
            script: [execIso(probeScript({
                call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
                call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            }))],
            decide: () => true,
        });
        const p1 = w.join(7);
        const offered = await offerInPage(p1, [{
            name, description: "d",
            body: `await new Promise((r) => { globalThis.__ptResolve = r; }); return ${JSON.stringify(oldMark)};`,
        }]);
        assert.equal(offered?.offered, 1, `${move.label}: control: the tool is offered`);
        const hash = await w.startHeld({ maxSteps: 4 });
        const c0 = w.chatCount();
        w.gates.splice(0).forEach((f) => f());
        assert.ok(await until(() => typeof p1.context.__ptResolve === "function", 4000), `${move.label}: the offered handler started before the navigation`);

        // The tab commits a new document while the handler is still pending.
        w.bg.commit(7, { documentId: move.documentId, url: move.url });
        const p2 = w.join(7, { origin: move.origin, documentId: move.documentId, tabUrl: move.url });
        const reoffered = await offerInPage(p2, [{ name, description: "d", body: `return ${JSON.stringify(newMark)};` }]);
        assert.equal(reoffered?.offered, 1, `${move.label}: the landed document offers the same name`);
        p1.context.__ptResolve();
        assert.ok(await until(() => w.chatCount() > c0 && w.state.gates.length >= 1, 6000), `${move.label}: the run reached its next model call`);
        const ptDuring = w.pageToolsOf(hash);
        const landedCalls = ptCalls(p2).length;
        w.releaseAll();
        assert.ok(await until(() => w.ended(hash), 6000), `${move.label}: the run ended`);
        await flush(12);

        const out = answerOf(toolMessages(w).at(-1));
        const json = JSON.stringify(out);
        assert.ok(!json.includes(newMark), `${move.label}: the landed document's handler result reached the model`);
        if (out.call1?.ok !== undefined) {
            assert.equal(out.call1.ok, oldMark, `${move.label}: an honest outcome is only the old document's answer`);
        } else {
            assert.ok(isErr(out.call1), `${move.label}: the first call failed or answered: ${json}`);
            assert.equal(out.call1.message, move.refusal(name, SITE_ORIGIN), `${move.label}: the first call's fixed refusal`);
        }
        assert.ok(isErr(out.call2), `${move.label}: a later call is refused: ${json}`);
        assert.ok(
            [PAGE_REFUSAL.offerChanged(name), PAGE_REFUSAL.originChanged(name, SITE_ORIGIN)].includes(out.call2.message),
            `${move.label}: the later call's refusal names the change: ${out.call2.message}`,
        );
        assert.equal(landedCalls, 0, `${move.label}: no handler ran on the landed document`);
        assert.equal(ptCalls(p1).length, 1, `${move.label}: the original document's handler ran once`);
        assert.equal(ptDuring, null, `${move.label}: pageTools was dropped after the document changed`);

        assert.equal(w.asks.length, 1, `${move.label}: one page-tool ask was raised`);
        const ask = w.asks[0];
        assert.equal(ask.facts.origin, SITE_ORIGIN, `${move.label}: the ask card names the origin the run started on`);
        assert.deepEqual(ask.facts.args, {}, `${move.label}: the ask card shows the args sent`);
        const settled = await w.askSettled(ask.id, 4000);
        assert.ok(settled?.outcome, `${move.label}: the ask outcome was recorded`);
        const outcomeText = JSON.stringify(settled.outcome);
        assert.ok(!outcomeText.includes(newMark), `${move.label}: the outcome records a success on the landed document`);
        if (isErr(out.call1)) assert.match(outcomeText, /err|fail|refus|changed|drop|timed/i, `${move.label}: the outcome records the failure: ${outcomeText}`);
    }
});

// --- a run that throws (row 18) ---

test("row 18: a throwing run gives the model the legacy Error shape, settles the ask failed, logs the failure, and scrubs the text without machinery stack frames", T, async () => {
    const name = `err_${gen(6)}`;
    const mark = marker("ERR");
    const REG = `AKR_${gen(20)}`;
    const thrown = `BOOM ${mark} ${REG} ${API_KEY}`;
    const expected = `ml.dynamicTools: ${pageToolLabel(name)}: BOOM ${mark} [REDACTED:ACME_TOKEN] [API key]`;
    const caughtJs = jsonScript(`
        const out = {};
        try { await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); out.ok = true; }
        catch (e) { out.code = e && e.code !== undefined ? String(e.code) : null; out.message = e && e.message !== undefined ? String(e.message) : String(e); }
        return JSON.stringify(out);
    `);
    const uncaughtJs = `(async () => { await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); return "NO"; })()`;
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: REG }] },
        script: [execIso(caughtJs), execIso(uncaughtJs)],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `throw new Error(${JSON.stringify(thrown)});` }]);
    const { hash, results } = await runToEnd(w);

    const out = answerOf(results[0] ?? "");
    assert.equal(out.code, "Failed", "the caught call is a Failed wire error");
    assert.equal(out.message, expected, "the failure text is the prefix and the message between markers, scrubbed");
    assert.ok(!out.message.includes("\n") && !/\n\s+at\s/.test(out.message), "no stack frames appended to the caught message");
    const uncaught = answerOf(results.at(-1) ?? "");
    assert.equal(uncaught, `Error: ${expected}`, "the model sees a throwing page tool's legacy Error shape with the same scrubbed sentence");

    assert.equal(w.asks.length, 2, "both calls raised a page-tool ask");
    for (const ask of w.asks) {
        const settled = await w.askSettled(ask.id, 4000);
        assert.ok(settled?.outcome, "each ask outcome is recorded");
        const outcomeText = JSON.stringify(settled.outcome);
        assert.match(outcomeText, /BOOM|err|fail/i, `the outcome records the failure: ${outcomeText}`);
        assert.ok(!outcomeText.includes(REG), "the ask outcome leaks the registered value");
        assert.ok(!outcomeText.includes(API_KEY), "the ask outcome leaks the API key");
    }

    const log = await w.log();
    const wire = log.filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool");
    assert.equal(wire.length, 2, "the execution log records both failed calls");
    for (const rec of wire) assert.equal(rec.detail?.failed, true, "the record marks the call failed");

    const fakeScan = new RegExp(`RDCT[A-Za-z0-9]{4,}`);
    for (const [label, text] of [
        ["caught error", JSON.stringify(out)],
        ["model tool result", uncaught],
        ["execution log", JSON.stringify(log)],
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["debug events", JSON.stringify(w.debugEvents)],
        ["storage", JSON.stringify(storageOf(w))],
    ]) {
        assert.ok(!text.includes(REG), `${label} leaks the registered value`);
        assert.ok(!text.includes(API_KEY), `${label} leaks the API key`);
        assert.ok(!fakeScan.test(text), `${label} leaks a fake value`);
    }
    assert.ok(!FAKE_SHAPE.test(mark) && !/RDCT/.test(mark), "control: the marker is not itself fake-shaped");
});

// --- a run that never answers (row 19) ---

test("row 19: a handler that never answers ends at the backstop with its fixed timeout sentence, settles the ask, and a late answer afterwards has no effect", T, async () => {
    const name = `slow_${gen(6)}`;
    const LATE = marker("LATE");
    const w = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})` }))],
        decide: () => true,
    });
    const page = w.join(7);
    const seen = capturePageMessages(page);
    const backstopOf = holdBackstop(page);
    await offerInPage(page, [{ name, description: "d", body: `await new Promise((r) => { globalThis.__lateResolve = r; }); return ${JSON.stringify(LATE)};` }]);
    const hash = await w.startHeld({ maxSteps: 4 });
    const c0 = w.chatCount();
    w.gates.splice(0).forEach((f) => f());
    const runMsg = await until(() => seen.find((m) => m?.type === "PAGE_TOOL_RUN" && m.name === name), 4000);
    assert.ok(runMsg?.callId, "the call reached the page");
    const backstop = backstopOf();
    assert.equal(typeof backstop, "function", "the content script armed its backstop timer");
    assert.ok(await until(() => w.asks.length === 1, 2000), "the page-tool ask was raised");

    backstop();
    assert.ok(await until(() => w.chatCount() > c0 && w.state.gates.length >= 1, 4000), "the call ended and the run reached its next model call without waiting for the page");
    const beforeLate = {
        bodies: w.chatCount(),
        sends: w.state.toolSends.length,
        wire: (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").length,
    };
    assert.equal(beforeLate.wire, 1, "the timed-out call has one wire/page-tool record");
    page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: LATE } });
    await flush(8);
    assert.equal(w.chatCount(), beforeLate.bodies, "a late answer after the backstop adds no model call");
    assert.equal(w.state.toolSends.length, beforeLate.sends, "a late answer sends no page message");
    assert.equal((await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").length, beforeLate.wire, "a late answer adds no log record");

    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 4000), "the run ended");
    await flush(12);
    const out = answerOf(toolMessages(w).at(-1));
    assert.ok(isErr(out.call), "the cell sees the failure: " + JSON.stringify(out));
    const expected = `ml.dynamicTools: ${pageToolLabel(name)}: ${TIMEOUT_PART}${name}" (timed out). It may be mid-navigation. Re-check the page (look / pageInfo) and retry, or navigate to a different page.`;
    assert.equal(out.call.message, expected, "the call's fixed timeout sentence");

    const settled = await w.askSettled(w.asks[0].id, 4000);
    assert.ok(settled?.outcome, "the timed-out ask is settled");
    const outcomeText = JSON.stringify(settled.outcome);
    assert.match(outcomeText, /didn't respond|timed out|err|fail/i, `the outcome records the timeout: ${outcomeText}`);
    assert.ok(!outcomeText.includes(LATE), "the outcome records no late answer");

    const recs = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool");
    assert.equal(recs.length, 1, "one wire/page-tool record");
    assert.equal(recs[0].detail?.failed, true, "the record marks the timed-out call failed");

    // Resolving the page handler after the run ended still changes nothing.
    page.context.__lateResolve?.();
    await flush(12);
    assert.equal(w.chatCount(), beforeLate.bodies, "resolving the old handler adds no model call");
    assert.equal((await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool").length, 1, "resolving the old handler adds no log record");
    for (const [label, text] of [
        ["tool messages", JSON.stringify(toolMessages(w))],
        ["execution log", JSON.stringify(await w.log())],
        ["bodies", JSON.stringify(w.state.bodies)],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) assert.ok(!text.includes(LATE), `${label} carries the late answer`);
});

// --- a run returning a huge string (row 20) ---

test("row 20: a huge answer is cut at the cap, a whitespace-split registered value inside the kept part is scrubbed, and the tail is nowhere raw", T, async () => {
    const name = `big_${gen(6)}`;
    const REG = `AKR_${gen(22)}`;
    const spaced = [...REG].join(" ");
    const TAIL = marker("TAIL");
    const payload = "A".repeat(100) + spaced + "B".repeat(UI_OUT_CAP + 2000) + TAIL;
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: REG }] },
        script: [execIso(`(async () => { return await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(payload)};` }]);
    const { results } = await runToEnd(w);
    assert.equal(results.length, 1, "the call's model text is only its return value");
    const text = answerOf(results[0]);
    const m = /^(.*)… \[first (\d+) of (\d+) chars\]$/s.exec(text);
    assert.ok(m, `the clipped answer carries clipOut's note: ${JSON.stringify(String(text).slice(-80))}`);
    const [, kept, firstS, totalS] = m;
    const first = Number(firstS);
    const total = Number(totalS);
    assert.ok(first > 0 && first <= UI_OUT_CAP, `kept count ${first} is within the top-level cap ${UI_OUT_CAP}`);
    assert.equal(total, payload.length, "the total count is the whole raw answer's length");
    assert.ok(kept.includes("[REDACTED:ACME_TOKEN]"), "the whitespace-split registered value inside the kept part is scrubbed");
    assert.ok(!kept.includes(REG), "the contiguous registered value is absent from the kept text");
    assert.ok(!kept.includes(spaced), "the whitespace-split registered value is absent from the kept text");
    assert.ok(!text.includes(TAIL), "the tail is absent from the model text");

    const fakeScan = new RegExp(`RDCT[A-Za-z0-9]{4,}`);
    for (const [label, body] of [
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["execution log", JSON.stringify(await w.log())],
        ["storage", JSON.stringify(storageOf(w))],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) {
        assert.ok(!body.includes(TAIL), `${label} stores the tail past the cap`);
        assert.ok(!body.includes(REG), `${label} stores the registered value`);
        assert.ok(!body.includes(spaced), `${label} stores the whitespace-split registered value`);
        assert.ok(!fakeScan.test(body), `${label} carries a fake value`);
    }
});

// --- answers twice, unknown call id, after the backstop (row 21) ---

test("row 21: the first valid answer wins; a second answer, an unknown call id's answer and an already-settled call id's answer have no effect", T, async () => {
    const name = `race_${gen(6)}`;
    const FIRST = `F_${gen(14)}`;
    const SECOND = `S2_${gen(14)}`;
    const SECOND2 = `S3_${gen(14)}`;
    const UNKNOWN = `U_${gen(14)}`;
    const STALE = `X_${gen(14)}`;
    let page;
    let seen = [];
    let invocation = 0;
    const runIds = [];
    const w = isoWorld({
        local: { ml_policies_global: [allowAll()] },
        script: [execIso(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
        }))],
        decide: () => true,
        onToolCall: async (tabId, raw) => {
            const msg = plain(raw);
            const p = msg.payload ?? {};
            if (msg.type !== "RUN_TOOL_IN_PAGE" || p.offered !== true || p.name !== name) return undefined;
            const n = invocation++;
            const from = seen.length;
            const respP = page.fireRuntimeMessage(plain(msg), {});
            const runMsg = await until(() => seen.slice(from).find((x) => x?.type === "PAGE_TOOL_RUN" && x.name === name), 3000);
            assert.ok(runMsg?.callId, "the content script sent a PAGE_TOOL_RUN");
            runIds.push(runMsg.callId);
            if (n === 0) {
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: FIRST } });
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: SECOND } });
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: `unknown-${gen(10)}`, envelope: { result: UNKNOWN } });
            } else {
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: `unknown-${gen(10)}`, envelope: { result: UNKNOWN } });
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runIds[0], envelope: { result: STALE } });
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: SECOND2 } });
            }
            const ans = await respP;
            await flush(6);
            return plain(ans);
        },
    });
    page = w.join(7);
    seen = capturePageMessages(page);
    await offerInPage(page, [{ name, description: "d", body: `await new Promise(() => {}); return "REAL";` }]);
    const { hash, results } = await runToEnd(w);

    const out = answerOf(results.at(-1));
    assert.equal(out.call1?.ok, FIRST, `the first valid answer reaches the call: ${JSON.stringify(out)}`);
    assert.equal(out.call2?.ok, SECOND2, "the second call's first valid answer reaches it");
    const json = JSON.stringify(out);
    assert.ok(!json.includes(SECOND), "the second answer to the same call id never reaches the model");
    assert.ok(!json.includes(UNKNOWN), "an unknown call id's answer never reaches the model");
    assert.ok(!json.includes(STALE), "an already-settled call id's answer never reaches the model");
    assert.equal(json.split(FIRST).length - 1, 1, "the first answer appears once");
    assert.equal(json.split(SECOND2).length - 1, 1, "the second call's answer appears once");
    assert.equal(w.asks.length, 0, "the allow policy raised no ask");
    const wire = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool");
    assert.equal(wire.length, 2, "one wire/page-tool record per call, none for the ignored answers");
    for (const [label, text] of [
        ["execution log", JSON.stringify(await w.log())],
        ["bodies", JSON.stringify(w.state.bodies)],
        ["storage", JSON.stringify(storageOf(w))],
    ]) {
        assert.ok(!text.includes(SECOND), `${label} carries the ignored second answer`);
        assert.ok(!text.includes(UNKNOWN), `${label} carries the unknown call id's answer`);
        assert.ok(!text.includes(STALE), `${label} carries the stale call id's answer`);
    }
});

test("row 21: an answer arriving after the backstop is ignored and resolves no later call", T, async () => {
    const name = `late_${gen(6)}`;
    const LATE = marker("LATE");
    const NEXT = marker("NEXT");
    let page;
    const seen = [];
    let invocation = 0;
    const runIds = [];
    let w;
    w = isoWorld({
        local: { ml_policies_global: [allowAll()] },
        script: [execIso(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
        }))],
        decide: () => true,
        onToolCall: async (tabId, raw) => {
            const msg = plain(raw);
            const p = msg.payload ?? {};
            if (msg.type !== "RUN_TOOL_IN_PAGE" || p.offered !== true || p.name !== name) return undefined;
            const n = invocation++;
            const from = seen.length;
            const respP = page.fireRuntimeMessage(plain(msg), {});
            const runMsg = await until(() => seen.slice(from).find((x) => x?.type === "PAGE_TOOL_RUN" && x.name === name), 3000);
            assert.ok(runMsg?.callId, "the content script sent a PAGE_TOOL_RUN");
            runIds.push(runMsg.callId);
            if (n === 0) {
                // Let the backstop fire first; then send a late answer for that already-settled call id.
                await until(() => typeof w.backstop === "function", 3000);
                w.backstop();
                await flush(4);
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: LATE } });
                await flush(6);
            } else {
                page.asInjected({ type: "PAGE_TOOL_RESULT", callId: runMsg.callId, envelope: { result: NEXT } });
            }
            const ans = await respP;
            await flush(6);
            return plain(ans);
        },
    });
    page = w.join(7);
    page.fromContent((e) => seen.push(plain(e?.data)));
    const backstopOfPage = holdBackstop(page);
    await offerInPage(page, [{ name, description: "d", body: `await new Promise(() => {}); return "REAL";` }]);
    w.backstop = backstopOfPage();
    const { hash, results } = await runToEnd(w);

    const out = answerOf(results.at(-1));
    assert.ok(isErr(out.call1), `the first call ends at the backstop: ${JSON.stringify(out)}`);
    assert.equal(
        out.call1.message,
        `ml.dynamicTools: ${pageToolLabel(name)}: ${TIMEOUT_PART}${name}" (timed out). It may be mid-navigation. Re-check the page (look / pageInfo) and retry, or navigate to a different page.`,
        "the timed-out call's fixed sentence",
    );
    assert.equal(out.call2?.ok, NEXT, "the later call gets its own answer, not the stale one");
    const json = JSON.stringify(out);
    assert.ok(!json.includes(LATE), "the late answer never reaches the model");
    assert.equal(json.split(NEXT).length - 1, 1, "the later call's answer appears once");
    const wire = (await w.log()).filter((r) => r.run === hash && r.subsystem === "wire" && r.kind === "page-tool");
    assert.equal(wire.length, 2, "one wire/page-tool record per call");
    assert.equal(wire[0].detail?.failed, true, "the first record marks the timeout failed");
    for (const [label, text] of [
        ["execution log", JSON.stringify(await w.log())],
        ["bodies", JSON.stringify(w.state.bodies)],
        ["storage", JSON.stringify(storageOf(w))],
    ]) assert.ok(!text.includes(LATE), `${label} carries the late answer`);
    assert.ok(!backstopOfPage, "control: the backstop was captured and consumed");
});

// --- the answer is only the call's return value (row 22) ---

test("row 22: the answer reaches the model only as the call's return value, with no extra message, record, transcript block or raw registered value anywhere", T, async () => {
    const name = `ans_${gen(6)}`;
    const REG = `AKR_${gen(22)}`;
    const mark = marker("ANS");
    const expectedAns = `ANS_${mark} [REDACTED:ACME_TOKEN]`;
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: REG }], ml_policies_global: [allowAll()] },
        script: [execIso(`(async () => { return await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    const seen = capturePageMessages(page);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(`ANS_${mark} ${REG}`)};` }]);
    const { hash, results } = await runToEnd(w);

    assert.equal(results.length, 1, "the model received one tool message for the call");
    const modelText = answerOf(results[0]);
    assert.equal(modelText, expectedAns, "the model text is the scrubbed return value and nothing else");
    assert.ok(!modelText.includes(REG), "the model text does not carry the real registered value");

    const body = w.state.bodies.at(-1);
    const msgs = body?.messages ?? [];
    assert.equal(msgs.filter((m) => m.role === "tool").length, 1, "one tool message in the last body");
    assert.equal(msgs.filter((m) => m.role === "user").length, 1, "the answer adds no extra user message");
    assert.equal(msgs.filter((m) => m.role === "assistant").length, 1, "the answer adds no extra assistant message");
    for (const m of msgs) {
        if (m.role !== "tool") assert.ok(!String(m.content ?? "").includes(mark), `a ${m.role} message carries the answer`);
    }

    const sends = w.state.toolSends;
    assert.deepEqual([...new Set(sends.map((s) => s.msg?.type))], ["RUN_TOOL_IN_PAGE"], "the call adds no new worker-to-page message type");
    assert.equal(
        sends.filter((s) => {
            const p = plain(s.msg?.payload ?? {});
            return p.name === name && p.offered === true;
        }).length,
        1,
        "the offered call is sent once",
    );
    assert.deepEqual([...new Set(seen.map((m) => m?.type))], ["PAGE_TOOL_RUN"], "the page channel carries only PAGE_TOOL_RUN for the call");

    const fakeScan = new RegExp(`RDCT[A-Za-z0-9]{4,}`);
    const pageSurface = [
        ["page channel", JSON.stringify(seen)],
        ["window posts", JSON.stringify(page.windowPosts ?? [])],
        ["dispatched events", JSON.stringify(page.dispatchedEvents ?? [])],
    ];
    for (const [label, text] of pageSurface) {
        assert.ok(!text.includes(mark), `${label} carries the answer`);
        assert.ok(!text.includes(REG), `${label} carries the registered value`);
        assert.ok(!fakeScan.test(text), `${label} carries a fake value`);
    }
    for (const [label, text] of [
        ["session port", JSON.stringify(w.port.messages ?? [])],
        ["execution log", JSON.stringify(await w.log())],
        ["debug events", JSON.stringify(w.debugEvents)],
        ["model bodies", JSON.stringify(w.state.bodies)],
    ]) {
        assert.ok(!text.includes(REG), `${label} carries the registered value`);
        assert.ok(!fakeScan.test(text), `${label} carries a fake value`);
    }
    assert.ok(!JSON.stringify(w.port.messages ?? []).includes(mark), "the session port carries the answer");

    const st = storageOf(w);
    const keys = [...Object.keys(st.local), ...Object.keys(st.session ?? {})];
    for (const k of keys) {
        assert.ok(!k.includes(mark), "a storage key names the answer");
        assert.ok(!k.includes(REG), "a storage key names the registered value");
    }
    const stored = JSON.stringify(st);
    assert.ok(!stored.includes(REG), "storage carries the registered value");
    assert.ok(!fakeScan.test(stored), "storage carries a fake value");

    // Exports carry only what the model saw: the scrubbed return value, never the registered value.
    const s = {
        hash, kind: "agent", model: "default-model", tag: "session", createdTs: 1, lastTs: 2, status: "ok",
        turns: [], task: "plot the fares", answers: [{ text: "done", ts: 9, atStep: 1, status: "ok" }],
        steps: [{ step: 1, seq: 1, tool: "exec", arguments: { js: "await ml.dynamicTools" }, result: modelText }],
    };
    const exported = [
        ["sessionToJson", JSON.stringify(sessionToJson(s))],
        ["serializeSessionJson", serializeSessionJson(s)],
        ["serializeSession", serializeSession(s).md],
    ];
    for (const [label, text] of exported) {
        assert.ok(!text.includes(REG), `${label} carries the registered value`);
        assert.ok(!fakeScan.test(text), `${label} carries a fake value`);
        assert.ok(text.includes("[REDACTED:ACME_TOKEN]"), `${label} lost the scrubbed form the model read`);
    }
});
