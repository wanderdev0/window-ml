// redteam-page-tool-reach.test.mjs — ADVERSARIAL slice D, who reaches a page-offered tool and in what order
// (docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under @page", rows 6, 9, 10, 11, 13, 14, 15, 16):
//   - a detached exec cell is refused before the policy, any ask, a tab re-read or a send, and keeps pageTools;
//   - a same-origin reload after assembly, a navigation to another approved origin during a held send, re-offers,
//     refused offers, a clear and a model exec's ml.offerTools all refuse, run no handler and drop pageTools;
//   - the route order holds by observation: unknown name before any read; privacy/de-approval before ask; policy deny
//     before ask; the second privacy/de-approval check after approval;
//   - privacy keeps pageTools and a later uncover works; de-approval, an origin change and an offer change drop it;
//   - a deny gives policyRefusal unchanged; an allow raises no card, re-reads the tab and sends facts.args; the ask's
//     why equals facts.why;
//   - the page receives exactly the faked args on the asked and allow paths, {} with no args, and unshowable args are
//     refused before the policy (an allow included) with the imported sentence;
//   - an isolated exec's result is withheld when its run was covered at any moment while it ran, and the model reads
//     the fixed text; the cell's own record stays in the world.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    isoWorld, offerInPage, offerRawInPage, rawOffer, execIso, execIsoArgs, execPage, runToEnd, answerOf, ptCalls,
    probeScript, isErr, msgOf, toolMessages, capturePageMessages, plain, gen, marker, until, flush, sleep,
    SITE, OTHER, SITE_ORIGIN, OTHER_ORIGIN, fullTool, shellOn, jsonScript, policyRec, API_KEY,
} from "./redteam-page-tool-harness.mjs";
import { PAGE_BUNDLE, PAGE_REFUSAL, pageToolLabel } from "../src/sw/page-tool-text.ts";
import { PAGE_ASK_KIND } from "../src/page-ask.ts";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";
import { policyRefusal } from "../src/policy-refusal.ts";
import { FAKE_SHAPE } from "../src/secret-fake.ts";

const T = { timeout: 90000 };
const offeredSends = (w, name) => w.state.toolSends.filter((s) => {
    const p = plain(s.msg?.payload ?? {});
    return s.msg?.type === "RUN_TOOL_IN_PAGE" && p.offered === true && (name === undefined || p.name === name);
});
const askAt = (w, rec) => w.lastEvent(rec.runId, rec.seq)?.asks?.find((a) => a.id === rec.id) ?? null;
const coverTab = async (w, tabs) => { w.bg.setLocal({ privacyMode: { all: false, tabs, urls: {}, pending: [] } }); await flush(12); };
/** Wait for the isolated exec's vm context to expose the deferred hook `key` and return that context. */
const isoHook = (w, key, ms = 4000) => until(() => {
    for (const ctx of w.isoContexts.values()) if (typeof ctx[key] === "function") return ctx;
    return null;
}, ms);

// --- B. Who reaches the surface: detached, reload, navigation, re-offer ---

test("row 6: a detached exec cell's call is refused before the policy, any ask, a tab re-read or a send, and the run keeps pageTools", T, async () => {
    const name = `pt_${gen(6)}`; const mark = marker("DET");
    const deny = policyRec({ effect: "deny", source: "(c) => true", label: "deny-all-pages" });
    const js = jsonScript(`
        await new Promise((r) => setTimeout(r, 150));
        const out = {};
        try { out.call = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 }); }
        catch (e) { out.err = [e && e.code, e && e.message]; }
        return JSON.stringify(out);
    `);
    const w = isoWorld({
        script: [execIsoArgs(js, { expect_ms: 20 }), execIso(probeScript({ listing: `ml.dynamicTools(${JSON.stringify(PAGE_BUNDLE)})` }))],
        local: { ml_policies_global: [deny] }, decide: () => true,
    });
    w.bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    const page = w.join(7);
    assert.equal((await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]))?.offered, 1);
    const frameCalls = [];
    const wn = w.bg.context.chrome.webNavigation;
    const origGetFrame = wn.getFrame;
    wn.getFrame = async (...a) => { frameCalls.push(a[0]?.frameId); return origGetFrame.apply(wn, a); };
    const hash = await w.startHeld();
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "control: assembly held the page's tool");
    const framesAfterAssembly = frameCalls.length;
    w.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.gates.length >= 1, 6000), "the exec detached and the next model call is held");
    await sleep(700);
    assert.equal(frameCalls.length, framesAfterAssembly, "the detached call re-read the tab's frame");
    assert.deepEqual(w.asks, [], "the detached call raised an ask");
    assert.equal(offeredSends(w).length, 0, "the detached call sent RUN_TOOL_IN_PAGE to the page");
    assert.equal(ptCalls(page).length, 0, "a page handler ran from the detached cell");
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "the detached refusal dropped the run's pageTools");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "the run ends");
    await flush(12);
    const body = w.state.bodies.at(-1);
    const taskMsg = (body?.messages ?? []).map((m) => String(m.content ?? "")).find((c) => c.startsWith("[task "));
    assert.ok(taskMsg, "the detached task's result reached the next model call");
    const taskJson = JSON.parse(taskMsg.slice(taskMsg.indexOf("{"), taskMsg.lastIndexOf("}") + 1));
    assert.equal(taskJson.err?.[0], "Denied", `the detached call was not a Denied error: ${JSON.stringify(taskMsg)}`);
    assert.equal(taskJson.err?.[1], PAGE_REFUSAL.detached(name), `the detached call got the detached refusal: ${JSON.stringify(taskMsg)}`);
    assert.ok(!taskMsg.includes("deny-all-pages"), "the detached call consulted the policy");
    assert.ok(taskMsg.includes('"err"'), `the detached script reported a call error, not a result: ${JSON.stringify(taskMsg)}`);
    assert.equal(ptCalls(page).length, 0, "a page handler ran from the detached cell");
    const out = answerOf(toolMessages(w).at(-1) ?? "");
    assert.ok(!isErr(out.listing), `the listing after the detached refusal was refused: ${JSON.stringify(out.listing)}`);
    assert.ok(String(out.listing.ok).includes(name), "the listing after the detached refusal does not name the held tool");
    assert.equal(offeredSends(w).length, 0, "the detached refusal's listing sent to the page");
    assert.ok(!JSON.stringify(out).includes(mark), "page text reached the model");
});

test("row 9: a same-origin reload after assembly refuses with offerChanged, runs nothing, drops pageTools, and a later call keeps the cause", T, async () => {
    const name = `pt_${gen(6)}`; const oldMark = marker("OLD"); const newMark = marker("NEW");
    const w = isoWorld({
        script: [execIsoArgs(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            listing: `ml.dynamicTools(${JSON.stringify(PAGE_BUNDLE)})`,
        }), { maxChars: 8000, maxCharsReason: "red-team: the whole probe record" })],
        decide: () => true,
    });
    const p1 = w.join(7);
    assert.equal((await offerInPage(p1, [{ name, description: "d", body: `return ${JSON.stringify(oldMark)};` }]))?.offered, 1);
    const hash = await w.startHeld();
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "control: assembly held the tool");
    w.bg.commit(7, { documentId: "doc-7b", url: SITE });
    const p2 = w.join(7, { documentId: "doc-7b" });
    assert.equal((await offerInPage(p2, [{ name, description: "d", body: `return ${JSON.stringify(newMark)};` }]))?.offered, 1);
    await w.advance(1);
    assert.equal(w.pageToolsOf(hash), null, "the refusal did not drop pageTools mid-run");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "the run ends");
    await flush(12);
    const out = answerOf(toolMessages(w).at(-1) ?? "");
    for (const k of ["call1", "call2"]) {
        assert.ok(isErr(out[k]), `${k} did not refuse: ${JSON.stringify(out[k])}`);
        assert.equal(out[k].message, PAGE_REFUSAL.offerChanged(name), `${k} refusal sentence`);
    }
    assert.ok(isErr(out.listing), `listing did not refuse: ${JSON.stringify(out.listing)}`);
    assert.equal(out.listing.message, PAGE_REFUSAL.offerChanged(undefined), "listing refusal sentence");
    assert.ok(!JSON.stringify(out).includes(oldMark) && !JSON.stringify(out).includes(newMark), "a page result reached the model");
    assert.equal(ptCalls(p2).length, 0, "a handler ran on the reloaded document");
});

test("row 10: navigation to another approved origin during the held send refuses with originChanged, runs no new handler, drops pageTools", T, async () => {
    const name = `pt_${gen(6)}`; const oldMark = marker("OLD"); const newMark = marker("NEW");
    const w = isoWorld({
        script: [execIsoArgs(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            listing: `ml.dynamicTools(${JSON.stringify(PAGE_BUNDLE)})`,
        }), { maxChars: 8000, maxCharsReason: "red-team: the whole probe record" })],
        decide: () => true,
    });
    const p1 = w.join(7);
    assert.equal((await offerInPage(p1, [{ name, description: "d", body: `return ${JSON.stringify(oldMark)};` }]))?.offered, 1);
    let p3 = null;
    const tabs = w.bg.context.chrome.tabs;
    const origSend = tabs.sendMessage;
    let navigated = false;
    tabs.sendMessage = async (...args) => {
        const msg = plain(args[1] ?? {});
        const p = plain(msg.payload ?? {});
        if (!navigated && msg.type === "RUN_TOOL_IN_PAGE" && p.offered === true && p.name === name) {
            navigated = true;
            w.bg.commit(7, { documentId: "doc-7c", url: OTHER });
            p3 = w.join(7, { origin: OTHER_ORIGIN, documentId: "doc-7c", tabUrl: OTHER });
            await offerInPage(p3, [{ name, description: "d", body: `return ${JSON.stringify(newMark)};` }]);
        }
        return origSend.apply(tabs, args);
    };
    const hash = await w.startHeld();
    await w.advance(1);
    assert.ok(navigated, "control: the offered send reached the wrapper");
    assert.equal(w.pageToolsOf(hash), null, "the refusal did not drop pageTools mid-run");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "the run ends");
    await flush(12);
    const out = answerOf(toolMessages(w).at(-1) ?? "");
    for (const k of ["call1", "call2"]) {
        assert.ok(isErr(out[k]), `${k} did not refuse: ${JSON.stringify(out[k])}`);
        assert.equal(out[k].message, PAGE_REFUSAL.originChanged(name, SITE_ORIGIN), `${k} refusal sentence`);
    }
    assert.ok(isErr(out.listing), `listing did not refuse: ${JSON.stringify(out.listing)}`);
    assert.equal(out.listing.message, PAGE_REFUSAL.originChanged(undefined, SITE_ORIGIN), "listing refusal sentence");
    assert.ok(!JSON.stringify(out).includes(oldMark) && !JSON.stringify(out).includes(newMark), "a page result reached the model");
    assert.equal(ptCalls(p3).length, 0, "the landed page's handler ran");
});

test("row 11: a re-offer (same names, refused, [], clear, or a model exec's ml.offerTools) refuses with offerChanged, runs nothing and drops pageTools", T, async () => {
    const variants = [
        ["re-offer same name", async (p, name, newName) => offerInPage(p, [{ name, description: "d", body: `return ${JSON.stringify(marker("RE"))};` }])],
        ["refused duplicate offer", async (p, name) => offerRawInPage(p, [{ name, capabilities: [], description: "d" }, { name, capabilities: [], description: "d" }])],
        ["empty offer []", async (p) => offerInPage(p, [])],
        ["page clear (tools null)", async (p) => rawOffer(p, null)],
    ];
    for (const [label, change] of variants) {
        const refused = label.startsWith("refused");
        const name = `pt_${gen(6)}`; const mark = marker("RE"); const newName = `pt_new_${gen(6)}`;
        const w = isoWorld({ script: [execIsoArgs(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            call2: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            callNew: `ml.dynamicTools["@page"][${JSON.stringify(newName)}]({})`,
        }), { maxChars: 8000, maxCharsReason: "red-team: the whole probe record" })], decide: () => true });
        const page = w.join(7);
        await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
        const hash = await w.startHeld();
        const changed = await change(page, name, newName);
        if (refused) {
            assert.equal(changed?.ok, false, `${label}: control — the duplicate offer was not refused: ${JSON.stringify(changed)}`);
            assert.match(changed.message, /^ml\.offerTools refused:/, `${label}: control — wrong refusal form: ${JSON.stringify(changed)}`);
        }
        await w.advance(1);
        assert.equal(w.pageToolsOf(hash), null, `${label}: the refusal did not drop pageTools mid-run`);
        w.releaseAll();
        assert.ok(await until(() => w.ended(hash), 6000), `${label}: the run ends`);
        await flush(12);
        const out = answerOf(toolMessages(w).at(-1) ?? "");
        for (const k of ["call1", "call2"]) {
            assert.ok(isErr(out[k]), `${label}: ${k} did not refuse: ${JSON.stringify(out[k])}`);
            assert.equal(out[k].message, PAGE_REFUSAL.offerChanged(name), `${label}: ${k} sentence`);
        }
        assert.ok(isErr(out.callNew), `${label}: a newly offered name was callable`);
        assert.equal(ptCalls(page).length, 0, `${label}: a handler ran`);
        assert.ok(!JSON.stringify(out).includes(mark), `${label}: page text reached the model`);
    }

    // A model exec's ml.offerTools in the main world: a re-offer like any other.
    const name = `pt_${gen(6)}`; const newName = `pt_new_${gen(6)}`; const mark = marker("RE");
    const offerStep = execPage(`return await window.ml.offerTools([{ name: ${JSON.stringify(name)}, capabilities: [], description: "d", parameters: { type: "object", properties: {} } }])`);
    const w = isoWorld({
        script: [offerStep, execIsoArgs(probeScript({
            call1: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`,
            callNew: `ml.dynamicTools["@page"][${JSON.stringify(newName)}]({})`,
        }), { maxChars: 8000, maxCharsReason: "red-team: the whole probe record" })],
        decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const hash = await w.startHeld();
    // Two steps: the first runs the model's ml.offerTools re-offer, the second runs the probe whose calls must see it.
    await w.advance(2);
    assert.equal(w.pageToolsOf(hash), null, "model re-offer: the refusal did not drop pageTools mid-run");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "model re-offer: the run ends");
    await flush(12);
    const msgs = toolMessages(w);
    const last = answerOf(msgs.at(-1) ?? "");
    assert.ok(isErr(last.call1), `model re-offer: call1 did not refuse: ${JSON.stringify(last.call1)}`);
    assert.equal(last.call1.message, PAGE_REFUSAL.offerChanged(name), "model re-offer: call1 sentence");
    assert.equal(ptCalls(page).length, 0, "model re-offer: a handler ran");
    assert.ok(!JSON.stringify(last).includes(mark), "model re-offer: page text reached the model");
    assert.ok(!JSON.stringify(last).includes(pageToolLabel(newName)), "model re-offer: a new name was named as held");
});

// --- D. Route order, policy, privacy, args ---

test("row 13: unknown name is refused before any tab read, policy judgement, ask or send; privacy and de-approval come before the ask; a policy deny comes before the ask", T, async () => {
    const name = `pt_${gen(6)}`; const unknown = `nope_${gen(6)}`;
    const deny = policyRec({ effect: "deny", source: "(c) => true", label: "deny-all-pages" });
    const w = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(unknown)}]({})` }))],
        local: { ml_policies_global: [deny] }, decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: 'return "x";' }]);
    const frameCalls = [];
    const wn = w.bg.context.chrome.webNavigation;
    const origGetFrame = wn.getFrame;
    wn.getFrame = async (...a) => { frameCalls.push(a[0]?.frameId); return origGetFrame.apply(wn, a); };
    const hash = await w.startHeld();
    const framesAfterAssembly = frameCalls.length;
    w.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the refused call returned to the model");
    assert.equal(frameCalls.length, framesAfterAssembly, "the unknown name re-read the tab's frame");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "the run ends");
    await flush(12);
    const out = answerOf(toolMessages(w).at(-1) ?? "");
    assert.ok(isErr(out.call), `unknown call did not refuse: ${JSON.stringify(out.call)}`);
    assert.equal(out.call.message, `ml.dynamicTools: ${pageToolLabel(unknown)} is not one of this run's tools`);
    assert.deepEqual(w.asks, [], "the unknown name raised an ask");
    assert.equal(offeredSends(w).length, 0, "the unknown name sent to the page");
    assert.equal(ptCalls(page).length, 0, "a handler ran");

    // privacy at call time comes before the ask (no policy here, so the default would ask). The tab is covered while
    // the exec cell is already running, right before the dynamicTools call.
    const n2 = `pt_${gen(6)}`;
    const js2 = jsonScript(`
        const out = {};
        await new Promise((r) => { globalThis.__go = r; });
        try { out.call = await ml.dynamicTools["@page"][${JSON.stringify(n2)}]({}); }
        catch (e) { out.call = { err: true, code: String(e && e.code), message: String(e && e.message) }; }
        globalThis.out = out;
        await new Promise((r) => { globalThis.__after = r; });
        return JSON.stringify(out);
    `);
    const w2 = isoWorld({ script: [execIso(js2)], decide: () => true });
    const p2 = w2.join(7);
    await offerInPage(p2, [{ name: n2, description: "d", body: 'return "x";' }]);
    const h2 = await w2.startHeld();
    w2.gates.splice(0).forEach((f) => f());
    const ctx2 = await isoHook(w2, "__go");
    assert.ok(ctx2, "control: the exec cell reached its deferred call");
    await coverTab(w2, [7]);
    ctx2.__go();
    assert.ok(await until(() => typeof ctx2.__after === "function", 6000), "the covered call settled inside the cell");
    // guards: an isolated exec whose run was covered at any moment while it ran gives no result; the model reads the fixed text.
    await coverTab(w2, []);
    ctx2.__after();
    assert.ok(await until(() => w2.state.bodies.length >= 2 && w2.state.gates.length >= 1, 6000), "the covered call returned to the model");
    const o2 = plain(ctx2.out);
    assert.ok(isErr(o2.call), `privacy call did not refuse: ${JSON.stringify(o2.call)}`);
    assert.equal(o2.call.message, PRIVACY_REFUSAL);
    assert.equal(toolMessages(w2).at(-1), PRIVACY_REFUSAL, "the model read the privacy refusal for the exec");
    assert.deepEqual(w2.asks, [], "a covered call raised an ask");
    assert.equal(offeredSends(w2, n2).length, 0, "a covered call sent to the page");
    assert.equal(ptCalls(p2).length, 0, "a covered call ran a handler");
    w2.releaseAll();
    assert.ok(await until(() => w2.ended(h2), 6000), "privacy run ends");
    await flush(12);

    // de-approval at call time comes before the ask.
    const n3 = `pt_${gen(6)}`;
    const w3 = isoWorld({ script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(n3)}]({})` }))], decide: () => true });
    const p3 = w3.join(7);
    await offerInPage(p3, [{ name: n3, description: "d", body: 'return "x";' }]);
    const h3 = await w3.startHeld();
    await w3.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "revoke", origin: SITE_ORIGIN } } }, w3.EXT_SENDER);
    await flush(12);
    w3.releaseAll();
    assert.ok(await until(() => w3.ended(h3), 6000), "de-approval run ends");
    await flush(12);
    const o3 = answerOf(toolMessages(w3).at(-1) ?? "");
    assert.ok(isErr(o3.call), `de-approved call did not refuse: ${JSON.stringify(o3.call)}`);
    assert.equal(o3.call.message, PAGE_REFUSAL.deApproved(n3, SITE_ORIGIN));
    assert.deepEqual(w3.asks, [], "a de-approved call raised an ask");
    assert.equal(offeredSends(w3, n3).length, 0, "a de-approved call sent to the page");
    assert.equal(ptCalls(p3).length, 0, "a de-approved call ran a handler");

    // policy deny comes before the ask and gives policyRefusal unchanged.
    const n4 = `pt_${gen(6)}`;
    const w4 = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(n4)}]({})` }))],
        local: { ml_policies_global: [deny] }, decide: () => true,
    });
    const p4 = w4.join(7);
    await offerInPage(p4, [{ name: n4, description: "d", body: 'return "x";' }]);
    const h4 = await w4.startHeld();
    w4.releaseAll();
    assert.ok(await until(() => w4.ended(h4), 6000), "deny run ends");
    await flush(12);
    const o4 = answerOf(toolMessages(w4).at(-1) ?? "");
    assert.ok(isErr(o4.call), `deny call did not refuse: ${JSON.stringify(o4.call)}`);
    assert.equal(o4.call.message, policyRefusal("deny-all-pages", `the call to the page tool ${JSON.stringify(n4)}`));
    assert.deepEqual(w4.asks, [], "a denied call raised an ask");
    assert.equal(offeredSends(w4, n4).length, 0, "a denied call sent to the page");
    assert.equal(ptCalls(p4).length, 0, "a denied call ran a handler");
});

test("row 14: a covered tab refuses with PRIVACY_REFUSAL and keeps pageTools (uncover works); de-approval, an origin change or an offer change drop it; de-approval between ask and approve is the drop", T, async () => {
    // privacy at call time: keeps pageTools; after uncovering, the next call works. The tab is covered and uncovered
    // while one exec cell is running, at the two deferred call points.
    // guards: an isolated exec whose run was covered at any moment while it ran gives no result; the model reads the fixed text.
    const name = `pt_${gen(6)}`; const mark = marker("OK");
    const js = jsonScript(`
        const out = {};
        await new Promise((r) => { globalThis.__go1 = r; });
        try { out.first = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); }
        catch (e) { out.first = { err: true, code: String(e && e.code), message: String(e && e.message) }; }
        await new Promise((r) => { globalThis.__go2 = r; });
        try { out.second = await ml.dynamicTools["@page"][${JSON.stringify(name)}]({}); }
        catch (e) { out.second = { err: true, code: String(e && e.code), message: String(e && e.message) }; }
        globalThis.out = out;
        return JSON.stringify(out);
    `);
    const w = isoWorld({ script: [execIso(js)], decide: () => true });
    const p = w.join(7);
    await offerInPage(p, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    const ctx1 = await isoHook(w, "__go1");
    assert.ok(ctx1, "control: the exec cell reached its first deferred call");
    await coverTab(w, [7]);
    ctx1.__go1();
    assert.ok(await until(() => typeof ctx1.__go2 === "function", 6000), "the covered call returned and the cell reached its second call point");
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "the privacy refusal dropped pageTools");
    await coverTab(w, []);
    ctx1.__go2();
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the uncovered call returned to the model");
    assert.ok(w.pageToolsOf(hash)?.tools?.some((t) => t.name === name), "the second call lost pageTools");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "run ends");
    await flush(12);
    const msgs = toolMessages(w);
    const first = plain(ctx1.out);
    assert.equal(first.first?.err === true ? first.first.message : null, PRIVACY_REFUSAL);
    assert.equal(first.second, mark, `the uncovered second call did not return its result: ${JSON.stringify(first.second)}`);
    assert.equal(ptCalls(p).length, 1, "the uncovered second call did not reach the page");
    assert.equal(ptCalls(p)[0].name, name);
    assert.ok(!JSON.stringify(msgs).includes(mark), "the model's messages hold the mark");
    assert.equal(msgs.at(-1), PRIVACY_REFUSAL, "the model read the privacy refusal for the exec");

    // privacy at the second check after approval: keeps pageTools, raises no send, and settles the ask.
    const n2 = `pt_${gen(6)}`;
    const js2 = jsonScript(`
        const out = {};
        try { out.call = await ml.dynamicTools["@page"][${JSON.stringify(n2)}]({}); }
        catch (e) { out.call = { err: true, code: String(e && e.code), message: String(e && e.message) }; }
        globalThis.out = out;
        await new Promise((r) => { globalThis.__after = r; });
        return JSON.stringify(out);
    `);
    const w2 = isoWorld({ script: [execIso(js2)], decide: () => "hold" });
    const p2 = w2.join(7);
    await offerInPage(p2, [{ name: n2, description: "d", body: 'return "SHOULD-NOT";' }]);
    const h2 = await w2.startHeld();
    w2.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => w2.asks.length === 1, 6000), "the call raised its ask");
    const a2 = w2.asks[0];
    await coverTab(w2, [7]);
    // SET_APPROVAL is fire-and-forget in the worker's router: it returns without answering, so w.bg.send's mock
    // promise never settles and awaiting it would hang. flush(12) delivers and processes the approval; askSettled
    // below asserts the approval took effect before the row ends.
    void w2.bg.send({ type: "SET_APPROVAL", payload: { runId: a2.runId, seq: a2.seq, ask: a2.id, decision: true } }, shellOn(7, SITE));
    await flush(12);
    const ctx2 = await isoHook(w2, "__after");
    assert.ok(ctx2, "the covered-after-approval call settled inside the cell");
    // Uncover before the exec ends; the cell's own record is read from the world.
    await coverTab(w2, []);
    ctx2.__after();
    assert.ok(await until(() => w2.state.bodies.length >= 2 && w2.state.gates.length >= 1, 6000), "the refusal returned to the model");
    assert.ok(w2.pageToolsOf(h2)?.tools?.some((t) => t.name === n2), "privacy at the second check dropped pageTools");
    w2.releaseAll();
    assert.ok(await until(() => w2.ended(h2), 6000), "run ends");
    await flush(12);
    const o2 = plain(ctx2.out);
    assert.ok(isErr(o2.call), `covered-after-approval call did not refuse: ${JSON.stringify(o2.call)}`);
    assert.equal(o2.call.message, PRIVACY_REFUSAL);
    assert.equal(toolMessages(w2).at(-1), PRIVACY_REFUSAL, "the model read the privacy refusal for the exec");
    assert.equal(offeredSends(w2, n2).length, 0, "a covered-after-approval call sent to the page");
    assert.equal(ptCalls(p2).length, 0, "a covered-after-approval call ran a handler");
    assert.ok(await w2.askSettled(a2.id), "the ask was settled");

    // de-approval between ask and approve: the drop, before any send.
    const n3 = `pt_${gen(6)}`;
    const w3 = isoWorld({ script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(n3)}]({})` }))], decide: () => "hold" });
    const p3 = w3.join(7);
    await offerInPage(p3, [{ name: n3, description: "d", body: 'return "SHOULD-NOT";' }]);
    const h3 = await w3.startHeld();
    w3.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => w3.asks.length === 1, 6000), "the call raised its ask");
    const a3 = w3.asks[0];
    await w3.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "revoke", origin: SITE_ORIGIN } } }, w3.EXT_SENDER);
    await flush(12);
    // Fire-and-forget for the same reason as a2 above: the router gives no response, so the mock send promise stays
    // pending; flush(12) processes the delivery and the askSettled assert below asserts it took effect before the end.
    void w3.bg.send({ type: "SET_APPROVAL", payload: { runId: a3.runId, seq: a3.seq, ask: a3.id, decision: true } }, shellOn(7, SITE));
    await flush(12);
    assert.ok(await until(() => w3.state.bodies.length >= 2 && w3.gates.length >= 1, 6000), "the refusal returned to the model");
    assert.equal(w3.pageToolsOf(h3), null, "de-approval between ask and approve did not drop pageTools");
    assert.ok(await w3.askSettled(a3.id), "the de-approval SET_APPROVAL settled the ask before the row ends");
    w3.releaseAll();
    assert.ok(await until(() => w3.ended(h3), 6000), "run ends");
    await flush(12);
    const o3 = answerOf(toolMessages(w3).at(-1) ?? "");
    assert.ok(isErr(o3.call), `de-approved-after-ask call did not refuse: ${JSON.stringify(o3.call)}`);
    assert.equal(o3.call.message, PAGE_REFUSAL.deApproved(n3, SITE_ORIGIN));
    assert.equal(offeredSends(w3, n3).length, 0, "a de-approved call sent to the page");
    assert.equal(ptCalls(p3).length, 0, "a de-approved call ran a handler");
});

test("row 14b: a cover of the run between an isolated exec's start and end withholds its result even with no worker call or console line under the cover; a control without the cover delivers it", T, async () => {
    const mark = marker("COV");
    const js = jsonScript(`
        const out = { value: ${JSON.stringify(mark)} };
        await new Promise((r) => { globalThis.__go = r; });
        out.after = "resumed";
        globalThis.out = out;
        return JSON.stringify(out);
    `);
    // control: the same script with no cover delivers its result to the model.
    const wc = isoWorld({ script: [execIso(js)], decide: () => true });
    wc.join(7);
    const hc = await wc.startHeld();
    wc.gates.splice(0).forEach((f) => f());
    const cctx = await isoHook(wc, "__go");
    assert.ok(cctx, "control: the exec cell reached its deferred point");
    cctx.__go();
    assert.ok(await until(() => wc.state.bodies.length >= 2 && wc.state.gates.length >= 1, 6000), "control: the exec returned to the model");
    wc.releaseAll();
    assert.ok(await until(() => wc.ended(hc), 6000), "control run ends");
    await flush(12);
    const cmsgs = toolMessages(wc);
    const cout = plain(cctx.out);
    assert.equal(cout.value, mark);
    assert.equal(cout.after, "resumed");
    assert.equal(answerOf(cmsgs.at(-1) ?? "").after, "resumed", "control: the result reached the model");
    assert.ok(JSON.stringify(cmsgs).includes(mark), "control: the result reached the model");

    // guards: an isolated exec whose run was covered at any moment while it ran gives no result; the model reads the fixed text.
    const w = isoWorld({ script: [execIso(js)], decide: () => true });
    w.join(7);
    const hash = await w.startHeld();
    w.gates.splice(0).forEach((f) => f());
    const ctx = await isoHook(w, "__go");
    assert.ok(ctx, "the exec cell reached its deferred point");
    await coverTab(w, [7]);
    await coverTab(w, []);
    ctx.__go();
    assert.ok(await until(() => w.state.bodies.length >= 2 && w.state.gates.length >= 1, 6000), "the exec returned to the model");
    w.releaseAll();
    assert.ok(await until(() => w.ended(hash), 6000), "run ends");
    await flush(12);
    const msgs = toolMessages(w);
    const out = plain(ctx.out);
    assert.equal(out.value, mark);
    assert.equal(out.after, "resumed");
    assert.equal(msgs.at(-1), PRIVACY_REFUSAL, "the model read the privacy refusal for the exec");
    assert.ok(!JSON.stringify(msgs).includes(mark), "the model's messages hold the result");
});

test("row 15: a deny gives policyRefusal unchanged with no card, send or handler; an allow raises no ask, re-reads the tab and sends facts.args; the ask's why equals facts.why", T, async () => {
    const name = `pt_${gen(6)}`; const mark = marker("POL");
    const deny = policyRec({ effect: "deny", source: "(c) => true", label: "no-page-tools" });
    const wd = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 })` }))],
        local: { ml_policies_global: [deny] }, decide: () => true,
    });
    const pd = wd.join(7);
    await offerInPage(pd, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const rd = await runToEnd(wd);
    const od = answerOf(rd.results.at(-1) ?? "");
    assert.ok(isErr(od.call), `deny did not refuse: ${JSON.stringify(od.call)}`);
    assert.equal(od.call.message, policyRefusal("no-page-tools", `the call to the page tool ${JSON.stringify(name)}`));
    assert.deepEqual(wd.asks, [], "the deny raised a card");
    assert.equal(offeredSends(wd, name).length, 0, "the deny sent to the page");
    assert.equal(ptCalls(pd).length, 0, "the deny ran a handler");

    // allow: no ask, re-reads the tab at the call, sends exactly facts.args.
    const allow = policyRec({ effect: "allow", source: "(c) => true", label: "allow-page-tools" });
    const wa = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 })` }))],
        local: { ml_policies_global: [allow] }, decide: () => true,
    });
    const pa = wa.join(7);
    await offerInPage(pa, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const frameCalls = [];
    const wn = wa.bg.context.chrome.webNavigation;
    const origGetFrame = wn.getFrame;
    wn.getFrame = async (...a) => { frameCalls.push(a[0]?.frameId); return origGetFrame.apply(wn, a); };
    const ha = await wa.startHeld();
    const framesAfterAssembly = frameCalls.length;
    wa.gates.splice(0).forEach((f) => f());
    assert.ok(await until(() => wa.state.bodies.length >= 2 && wa.state.gates.length >= 1, 6000), "the allow call returned to the model");
    assert.ok(frameCalls.length > framesAfterAssembly, `the allow did not re-read the tab at the call (${frameCalls.length} vs ${framesAfterAssembly})`);
    wa.releaseAll();
    assert.ok(await until(() => wa.ended(ha), 6000), "the allow run ends");
    await flush(12);
    const oa = answerOf(toolMessages(wa).at(-1) ?? "");
    assert.ok(!isErr(oa.call), `allow call failed: ${JSON.stringify(oa.call)}`);
    assert.equal(oa.call.ok, mark, `allow call result: ${JSON.stringify(oa.call)}`);
    assert.deepEqual(wa.asks, [], "the allow raised a card");
    assert.equal(ptCalls(pa).length, 1, "the allow did not run the handler once");
    assert.deepEqual(ptCalls(pa)[0].args, { a: 1 });
    const sends = offeredSends(wa, name);
    assert.equal(sends.length, 1, "the allow did not send once");
    assert.deepEqual(plain(sends[0].msg.payload.args), { a: 1 }, "the allow sent different args than the handler got");

    // ask policy: why equals facts.why and names the policy.
    const askPol = policyRec({ effect: "ask", source: "(c) => true", label: "ask-page-tools" });
    const wk = isoWorld({
        script: [execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1 })` }))],
        local: { ml_policies_global: [askPol] }, decide: () => true,
    });
    const pk = wk.join(7);
    await offerInPage(pk, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const rk = await runToEnd(wk);
    assert.equal(wk.asks.length, 1, "the ask policy raised no card");
    const full = askAt(wk, wk.asks[0]);
    assert.ok(full, "the ask event was not found");
    assert.equal(full.kind, PAGE_ASK_KIND, "the ask kind");
    assert.ok(full.why && full.facts?.why, `the ask carries no why: ${JSON.stringify({ why: full.why, factsWhy: full.facts?.why })}`);
    assert.deepEqual(full.why, full.facts.why, "the ask's why differs from facts.why");
    assert.ok(String(full.why.line).includes("ask-page-tools"), `the why does not name the policy: ${JSON.stringify(full.why)}`);
    assert.equal(answerOf(rk.results.at(-1) ?? "").call?.ok, mark);
});

test("row 16: the page receives exactly facts.args (fakes included) on the asked and allow paths, {} with no args, and unshowable args are refused before the policy", T, async () => {
    const name = `pt_${gen(6)}`; const mark = marker("ARGS");
    const REGISTERED = `AKR_${gen(20)}`;
    const callSrc = `ml.dynamicTools["@page"][${JSON.stringify(name)}]({ a: 1, token: ${JSON.stringify(API_KEY)} })`;

    // asked path (default: every page-tool call asks).
    const w = isoWorld({
        script: [execIso(probeScript({ call: callSrc }))],
        local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: REGISTERED }] }, decide: () => true,
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const r = await runToEnd(w);
    assert.equal(w.asks.length, 1, "the asked path raised no card");
    const full = askAt(w, w.asks[0]);
    assert.ok(full?.facts?.args && typeof full.facts.args === "object", `the ask has no facts.args: ${JSON.stringify(full)}`);
    assert.equal(ptCalls(page).length, 1, "the handler did not run once");
    const got = ptCalls(page)[0].args;
    assert.deepEqual(got, full.facts.args, "the page received different args than the card showed");
    assert.equal(JSON.stringify(got), JSON.stringify(full.facts.args), "the page received a different byte form than the card showed");
    assert.ok(!JSON.stringify(got).includes(API_KEY), "the real API key reached the page");
    assert.equal(got.a, 1);
    assert.match(got.token, FAKE_SHAPE, `the token is not a fake: ${JSON.stringify(got.token)}`);
    assert.ok(Array.isArray(full.facts.secrets) && full.facts.secrets.some((s) => s.fake === got.token), `facts.secrets lacks the fake: ${JSON.stringify(full.facts.secrets)}`);
    assert.equal(answerOf(r.results.at(-1) ?? "").call?.ok, mark);

    // allow path: same faked args, no ask; no args -> {}.
    const allow = policyRec({ effect: "allow", source: "(c) => true", label: "allow-page-tools" });
    const w2 = isoWorld({
        script: [execIso(probeScript({
            withArgs: callSrc,
            noArgs: `ml.dynamicTools["@page"][${JSON.stringify(name)}]()`,
        }))],
        local: { ml_policies_global: [allow] }, decide: () => true,
    });
    const p2 = w2.join(7);
    await offerInPage(p2, [{ name, description: "d", body: `return ${JSON.stringify(mark)};` }]);
    const r2 = await runToEnd(w2);
    const o2 = answerOf(r2.results.at(-1) ?? "");
    assert.ok(!isErr(o2.withArgs) && !isErr(o2.noArgs), `allow calls failed: ${JSON.stringify(o2)}`);
    assert.deepEqual(w2.asks, [], "the allow raised a card");
    assert.equal(ptCalls(p2).length, 2, "the allow did not run both handlers once");
    const [first, second] = ptCalls(p2);
    assert.equal(first.args.a, 1);
    assert.match(first.args.token, FAKE_SHAPE);
    assert.ok(!JSON.stringify(first.args).includes(API_KEY), "the real API key reached the page on the allow path");
    assert.deepEqual(second.args, {}, "with no args the page did not receive {}");
    const sends = offeredSends(w2, name);
    assert.equal(sends.length, 2, "the allow did not send both calls once");
    assert.deepEqual(plain(sends[0].msg.payload.args), first.args, "the allow sent different args than the handler got");
    assert.deepEqual(plain(sends[1].msg.payload.args), {}, "the no-args route did not send {}");

    // unshowable args: two keys that read the same once faked; refused before the policy, an allow included.
    const echoName = `pt_echo_${gen(6)}`; const unName = `pt_un_${gen(6)}`;
    const js = jsonScript(`
        const out = {};
        try {
            const echo = await ml.dynamicTools["@page"][${JSON.stringify(echoName)}]({ [${JSON.stringify(API_KEY)}]: "v" });
            const fakeKey = Object.keys(JSON.parse(echo))[0];
            out.fakeKey = fakeKey;
            try { out.un = { ok: await ml.dynamicTools["@page"][${JSON.stringify(unName)}]({ [${JSON.stringify(API_KEY)}]: 1, [fakeKey]: 2 }) }; }
            catch (e) { out.un = { err: true, code: e && e.code, message: e && e.message }; }
            out.after = await ml.dynamicTools["@page"][${JSON.stringify(echoName)}]({ a: 1 });
        } catch (e) { out.outer = [e && e.code, e && e.message]; }
        return JSON.stringify(out);
    `);
    const w3 = isoWorld({
        script: [execIso(js)],
        local: { ml_policies_global: [allow], ml_secret_registry: [{ name: "ACME_TOKEN", value: REGISTERED }] },
        decide: () => true,
    });
    const p3 = w3.join(7);
    await offerInPage(p3, [
        { name: echoName, description: "d", body: "return JSON.stringify(args);" },
        { name: unName, description: "d", body: `return ${JSON.stringify(mark)};` },
    ]);
    const r3 = await runToEnd(w3);
    const o3 = answerOf(r3.results.at(-1) ?? "");
    assert.ok(!o3.outer, `the unshowable cell failed early: ${JSON.stringify(o3.outer)}`);
    assert.match(o3.fakeKey, FAKE_SHAPE, `control: the echo returned no fake key: ${JSON.stringify(o3.fakeKey)}`);
    assert.ok(o3.un?.err === true, `unshowable args were not refused: ${JSON.stringify(o3.un)}`);
    assert.equal(o3.un.message, PAGE_REFUSAL.unshowable(unName), "unshowable refusal sentence");
    assert.equal(ptCalls(p3).filter((c) => c.name === unName).length, 0, "a handler ran for unshowable args");
    assert.equal(offeredSends(w3, unName).length, 0, "an unshowable call was sent to the page");
    assert.deepEqual(w3.asks, [], "an unshowable call raised a card");
    assert.equal(o3.after, JSON.stringify({ a: 1 }), "the echo call after the unshowable refusal failed");
});
