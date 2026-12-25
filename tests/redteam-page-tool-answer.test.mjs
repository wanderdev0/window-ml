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
import { PAGE_REFUSAL, pageAnswerCut, pageToolLabel } from "../src/sw/page-tool-text.ts";
import { UI_OUT_CAP } from "../src/contract/contract-chat.ts";
import { OUTPUT_CAP } from "../src/contract/contract-pointers.ts";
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
    let armed = true;
    page.context.setTimeout = (fn, ms, ...rest) => {
        if (ms === 120000 && armed) {
            armed = false;
            backstop = () => { backstop = null; fn(); };
            return 0;
        }
        return origSet(fn, ms, ...rest);
    };
    page.context.clearTimeout = (id) => {
        if (id === 0) return;
        return origClear(id);
    };
    return () => backstop;
}

/** Split a cell's returned text into the exec's own clip note and the cut lines after it. */
function ownClip(text) {
    const m = /^([\s\S]*)… \[first (\d+) of (\d+) chars\]\n\n\(([^\n]+)\)$/.exec(String(text));
    return m ? { head: m[1], first: Number(m[2]), total: Number(m[3]), cutLine: m[4] } : null;
}

/** The storage a restarted worker reads, minus the test's own `ml_secret_registry` setup entry. `expected` is the
 *  setup entry the test wrote (or undefined when it wrote none), asserted before stripping so a product write into
 *  that key cannot hide under the test's own entry; the setup entry is accepted as written or in its encrypted form. */
function storageNoSetup(w, expected) {
    const raw = storageOf(w).local;
    if (expected === undefined) {
        assert.ok(!Object.hasOwn(raw, "ml_secret_registry"), `the stripped key was written by the product: ${JSON.stringify(raw.ml_secret_registry)}`);
    } else {
        const got = raw.ml_secret_registry;
        const sealed = got && typeof got === "object" && !Array.isArray(got) && got.v === 2 && Array.isArray(got.entries)
            && Object.keys(got).length === 2
            && got.entries.every((e) => e && typeof e === "object" && !Array.isArray(e)
                && [...Object.keys(e)].sort().join(",") === "data,iv,keyId,name,purpose,v");
        if (sealed) {
            assert.deepEqual(got.entries.map((e) => e.name), expected.map((e) => e.name), "the encrypted ml_secret_registry holds exactly the test's setup names");
            const text = JSON.stringify(got);
            for (const e of expected) assert.ok(!text.includes(e.value), `the encrypted ml_secret_registry carries the plain value of ${e.name}`);
        } else {
            assert.deepEqual(got, expected, "the stripped ml_secret_registry is exactly the test's setup entry");
        }
    }
    const { ml_secret_registry: _setup, ...local } = raw;
    return { local, session: storageOf(w).session };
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
    assert.ok(uncaught.includes(`Error: ${expected}`), `the model sees a throwing page tool's legacy Error shape inside the exec's uncaught wrapper: ${JSON.stringify(uncaught)}`);
    assert.equal(uncaught, `Error: The exec threw: Error: ${expected}`, "the uncaught throw is the exec's wrapper around the legacy Error shape with the same scrubbed sentence");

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
        ["storage", JSON.stringify(storageNoSetup(w, [{ name: "ACME_TOKEN", value: REG }]))],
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
    const own = ownClip(text);
    assert.ok(own, `the clipped answer carries clipOut's own note then the cut line: ${JSON.stringify(String(text).slice(-160))}`);
    const keptLen = UI_OUT_CAP - spaced.length + "[REDACTED:ACME_TOKEN]".length;
    const innerNote = pageAnswerCut(payload.length, keptLen);
    assert.equal(own.first, OUTPUT_CAP.exec.default, `the exec's own note counts the first ${OUTPUT_CAP.exec.default} chars of the string the code returned`);
    assert.equal(own.total, keptLen + innerNote.length, "the exec's own total is the masked page answer with its inner cut note");
    assert.equal(own.cutLine, `${pageToolLabel(name)} answered ${payload.length} chars; this code received its start, cut to ${keptLen}.`, "the cut line follows the exec's own clip note with the page's own figures");
    assert.ok(own.head.includes("[REDACTED:ACME_TOKEN]"), "the whitespace-split registered value inside the kept part is scrubbed");
    assert.ok(!own.head.includes(REG), "the contiguous registered value is absent from the kept text");
    assert.ok(!own.head.includes(spaced), "the whitespace-split registered value is absent from the kept text");
    assert.ok(!text.includes(TAIL), "the tail is absent from the model text");

    const fakeScan = new RegExp(`RDCT[A-Za-z0-9]{4,}`);
    for (const [label, body] of [
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["execution log", JSON.stringify(await w.log())],
        ["storage", JSON.stringify(storageNoSetup(w, [{ name: "ACME_TOKEN", value: REG }]))],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) {
        assert.ok(!body.includes(TAIL), `${label} stores the tail past the cap`);
        assert.ok(!body.includes(REG), `${label} stores the registered value`);
        assert.ok(!body.includes(spaced), `${label} stores the whitespace-split registered value`);
        assert.ok(!fakeScan.test(body), `${label} carries a fake value`);
    }
});

// --- row 20: the cut line's other forms (threw, three lines and a count, masking that grows past the cap) ---

test("row 20: a huge thrown answer is cut at the cap and its cut line says threw", T, async () => {
    const name = `bigerr_${gen(6)}`;
    const TAIL = marker("ETAIL");
    const msg = "E".repeat(UI_OUT_CAP + 7) + TAIL;
    const first = UI_OUT_CAP;
    const total = msg.length;
    const innerNote = pageAnswerCut(total, first);
    const why = `${"E".repeat(first)}${innerNote}`;
    const expectedMsg = `ml.dynamicTools: ${pageToolLabel(name)}: ${why}`;
    const w = isoWorld({
        script: [execIso(jsonScript(`
            const out = {};
            try { await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); out.ok = true; }
            catch (e) {
                out.code = e && e.code !== undefined ? String(e.code) : null;
                out.eq = e && e.message === ${JSON.stringify(expectedMsg)};
                out.len = e && e.message ? e.message.length : null;
                out.stack = e && e.message ? /\\n\\s+at\\s/.test(e.message) : null;
            }
            return JSON.stringify(out);
        `))],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `throw new Error(${JSON.stringify(msg)});` }]);
    const { results } = await runToEnd(w);
    const text = answerOf(results[0]);
    const at = text.indexOf("\n\n(");
    assert.ok(at > 0, `the cell result carries the cut line after it: ${JSON.stringify(String(text).slice(-120))}`);
    const out = JSON.parse(text.slice(0, at));
    assert.equal(out.code, "Failed", "the throwing call fails");
    assert.equal(out.eq, true, "the caught error is the prefix and the clipped thrown message");
    assert.equal(out.len, expectedMsg.length, "the caught message's length is the prefix, the capped start and the clip note");
    assert.equal(out.stack, false, "no stack frames appended to the thrown message");
    assert.equal(text.slice(at), `\n\n(${pageToolLabel(name)} threw ${total} chars; this code received its start, cut to ${first}.)`, "the cut line says threw with the page's own figures");
    for (const [label, body] of [
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["execution log", JSON.stringify(await w.log())],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) assert.ok(!body.includes(TAIL), `${label} carries the tail of the thrown message`);
});

test("row 20: only the first three cut answers are named and the rest counted, plural and singular", T, async () => {
    for (const [count, moreLine] of [
        [5, "(2 more page tool answers were cut the same way.)"],
        [4, "(1 more page tool answer was cut the same way.)"],
    ]) {
        const names = Array.from({ length: count }, (_, i) => `many${i}_${gen(6)}`);
        const payload = "X".repeat(UI_OUT_CAP + 1);
        const w = isoWorld({
            script: [execIso(jsonScript(`
                const out = [];
                for (const n of ${JSON.stringify(names)}) {
                    try { const v = await ml.dynamicTools["@page"][n]({}); out.push(typeof v === "string" && v.length > 0); }
                    catch (e) { out.push(String(e && e.message)); }
                }
                return JSON.stringify(out);
            `))],
            decide: () => true,
        });
        const page = w.join(7);
        await offerInPage(page, names.map((n) => ({ name: n, description: "d", body: `return ${JSON.stringify(payload)};` })));
        const { results } = await runToEnd(w);
        const text = answerOf(results[0]);
        const lines = names.slice(0, 3).map((n) => `(${pageToolLabel(n)} answered ${payload.length} chars; this code received its start, cut to ${UI_OUT_CAP}.)`);
        assert.equal(
            text,
            `${JSON.stringify(names.map(() => true))}\n\n${[...lines, moreLine].join("\n")}`,
            `${count} cut answers: the first three in call order, then the count line`,
        );
    }
});

test("row 20: a cut answer's figures are the worker's own, and a second cut holds masked text to the cap", T, async () => {
    const name = `grow_${gen(6)}`;
    const value = "SEKRET99";
    const times = 50;
    const payload = value.repeat(times) + "B".repeat(UI_OUT_CAP + 1 - value.length * times);
    const MARK = "[REDACTED:ACME_TOKEN]";
    const received = UI_OUT_CAP;
    assert.ok(received < payload.length, `control: the payload ${payload.length} is over the cap ${UI_OUT_CAP}`);
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value }] },
        script: [execIso(`(async () => { return await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(payload)};` }]);
    const { results } = await runToEnd(w);
    const text = answerOf(results[0]);
    const own = ownClip(text);
    assert.ok(own, `the clipped answer carries the exec's note then the cut line: ${JSON.stringify(String(text).slice(-160))}`);
    const innerNote = pageAnswerCut(payload.length, received);
    assert.equal(innerNote, "… [start only: cut from 12001 to 12000 chars]", "the inner note is the page-answer cut sentence with the page's raw length and the masked start");
    assert.equal(own.first, OUTPUT_CAP.exec.default, `the exec's own note counts the first ${OUTPUT_CAP.exec.default} chars of the string the code returned`);
    assert.equal(own.total, received + innerNote.length, "the exec's own total is the masked page answer with its inner cut note");
    assert.equal(own.cutLine, `${pageToolLabel(name)} answered ${payload.length} chars; this code received its start, cut to ${received}.`, "the cut line's received count is the post-mask length held to the cap");
    assert.ok(own.head.includes(MARK), "the kept start carries the markers");
    assert.ok(!own.head.includes(value), "the registered value is absent from the kept start");
    assert.ok(!text.includes(value), "the registered value is absent from the model text");
    for (const [label, body] of [
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["execution log", JSON.stringify(await w.log())],
        ["storage", JSON.stringify(storageNoSetup(w, [{ name: "ACME_TOKEN", value }]))],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) assert.ok(!body.includes(value), `${label} carries the registered value`);
});

// --- row 20: a registered value straddling the cut point is dropped whole, and its marker is never printed ---

test("row 20: a value crossing the cut point is left out whole, kept text ends before it, and no part of value or marker reaches the model", T, async () => {
    const name = `straddle_${gen(6)}`;
    const VALUE = "918273645501";
    const filler = "Q".repeat(UI_OUT_CAP - 4);
    const valueStart = filler.length;
    const tail = "Z".repeat(1000);
    const tailMark = "Z".repeat(32);
    const payload = filler + VALUE + tail;
    const M = payload.length;
    const N = valueStart;
    assert.equal(N, UI_OUT_CAP - 4, "the value starts four characters before the cap, so the cut crosses it");
    assert.ok(M > UI_OUT_CAP, "the payload is past the cap");
    const w = isoWorld({
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: VALUE }] },
        script: [execIso(`(async () => {
            // The value is built from code units so the exec script itself (which the model's transcript carries) does
            // not spell the registered value.
            const V = String.fromCharCode(${[...VALUE].map((c) => c.charCodeAt(0)).join(", ")});
            const res = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({});
            const noteAt = res.indexOf("… [start only:");
            const kept = noteAt >= 0 ? res.slice(0, noteAt) : res;
            const note = noteAt >= 0 ? res.slice(noteAt) : "";
            const parts = [];
            for (let i = 0; i + 4 <= V.length; i++) parts.push(V.slice(i, i + 4));
            return JSON.stringify({
                keptLen: kept.length,
                keptAllQ: /^Q+$/.test(kept),
                keptDigits: /[0-9]/.test(kept),
                note,
                hasValue: res.includes(V),
                valueParts: parts.filter((p) => res.includes(p)),
                hasMarker: /REDACTED|ACME_TOKEN/.test(res),
                resLen: res.length,
            });
        })()`)],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(payload)};` }]);
    const { results } = await runToEnd(w);
    const text = answerOf(results[0]);
    const at = text.indexOf("\n\n(");
    assert.ok(at > 0, `the cell result carries the cut line after it: ${JSON.stringify(String(text).slice(-120))}`);
    const out = JSON.parse(text.slice(0, at));
    const innerNote = pageAnswerCut(M, N);
    assert.equal(out.keptLen, N, "the kept text ends where the crossing value starts");
    assert.equal(out.keptAllQ, true, "the kept text is all filler before the value");
    assert.equal(out.keptDigits, false, "no part of the all-digit value is in the kept text");
    assert.equal(out.note, innerNote, "the inner note names the raw length and the kept length");
    assert.equal(out.hasValue, false, "the full value is absent from the code-held text");
    assert.deepEqual(out.valueParts, [], "no four-character part of the value is in the code-held text");
    assert.equal(out.hasMarker, false, "no part of the redaction marker is printed for a dropped value");
    assert.equal(out.resLen, N + innerNote.length, "the code receives the kept filler followed by the inner note");
    assert.equal(text.slice(at), `\n\n(${pageToolLabel(name)} answered ${M} chars; this code received its start, cut to ${N}.)`, "the cut line names the raw length and the kept length");
    for (const [label, body] of [
        ["model bodies", JSON.stringify(w.state.bodies)],
        ["execution log", JSON.stringify(await w.log())],
        ["storage", JSON.stringify(storageNoSetup(w, [{ name: "ACME_TOKEN", value: VALUE }]))],
        ["debug events", JSON.stringify(w.debugEvents)],
    ]) {
        assert.ok(!body.includes(VALUE), `${label} carries the registered value`);
        assert.ok(!body.includes(tailMark), `${label} carries the tail`);
        assert.ok(!/REDACTED:ACME_TOKEN/.test(body), `${label} carries the redaction marker`);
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
        ["storage", JSON.stringify(storageNoSetup(w))],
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
                await until(() => typeof backstopOf() === "function", 3000);
                const b = backstopOf();
                assert.equal(typeof b, "function", "the content script armed its backstop timer before the call was answered");
                b();
                assert.equal(backstopOf(), null, "the backstop was consumed when it fired");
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
    const backstopOf = holdBackstop(page);
    await offerInPage(page, [{ name, description: "d", body: `await new Promise(() => {}); return "REAL";` }]);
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
        ["storage", JSON.stringify(storageNoSetup(w))],
    ]) assert.ok(!text.includes(LATE), `${label} carries the late answer`);
    assert.equal(backstopOf(), null, "control: the backstop was captured and consumed");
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
    // Capture starts before offerInPage so any answer or registered value reaching the page during the offer is scanned;
    // the offer's own OFFER_TOOLS_RESPONSE ack (offered count only, no tool text) is filtered out by type below.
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
    const callSeen = seen.filter((m) => m?.type !== "OFFER_TOOLS_RESPONSE");
    assert.deepEqual([...new Set(callSeen.map((m) => m?.type))], ["PAGE_TOOL_RUN"], "the page channel carries only PAGE_TOOL_RUN for the call, besides the offer's own ack");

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

    const st = storageNoSetup(w, [{ name: "ACME_TOKEN", value: REG }]);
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
