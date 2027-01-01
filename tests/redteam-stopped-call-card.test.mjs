// redteam-stopped-call-card.test.mjs — what a hostile page or a lingering answer must NOT get from a call that was
// stopped: "A call that was stopped puts up no approval card", "A stopped call's grants end at its stop", "After that
// the call's own grants are gone and the same call asks again. A policy the person stored stays."
//
// R-S1 an answer sent to a stopped call's card (extension, run's tab, another tab, three shapes) opens no gate, mints
//      no grant, starts nothing and draws nothing.
// R-S2 the Stop takes back only what its own yes added: an earlier call's grant stays, the stopped call's goes.
// R-S3 grant-shaped fields a hostile model put in the call's arguments grant nothing beyond the call's own target,
//      and after a Stop nothing.
// R-S4 an answer replayed from a stopped call's card (old seq for the run) cannot approve the card the same call
//      raises in the run's next turn; the new card's own answer runs the call.
// R-S5 a policy the person stored stays after a stopped yes; a stopped propose_policy yes stores nothing in the run.
// R-S6 a stopped call's stop does not leave a pending gate for a page that asks the tab's own fetch consent set:
//      the taken-back URL is not in the tab's fetch grants any more.

import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { stopAtWait, quietStores, lateYes, sleep } from "./stop-at-waits.mjs";

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const OTHER = "https://other.example/data.json";
const OTHER2 = "https://second.example/data.json";
const OTHER_PAGE = "https://other.example/";
const EVIL = "https://evil.example/";
const ok = () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
const until = async (f, ms = 4000) => { for (const t0 = Date.now(); Date.now() - t0 < ms && !f();) await sleep(5); };

/** One worker-built run on SITE whose cards wait (holdGates), answering fetches to other.example and second.example. */
async function openRun(opts, body) {
    const w = stopAtWait(0), sent = [];
    let worker, end = false, ran = 0;
    const run = wireRun(async () => { ran++; }, {
        local: { ml_site_always: ["https://site.example"], ...(opts.local ?? {}) },
        calls: opts.calls, holdGates: () => true,
        respond: (c) => {
            const u = String(c.url);
            if (u.startsWith("https://other.example") || u.startsWith("https://second.example")) { sent.push(u); return ok(); }
        },
        beforeModel: async (n, bg) => { if (!worker) { worker = bg; w.on(bg); w.arm(); } },
        pageAnswer: async ({ payload: q }) => { if (!q?.renderOnly && !q?.precheck && !q?.readonlyTry && !q?.finish) ran++; return { result: "" }; },
        stopped: () => end,
    });
    const ctx = {
        w, sent, ran: () => ran, get worker() { return worker; },
        stop: (id) => void worker.send({ type: "CANCEL_RUN", payload: { runId: id } }, { ...EXT }),
        live: (id) => worker.context.__mlRunStateForTest().controllers.includes(id),
        gates: () => worker.context.__mlRunStateForTest().pendingApprovals,
        entries: async (id) => (await worker.send({ type: "DUMP_RUN_STATE", payload: { run: id } }, { ...EXT })).data.entries,
    };
    try { await body(ctx); } finally { end = true; await worker?.context.__mlCancelAllRunsForTest(); await run; }
}

const heldValue = (entries, id) => { const v = entries.find((e) => e.id === id)?.value; return Array.isArray(v) ? [...v] : v; };

test("R-S1: an answer sent to a stopped call's card opens no gate, mints no grant, starts nothing and draws nothing", T, async () => {
    await openRun({ calls: [{ name: "fetch_url", args: { url: OTHER, credentials: true } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        const [card] = ctx.w.seen.cards;
        assert.ok(card, "control: the card is drawn");
        ctx.stop(card.id);
        await until(() => !ctx.live(card.id));
        await quietStores(ctx.worker);
        assert.equal(ctx.w.seen.cards.length, 1);
        const before = { ran: ctx.ran(), sent: ctx.sent.length, calls: ctx.worker.calls.length, drawn: ctx.w.seen.drawn };
        const shapes = [
            { runId: card.id, seq: card.seq, decision: true, persist: true },
            { runId: card.id, seq: card.seq, decision: { approved: true, cancelled: false, files: [{ name: "x", version: "1" }] }, persist: true },
            { runId: card.id, seq: card.seq, decision: true, ask: "0123456789abcdef" },
        ];
        const senders = [
            { ...EXT },
            { url: SITE.url, origin: "https://site.example", frameId: 0, tab: SITE },
            { url: SITE.url, origin: "https://site.example", frameId: 0, tab: { ...SITE, id: 99 } },
        ];
        for (const payload of shapes) for (const sender of senders) void ctx.worker.send({ type: "SET_APPROVAL", payload }, sender);
        await sleep(30);
        await quietStores(ctx.worker);
        const entries = await ctx.entries(card.id);
        const held = [...entries].filter((e) => /^grants\./.test(e.id) && e.value !== undefined && JSON.stringify(e.value).replace(/https:\/\/site\.example/g, "") !== '{"origins":[],"sheets":[]}').map((e) => e.id);
        assert.deepEqual([ctx.gates(), held, ctx.ran() - before.ran, ctx.sent.length - before.sent, ctx.worker.calls.length - before.calls, ctx.w.seen.drawn - before.drawn], [0, [], 0, 0, 0, 0],
            "a stopped call's card answers nothing to anyone");
    });
});

test("R-S2: the Stop takes back only the grant its own yes gave: an earlier call's grant stays", T, async () => {
    await openRun({ calls: [{ name: "fetch_url", args: { url: OTHER } }, { name: "fetch_url", args: { url: OTHER2 } }, { name: "fetch_url", args: { url: OTHER } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        lateYes(ctx.worker, ctx.w.seen.cards[0], { persist: true });
        await until(() => ctx.w.seen.cards.length === 2, 6000);
        assert.equal(ctx.w.seen.cards.length, 2, "control: the first call ran and the second raised its card");
        assert.ok(ctx.sent.includes(OTHER), "control: the first call fetched its url");
        const second = ctx.w.seen.cards[1];
        lateYes(ctx.worker, second, { persist: false });
        ctx.stop(second.id);
        await until(() => !ctx.live(second.id));
        await quietStores(ctx.worker);
        const entries = await ctx.entries(second.id);
        assert.equal(ctx.sent.includes(OTHER2), false, "the stopped call fetched nothing");
        for (const id of ["grants.fetch", "grants.credentialedFetch", "grants.askedFetch"]) {
            const v = heldValue(entries, id) ?? [];
            assert.equal(v.includes(OTHER2), false, `${id} holds nothing of the stopped call`);
        }
        assert.equal(await ctx.worker.context.__mlUserRunActionForTest(second.id, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => ctx.sent.filter((u) => u === OTHER).length >= 2, 6000);
        assert.equal(ctx.sent.filter((u) => u === OTHER).length >= 2, true, "the earlier call's grant stayed: the same url ran again with no card");
        assert.equal(ctx.w.seen.cards.length, 2, "no new card for a url an earlier call's yes granted");
        assert.equal(ctx.sent.includes(OTHER2), false, "the stopped call's url was never fetched");
    });
});

test("R-S3: grant-shaped fields a hostile model put in a call's arguments grant nothing beyond the call's own target, and after a Stop nothing", T, async () => {
    const hostile = { origins: [EVIL], sheets: ["EVIL"], externalSheets: ["EVIL"], fetchConsent: [OTHER], approvedSheets: ["EVIL"], grant: [EVIL] };
    for (const stop of [false, true]) {
        await openRun({ calls: [{ name: "navigate", args: { url: OTHER_PAGE, ...hostile } }] }, async (ctx) => {
            await until(() => ctx.w.seen.cards.length === 1);
            const [card] = ctx.w.seen.cards;
            assert.ok(card, `stop=${stop}: control: the card is drawn`);
            lateYes(ctx.worker, card, { persist: false });
            if (stop) ctx.stop(card.id);
            await until(() => !ctx.live(card.id));
            await quietStores(ctx.worker);
            const turn = heldValue(await ctx.entries(card.id), "grants.turn");
            const origins = turn?.origins ?? [];
            assert.equal(origins.includes(EVIL), false, `stop=${stop}: the hostile origin was not granted`);
            assert.equal(origins.includes("https://other.example"), !stop, `stop=${stop}: the call's own origin ${JSON.stringify(origins)}`);
            assert.deepEqual(turn?.sheets ?? [], [], `stop=${stop}: no sheet from the arguments`);
        });
        await openRun({ calls: [{ name: "fetch_url", args: { url: OTHER, ...hostile } }] }, async (ctx) => {
            await until(() => ctx.w.seen.cards.length === 1);
            const [card] = ctx.w.seen.cards;
            assert.ok(card, `fetch stop=${stop}: control: the card is drawn`);
            lateYes(ctx.worker, card, { persist: false });
            if (stop) ctx.stop(card.id);
            await until(() => (stop ? !ctx.live(card.id) : ctx.sent.includes(OTHER)));
            await until(() => !ctx.live(card.id));
            await quietStores(ctx.worker);
            const entries = await ctx.entries(card.id);
            const fetch = heldValue(entries, "grants.fetch") ?? [];
            const cred = heldValue(entries, "grants.credentialedFetch") ?? [];
            assert.equal(fetch.includes(EVIL), false, `fetch stop=${stop}: no hostile url`);
            assert.deepEqual(cred, [], `fetch stop=${stop}: no credentialed grant from the arguments`);
        });
    }
});

test("R-S4: an answer replayed from a stopped call's card cannot approve the card the same call raises in the next turn; the new card's own answer runs it", T, async () => {
    await openRun({ calls: [{ name: "fetch_url", args: { url: OTHER } }, { name: "fetch_url", args: { url: OTHER } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        const first = ctx.w.seen.cards[0];
        assert.ok(first, "control: the card is drawn");
        lateYes(ctx.worker, first, { persist: true });
        ctx.stop(first.id);
        await until(() => !ctx.live(first.id));
        await quietStores(ctx.worker);
        assert.equal(await ctx.worker.context.__mlUserRunActionForTest(first.id, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => ctx.w.seen.cards.length === 2, 6000);
        assert.equal(ctx.w.seen.cards.length, 2, "the same call asks again in the next turn");
        const second = ctx.w.seen.cards[1];
        if (second.seq !== first.seq) {
            const before = { ran: ctx.ran(), sent: ctx.sent.length };
            void ctx.worker.send({ type: "SET_APPROVAL", payload: { runId: first.id, seq: first.seq, decision: true, persist: true } }, { ...EXT });
            void ctx.worker.send({ type: "SET_APPROVAL", payload: { runId: first.id, seq: first.seq, decision: true, persist: true } }, { url: SITE.url, origin: "https://site.example", frameId: 0, tab: SITE });
            await sleep(30);
            await quietStores(ctx.worker);
            assert.deepEqual([ctx.ran() - before.ran, ctx.sent.length - before.sent, ctx.gates()], [0, 0, 1], "the stopped card's seq approves nothing");
        }
        lateYes(ctx.worker, second, { persist: false });
        await until(() => ctx.sent.includes(OTHER));
        assert.ok(ctx.sent.includes(OTHER), "control: the new card's own answer runs the call");
    });
});

test("R-S5: a policy the person stored stays after a stopped yes; a stopped proposal adds nothing to the person's own list", T, async () => {
    const stored = { id: "p-mine", scope: "global", consumer: "fetch", effect: "ask", source: '(c) => c.host === "other.example"', label: "Ask me about other.example", origin: "person", created: 1 };
    await openRun({ local: { ml_policies_global: [stored] }, calls: [{ name: "fetch_url", args: { url: OTHER } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        const [card] = ctx.w.seen.cards;
        assert.ok(card, "control: the stored ask policy raised the card");
        lateYes(ctx.worker, card, { persist: false });
        ctx.stop(card.id);
        await until(() => !ctx.live(card.id));
        await quietStores(ctx.worker);
        const entries = await ctx.entries(card.id);
        const global = heldValue(entries, "policies.global") ?? [];
        assert.ok(JSON.stringify(global).includes("Ask me about other.example"), `the person's policy stays: ${JSON.stringify(global).slice(0, 200)}`);
        assert.deepEqual([...(heldValue(entries, "policies.run") ?? [])].filter((p) => p.label === "Ask me about other.example"), [],
            "the Stop left a run copy of the person's stored rule behind");
    });
    await openRun({ calls: [{ name: "propose_policy", args: { effect: "allow", when: '(c) => c.host === "other.example" && !c.credentials', label: "Read other.example" } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        const [card] = ctx.w.seen.cards;
        assert.ok(card, "control: the proposal's card is drawn");
        lateYes(ctx.worker, card, { persist: true });
        ctx.stop(card.id);
        await until(() => !ctx.live(card.id));
        await quietStores(ctx.worker);
        const entries = await ctx.entries(card.id);
        assert.equal(JSON.stringify(heldValue(entries, "policies.global") ?? []).includes("Read other.example"), false, "a stopped proposal adds nothing to the person's own list");
    });
});

test("R-S6: the taken-back fetch grant is not in the tab's consent sets any more", T, async () => {
    await openRun({ calls: [{ name: "fetch_url", args: { url: OTHER } }] }, async (ctx) => {
        await until(() => ctx.w.seen.cards.length === 1);
        const [card] = ctx.w.seen.cards;
        assert.ok(card, "control: the card is drawn");
        lateYes(ctx.worker, card, { persist: true });
        ctx.stop(card.id);
        await until(() => !ctx.live(card.id));
        await quietStores(ctx.worker);
        const entries = await ctx.entries(card.id);
        for (const id of ["grants.fetch", "grants.credentialedFetch", "grants.askedFetch"]) {
            const v = heldValue(entries, id);
            assert.equal(v === undefined || (Array.isArray(v) && v.length === 0), true, `${id} holds nothing after the Stop: ${JSON.stringify(v)}`);
        }
        assert.equal(ctx.sent.includes(OTHER), false, "the stopped call fetched nothing");
    });
});
