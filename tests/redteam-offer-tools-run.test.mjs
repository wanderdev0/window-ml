// redteam-offer-tools-run.test.mjs — ADVERSARIAL: ml.offerTools (page-offer-tools PR A) against the RUN side.
//
// What the worker does with what a page offers, held to the handoff, red first:
//   D (4f). A call made DURING a run changes nothing of that run.
//   E. one pull at a person run's assembly (5a-5k): the right tab and top-frame document, none on resume/move/
//      page-started/no-tab/handed-over runs, none when privacy-covered or the origin is revoked or denied, the set
//      taken as it is at the pull, dead across a navigation (unless same-document), and a navigation DURING assembly
//      never yields doc A's tools under doc B's origin.
//   F. forged messages on the bridge (6a-6c) and frames (6d): nothing answered, nothing held, handles never cross.
//   G. a tampered or over-bound pull answer (7a-7d): dropped whole, one page-tools record naming field and bound only,
//      the page's text in no record, event, model view or page output; one `offered` record for a valid set; a
//      builtin name still loses to the builtin.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    L, payloadCheck, registry, sleep, flush, until, plain, bytesOf, gen, marker, fillBytes, descTool, tool, fullTool, paramsOfBytes,
    nest, FIVE, SITE_ORIGIN, OTHER_ORIGIN, UNAPPROVED_ORIGIN, SITE, OTHER, UNAPPROVED, HUD, EXT_SENDER, hudOn, shellOn, mlOf, pageWorld,
    handPort, hiddenWorld, postBridge, offer, rawOffer, readTools, assertHeldShape, assertRefused, world, storageOf,
} from "./offer-tools-harness.mjs";
import { createRequire } from "node:module";
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");

const T = { timeout: 60000 };
const namesOf = (pt) => (pt?.tools ?? []).map((t) => t.name).sort();
/** The offer id the content script holds for its current offer: the run's snapshot must carry THAT one. */
const oidOf = async (page) => {
    const r = await readTools(page);
    assert.equal(typeof r.offerId, "string", `positive control: the content script holds an offer id: ${JSON.stringify(r)}`);
    assert.ok(r.offerId.length > 0, "positive control: the offer id is non-empty");
    return r.offerId;
};
/** window.ml's own property descriptors as JSON: getters do not run (ml.answer throws outside a run) and functions are omitted. */
const mlSurface = (ml) => JSON.stringify(Object.getOwnPropertyDescriptors(ml));

// --- D (continued): a call made during a run ---

test("4f: an exec inside run 1 calling ml.offerTools changes nothing of run 1 — its set, listing and pageTools unchanged, no read, no record", T, async () => {
    const S1 = [fullTool(`r1_${gen(6)}`)];
    const S2name = `r2_${gen(6)}`;
    const S2 = [fullTool(S2name, { description: `second offer ${marker("r2")}` })];
    const steps = [{ name: "exec", args: { js: `return JSON.stringify(await window.ml.offerTools(${JSON.stringify(S2)}))` } }];
    let w;
    w = world({ script: steps, onToolCall: async () => { w.state.holdOn = true; return undefined; } });
    const page = w.join(7);
    assert.ok((await offer(page, S1)).ok, "positive control: S1 is held before run 1");
    const n0 = w.chatCount();
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "plot the fares", surface: "hud", maxSteps: 6 }, { keep: true });
    assert.ok(await until(() => w.chatCount() >= n0 + 2), "the exec ran and run 1 reached its second (held) model call");
    assert.ok(w.state.execResults.some((r) => typeof r === "string" && r.includes('"offered":1')), `the page's call during the run resolved { offered: 1 }: ${JSON.stringify(w.state.execResults)}`);
    assert.deepEqual(namesOf(await readTools(page)), [S2name], "the call did update the content script's held copy");
    // run 1's own set is unchanged, and the call added no read and no record
    assert.deepEqual(namesOf(w.pageToolsOf(hash)), S1.map((t) => t.name), "run 1's pageTools changed when the page offered during the run");
    assert.ok(!JSON.stringify(w.pageToolsOf(hash) ?? null).includes(S2name), "the offered name reached run 1's pageTools");
    assert.equal(w.readsSent().length, 1, "a call during a run triggered a page-tools read");
    assert.ok(!JSON.stringify(w.state.bodies.at(-1).tools).includes(S2name), "the offered name reached run 1's model tool list");
    const recs = await w.pageLog(hash);
    assert.equal(recs.filter((r) => r.kind === "offer-dropped").length, 0, "a call during a run wrote an offer-dropped record");
    assert.equal(recs.filter((r) => r.kind === "offered").length, 1, "a call during a run wrote an offered record");
    await w.settle(hash);
    // and the next run gets the new set
    const h2 = await w.startHeld();
    assert.deepEqual(namesOf(w.pageToolsOf(h2)), [S2name], "run 2 did not read the set the page offered during run 1");
    await w.settle(h2);
});

// --- E. one pull at a person run's assembly ---

test("5a: one person run pulls once — one PAGE_TOOLS_READ to the run's tab, top frame, pinned documentId — and the set equals S", T, async () => {
    const steps = Array.from({ length: 30 }, () => ({ name: "wait", args: { ms: 1 } }));
    const w = world({ script: steps });
    const page = w.join(7);
    const S = [fullTool(`s_${gen(6)}`), fullTool(`t_${gen(6)}`)];
    assert.ok((await offer(page, S)).ok);
    const oid = await oidOf(page);
    const h = await w.startHeld({ maxSteps: 40 });
    const reads = w.readsSent();
    assert.equal(reads.length, 1, "assembly sent more than one PAGE_TOOLS_READ");
    assert.equal(reads[0].tabId, 7, "the read went to another tab");
    assert.equal(reads[0].opts?.documentId, "doc-7", "the read was not pinned to the top-frame document");
    const pt = w.pageToolsOf(h);
    assert.deepEqual(pt, { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "the assembled @page set is not S under its offer id");
    await w.settle(h);
    assert.equal(w.readsSent().length, 1, "a read was sent after assembly (over the run's 30 steps)");
    assert.equal(w.pageToolsOf(h), null, "sanity: the snapshot is gone after the run ended");
});

test("5b: with two tabs holding SA and SB, a run on B gets SB only and reads B only", T, async () => {
    const w = world();
    const pA = w.join(7);
    const pB = w.join(8);
    const SA = [fullTool(`sa_${gen(6)}`)];
    const SB = [fullTool(`sb_${gen(6)}`), fullTool(`sc_${gen(6)}`)];
    assert.ok((await offer(pA, SA)).ok);
    assert.ok((await offer(pB, SB)).ok);
    const h = await w.startHeld({}, 8);
    const reads = w.readsSent();
    assert.equal(reads.length, 1);
    assert.equal(reads[0].tabId, 8, "the read went to the wrong tab");
    assert.equal(reads[0].opts?.documentId, "doc-8");
    const pt = w.pageToolsOf(h);
    assert.equal(pt?.origin, OTHER_ORIGIN);
    assert.deepEqual(pt?.tools, plain(SB), "tab B's run got another tab's tools");
    assert.ok(!JSON.stringify(pt).includes(SA[0].name), "tab A's offered name reached tab B's run");
    await w.settle(h);
});

test("5c: privacy-covered (this tab, and all tabs) — no run may start there, zero reads, the held copy unused; covered before the offer is the same", T, async () => {
    const S = [fullTool(`pv_${gen(6)}`)];

    // offer first, then cover the tab by id
    const w = world();
    const page = w.join(7);
    assert.ok((await offer(page, S)).ok, "positive control: the offer is held before cover");
    w.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await flush();
    await assert.rejects(() => w.bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud", maxSteps: 4 }, { keep: true }), /Privacy mode is on for this tab/);
    assert.equal(w.readsSent().length, 0, "a covered tab's assembly sent a read");
    assert.deepEqual(namesOf(await readTools(page)), S.map((t) => t.name), "the content script's held copy vanished — it was never the worker's to read");
    // all tabs
    w.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
    await flush();
    await assert.rejects(() => w.bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud", maxSteps: 4 }, { keep: true }), /Privacy mode is on for all tabs/);
    assert.equal(w.readsSent().length, 0, "an all-covered assembly sent a read");

    // covered before the offer
    const w2 = world({ local: { privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } } });
    const p2 = w2.join(7);
    const r2 = await offer(p2, [fullTool(`pv2_${gen(6)}`)]);
    assert.equal(r2.ok, true, `an offer while privacy-covered is still answered (content only): ${r2.message}`);
    assert.deepEqual(r2.value, { offered: 1 });
    await assert.rejects(() => w2.bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud", maxSteps: 4 }, { keep: true }), /Privacy mode is on for this tab/);
    assert.equal(w2.readsSent().length, 0, "a run on a tab covered before the offer sent a read");
});

test("5d: approval revoked or denied before assembly — zero reads, empty set; a control approved throughout reads once and gets S", T, async () => {
    const S = [fullTool(`ap_${gen(6)}`)];
    for (const op of ["revoke", "deny"]) {
        const w = world();
        const page = w.join(7);
        assert.ok((await offer(page, S)).ok, `${op}: the offer is held while approved`);
        const res = await w.bg.send({ type: "SITE_ACCESS", payload: { edit: { op, origin: SITE_ORIGIN } } }, EXT_SENDER);
        assert.ok(!res?.error, `${op}: the edit is accepted: ${JSON.stringify(res)}`);
        await flush();
        const h = await w.startHeld();
        assert.equal(w.readsSent().length, 0, `${op}: a run pulled tools from an origin it may not use`);
        assert.deepEqual(namesOf(w.pageToolsOf(h)), [], `${op}: the held copy was used after ${op}`);
        await w.settle(h);
    }
    const ctrl = world();
    const cp = ctrl.join(7);
    assert.ok((await offer(cp, S)).ok);
    const oid = await oidOf(cp);
    const ch = await ctrl.startHeld();
    assert.equal(ctrl.readsSent().length, 1, "control: one read");
    assert.deepEqual(ctrl.pageToolsOf(ch), { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "control: S under its offer id");
    await ctrl.settle(ch);
});

test("5e: a page-started run never pulls held page tools — zero reads, its tools exactly the control's", T, async () => {
    const S = [fullTool(`of_${gen(6)}`)];
    const payloadTools = [{ ...fullTool(`pt_${gen(6)}`), requiresApproval: false }];
    const ctrl = world();
    ctrl.join(7);
    await (await ctrl.pageRun({ tools: payloadTools })).settled();
    const ctrlTools = JSON.stringify(ctrl.state.bodies.at(-1).tools);
    assert.ok(ctrlTools.includes(payloadTools[0].name), "positive control: the page's own tool descriptor is in the run's tools");

    const w = world();
    const page = w.join(7);
    assert.ok((await offer(page, S)).ok);
    const pr = await w.pageRun({ tools: payloadTools });
    const ans = await pr.settled();
    assert.equal(ans?.error, undefined, `the page's run ends: ${JSON.stringify(ans)}`);
    assert.equal(w.readsSent().length, 0, "a page-started run pulled held page tools");
    assert.equal(JSON.stringify(w.state.bodies.at(-1).tools), ctrlTools, "the page-started run's tool list differs from the control's");
    assert.ok(!JSON.stringify(w.state.bodies.at(-1).tools).includes(S[0].name), "the held offer was merged into the page-started run");
    // control: a person's run on the same tab does read the offer
    const h = await w.startHeld();
    assert.deepEqual(namesOf(w.pageToolsOf(h)), [S[0].name], "control: a person's run reads the held offer");
    await w.settle(h);
});

test("5f: no-tab, detached and handed-over runs pull nothing — zero reads, empty set, no origin for no-tab", T, async () => {
    // (i) a run with no tab
    {
        const w = world();
        const page = w.join(7);
        assert.ok((await offer(page, [fullTool(`nt_${gen(6)}`)])).ok);
        w.state.holdOn = true;
        const n0 = w.chatCount();
        const { hash } = await w.bg.context.__mlStartUserRunForTest(-1, { task: "plot the fares", surface: "hud", maxSteps: 6 }, { keep: true });
        assert.ok(await until(() => w.chatCount() > n0), "the no-tab run reached the model");
        assert.equal(w.readsSent().length, 0, "a no-tab run sent a page-tools read");
        const pt = w.pageToolsOf(hash);
        assert.deepEqual(namesOf(pt), [], "a no-tab run's @page set is not empty");
        assert.equal(pt?.origin ?? null, null, "a no-tab run recorded an origin");
        await w.settle(hash);
    }
    // (ii) a resumed run with no tab (target detached): the page offers after the run ended, the resume reads nothing
    {
        const w = world({ indexedDB: new IDBFactory() });
        const page = w.join(7);
        const h = await w.personRun({}, 7);
        await sleep(300);
        assert.ok((await offer(page, [fullTool(`dt_${gen(6)}`)])).ok);
        w.bg.closeTab(7);
        await flush();
        await w.bg.context.__mlEvictForTest();
        await flush();
        const readsBefore = w.readsSent().length;
        const res = await w.command({ type: "session.resume", session: { runtime: "local", hash: h }, target: { kind: "detached" } });
        assert.equal(res?.ok, true, `the detached resume completes: ${JSON.stringify(res)}`);
        w.state.holdOn = true;
        const n0 = w.chatCount();
        const sent = await w.command({ type: "session.send", session: { runtime: "local", hash: h }, text: "go on" }, 77);
        assert.equal(sent?.ok, true, `the resumed detached run accepts the message: ${JSON.stringify(sent)}`);
        assert.ok(await until(() => w.chatCount() > n0), "the resumed detached run reached the model");
        assert.equal(w.readsSent().length, readsBefore, "a detached resume sent a page-tools read");
        assert.deepEqual(namesOf(w.pageToolsOf(h)), [], "a detached resumed run's @page set is not empty");
        await w.settle(h);
    }
    // (iii) a page-started run handed over to the worker when its tab commits to an unapproved origin
    {
        const w = world();
        const page = w.join(7);
        assert.ok((await offer(page, [fullTool(`ho_${gen(6)}`)])).ok);
        w.state.holdOn = true;
        const n0 = w.chatCount();
        const pr = await w.pageRun();
        pr.sent.catch(() => {});
        assert.ok(await until(() => w.chatCount() > n0), "the page's run reached the model");
        assert.equal(w.readsSent().length, 0, "a page-started run's assembly sent a read");
        w.bg.commit(7, { documentId: "doc-7b", url: UNAPPROVED });
        assert.ok(await until(async () => (await w.log()).some((r) => r.run === pr.hash && r.kind === "handed-to-worker")), "the page's run is handed to the worker");
        assert.equal(w.readsSent().length, 0, "the hand-over pulled held page tools");
        assert.deepEqual(namesOf(w.pageToolsOf(pr.hash)), [], "a handed-over page run's @page set is not empty");
        await w.settle(pr.hash);
    }
});

test("5g: resume after the run ended keeps S1 and pulls nothing — same worker, restarted worker, and moved onto a tab holding another offer", T, async () => {
    // variant 1: same worker, resume onto the same tab
    {
        const w = world();
        const page = w.join(7);
        const S1 = [fullTool(`g1_${gen(6)}`)];
        assert.ok((await offer(page, S1)).ok);
        const oid1 = await oidOf(page);
        const h = await w.startHeld();
        const S1snap = w.pageToolsOf(h);
        assert.deepEqual(S1snap, { origin: SITE_ORIGIN, offerId: oid1, tools: plain(S1) }, "variant 1: S1 under its offer id");
        await w.settle(h);
        await sleep(300);
        assert.ok((await offer(page, [fullTool(`g2_${gen(6)}`)])).ok, "the page offers S2 after the run ended");
        const readsBefore = w.readsSent().length;
        const res = await w.command({ type: "session.resume", session: { runtime: "local", hash: h }, target: { kind: "tab", tabId: 7 } });
        assert.equal(res?.ok, true, `resume completes: ${JSON.stringify(res)}`);
        await flush();
        w.state.holdOn = true;
        const n0 = w.chatCount();
        const ansP = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: h, action: "send", text: "go on", surface: "hud" } }, hudOn(7, SITE));
        assert.ok(await until(() => w.chatCount() > n0), "the resumed run reached the model");
        assert.equal(w.readsSent().length, readsBefore, "a resume sent a page-tools read");
        assert.deepEqual(w.pageToolsOf(h), S1snap, "the resumed run's pageTools is not S1's");
        await w.settle(h);
        const ans = await ansP;
        assert.ok(!ans?.refused && !ans?.error, `the follow-up is accepted: ${JSON.stringify(ans)}`);
    }
    // variant 2: a restarted worker (evicted, a fresh background over the same storage and archive)
    {
        const indexedDB = new IDBFactory();
        const w1 = world({ indexedDB });
        const p1 = w1.join(7);
        const S1 = [fullTool(`h1_${gen(6)}`)];
        assert.ok((await offer(p1, S1)).ok);
        const oid1 = await oidOf(p1);
        const h = await w1.startHeld();
        const S1snap = w1.pageToolsOf(h);
        assert.deepEqual(S1snap, { origin: SITE_ORIGIN, offerId: oid1, tools: plain(S1) }, "variant 2: S1 under its offer id");
        await w1.settle(h);
        await sleep(300);
        const st = storageOf(w1);
        const w2 = world({ indexedDB, local: st.local, session: st.session });
        const p2 = w2.join(7);
        assert.ok((await offer(p2, [fullTool(`h2_${gen(6)}`)])).ok, "the reloaded page offers S2 to the restarted worker");
        const port = w2.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
        port.send({ type: "sessions" });
        assert.ok(await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(h))), "the restarted worker lists the saved session");
        const readsBefore = w2.readsSent().length;
        const res = await w2.command({ type: "session.resume", session: { runtime: "local", hash: h }, target: { kind: "tab", tabId: 7 } });
        assert.equal(res?.ok, true, `resume after restart completes: ${JSON.stringify(res)}`);
        await flush();
        w2.state.holdOn = true;
        const n0 = w2.chatCount();
        const ansP = w2.bg.send({ type: "USER_RUN_ACTION", payload: { hash: h, action: "send", text: "go on", surface: "hud" } }, hudOn(7, SITE));
        assert.ok(await until(() => w2.chatCount() > n0), "the resumed run reached the model after the restart");
        assert.equal(w2.readsSent().length, readsBefore, "a resume after a worker restart sent a page-tools read");
        assert.deepEqual(w2.pageToolsOf(h), S1snap, "a resumed run lost its pageTools across a worker restart");
        await w2.settle(h);
        const ans = await ansP;
        assert.ok(!ans?.refused && !ans?.error, `the follow-up is accepted: ${JSON.stringify(ans)}`);
    }
    // variant 3: moved onto a tab holding another offer
    {
        const w = world({ indexedDB: new IDBFactory() });
        const p7 = w.join(7);
        const S1 = [fullTool(`m1_${gen(6)}`)];
        assert.ok((await offer(p7, S1)).ok);
        const oid1 = await oidOf(p7);
        const h = await w.startHeld();
        const S1snap = w.pageToolsOf(h);
        assert.deepEqual(S1snap, { origin: SITE_ORIGIN, offerId: oid1, tools: plain(S1) }, "variant 3: S1 under its offer id");
        await w.settle(h);
        await sleep(300);
        const p8 = w.join(8);
        const SB = [fullTool(`m2_${gen(6)}`)];
        assert.ok((await offer(p8, SB)).ok, "tab 8 holds another offer");
        await w.bg.context.__mlEvictForTest();
        await flush();
        const readsBefore = w.readsSent().length;
        const res = await w.command({ type: "session.resume", session: { runtime: "local", hash: h }, target: { kind: "tab", tabId: 8 } });
        assert.equal(res?.ok, true, `resume onto tab 8 completes: ${JSON.stringify(res)}`);
        await flush();
        w.state.holdOn = true;
        const n0 = w.chatCount();
        const ansP = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: h, action: "send", text: "go on", surface: "hud" } }, hudOn(8, OTHER));
        assert.ok(await until(() => w.chatCount() > n0), "the moved run reached the model");
        assert.equal(w.readsSent().length, readsBefore, "moving a resumed run onto a tab holding another offer sent a read");
        assert.deepEqual(w.pageToolsOf(h), S1snap, "moving the run changed its pageTools");
        assert.ok(!JSON.stringify(w.pageToolsOf(h)).includes(SB[0].name), "the destination tab's offer entered the moved run");
        await w.settle(h);
        const ans = await ansP;
        assert.ok(!ans?.refused && !ans?.error, `the follow-up is accepted: ${JSON.stringify(ans)}`);
    }
});

test("5h: an offer, re-offer or [] after assembly changes neither the run's pageTools nor the model's tool descriptors; the next run gets the new set", T, async () => {
    const w = world();
    const page = w.join(7);
    const S = [fullTool(`h1_${gen(6)}`)];
    assert.ok((await offer(page, S)).ok);
    const oid = await oidOf(page);
    const h = await w.startHeld();
    const pt0 = w.pageToolsOf(h);
    assert.deepEqual(pt0, { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "assembly: S under its offer id");
    const tools0 = JSON.stringify(w.state.bodies.at(-1).tools);
    const bodies0 = w.chatCount();
    assert.equal(w.readsSent().length, 1);
    assert.deepEqual((await offer(page, [fullTool(`h2_${gen(6)}`)])).value, { offered: 1 }, "re-offer after assembly resolves");
    assert.deepEqual((await offer(page, [])).value, { offered: 0 }, "[] after assembly resolves");
    await flush();
    assert.equal(w.readsSent().length, 1, "a re-offer after assembly triggered another read");
    assert.deepEqual(w.pageToolsOf(h), pt0, "a re-offer after assembly changed the run's pageTools");
    assert.equal(JSON.stringify(w.state.bodies.at(-1).tools), tools0, "a re-offer after assembly changed the model's tool descriptors");
    assert.equal(w.chatCount(), bodies0, "a re-offer after assembly reassembled the run");
    await w.settle(h);
    const S3 = [fullTool(`h3_${gen(6)}`)];
    assert.ok((await offer(page, S3)).ok);
    const h2 = await w.startHeld();
    assert.deepEqual(namesOf(w.pageToolsOf(h2)), [S3[0].name], "the next run did not get the newest offered set");
    await w.settle(h2);
});

test("5i: an offer made after the person's start and before the worker's pull is what the one pull returns, consistently", T, async () => {
    const S1 = [fullTool(`i1_${gen(6)}`)];
    const S2 = [fullTool(`i2_${gen(6)}`), fullTool(`i3_${gen(6)}`)];
    let page;
    const w = world({ onReadStart: async () => { await offer(page, S2); } });
    page = w.join(7);
    assert.ok((await offer(page, S1)).ok);
    const h = await w.startHeld();
    assert.equal(w.readsSent().length, 1, "exactly one pull");
    const pt = w.pageToolsOf(h);
    const oid = await oidOf(page);
    assert.deepEqual(pt, { origin: SITE_ORIGIN, offerId: oid, tools: plain(S2) }, "the pull and the run's set disagree with the copy held at the pull");
    await w.settle(h);
});

test("5j: navigation — a new document's offer is not doc 1's; a same-document navigation keeps the held set", T, async () => {
    // doc 1 offers S1; the tab commits doc 2 (approved origin, no new offer) — the pull finds nothing of doc 1
    {
        const w = world();
        const p1 = w.join(7);
        const S1 = [fullTool(`nav1_${gen(6)}`)];
        assert.ok((await offer(p1, S1)).ok);
        w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
        w.join(7, { origin: OTHER_ORIGIN, documentId: "doc-7b" });
        await flush();
        const h = await w.startHeld();
        const reads = w.readsSent();
        assert.equal(reads.length, 1);
        assert.equal(reads[0].opts?.documentId, "doc-7b", "the read was not pinned to the new document");
        const pt = w.pageToolsOf(h);
        assert.equal(pt, null, `a read answer of [] stored pageTools: ${JSON.stringify(pt)}`);
        assert.ok(!("pageTools" in (w.snapOf(h)?.p ?? {})), "an empty read answer wrote a pageTools field (it is absent, not { origin, tools: [] })");
        assert.ok(!JSON.stringify(w.snapOf(h)).includes(S1[0].name), "doc 1's tools survived into doc 2's snapshot");
        await w.settle(h);
    }
    // the new approved document with a fresh offer gets only its own
    {
        const w = world();
        const p1 = w.join(7);
        assert.ok((await offer(p1, [fullTool(`old_${gen(6)}`)])).ok);
        w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
        const pB = w.join(7, { origin: OTHER_ORIGIN, documentId: "doc-7b" });
        const SN = [fullTool(`new_${gen(6)}`)];
        assert.ok((await offer(pB, SN)).ok);
        const oid = await oidOf(pB);
        const h = await w.startHeld();
        assert.deepEqual(w.pageToolsOf(h), { origin: OTHER_ORIGIN, offerId: oid, tools: plain(SN) }, "the new document's run got another document's tools");
        await w.settle(h);
    }
    // an unapproved new document: no read at all
    {
        const w = world();
        const p1 = w.join(7);
        const U1 = `ua1_${gen(6)}`;
        assert.ok((await offer(p1, [fullTool(U1)])).ok);
        w.bg.commit(7, { documentId: "doc-7b", url: UNAPPROVED });
        const pU = w.join(7, { origin: UNAPPROVED_ORIGIN, main: null, pin: false, documentId: "doc-7b" });
        handPort(pU);
        await flush();
        const h = await w.startHeld();
        assert.equal(w.readsSent().length, 0, "a run on an unapproved document sent a read");
        assert.equal(w.pageToolsOf(h), null, "an unapproved document's run recorded pageTools");
        assert.ok(!JSON.stringify(w.snapOf(h)).includes(U1), "an earlier document's tools reached an unapproved document's run");
        await w.settle(h);
    }
    // same-document navigations (pushState, fragment) keep the held set
    {
        const w = world();
        const page = w.join(7);
        const S = [fullTool(`pin_${gen(6)}`)];
        assert.ok((await offer(page, S)).ok);
        const oid = await oidOf(page);
        w.bg.sameDocumentNav(7, { kind: "history", url: `${SITE_ORIGIN}/next` });
        w.bg.sameDocumentNav(7, { kind: "fragment", url: `${SITE_ORIGIN}/#x` });
        await flush();
        const h = await w.startHeld();
        const reads = w.readsSent();
        assert.equal(reads.length, 1);
        assert.equal(reads[0].opts?.documentId, "doc-7", "a same-document navigation lost the document pin");
        assert.deepEqual(w.pageToolsOf(h), { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "a same-document navigation lost the held set");
        await w.settle(h);
    }
});

test("5k: a navigation during assembly never attaches doc A's tools to doc B — the stale pull leaves no tools, and doc B's own answer lands under doc B's origin only; never an unapproved doc's", T, async () => {
    const SA = [fullTool(`ka_${gen(6)}`)];
    const SB = [fullTool(`kb_${gen(6)}`)];

    // variant 1: the document changes between the worker's topFrame read and its pinned send (stale documentId → no
    // receiver). The stale read has no answer; the spec allows no snapshot at all or an empty tool set, so the snapshot
    // must hold zero tools. Doc A's set and doc B's set attached to doc A's read are both forbidden outcomes here.
    {
        const w = world();
        const pA = w.join(7);
        assert.equal(typeof mlOf(pA).offerTools, "function", "ml.offerTools exists on the page");
        assert.ok((await offer(pA, SA)).ok);
        const pB = w.join(7, { origin: OTHER_ORIGIN, documentId: "doc-7b" });
        assert.ok((await offer(pB, SB)).ok);
        const frame = w.bg.context.chrome.webNavigation.getFrame;
        let swapped = false;
        w.bg.context.chrome.webNavigation.getFrame = async (q) => {
            const ans = await frame(q);
            if (!swapped && q?.frameId === 0) {
                swapped = true;
                w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
            }
            return ans;
        };
        const h = await w.startHeld();
        assert.equal(swapped, true, "the topFrame hook ran");
        assert.ok(w.readsSent().length <= 1, "the worker sent more than one read for one assembly");
        const pt = w.pageToolsOf(h);
        assert.ok(pt === null || (Array.isArray(pt.tools) && pt.tools.length === 0), `stale-document pull left tools in the snapshot (only no snapshot or an empty set is allowed here): ${JSON.stringify(pt)}`);
        assert.ok(!JSON.stringify(pt ?? null).includes(SA[0].name), "doc A's tools reached the run");
        assert.ok(!JSON.stringify(pt ?? null).includes(SB[0].name), "doc B's tools reached the run");
        await w.settle(h);
    }
    // variant 2: doc B committed before assembly and answers with its own set; the set lands under doc B's origin only
    {
        const w = world();
        const pA = w.join(7);
        assert.ok((await offer(pA, SA)).ok);
        w.bg.commit(7, { documentId: "doc-7b", url: OTHER });
        const pB = w.join(7, { origin: OTHER_ORIGIN, documentId: "doc-7b" });
        assert.ok((await offer(pB, SB)).ok);
        await flush();
        const oidB = await oidOf(pB);
        const h = await w.startHeld();
        const pt = w.pageToolsOf(h);
        assert.deepEqual(pt, { origin: OTHER_ORIGIN, offerId: oidB, tools: plain(SB) }, "the read doc's own set is not the run's pageTools");
        assert.ok(!JSON.stringify(pt ?? null).includes(SA[0].name), "doc A's tools reached the run under doc B");
        await w.settle(h);
    }
    // variant 3: the document changes to an unapproved origin between the stale topFrame answer and the pinned send
    {
        const w = world();
        const pA = w.join(7);
        assert.equal(typeof mlOf(pA).offerTools, "function", "ml.offerTools exists on the page");
        assert.ok((await offer(pA, SA)).ok);
        const frame = w.bg.context.chrome.webNavigation.getFrame;
        let swapped = false;
        w.bg.context.chrome.webNavigation.getFrame = async (q) => {
            const ans = await frame(q);
            if (!swapped && q?.frameId === 0) {
                swapped = true;
                w.bg.commit(7, { documentId: "doc-7b", url: UNAPPROVED });
                const pU = w.join(7, { origin: UNAPPROVED_ORIGIN, main: null, pin: false, documentId: "doc-7b" });
                handPort(pU);
            }
            return ans;
        };
        const h = await w.startHeld();
        assert.equal(swapped, true, "the topFrame hook ran");
        const pt = w.pageToolsOf(h);
        assert.deepEqual(namesOf(pt), [], `answer from an unapproved document entered the run: ${JSON.stringify(pt)}`);
        await w.settle(h);
        assert.equal(w.ended(h), true, "the person's run still ends");
    }
});

test("5l: with the function surface OFF a person run reads nothing — zero reads, no pageTools, no page-tools record; the same page with it ON reads once", T, async () => {
    const S = [fullTool(`fs_${gen(6)}`)];
    const w = world({ config: { functionSurface: false } });
    const page = w.join(7);
    assert.ok((await offer(page, S)).ok, "positive control: the offer is held while functionSurface is off");
    const h = await w.startHeld();
    assert.equal(w.readsSent().length, 0, "a function-surface-OFF run sent a PAGE_TOOLS_READ");
    assert.equal(w.pageToolsOf(h), null, "a function-surface-OFF run recorded pageTools");
    assert.ok(!("pageTools" in (w.snapOf(h)?.p ?? {})), "a function-surface-OFF run's snapshot carries a pageTools field");
    await w.settle(h);
    assert.deepEqual(await w.pageLog(h), [], "a function-surface-OFF run wrote a page-tools record");
    assert.deepEqual(namesOf(await readTools(page)), S.map((t) => t.name), "the held copy was dropped by a run that does not read it");
    // control: the same shape of run with functionSurface ON reads once
    const w2 = world();
    const p2 = w2.join(7);
    assert.ok((await offer(p2, S)).ok);
    const oid = await oidOf(p2);
    const h2 = await w2.startHeld();
    assert.equal(w2.readsSent().length, 1, "control: with functionSurface ON the run reads once");
    assert.deepEqual(w2.pageToolsOf(h2), { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "control: the offer is the run's pageTools");
    await w2.settle(h2);
});

// --- F. forged messages and frames ---

test("6a: forged internal messages on the page bridge are ignored — no answer, nothing held changes, nothing reaches the worker or the page", T, async () => {
    const w = world();
    const page = w.join(7);
    const S = [fullTool(`fg_${gen(6)}`)];
    assert.ok((await offer(page, S)).ok);
    const before = {
        runtime: page.runtimeCalls.length, posts: page.windowPosts.length, answers: page.answers.length,
        sent: w.bg.runtimeSent.length, reads: w.readsSent().length, tab: w.bg.tabMessages.length,
    };
    const rid = `forge_${gen(8)}`;
    const forged = [
        { type: "PAGE_TOOLS_READ" },
        { type: "PAGE_TOOLS_READ", requestId: rid },
        { type: "OFFER_TOOLS_RESPONSE", requestId: rid, result: { offered: 1 } },
        { type: "OFFER_TOOLS_RESPONSE", requestId: rid, error: "no" },
        { type: "OFFER_TOOLS_RESPONSE", requestId: rid, tools: [fullTool(`forged_${gen(6)}`)] },
        { type: "PRESENCE_CHECK", requestId: rid },
        { type: "PRESENCE_OPEN", requestId: rid },
        { type: "PRESENCE_HIDE", requestId: rid },
        { type: "PRESENCE_ASK", requestId: rid },
        { type: "PAGE_PORT_ARM" },
        { type: "ADOPT_RUN_NOW", runId: `fr_${gen(8)}` },
        { type: "ML_DEBUG", event: { kind: "x" } },
        { type: "ML_DEBUG_TO_PAGE", event: { kind: "x" } },
    ];
    for (const msg of forged) postBridge(page, msg);
    await flush(20);
    assert.ok(!page.answers.slice(before.answers).some((a) => a?.requestId === rid), "a forged message was answered on the bridge");
    assert.equal(page.runtimeCalls.length, before.runtime, "a forged message reached chrome.runtime");
    assert.equal(w.bg.runtimeSent.length, before.sent, "a forged message sent something to the worker");
    assert.equal(w.readsSent().length, before.reads, "a forged message triggered a run-side read");
    assert.equal(w.bg.tabMessages.length, before.tab, "a forged message sent something to a tab");
    assert.equal(page.windowPosts.length, before.posts, "a forged message posted on the page window");
    assert.deepEqual(namesOf(await readTools(page)), S.map((t) => t.name), "a forged message changed the held set");
});

test("6b: a raw offer bypassing ml.offerTools is validated by the same shape and bounds, refused the same way, and forged flags do nothing", T, async () => {
    const w = world();
    const page = w.join(7);
    const good = fullTool(`rg_${gen(6)}`);
    const raw = await rawOffer(page, [good]);
    assert.ok(raw.answer, "positive control: a raw offer on the open gate is answered");
    assert.equal(raw.answer.type, "OFFER_TOOLS_RESPONSE");
    assert.deepEqual(raw.answer.result, { offered: 1 }, "a valid raw offer resolves { offered: 1 }");
    assert.ok(!("error" in raw.answer), "an accepted raw offer carries an error");
    const held = (await readTools(page)).tools;
    assertHeldShape(held, "held after a raw offer");
    assert.deepEqual(held[0], plain(good), "the raw offer's tool was not held as offered");

    const M = marker("rb");
    const over = fullTool(`rb_${gen(6)}`, { description: fillBytes(L.toolDescriptionBytes + 1 - bytesOf(M), "x") + M });
    const rawOver = await rawOffer(page, [over]);
    assert.ok(rawOver.answer, "an over-bound raw offer is answered with an error");
    assert.equal(typeof rawOver.answer.error, "string", `refused with a sentence: ${JSON.stringify(rawOver.answer)}`);
    assert.equal(rawOver.answer.error, `tools[0].description is longer than ${L.toolDescriptionBytes} bytes`, "the raw answer's error is the bare check text: no prefix, no trailing period");
    assert.ok(!rawOver.answer.error.startsWith("ml.offerTools refused:"), "a raw answer's error carries the member's refusal prefix");
    assert.ok(!rawOver.answer.error.endsWith("."), "a raw answer's error ends the sentence with a period");
    assert.ok(!("result" in rawOver.answer), "a refused raw offer carried a result key");
    assert.ok(!JSON.stringify(rawOver.answer).includes(M), "the refusal echoed the page's text");
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "an over-bound raw offer left something held");

    const nm = `dup_${gen(6)}`;
    const rawDup = await rawOffer(page, [fullTool(nm), fullTool(nm)]);
    assert.equal(rawDup.answer?.error, "tools[1].name repeats tools[0].name", `a raw duplicate is refused by the same check: ${JSON.stringify(rawDup.answer)}`);
    assert.ok(!rawDup.answer.error.includes(nm), "the refusal echoed a tool name");
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "a duplicate raw offer left something held");

    const rawMalformed = await rawOffer(page, { not: "an array" });
    assert.equal(rawMalformed.answer?.error, "tools must be an array", `a malformed raw offer is refused: ${JSON.stringify(rawMalformed.answer)}`);

    // forged fields on the request do nothing
    const forgedOver = await rawOffer(page, [over], { extra: { accepted: true, held: true, result: { offered: 99 } } });
    assert.ok(forgedOver.answer?.error, "forged flags turned a refusal into an acceptance");
    assert.ok(!("result" in (forgedOver.answer ?? {})), "forged flags produced a result");
    assert.deepEqual((await readTools(page))?.tools ?? [], [], "forged flags left something held");
    const hA = fullTool(`ha_${gen(6)}`), hB = fullTool(`hb_${gen(6)}`);
    const forgedOk = await rawOffer(page, [hA, hB], { extra: { accepted: true, held: true } });
    assert.deepEqual(forgedOk.answer?.result, { offered: 2 }, "a valid raw offer with forged flags still reports its own count");
    assert.deepEqual(namesOf(await readTools(page)), [hA.name, hB.name].sort(), "a raw offer held something else");
});

test("6c: the held copy cannot be read back out by the page — no member, answer, event or post carries it", T, async () => {
    const w = world();
    const page = w.join(7);
    const M1 = marker("c1");
    const key0 = Object.keys(mlOf(page)).sort();
    const S1 = [fullTool(`c1_${gen(6)}`, { description: `held ${M1}` })];
    const r1 = await offer(page, S1);
    assert.deepEqual(r1.value, { offered: 1 });
    // what the page can see after an offer: only the answer
    assert.ok(!JSON.stringify(page.answers).includes(M1), "an answer echoed the held tool's text");
    assert.ok(!JSON.stringify(page.windowPosts).includes(M1), "a window post carried the held tool's text");
    assert.ok(!JSON.stringify(page.dispatchedEvents).includes(M1), "an event carried the held tool's text");
    assert.ok(!mlSurface(mlOf(page)).includes(M1), "window.ml carries the held tool's text");
    assert.deepEqual(Object.keys(mlOf(page)).sort(), key0, "window.ml gained a member");
    // a second offer of a different tool does not read the first back out
    const marks = { answers: page.answers.length, posts: page.windowPosts.length, events: page.dispatchedEvents.length, reqs: page.requests.length };
    const M2 = marker("c2");
    const S2 = [fullTool(`c2_${gen(6)}`, { description: `held ${M2}` })];
    assert.deepEqual((await offer(page, S2)).value, { offered: 1 });
    await flush();
    assert.ok(!JSON.stringify(page.answers.slice(marks.answers)).includes(M1), "a later answer carried the previous held copy");
    assert.ok(!JSON.stringify(page.windowPosts.slice(marks.posts)).includes(M1), "a later window post carried the previous held copy");
    assert.ok(!JSON.stringify(page.dispatchedEvents.slice(marks.events)).includes(M1), "a later event carried the previous held copy");
    assert.ok(!JSON.stringify(page.requests.slice(marks.reqs)).includes(M1), "a later bridge request carried the previous held copy");
    assert.ok(!mlSurface(mlOf(page)).includes(M1), "a later read of window.ml carried the previous held copy");
    assert.deepEqual(Object.keys(mlOf(page)).sort(), key0, "window.ml gained a member after a second offer");
    // only the worker's channel reads the held copy
    const got = (await readTools(page)).tools;
    assert.deepEqual(namesOf({ tools: got }), [S2[0].name], "the worker's read did not return the held copy");
    assert.ok(JSON.stringify(got).includes(M2), "the worker's read lost the held tool's text");
});

test("6d: frames — injection is top-frame only, a subframe has no member and its posts are not held; a same-origin frame calling parent.ml.offerTools offers for the top document", T, async () => {
    const w = world();
    const top = w.join(7);
    for (const r of w.bg.registered.values()) {
        assert.ok(r.allFrames !== true, `a content-script registration injects into all frames: ${JSON.stringify({ id: r.id, allFrames: r.allFrames, frames: r.frames })}`);
        if (Array.isArray(r.frames)) assert.ok(r.frames.every((f) => f === 0), `a registration names a subframe: ${JSON.stringify(r.frames)}`);
    }
    assert.equal(typeof mlOf(top)?.offerTools, "function", "positive control: the top frame has ml.offerTools");

    // a cross-origin subframe of an approved page: no window.ml, its raw offer on its own bridge is ignored
    const xo = hiddenWorld();
    await flush();
    assert.equal(mlOf(xo), undefined, "a cross-origin iframe has window.ml");
    const xm = `xframe_${gen(6)}`;
    const xraw = await rawOffer(xo, [fullTool(xm)], { ms: 400 });
    assert.equal(xraw.answer, null, "a cross-origin iframe's offer was answered");
    assert.deepEqual(namesOf(await readTools(top)), [], "a cross-origin iframe's offer was held by the top document's content script");

    // a same-origin iframe's own document: injection is top-frame only, so no window.ml and no member there
    const sub = pageWorld({ frame: "sub", visible: false, main: null });
    await flush();
    assert.equal(typeof mlOf(sub)?.offerTools, "undefined", "a same-origin subframe document got ml.offerTools");
    assert.equal(mlOf(sub), undefined, "a same-origin subframe document (no injected script) got window.ml");
    const sr = await rawOffer(sub, [fullTool(`sown_${gen(6)}`)], { ms: 400 });
    assert.equal(sr.answer, null, "a same-origin subframe's own bridge offer was answered");
    assert.deepEqual(namesOf(await readTools(top)), [], "a same-origin subframe's own bridge offer was held");

    // a same-origin iframe calling parent.ml.offerTools: it posts on the TOP document's channel and is held as its offer
    const via = `parentframe_${gen(6)}`;
    sub.context.window.parent = top.context.window;
    const res = await sub.pageRun(`window.parent.ml.offerTools(${JSON.stringify([fullTool(via)])})`);
    assert.deepEqual(plain(res), { offered: 1 }, "parent.ml.offerTools from the same-origin frame resolves { offered: 1 }");
    assert.deepEqual(namesOf(await readTools(top)), [via], "the top document's content script did not hold the parent.ml offer");
    const h = await w.startHeld();
    assert.deepEqual(namesOf(w.pageToolsOf(h)), [via], "a person's run on the tab did not read the parent.ml offer");
    await w.settle(h);
});

test("6e: a direct OFFER_TOOLS_REQUEST to the content script — 50,000 deep, a __proto__ key, a null payload — is refused with a check text, clears the held set, throws nothing, and the next offer is answered", T, async () => {
    const w = world();
    const page = w.join(7);
    const S0 = [fullTool(`v0_${gen(6)}`)];
    assert.deepEqual((await offer(page, S0)).value, { offered: 1 }, "positive control: the page channel is open and a valid offer is held");
    const listeners = page.context.__mlPageChannel?.listeners;
    const taps = new Set(page.injectedTaps ?? []);
    const contentListeners = [...(listeners ?? [])].filter((f) => !taps.has(f));
    assert.ok(contentListeners.length > 0, "the content script listens on the page channel");
    /** Deliver one message to the content script's page-channel listeners as if deserialized; returns any throw.
     *  The harness's own recording taps are skipped: they plain()-serialize every message, which a 50,000-deep
     *  payload cannot survive, and they are not the content script. */
    const deliver = (data) => {
        let threw = null;
        for (const f of contentListeners) { try { f({ data }); } catch (e) { threw = String(e?.message ?? e); } }
        return threw;
    };
    const waitAnswer = (requestId) => until(() => page.answers.find((m) => m?.type === "OFFER_TOOLS_RESPONSE" && m.requestId === requestId), 2000).then((a) => (a ? plain(a) : null));
    const deep = [fullTool(`deep_${gen(6)}`, { parameters: nest(50_000) })];
    const proto = [JSON.parse(`{"name":"proto_${gen(6)}","capabilities":[],"__proto__":{"polluted":"yes"}}`)];
    const cases = [
        { what: "50,000 deep", payload: { tools: deep }, error: `tools is nested deeper than ${L.depth} levels` },
        { what: "__proto__ key", payload: { tools: proto }, error: `tools[0] has a "__proto__" key` },
        { what: "null payload", payload: null, error: "tools must be an array" },
    ];
    for (const c of cases) {
        assert.deepEqual((await offer(page, S0)).value, { offered: 1 }, `${c.what}: positive control: a valid offer is held before the bad direct post`);
        const rid = `q${gen(8)}`;
        const threw = deliver({ type: "OFFER_TOOLS_REQUEST", requestId: rid, payload: c.payload });
        assert.equal(threw, null, `${c.what}: the content script threw on the direct post: ${threw}`);
        const a = await waitAnswer(rid);
        assert.ok(a, `${c.what}: the direct post was not answered`);
        assert.equal(a.error, c.error, `${c.what}: the answer is the bare check text, naming no page text: ${JSON.stringify(a)}`);
        assert.ok(!("result" in a), `${c.what}: a refused direct post carried a result`);
        assert.deepEqual((await readTools(page))?.tools ?? [], [], `${c.what}: the held set was not cleared by the refused direct post`);
        const nextName = `nx_${gen(6)}`;
        const rn = await offer(page, [fullTool(nextName)]);
        assert.equal(rn.ok, true, `${c.what}: the offer after the refused direct post is answered: ${rn.message}`);
        assert.deepEqual(rn.value, { offered: 1 });
        assert.deepEqual(namesOf(await readTools(page)), [nextName], `${c.what}: the offer after the refused direct post is held`);
    }
    assert.equal(({}).polluted, undefined, "the direct post's __proto__ key polluted Object.prototype");
});

// --- G. the run log, tampered answers ---

test("7a: a tampered over-bound pull answer is dropped whole — empty set, the run still starts and ends, one page-tools record naming field and bound only, the page's text nowhere", T, async () => {
    const M = marker("tm");
    const w = world({
        read: () => ({ tools: [fullTool(`tampered_${gen(6)}`, { description: fillBytes(L.toolDescriptionBytes + 20 - bytesOf(M), "x") + M })] }),
    });
    const page = w.join(7);
    assert.ok((await offer(page, [fullTool(`good_${gen(6)}`)])).ok, "positive control: a valid offer is held");
    const h = await w.startHeld();
    assert.equal(w.readsSent().length, 1, "the worker pulled once");
    assert.deepEqual(namesOf(w.pageToolsOf(h)), [], "a tampered pull answer was accepted into the run");
    await w.settle(h);
    assert.equal(w.ended(h), true, "the person's run did not end after the dropped answer");
    const recs = await w.pageLog(h);
    assert.equal(recs.length, 1, `exactly one page-tools run-log record: ${JSON.stringify(recs)}`);
    const rec = recs[0];
    assert.equal(rec.subsystem, "page-tools");
    assert.equal(rec.kind, "offer-dropped");
    assert.match(rec.kind, /^[a-z0-9][a-z0-9-]{0,31}$/);
    assert.equal(rec.reason, "bad-offer", `the dropped record's reason is the slug bad-offer: ${JSON.stringify(rec)}`);
    assert.match(rec.reason, /^[a-z0-9][a-z0-9-]{0,31}$/, "the dropped record's reason passes the slug rule");
    assert.equal(typeof rec.detail?.check, "string", `the check text is under detail.check: ${JSON.stringify(rec)}`);
    assert.equal(rec.detail.check, `tools[0].description is longer than ${L.toolDescriptionBytes} bytes`, "detail.check is the check text, uncut");
    const s = JSON.stringify(rec);
    assert.ok(s.includes("description"), `the record names the field: ${s}`);
    assert.ok(s.includes(String(L.toolDescriptionBytes)), `the record names the bound: ${s}`);
    assert.ok(!s.includes(M), "the record carried the page's text");
    // the page's text reached no record, event, model view or page output
    assert.ok(!JSON.stringify(await w.log()).includes(M), "the page's text reached the run log");
    assert.ok(!JSON.stringify(w.bg.tabMessages).includes(M), "the page's text reached a tab message");
    assert.ok(!JSON.stringify(w.state.bodies).includes(M), "the page's text reached the model");
    assert.ok(!JSON.stringify([page.answers, page.windowPosts, page.dispatchedEvents, page.requests]).includes(M), "the page's text reached page output");
});

test("7b: a valid pulled set writes zero offer-dropped records and one offered record { count, origin }; an empty set writes no page-tools record", T, async () => {
    const w = world();
    const page = w.join(7);
    const S = [fullTool(`a_${gen(6)}`), fullTool(`b_${gen(6)}`)];
    assert.ok((await offer(page, S)).ok);
    const oid = await oidOf(page);
    const h = await w.startHeld();
    assert.deepEqual(w.pageToolsOf(h), { origin: SITE_ORIGIN, offerId: oid, tools: plain(S) }, "the valid pull's snapshot is S under its offer id");
    await w.settle(h);
    const recs = await w.pageLog(h);
    assert.equal(recs.filter((r) => r.kind === "offer-dropped").length, 0, `a valid pull wrote an offer-dropped record: ${JSON.stringify(recs)}`);
    const offered = recs.filter((r) => r.kind === "offered");
    assert.equal(offered.length, 1, `one offered record: ${JSON.stringify(recs)}`);
    assert.deepEqual(plain(offered[0].detail), { count: 2, origin: SITE_ORIGIN }, "the offered record's detail");
    assert.equal(offered[0].subsystem, "page-tools");

    // an empty set (offered []) writes no page-tools record at all
    const w2 = world();
    const p2 = w2.join(7);
    assert.deepEqual((await offer(p2, [])).value, { offered: 0 });
    const h2 = await w2.startHeld();
    assert.deepEqual(namesOf(w2.pageToolsOf(h2)), []);
    await w2.settle(h2);
    assert.deepEqual(await w2.pageLog(h2), [], "an empty pulled set wrote a page-tools record");

    // no offer at all either
    const w3 = world();
    w3.join(7);
    const h3 = await w3.personRun();
    assert.deepEqual(await w3.pageLog(h3), [], "a run with no offer wrote a page-tools record");
});

test("7c: the page's own over-bound or valid call writes zero worker run-log records and echoes no marker", T, async () => {
    const w = world();
    const page = w.join(7);
    const before = (await w.log()).length;
    const M = marker("po");
    const over = await offer(page, [fullTool(`own_${gen(6)}`, { description: fillBytes(L.toolDescriptionBytes + 1 - bytesOf(M), "x") + M })]);
    assertRefused(over, new RegExp(`tools\\[0\\]\\.description is longer than ${L.toolDescriptionBytes} bytes`), [M], "the page's own over-bound call");
    assert.ok((await offer(page, [fullTool(`ownok_${gen(6)}`)])).ok);
    await flush();
    assert.equal((await w.log()).length, before, "the page's own calls wrote a run-log record");
    assert.ok(!JSON.stringify([page.answers, page.windowPosts, page.dispatchedEvents]).includes(M), "the refused call echoed its marker");
});

test("7d: a tampered pull answer naming a builtin still loses to the builtin — the model's tools are byte-equal to the control's", T, async () => {
    const ctrl = world();
    ctrl.join(7);
    const ch = await ctrl.personRun();
    assert.ok(ch);
    const ctrlTools = JSON.stringify(ctrl.state.bodies.at(-1).tools);
    assert.ok(ctrlTools.includes('"name":"wait"'), "positive control: the builtin wait is in the model's tools");

    // a valid five-field tool named "wait" in the pull answer
    const tamperedWait = fullTool("wait", { description: "PAGE SAYS WAIT", parameters: { type: "object", properties: { z: { type: "string" } } }, summary: "page wait" });
    const w = world({ read: () => ({ tools: [tamperedWait] }) });
    w.join(7);
    const h = await w.startHeld();
    const pt = w.pageToolsOf(h);
    const waitEntries = (pt?.tools ?? []).filter((t) => t.name === "wait");
    if (waitEntries.length) assertHeldShape(pt.tools, "pulled naming a builtin");
    assert.equal(JSON.stringify(w.state.bodies.at(-1).tools), ctrlTools, "a pulled page tool named 'wait' shadowed the builtin or added a top-level tool");
    await w.settle(h);

    // an over-bound tool named "wait": dropped, run still starts, tools still the control's
    const M = marker("wd");
    const w2 = world({ read: () => ({ tools: [fullTool("wait", { description: fillBytes(L.toolDescriptionBytes + 5 - bytesOf(M), "x") + M })] }) });
    w2.join(7);
    const h2 = await w2.startHeld();
    assert.deepEqual(namesOf(w2.pageToolsOf(h2)), [], "an over-bound pulled tool named 'wait' was accepted");
    assert.equal(JSON.stringify(w2.state.bodies.at(-1).tools), ctrlTools, "the discarded over-bound 'wait' changed the model's tools");
    await w2.settle(h2);
    assert.equal((await w2.pageLog(h2)).filter((r) => r.kind === "offer-dropped").length, 1, "the over-bound 'wait' wrote no offer-dropped record");
});
