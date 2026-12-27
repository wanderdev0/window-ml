// send-move-replaced.test.mjs — a newer move or detach of a run, and the older one still being made (docs/spec/MOVE_RUN.md).
//
// Each row is a run in the real bundle (`dist/background.js` in node:vm, tests/send-during-move-world.mjs). The older move
// is held at its read of the tab, the newer request is accepted, then the read is let go.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import "./stub-css.mjs";
import {
    T, TEXT, PDF, UNREADABLE, ticks, until, held, hudOn, sessionOf, world, move, chatSend, holdModel, queuedOnLiveTurn,
    queuedTab, notes, dropped, reader, holdMove, settled,
} from "./send-during-move-world.mjs";

/** The tabs the run log says the run moved to, in order. */
const made = async (w, hash) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.to);
const tabOf = (w, hash) => w.row(hash).page?.tabId ?? null;
const detach = (w, hash) => w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7));
const closeTab = async (w, hash, id) => {
    w.tabs.splice(w.tabs.findIndex((t) => t.id === id), 1);
    w.bg.closeTab(id);
    assert.ok(await until(() => tabOf(w, hash) === null), "held with no tab");
};

/** A queued move to tab 8, its turn ended, held at its read of the tab. */
async function beingMade() {
    const { w, hash, release } = await queuedOnLiveTurn();
    const making = holdMove(w, hash, 8);
    release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()), "the queued move is being made");
    assert.equal(tabOf(w, hash), 7, "and is not made yet");
    return { w, hash, making };
}

/** A message's turn, waiting on the model. */
async function liveTurn(w, hash) {
    const model = holdModel(w);
    assert.ok((await chatSend(w, hash, "again")).sent);
    assert.ok(await until(model.asked), "the turn is asking the model");
    return model;
}

/** Approves the navigate card the run is waiting on, one not answered before. */
async function approveNavigate(w, hash, answeredSeqs = new Set()) {
    const card = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event)
        .find((e) => e?.awaitingApproval && e.tool === "navigate" && !answeredSeqs.has(e.seq));
    assert.ok(await until(card), "the navigate card");
    const { seq } = card();
    answeredSeqs.add(seq);
    assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq, decision: "approve" })).ok);
}

/** A message whose turn calls `navigate`, approved; returns once the turn has ended. */
async function navigateTurn(w, hash, url, answeredSeqs) {
    w.port.send({ type: "events", sub: 9, hash });
    w.script.push({ name: "navigate", args: { url } });
    assert.ok((await chatSend(w, hash, "open it")).sent);
    await approveNavigate(w, hash, answeredSeqs);
    assert.ok(await until(w.idle(hash)), "the turn ends");
    await ticks(200);
}

// --- a newer move replaces an older one still being made ---

test("a newer move replaces an older one still being made: a placement between turns", T, async () => {
    const { w, hash, making } = await beingMade();
    assert.equal((await move(w, hash, 10)).data, true);
    making.release();
    await ticks(200);
    assert.deepEqual({ tab: tabOf(w, hash), made: await made(w, hash), dropped: await dropped(w, hash), queued: await queuedTab(w, hash) }, { tab: 10, made: [10], dropped: [], queued: undefined });
});

test("a newer detach replaces an older move still being made: a detach between turns", T, async () => {
    const { w, hash, making } = await beingMade();
    assert.equal((await detach(w, hash)).data, true);
    making.release();
    await ticks(200);
    assert.deepEqual({ tab: tabOf(w, hash), made: await made(w, hash), dropped: await dropped(w, hash), queued: await queuedTab(w, hash) }, { tab: null, made: [], dropped: [], queued: undefined });
});

test("a newer move to the tab the live turn is on replaces an older move still being made", T, async () => {
    const { w, hash, making } = await beingMade();
    const model = await liveTurn(w, hash);
    assert.equal((await move(w, hash, 7)).data, true);
    making.release();
    await ticks(100);
    model.release();
    assert.ok(await until(w.idle(hash)));
    await ticks(200);
    assert.deepEqual({ tab: tabOf(w, hash), made: await made(w, hash), queued: await queuedTab(w, hash) }, { tab: 7, made: [], queued: undefined });
});

for (const [what, ask, tab, moves] of [
    ["a move accepted by a live turn", (w, hash) => move(w, hash, 10), 10, [10]],
    ["a detach accepted by a live turn", detach, null, []],
]) {
    test(`a newer request replaces an older move still being made: ${what}`, T, async () => {
        const { w, hash, making } = await beingMade();
        const model = await liveTurn(w, hash);
        const newer = await ask(w, hash);
        assert.ok(newer.data?.queued, `queued: ${JSON.stringify(newer)}`);
        model.release();
        assert.ok(await until(w.idle(hash)));
        await ticks(200);
        making.release();
        await ticks(200);
        assert.deepEqual({ tab: tabOf(w, hash), made: await made(w, hash), queued: await queuedTab(w, hash) }, { tab, made: moves, queued: undefined });
    });
}

test("a newer move replaces an older one still being made: the run's own navigate", T, async () => {
    const w = world();
    const seqs = new Set();
    w.script.push({ name: "navigate", args: { url: "https://news.example/" } });
    const start = await w.command({ type: "agent.start", runtime: "local", task: "probe", maxSteps: 1, target: { kind: "detached" } });
    assert.ok(start.ok, JSON.stringify(start));
    const hash = start.data.session.hash;
    const gate = held();
    let holding = false;
    w.hooks.onTabsGet = async (id) => {
        if (!holding && id === 4243 && !w.state().controllers.includes(hash) && (await w.bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.kind === "nav-opened")) {
            holding = true;
            await gate.promise;
        }
    };
    w.port.send({ type: "events", sub: 7, hash });
    await approveNavigate(w, hash, seqs);
    assert.ok(await until(() => holding), "the first navigate's move is being made");
    await navigateTurn(w, hash, "https://other.example/next", seqs);
    assert.equal(tabOf(w, hash), 4244, "the newer navigate's move is made");
    gate.release();
    await ticks(200);
    assert.deepEqual({ tab: tabOf(w, hash), made: await made(w, hash), queued: await queuedTab(w, hash) }, { tab: 4244, made: [4244], queued: undefined });
});

// --- the run's own navigate and the person's move ---

test("a navigate leaves the person's move alone while it is being made: it opens no tab, and the move is made", T, async () => {
    const { w, hash, making } = await beingMade();
    await closeTab(w, hash, 7);
    const before = w.turns().length;
    await navigateTurn(w, hash, "https://news.example/");
    const said = w.turns().slice(before).flatMap((b) => b.messages.filter((m) => m.role === "tool").map((m) => String(m.content)));
    const opened = w.bg.tabsCreated.length;
    making.release();
    await ticks(200);
    assert.deepEqual({ opened, told: said.some((s) => s.includes("The person asked to move this run to another tab")), tab: tabOf(w, hash) }, { opened: 0, told: true, tab: 8 });
});

test("a person's move that was replaced does not hold a navigate back", T, async () => {
    const { w, hash, making } = await beingMade();
    assert.equal((await move(w, hash, 10)).data, true);
    await closeTab(w, hash, 10);
    await navigateTurn(w, hash, "https://news.example/");
    const opened = w.bg.tabsCreated.length;
    making.release();
    await ticks(200);
    assert.deepEqual({ opened, tab: tabOf(w, hash), made: await made(w, hash) }, { opened: 1, tab: 4243, made: [10, 4243] });
});

// --- a queued move that meets a turn, or finds nothing left to do ---

/** The worker's clock, stopped and moved by hand: its `Date` and its timers of a second or more. */
function clock(w) {
    const ctx = w.bg.context;
    vm.runInContext("(() => { const R = Date; const t0 = R.now(); globalThis.__skew = 0; globalThis.Date = class extends R {"
        + " constructor(...a) { if (a.length) super(...a); else super(t0 + globalThis.__skew); } static now() { return t0 + globalThis.__skew; } }; })()", ctx);
    const timers = [];
    const real = ctx.setTimeout;
    ctx.setTimeout = (fn, ms, ...args) => { if (!(ms >= 1000)) return real(fn, ms, ...args); timers.push({ due: vm.runInContext("Date.now()", ctx) + ms, fn }); return `fake${timers.length}`; };
    return {
        async advance(ms) {
            vm.runInContext(`globalThis.__skew += ${ms}`, ctx);
            const now = vm.runInContext("Date.now()", ctx);
            for (const t of timers.filter((x) => x.due <= now && !x.done)) { t.done = true; t.fn(); }
            await ticks(100);
        },
    };
}

test("a queued move being made gives way to a message's turn and goes back in the queue, with no deadline against that turn", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    const time = clock(w);
    const r = reader(w);
    const first = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    release();
    assert.ok(await until(w.idle(hash)));
    await ticks(100);
    assert.equal(await queuedTab(w, hash), 8, "the move waits for the message");
    const making = holdMove(w, hash, 8);
    r.answer(UNREADABLE);
    await first;
    assert.ok(await until(making.holding), "the move is being made again");
    const model = await liveTurn(w, hash);
    await time.advance(61000);
    making.release();
    await ticks(100);
    const waiting = { queued: await queuedTab(w, hash), dropped: await dropped(w, hash), tab: tabOf(w, hash) };
    model.release();
    assert.ok(await until(w.idle(hash)));
    await ticks(200);
    assert.deepEqual({ waiting, tab: tabOf(w, hash), made: await made(w, hash) }, { waiting: { queued: 8, dropped: [], tab: 7 }, tab: 8, made: [8] });
});

test("a held-back detach of a run that has no tab by 60 s says nothing", T, async () => {
    const { w, hash } = await settled();
    const model = holdModel(w);
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(model.asked), "the turn is asking the model");
    assert.ok((await detach(w, hash)).data?.queued);
    const time = clock(w);
    const r = reader(w);
    chatSend(w, hash, TEXT, { files: [PDF] }).catch(() => {});   // never answered
    assert.ok(await until(() => r.asked() > 0));
    model.release();
    assert.ok(await until(w.idle(hash)));
    await ticks(100);
    assert.equal(await queuedTab(w, hash), -1, "the detach waits for the message");
    await closeTab(w, hash, 7);
    await time.advance(61000);
    assert.deepEqual({ dropped: await dropped(w, hash), notMoved: notes(w, hash).filter((n) => /was not moved/.test(n.text)), queued: await queuedTab(w, hash) },
        { dropped: [], notMoved: [], queued: undefined });
});

// --- a session deleted while a message is on its way ---

test("a session deleted while a message is on its way to it: its tab is sent nothing of that message", T, async () => {
    const { w, hash } = await settled();
    const r = reader(w);
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    assert.ok((await w.command({ type: "session.delete", session: sessionOf(hash) })).ok);
    await ticks(100);
    const mark = w.bg.tabMessages.length;
    r.answer();
    const answer = await sending;
    await ticks(200);
    const after = w.bg.tabMessages.slice(mark).map(([, m]) => m);
    assert.deepEqual({ sent: answer.sent, adopted: after.filter((m) => m?.type === "ADOPT_RUN_NOW").length, shown: after.filter((m) => m?.event?.kind === "agent-say" && String(m.event.text).includes(TEXT)).length },
        { sent: false, adopted: 0, shown: 0 });
});
