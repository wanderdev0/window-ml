// send-during-move.test.mjs — a person's message sent while its run is moved to another tab (docs/spec/MOVE_RUN.md).
//
// Each row is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`). A race is
// played by starting one side N microtask steps after the other. The rule of every race (`judge`): a send answered as
// sent has its text in exactly one model request and in the next turn's history; a send answered as refused has it in
// none, now or later, and no `agent-say` shows it as delivered without the line that says it was not sent; and a run
// moved at once did not also take the message on the tab it left.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import vm from "node:vm";
import "./stub-css.mjs";
import { RUN_DETACHED, RUN_MOVED } from "../src/sw/page-route.ts";
import {
    T, STARTING, CHANGED_TABS, NOT_MOVED, TEXT, RESULT, PDF, PDF_DOC, UNREADABLE, PIXEL, ticks, micro, until, held, range, hudOn, pageOn, sessionOf,
    world, settled, move, chatSend, hudSend, userCount, NOT_SENT, shownAs, judge, pageBuilt, pageTurn, holdModel, queuedOnLiveTurn, queuedUnderSend,
    queuedTab, notes, dropped, movedNotes, STEP, reader, holdMove, answered, exported,
} from "./send-during-move-world.mjs";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");

/** A settled run whose tab 7 then closed, so it is held with no tab, with one detached call's result waiting. */
async function noTab(over) {
    const { w, hash } = await settled(over);
    w.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
    assert.ok(await until(() => w.row(hash)?.background?.waiting === 1), "the result waits");
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    assert.ok(await until(() => w.row(hash)?.page?.tabId == null), "held with no tab");
    return { w, hash };
}

/** {@link noTab}, then the worker evicted: a second one over the same storage, the run in no memory of it. */
async function evicted() {
    const idb = new IDBFactory();
    const { w, hash } = await noTab({ idb });
    await new Promise((r) => setTimeout(r, 100));
    const next = world({ idb, openTabs: w.tabs, local: w.bg.localStore, session: structuredClone(w.bg.sessionStore) });
    assert.ok(await until(() => next.row(hash)), "the new worker lists the row");
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!next.state().bgRuns.includes(hash), "the run is not held");
    return { w: next, hash };
}

/** Runs `one(n)` for every step and fails once, naming every step that broke the rule. */
async function everyStep(steps, one) {
    const failures = [];
    for (const n of steps) {
        const bad = await one(n);
        if (bad.length) failures.push(`step ${n}: ${bad.join("; ")}`);
    }
    assert.deepEqual(failures, []);
}

/** MOVE_RUN, then the send `n` microtask steps later. */
async function moveThenSend(w, hash, n, send) {
    const before = w.turns().length;
    const moving = move(w, hash);
    const sending = n ? (async () => { await micro(n); return send(w, hash); })() : send(w, hash);
    const [moved, sent] = await Promise.all([moving, sending]);
    return { before, moved, send: sent };
}

// --- a send just after MOVE_RUN ---

test("a message the chat page sends just after a settled run is moved reaches the model once, or is refused", T, async () => {
    await everyStep(range(0, 12), async (n) => {
        const { w, hash } = await settled();
        return judge(w, hash, await moveThenSend(w, hash, n, chatSend));
    });
});

test("a message sent from the in-page composer just after its run is moved away reaches the model once, or is refused", T, async () => {
    await everyStep(range(0, 12), async (n) => {
        const { w, hash } = await settled();
        return judge(w, hash, await moveThenSend(w, hash, n, hudSend));
    });
});

test("a message sent just after a run held with no tab is moved is delivered or refused, and the waiting task result is not lost", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await noTab();
        const raced = await moveThenSend(w, hash, n, chatSend);
        const bad = await judge(w, hash, raced);
        const carried = w.turns().slice(raced.before).filter((b) => JSON.stringify(b.messages).includes(RESULT));
        if (!carried.length && w.row(hash)?.background?.waiting !== 1) bad.push("the task result is neither in a request nor waiting");
        if (carried.length && JSON.stringify(carried.at(-1).messages).split(RESULT).length !== 2) bad.push("the latest request does not hold the task result exactly once");
        return bad;
    });
});

test("a message sent just after an evicted run with no tab is brought to a tab is refused with a reason, or delivered", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await evicted();
        return judge(w, hash, await moveThenSend(w, hash, n, chatSend));
    });
});

// --- MOVE_RUN just after a send ---

test("a move asked for just after a message is sent is refused as starting, or made, and the message keeps the rule", T, async () => {
    await everyStep(range(1, 10), async (n) => {
        const { w, hash } = await settled();
        const before = w.turns().length;
        const sending = chatSend(w, hash);
        const moving = (async () => { await micro(n); return move(w, hash); })();
        const [send, moved] = await Promise.all([sending, moving]);
        const bad = await judge(w, hash, { send, before, moved });
        if (moved.error !== undefined && moved.error !== STARTING) bad.push(`the move is refused with: ${moved.error}`);
        return bad;
    });
});

// --- the page's own send on a run it built ---

for (const type of ["START_RUN", "RESUME_RUN"]) {
    test(`a turn a page sends (${type}) on a run it built, around a move of that run, is delivered once or refused`, T, async () => {
        const failures = [];
        for (const [order, steps] of [["send after move", range(0, 10)], ["move after send", range(1, 10)]]) {
            for (const n of steps) {
                const { w, hash } = await pageBuilt();
                const before = w.turns().length;
                const after = order === "send after move";
                const first = after ? move(w, hash) : pageTurn(w, hash, type);
                const second = (async () => { await micro(n); return after ? pageTurn(w, hash, type) : move(w, hash); })();
                const [a, b] = await Promise.all([first, second]);
                const [moved, send] = after ? [a, b] : [b, a];
                const bad = await judge(w, hash, { send, before, moved });
                if (bad.length) failures.push(`${order}, step ${n}: ${bad.join("; ")}`);
            }
        }
        assert.deepEqual(failures, []);
    });
}

test("a message the chat page sends to a page-built run just after it is moved is not answered as sent and then dropped by the old page", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await pageBuilt();
        // The page's side of the relay, played: its handle answers "turn" and starts that turn (RESUME_RUN) from its tab.
        const relayed = [];
        w.hooks.onToPage = (msg, tab) => {
            relayed.push(tab);
            void w.bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: msg.text } }, pageOn(tab));
            return { outcome: "turn" };
        };
        const raced = await moveThenSend(w, hash, n, chatSend);
        const bad = await judge(w, hash, raced);
        if (bad.length && relayed.length) bad.push(`(relayed to tab ${relayed})`);
        return bad;
    });
});

// --- a queued move and a message still being read ---

for (const [who, send] of [["the chat page", chatSend], ["the in-page composer", hudSend]]) {
    test(`a queued move held back while ${who}'s message is being read is made by the turn that message starts`, T, async () => {
        const { w, hash, r, sending } = await queuedUnderSend(send);
        const before = w.turns().length;
        r.answer();
        const answer = await answered(w, hash, sending);
        const mine = w.turns().slice(before);
        const seen = { sent: answer.sent, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId,
            dropped: await dropped(w, hash), queued: await queuedTab(w, hash) };
        assert.deepEqual(seen, { sent: true, has: [1], movedToldIn: [1], tab: 8, dropped: [], queued: undefined }, answer.said);
        assert.deepEqual(await judge(w, hash, { send: answer, before }), []);
    });
}

// --- a queued move made by another turn while the message is being read ---

for (const [who, send, sentence] of [["the chat page", chatSend, CHANGED_TABS], ["the in-page composer", hudSend, RUN_MOVED]]) {
    test(`a queued move made by a finished task's turn while ${who}'s message is being read refuses the message`, T, async () => {
        const { w, hash, r, sending } = await queuedUnderSend(send, { config: { taskNotifyOnly: false } });
        const before = w.turns().length;
        w.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
        assert.ok(await until(() => w.turns().length > before && w.idle(hash)() && w.row(hash)?.page?.tabId === 8), "the task's turn made the move and ended");
        const taskTurn = w.turns().slice(before).map(movedNotes);
        r.answer();
        const answer = await answered(w, hash, sending);
        const seen = { taskTurn, sent: answer.sent, said: answer.said, announced: shownAs(w, hash, TEXT).says.length, requests: w.turns().filter((b) => userCount(b, TEXT)).length };
        assert.deepEqual(seen, { taskTurn: [1], sent: false, said: sentence, announced: 0, requests: 0 });
        await assertNotSent(w, hash, answer, TEXT);
        const { md, json } = await exported(w, hash);
        assert.deepEqual({ md: md.includes(TEXT), json: JSON.stringify(json.messages).includes(TEXT) }, { md: false, json: false });
    });
}

// --- the chat page's answer to a turn refused because the run changed tabs ---

test("a send refused because the run changed tabs answers conflict, and the same command sent again is delivered", T, async () => {
    let command;
    const send = (w, hash, text, more) => {
        command = () => w.command({ type: "session.send", session: sessionOf(hash), text, ...more, idempotencyKey: "one-send" });
        return command();
    };
    const { w, hash, r, sending } = await queuedUnderSend(send, { config: { taskNotifyOnly: false } });
    const before = w.turns().length;
    w.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
    assert.ok(await until(() => w.turns().length > before && w.idle(hash)() && w.row(hash)?.page?.tabId === 8), "the task's turn made the move and ended");
    r.answer();
    const refused = await sending;
    assert.deepEqual({ ok: refused.ok, code: refused.error?.code }, { ok: false, code: "conflict" }, refused.error?.message);
    const at = w.turns().length;
    const asked = r.asked();
    const again = command();
    assert.ok(await until(() => r.asked() > asked), "the command runs again, not answered from the first one");
    r.answer();
    const answer = await answered(w, hash, again);
    const seen = { ok: answer.ok, mode: answer.data?.mode, requests: w.turns().slice(at).filter((b) => userCount(b, TEXT)).length };
    assert.deepEqual(seen, { ok: true, mode: "turn", requests: 1 });
});

test("a Continue refused because the run left its tab answers conflict with its own sentence", T, async () => {
    const w = world();
    w.script.push(STEP);
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 1 }, { keep: true });
    assert.ok(await until(() => w.idle(hash)() && w.row(hash)?.status === "capped"), "the run stops at its step limit");
    const gate = held();
    let adopting = false;
    w.hooks.onAdopt = async () => { adopting = true; await gate.promise; };
    const before = w.turns().length;
    const going = w.command({ type: "session.continue", session: sessionOf(hash) });
    assert.ok(await until(() => adopting), "the Continue is waiting on the page");
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    await ticks(100);
    gate.release();
    const answer = await going;
    await ticks(150);
    const seen = { ok: answer.ok, code: answer.error?.code, said: answer.error?.message, requests: w.turns().length - before };
    assert.deepEqual(seen, { ok: false, code: "conflict", said: "This session changed tabs before it could go on. Press Continue again.", requests: 0 });
    assert.equal((await move(w, hash)).data, true, "and the run is not left starting: it can be brought to a tab");
});

test("upgrade: a send an older version answered as not reachable is still answered from its record, and a new send is delivered", T, async () => {
    const { w, hash } = await settled();
    // What the older version left in session storage for a message refused because the run changed tabs.
    const old = { ok: false, error: { code: "unavailable", message: "the page this session ran on is not reachable (reloaded, or the extension cannot run there)" } };
    w.bg.sessionStore.ml_send_dedupe = { "this browser": [{ key: "old-send", type: "session.send", session: hash, at: Date.now(), result: old }] };
    const before = w.turns().length;
    const send = (key) => w.command({ type: "session.send", session: sessionOf(hash), text: TEXT, idempotencyKey: key });
    const repeat = await send("old-send");
    await ticks(100);
    assert.deepEqual({ answer: JSON.stringify(repeat), requests: w.turns().length - before }, { answer: JSON.stringify(old), requests: 0 }, "the old record cannot say whether it arrived, so it is not run again");
    const fresh = await answered(w, hash, send("new-send"));
    assert.deepEqual({ ok: fresh.ok, requests: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length }, { ok: true, requests: 1 });
});

// --- the rest of what the run is while a message is on its way ---

const bringable = async (w) => Array.from((await w.bg.send({ type: "LIST_BRINGABLE" }, hudOn(8))).data, (s) => s.hash);

test("the HUD's list leaves out a settled run while a message is on its way to it, and offers it again after", T, async () => {
    const { w, hash } = await settled();
    const r = reader(w);
    const before = await bringable(w);
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    const during = await bringable(w);
    r.answer(UNREADABLE);
    await answered(w, hash, sending);
    assert.deepEqual({ before, during, after: await bringable(w) }, { before: [hash], during: [], after: [hash] });
});

test("the HUD's list still offers a run whose turn is running while another message is on its way to it", T, async () => {
    const { w, hash } = await settled();
    const model = holdModel(w);
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(model.asked));
    const r = reader(w);
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    assert.deepEqual(await bringable(w), [hash]);
    r.answer();
    model.release();
    assert.ok((await answered(w, hash, sending)).sent);
});

test("a session deleted while a message is on its way to it hosts no turn for that message", T, async () => {
    const { w, hash } = await settled();
    const r = reader(w);
    const before = w.turns().length;
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    const gone = await w.command({ type: "session.delete", session: sessionOf(hash) });
    assert.ok(gone.ok, JSON.stringify(gone));
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, requests: w.turns().length - before, held: w.state().bgRuns.includes(hash) }, { sent: false, requests: 0, held: false });
});

test("a run with no tab that a second message's turn takes onto a tab while a first is on its way refuses the first", T, async () => {
    const { w, hash } = await settled();
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    assert.ok(await until(() => w.row(hash)?.page?.tabId == null), "held with no tab");
    const model = holdModel(w);
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(model.asked));
    const queued = await move(w, hash);
    assert.ok(queued.data?.queued, `queued: ${JSON.stringify(queued)}`);
    const r = reader(w);
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    model.release();
    assert.ok(await until(() => w.idle(hash)()));
    await ticks(100);
    const before = w.turns().length;
    assert.ok((await chatSend(w, hash, "the second")).sent);
    assert.ok(await until(() => w.turns().length > before && w.idle(hash)() && w.row(hash)?.page?.tabId === 8), "the second message's turn made the move and ended");
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, said: answer.said, requests: w.turns().filter((b) => userCount(b, TEXT)).length }, { sent: false, said: CHANGED_TABS, requests: 0 });
});

// --- a send that fails leaves the run movable ---

const movable = async (w, hash) => { const r = await move(w, hash); assert.equal(r.data, true, JSON.stringify(r)); };

for (const [what, more, onPdf] of [
    ["a file field that is not a file", { files: [{ name: "x" }] }],
    ["a PDF that will not read", { files: [PDF] }, () => UNREADABLE],
    ["a PDF reader that throws", { files: [PDF] }, () => { throw new Error("reader died"); }],
    ["images whose routing throws", { images: [PIXEL] }],
]) {
    test(`after a send refused for ${what}, the run can still be moved`, T, async () => {
        const { w, hash } = await settled();
        if (onPdf) w.hooks.onPdf = onPdf;
        const answer = await chatSend(w, hash, TEXT, more);
        assert.equal(answer.sent, false, `refused: ${answer.said}`);
        await movable(w, hash);
    });
}

test("of two sends in flight, the first refused for its file, the second is delivered exactly once", T, async () => {
    await everyStep([0, 1, 2, 4, 8, "while the first is being read"], async (n) => {
        const { w, hash } = await settled();
        const reader = held();
        let reading = false;
        w.hooks.onPdf = async () => { reading = true; await reader.promise; return UNREADABLE; };
        const before = w.turns().length;
        const first = chatSend(w, hash, "the refused one", { files: [PDF] });
        if (typeof n === "string") assert.ok(await until(() => reading));
        else await micro(n);
        const second = chatSend(w, hash);
        await ticks(50);
        reader.release();
        const [a, b] = await Promise.all([first, second]);
        const bad = [];
        if (a.sent) bad.push("the first is answered as sent");
        if (!b.sent) bad.push(`the second is refused: ${b.said}`);
        bad.push(...await judge(w, hash, { send: b, before }));
        if (w.turns().some((t) => userCount(t, "the refused one"))) bad.push("the refused one is in a request");
        return bad;
    });
});

// --- a message not sent, in the next turn and in the exports ---

/** A message not sent: absent from the next turn's history; an export that shows its bubble shows the not-sent line too. */
async function assertNotSent(w, hash, answer, text) {
    assert.equal(answer.sent, false, `answered as ${answer.sent ? "sent" : "refused"}: ${answer.said}`);
    const at = w.turns().length;
    assert.ok((await chatSend(w, hash, "follow up")).sent);
    assert.ok(await until(() => w.turns().length > at && w.idle(hash)()));
    assert.equal(userCount(w.turns()[at], text), 0, "absent from the next turn's history");
    const { md, json } = await exported(w, hash);
    const jsonText = JSON.stringify(json.messages);
    assert.deepEqual({
        markdownShowsItWithNoLine: md.includes(text) && !NOT_SENT.test(md),
        jsonShowsItWithNoLine: jsonText.includes(text) && !NOT_SENT.test(JSON.stringify(json)),
    }, { markdownShowsItWithNoLine: false, jsonShowsItWithNoLine: false });
}

test("a message refused for its file is in neither export as a sent message, and not in the next turn's history", T, async () => {
    const { w, hash } = await settled();
    w.hooks.onPdf = () => UNREADABLE;
    const answer = await hudSend(w, hash, TEXT, { files: [PDF] });
    await assertNotSent(w, hash, answer, TEXT);
    const { md, json } = await exported(w, hash);
    assert.equal(md.includes(TEXT) || JSON.stringify(json.messages).includes(TEXT), false, "no bubble: it was refused before it was announced");
});

test("a message sent while a queued move waited is in both exports once, as sent", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(hudSend);
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.equal(answer.sent, true, answer.said);
    const { md, json } = await exported(w, hash);
    // One bubble. It holds the text twice, as typed and as the model got it, so bubbles are counted, not occurrences.
    const bubbles = {
        md: md.split("## User Asked").slice(1).filter((part) => part.includes(TEXT)).length,
        json: json.messages.filter((m) => m.role === "user" && JSON.stringify(m).includes(TEXT)).length,
    };
    assert.deepEqual({ ...bubbles, notSent: NOT_SENT.test(md) || NOT_SENT.test(JSON.stringify(json)) }, { md: 1, json: 1, notSent: false });
});

// --- a move held back while a message is on its way ---

const DROPPED_HELD = { subsystem: "tab", kind: "move-dropped", reason: "held" };

/** The worker's clock, stopped and moved by hand: its `Date`, its timers of a second or more, and its alarms. */
function clock(w) {
    const ctx = w.bg.context;
    vm.runInContext("(() => { const R = Date; const t0 = R.now(); globalThis.__skew = 0; globalThis.Date = class extends R {"
        + " constructor(...a) { if (a.length) super(...a); else super(t0 + globalThis.__skew); } static now() { return t0 + globalThis.__skew; } }; })()", ctx);
    const now = () => vm.runInContext("Date.now()", ctx);
    const at = (ms) => vm.runInContext(`globalThis.__skew += ${ms}`, ctx);
    const timers = new Map();
    let ids = 0;
    const real = { set: ctx.setTimeout, clear: ctx.clearTimeout };
    ctx.setTimeout = (fn, ms, ...args) => { if (!(ms >= 1000)) return real.set(fn, ms, ...args); const id = `fake${++ids}`; timers.set(id, { due: now() + ms, run: () => fn(...args) }); return id; };
    ctx.clearTimeout = (id) => { if (!timers.delete(id)) real.clear(id); };
    const due = () => [
        ...[...timers].map(([id, t]) => ({ due: t.due, fire: () => { timers.delete(id); t.run(); } })),
        ...[...w.bg.alarms.set.values()].filter((a) => a.when != null).map((a) => ({ due: a.when, fire: () => { w.bg.alarms.set.delete(a.name); w.bg.alarms.fire(a.name); } })),
    ].sort((a, b) => a.due - b.due);
    return {
        now,
        async advance(ms) {
            const end = now() + ms;
            for (let next = due()[0], i = 0; next && next.due <= end && i < 200; next = due()[0], i++) {
                if (next.due > now()) at(next.due - now());
                next.fire();
                await ticks(30);
            }
            at(end - now());
            await ticks(80);
        },
    };
}

/** Sends the person's message with a PDF from the chat page and waits until it is in the reader. */
async function sendInReader(w, hash, r, text = TEXT) {
    const n = r.asked();
    const sending = chatSend(w, hash, text, { files: [PDF] });
    assert.ok(await until(() => r.asked() > n), "the send is in the PDF reader");
    return sending;
}
/**
 * A move to tab 8 queued on a live turn, the turn ended, and a send that took hold while that move was being made: the
 * send sits in the PDF reader, then the move's tab read is let go.
 */
async function moveHeldBack({ withClock = false } = {}) {
    const q = await queuedOnLiveTurn();
    const { w, hash } = q;
    const time = withClock ? clock(w) : undefined;
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    q.release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()), "the turn ended and its queued move is being made");
    assert.equal(w.row(hash).page?.tabId, 7, "and is not made yet");
    const n = r.asked();
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    // Some rows never let the reader answer: that send's command then times out after the row has ended.
    sending.catch(() => {});
    assert.ok(await until(() => r.asked() > n), "the send is in the PDF reader");
    const since = notes(w, hash).length;
    making.release();
    await ticks(100);
    return { w, hash, time, r, sending, since };
}

test("a move held back by a message is made at the first step boundary of the turn that message starts", T, async () => {
    const { w, hash, r, sending } = await moveHeldBack();
    w.script.push(STEP);
    const before = w.turns().length;
    r.answer();
    const answer = await answered(w, hash, sending);
    const mine = w.turns().slice(before);
    assert.deepEqual({ sent: answer.sent, requests: mine.length, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId },
        { sent: true, requests: 2, has: [1, 1], movedToldIn: [1, 1], tab: 8 }, answer.said);
});

test("a move held back by a message that is then refused is made once the send has answered", T, async () => {
    const { w, hash, r, sending } = await moveHeldBack();
    r.answer(UNREADABLE);
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, tab: w.row(hash).page?.tabId }, { sent: false, tab: 8 }, answer.said);
});

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a queued detach and a message around the turn's end that ${how}: the run ends with no tab, and the message keeps the rule`, T, async () => {
        await everyStep([0, 1, 2, 4, 8, 16, 32], async (n) => {
            const { w, hash } = await settled();
            const model = holdModel(w);
            assert.ok((await chatSend(w, hash, "go on")).sent);
            assert.ok(await until(model.asked));
            const detached = await w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7));
            assert.ok(detached.data?.queued, `queued: ${JSON.stringify(detached)}`);
            const r = reader(w);
            model.release();
            await micro(n);
            const before = w.turns().length;
            const sending = chatSend(w, hash, TEXT, { files: [PDF] });
            await until(() => r.asked() > 0, 200);
            await ticks(50);
            if (r.asked()) r.answer(reply);
            const send = await answered(w, hash, sending);
            const bad = [];
            const carried = w.turns().slice(before).filter((b) => userCount(b, TEXT));
            if (send.sent && !carried.length) bad.push("answered sent, and no model request carries it");
            if (!send.sent && carried.length) bad.push(`refused ("${send.said}"), and ${carried.length} requests carry it`);
            if (!send.sent && shownAs(w, hash, TEXT).says.length && !shownAs(w, hash, TEXT).lined) bad.push("refused, and shown with no not-sent line");
            if (w.row(hash).page?.tabId != null) bad.push(`the run is on tab ${w.row(hash).page.tabId}`);
            return bad;
        });
    });
}

for (const when of ["while the older move is being made", "after it was held back"]) {
    test(`a newer move to a third tab, asked ${when}, is the one made`, T, async () => {
        const q = await queuedOnLiveTurn();
        const { w, hash } = q;
        const making = holdMove(w, hash, 8);
        const r = reader(w);
        q.release();
        assert.ok(await until(() => w.idle(hash)() && making.holding()));
        assert.equal(w.row(hash).page?.tabId, 7, "the older move is not made yet");
        const sending = { p: sendInReader(w, hash, r) };
        assert.ok(await until(() => r.asked() > 0));
        if (when === "after it was held back") { making.release(); await ticks(100); }
        const newer = await move(w, hash, 10);
        making.release();
        await ticks(50);
        r.answer(UNREADABLE);
        await sending.p;
        await ticks(300);
        const made = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.to);
        assert.deepEqual({ tab: w.row(hash).page?.tabId, made }, { tab: 10, made: [10] }, `the newer move answered ${JSON.stringify(newer)}`);
    });
}

for (const when of ["while the older move is being made", "after it was held back"]) {
    for (const [what, ask, tab] of [
        ["a newer move to the tab the run is already on keeps it there", (w, hash) => move(w, hash, 7), 7],
        ["a newer detach leaves the run with no tab", (w, hash) => w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7)), null],
    ]) {
        test(`${what}, asked ${when}, and the older move is never made`, T, async () => {
            const q = await queuedOnLiveTurn();
            const { w, hash } = q;
            const making = holdMove(w, hash, 8);
            const r = reader(w);
            q.release();
            assert.ok(await until(() => w.idle(hash)() && making.holding()));
            assert.equal(w.row(hash).page?.tabId, 7, "the older move is not made yet");
            const sending = { p: sendInReader(w, hash, r) };
            assert.ok(await until(() => r.asked() > 0));
            if (when === "after it was held back") { making.release(); await ticks(100); }
            const newer = await ask(w, hash);
            making.release();
            await ticks(50);
            r.answer(UNREADABLE);
            await sending.p;
            await ticks(300);
            const made = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.to);
            const seen = { tab: w.row(hash).page?.tabId ?? null, made, queued: await queuedTab(w, hash) };
            assert.deepEqual(seen, { tab, made: [], queued: undefined }, `the newer request answered ${JSON.stringify(newer)}`);
        });
    }
}

test("while a move waits for a message, it stays queued and no note appears", T, async () => {
    const { w, hash, since } = await moveHeldBack();
    await ticks(200);
    assert.deepEqual({ queued: await queuedTab(w, hash), tab: w.row(hash).page?.tabId, notes: notes(w, hash).slice(since) }, { queued: 8, tab: 7, notes: [] });
});

/** At 59 s after the move was first held back it still waits; at 60 s it is dropped and said on tab 7. */
async function assertDroppedAt60(w, hash, time, since, left) {
    await time.advance(left - 1000);
    assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash), notes: notes(w, hash).slice(since) }, { queued: 8, dropped: [], notes: [] }, "at 59 s");
    await time.advance(1000);
    assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash), notes: notes(w, hash).slice(since), tab: w.row(hash).page?.tabId },
        { queued: undefined, dropped: [DROPPED_HELD], notes: [{ tab: 7, text: NOT_MOVED }], tab: 7 }, "at 60 s");
}

test("a move held back by a send that never finishes is dropped at 60 s, and the tab the run stays on is told", T, async () => {
    const { w, hash, time, since } = await moveHeldBack({ withClock: true });
    await assertDroppedAt60(w, hash, time, since, 60000);
});

test("sends one after another do not extend the 60 s a held-back move waits", T, async () => {
    const { w, hash, time, r, sending, since } = await moveHeldBack({ withClock: true });
    let last = sending;
    // Each new send takes hold before the one before it is refused, so the run is never free.
    for (let i = 0; i < 2; i++) {
        await time.advance(20000);
        const next = sendInReader(w, hash, r, `${TEXT} ${i}`);
        await ticks(100);
        r.answer(UNREADABLE);
        await last;
        last = next;
    }
    last.catch(() => {});   // never answered
    // Refusal notes are the sends' own; only the move's note is counted from here.
    const after = notes(w, hash).length;
    assert.deepEqual(notes(w, hash).slice(since).filter((n) => n.text === NOT_MOVED), []);
    await assertDroppedAt60(w, hash, time, after, 20000);
});

/**
 * A run with no tab, its queued move to tab 8 held back by a send that never finishes, watched by the chat page: checked
 * not dropped at 59 s, then advanced to 60 s.
 */
async function noTabDroppedAt60() {
    const { w, hash } = await noTab();
    w.port.send({ type: "events", sub: 5, hash });
    const feed = () => w.port.messages.filter((m) => m.type === "stream" && m.sub === 5 && m.message?.type === "event" && m.message.event.kind === "agent-note").map((m) => m.message.event.text);
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { asking = true; await model.promise; };
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(() => asking));
    const queued = await move(w, hash);
    assert.ok(queued.data?.queued, `queued: ${JSON.stringify(queued)}`);
    delete w.hooks.onModel;
    const time = clock(w);
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    model.release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()));
    assert.equal(w.row(hash).page?.tabId ?? null, null, "the move is not made yet");
    sendInReader(w, hash, r).catch(() => {});   // never answered
    await until(() => r.asked() > 0);
    making.release();
    await ticks(100);
    await time.advance(59000);
    assert.equal(feed().includes(NOT_MOVED), false, "not before 60 s");
    await time.advance(1000);
    return { w, hash, feed };
}

test("a run with no tab whose held-back move is dropped logs it, keeps no tab, and sends the line to no tab", T, async () => {
    const { w, hash } = await noTabDroppedAt60();
    const seen = { dropped: await dropped(w, hash), tab: w.row(hash).page?.tabId ?? null, onTabs: notes(w, hash).filter((n) => n.text === NOT_MOVED) };
    assert.deepEqual(seen, { dropped: [DROPPED_HELD], tab: null, onTabs: [] });
});

test("a run with no tab whose held-back move is dropped says so on the chat page's feed of that session", { ...T, todo: "#2853: worker notes do not reach the chat page" }, async () => {
    const { feed } = await noTabDroppedAt60();
    assert.deepEqual(feed().filter((t) => t === NOT_MOVED), [NOT_MOVED]);
});

test("the 60 s never run against the turn the held send starts: the queued move is made at its first step boundary", T, async () => {
    const { w, hash, time, r, sending } = await moveHeldBack({ withClock: true });
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { if (!asking) { asking = true; await model.promise; } };
    w.script.push(STEP);
    const before = w.turns().length;
    r.answer();
    await until(() => asking);
    await time.advance(61000);
    assert.deepEqual({ asking, queued: await queuedTab(w, hash), dropped: await dropped(w, hash), tab: w.row(hash).page?.tabId }, { asking: true, queued: undefined, dropped: [], tab: 8 },
        "made before the first request, and the model has not answered for 61 s");
    model.release();
    const answer = await answered(w, hash, sending);
    const mine = w.turns().slice(before);
    const seen = { sent: answer.sent, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId,
        notMoved: notes(w, hash).filter((n) => n.text === NOT_MOVED).length };
    assert.deepEqual(seen, { sent: true, has: [1, 1], movedToldIn: [1, 1], tab: 8, notMoved: 0 });
});

test("a queued move stays queued while a message is on its way, even when its target tab has closed", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    const r = reader(w);
    const n = r.asked();
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > n), "the send is in the PDF reader");
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 8), 1);
    w.bg.closeTab(8);
    release();
    assert.ok(await until(() => w.idle(hash)()), "the live turn ends");
    await ticks(100);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, queued: await queuedTab(w, hash), dropped: await dropped(w, hash) }, { tab: 7, queued: 8, dropped: [] });
    r.answer();
    assert.equal((await answered(w, hash, sending)).sent, true);
});

// --- an older move being made when a newer one is accepted ---

test("a newer move made by the message's turn stands when the older one's tab read ends after it", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()));
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    assert.ok((await move(w, hash, 10)).data?.queued);
    const model = holdModel(w);
    r.answer();
    assert.ok(await until(model.asked));
    const when = w.row(hash).page?.tabId;
    making.release();
    await ticks(100);
    const queued = await queuedTab(w, hash);
    model.release();
    assert.ok((await answered(w, hash, sending)).sent);
    assert.deepEqual({ when, queued, tab: w.row(hash).page?.tabId, dropped: await dropped(w, hash) }, { when: 10, queued: undefined, tab: 10, dropped: [] });
});

test("a newer move that waits on its tab while the older one is made goes on from the tab the older one reached", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    const gates = { 8: held(), 10: held() }, holding = {};
    w.hooks.onTabsGet = async (id) => { if (!gates[id] || holding[id] || w.state().controllers.includes(hash)) return; holding[id] = true; await gates[id].promise; };
    release();
    assert.ok(await until(() => holding[8]));
    const newer = move(w, hash, 10);
    assert.ok(await until(() => holding[10]));
    gates[8].release();
    await ticks(100);
    assert.equal(w.row(hash).page?.tabId, 8, "the older one is made: the newer one is not accepted yet");
    const mark = w.bg.tabMessages.length;
    gates[10].release();
    assert.equal((await newer).data, true);
    await ticks(100);
    const after = w.bg.tabMessages.slice(mark).filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.session?.hash === hash);
    const left = after.filter(([, m]) => m.event.kind === "agent-note" && /was moved to another tab/.test(m.event.text)).map(([t]) => t);
    const moves = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => [e.detail.from, e.detail.to]);
    const leftTabs = Array.from((await w.bg.send({ type: "DUMP_RUN_STATE", payload: { run: hash } }, hudOn(10))).data.entries.find((e) => e.id === "run.leftTabs")?.value ?? []);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, left, moves, leftTabs, replayed: after.some(([t, m]) => t === 10 && m.event.kind !== "agent-note") },
        { tab: 10, left: [8], moves: [[7, 8], [8, 10]], leftTabs: [7, 8], replayed: true });
});

test("asked to stay on its tab, a run says nothing of the older move, however long the message takes", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    const time = clock(w);
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()));
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    sending.catch(() => {});
    assert.ok(await until(() => r.asked() > 0));
    assert.equal((await move(w, hash, 7)).data, true);
    making.release();
    await ticks(100);
    await time.advance(61000);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, notes: notes(w, hash).filter((n) => n.text === NOT_MOVED), dropped: await dropped(w, hash), queued: await queuedTab(w, hash) }, { tab: 7, notes: [], dropped: [], queued: undefined });
    r.answer();
    assert.ok((await answered(w, hash, sending)).sent);
});

// --- the move a run's own navigate queued from no tab ---

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a navigate's queued move from no tab has no deadline: held past 60 s by a send that ${how}, it is still made`, T, async () => {
        const w = world();
        w.script.push({ name: "navigate", args: { url: "https://news.example/" } });
        const start = await w.command({ type: "agent.start", runtime: "local", task: "probe", maxSteps: 1, target: { kind: "detached" } });
        assert.ok(start.ok, JSON.stringify(start));
        const hash = start.data.session.hash;
        const time = clock(w);
        const gate = held();
        let holding = false;
        w.hooks.onTabsGet = async (id) => {
            if (!holding && id === 4243 && !w.state().controllers.includes(hash) && (await w.bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.kind === "nav-opened")) {
                holding = true;
                await gate.promise;
            }
        };
        w.port.send({ type: "events", sub: 7, hash });
        const card = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).find((e) => e?.awaitingApproval && e.tool === "navigate");
        assert.ok(await until(card), "the navigate card");
        assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq: card().seq, decision: "approve" })).ok);
        assert.ok(await until(() => holding), "the turn ended at its cap and the navigate's move is being made");
        assert.equal(w.row(hash).page?.tabId ?? null, null, "and is not made yet");
        const r = reader(w);
        const sending = chatSend(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        gate.release();
        await ticks(100);
        await time.advance(120000);
        assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash) }, { queued: 4243, dropped: [] }, "after 120 s");
        w.script.push(STEP);
        r.answer(reply);
        const answer = await answered(w, hash, sending);
        assert.equal(answer.sent, reply.ok, answer.said);
        assert.equal(w.row(hash).page?.tabId, 4243);
    });
}

// --- the run's tab changes while a message is on its way ---

for (const [who, send] of [["the chat page", chatSend], ["the in-page composer", hudSend]]) {
    test(`a tab replaced under a new id while ${who}'s message is being read: delivered once, on the new id`, T, async () => {
        const { w, hash } = await settled();
        const r = reader(w);
        const before = w.turns().length;
        const sending = send(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        w.bg.replaceTab(7, 70);
        await ticks(50);
        r.answer();
        const answer = await answered(w, hash, sending);
        assert.deepEqual({ sent: answer.sent, requests: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length, sayOn: shownAs(w, hash, TEXT).says.map((e) => e.tab) },
            { sent: true, requests: 1, sayOn: [70] }, answer.said);
    });
}

test("a tab closed while the in-page composer's message is being read refuses it with the detached sentence", T, async () => {
    const { w, hash } = await settled();
    const r = reader(w);
    const before = w.turns().length;
    const sending = hudSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    await ticks(100);
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, said: answer.said, requests: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length }, { sent: false, said: RUN_DETACHED, requests: 0 });
});

// --- the release deadline of a run with no tab ---

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a run with no tab is not released while a message is on its way, and that message ${how}`, T, async () => {
        const w = world({ config: { closedRunGraceMin: 1 } });
        const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", files: [PDF], surface: "hud", maxSteps: 5 }, { keep: true });
        assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.row(hash)?.status === "done"));
        const holds = async () => (await w.bg.context.__mlValues.rows()).filter((row) => [...row.sessions].includes(hash)).length;
        assert.ok(await holds(), "the run holds its file");
        const time = clock(w);
        w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
        w.bg.closeTab(7);
        const entry = () => w.bg.sessionStore[`ml_release_due:${hash}`];
        assert.ok(await until(() => entry()?.due != null), "the deadline is set");
        const r = reader(w);
        const sending = chatSend(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        await time.advance(61000);
        const kept = await holds();
        r.answer(reply);
        const answer = await answered(w, hash, sending);
        assert.ok(kept, "not released while the send was on its way");
        assert.equal(answer.sent, reply.ok, answer.said);
        const due = entry()?.due;
        assert.ok(typeof due === "number" && due > time.now(), `a deadline again: ${JSON.stringify(entry())}`);
    });
}

test("a message that starts a turn on a run with no tab sets no release deadline while that turn is live", T, async () => {
    const { w, hash } = await settled({ config: { closedRunGraceMin: 1 } });
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    const entry = () => w.bg.sessionStore[`ml_release_due:${hash}`];
    assert.ok(await until(() => entry()?.due != null), "the deadline is set");
    const model = holdModel(w);
    const answer = await chatSend(w, hash);
    assert.equal(answer.sent, true, answer.said);
    assert.ok(await until(model.asked), "the turn is asking the model");
    await ticks(150);
    assert.deepEqual({ live: !w.idle(hash)(), entry: entry() }, { live: true, entry: undefined });
    model.release();
    assert.ok(await until(() => w.idle(hash)() && entry()?.due != null), "the turn's end sets one");
});

// --- a finished task's turn and a send ---

test("a finished task's turn that starts during a send takes the message as a steer: the model reads the result and the message once each", T, async () => {
    const { w, hash } = await settled({ config: { taskNotifyOnly: false } });
    const task = w.bg.context.__mlDetachTaskForTest(hash, "python_exec");
    const r = reader(w);
    const before = w.turns().length;
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { if (!asking) { asking = true; await model.promise; } };
    w.script.push(STEP);
    task.finish({ text: RESULT });
    assert.ok(await until(() => asking), "the task's turn is asking the model");
    r.answer();
    const answer = await sending;
    model.release();
    await until(w.idle(hash));
    await ticks(200);
    const last = w.turns().slice(before).at(-1);
    assert.deepEqual({ sent: answer.sent, mode: answer.said, text: userCount(last, TEXT), result: JSON.stringify(last.messages).split(RESULT).length - 1 },
        { sent: true, mode: "steer", text: 1, result: 1 });
});
