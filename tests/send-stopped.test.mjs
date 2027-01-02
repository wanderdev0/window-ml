// send-stopped.test.mjs — a Stop pressed while a person's message is on its way to a run (docs/spec/MOVE_RUN.md, "A message on its way, and a move").
//
// Each row is a run in the real bundle, as in tests/send-during-move.test.mjs. A message is held on its way in the PDF
// reader, before its turn starts, or while the page takes the run's tools back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
    T, CHAT, TEXT, PDF, PIXEL, UNREADABLE, STEP, ticks, until, held, hudOn, pageOn, sessionOf, world, settled, move, chatSend, hudSend, userCount, NOT_SENT, shownAs, judge,
    holdModel, queuedUnderSend, queuedTab, reader, answered, exported, pageBuilt, pagePayload, rebuild, RESULT, HISTORY,
} from "./send-during-move-world.mjs";
const { runIdOf } = (await import("node:module")).createRequire(import.meta.url)("./helpers");
const CAPPED_RUN = runIdOf("pagecapped1");

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");

const ALL = "Your message was not sent: you stopped all runs.";
const ONE = "Your message was not sent: you stopped this session.";
const stopAll = (w) => w.bg.send({ type: "CANCEL_ALL_RUNS" }, hudOn(7));
const stopOne = (w, hash) => w.bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, hudOn(7));
const stopChat = (w, hash) => w.command({ type: "session.cancel", session: sessionOf(hash) });
const STOPS = [["Stop all", stopAll, ALL], ["a Stop on the session", stopOne, ONE]];
const SENDERS = [["the chat page", chatSend], ["the in-page composer", hudSend]];
/** What each surface answers a refused send: the chat page the whole sentence, the in-page composer the same. */
const said = (answer) => ({ sent: answer.sent, said: answer.said });
/** The not-sent lines in the run's step list. */
const lines = (w, hash) => w.events(hash).filter((e) => e.event.kind === "agent-note" && NOT_SENT.test(e.event.text)).map((e) => e.event.text);

/** A settled run with a message in the PDF reader. */
async function onItsWay(send, over) {
    const { w, hash } = await settled(over);
    const r = reader(w);
    const before = w.turns().length;
    const sending = send(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0), "the message is in the PDF reader");
    return { w, hash, r, before, sending };
}

/** A second settled run, on tab 8. */
async function secondRun(w) {
    const at = w.turns().length;
    const { hash } = await w.bg.context.__mlStartUserRunForTest(8, { task: "other", surface: "hud", maxSteps: 5 }, { keep: true });
    assert.ok(await until(() => w.turns().length > at && w.idle(hash)() && w.row(hash)?.status === "done"), "the second run settles");
    return hash;
}

// --- a message on its way when a Stop is pressed ---

for (const [stop, press, sentence] of STOPS) for (const [who, send] of SENDERS) {
    test(`${stop} takes back a message on its way from ${who}: no turn, the reason said, and the next message starts normally`, T, async () => {
        const { w, hash, r, before, sending } = await onItsWay(send);
        await press(w, hash);
        r.answer();
        const answer = await answered(w, hash, sending);
        assert.deepEqual({ ...said(answer), hosted: w.turns().length - before, shown: shownAs(w, hash, TEXT).says.length }, { sent: false, said: sentence, hosted: 0, shown: 0 });
        const { md, json } = await exported(w, hash);
        assert.equal(md.includes(TEXT) || JSON.stringify(json.messages).includes(TEXT), false, "in neither export as sent");
        assert.deepEqual(await judge(w, hash, { send: answer, before }), [], "the next message is delivered, and its history has no trace of the one taken back");
        assert.ok(!JSON.stringify(w.turns().slice(before)).includes("you stopped"), "the sentence is for the person: no model request has it");
    });

    test(`${stop} while the page takes the run's tools back for ${who}'s message takes that message back`, T, async () => {
        const { w, hash } = await settled();
        const gate = held();
        let adopting = false;
        w.hooks.onAdopt = async () => { adopting = true; await gate.promise; };
        const before = w.turns().length;
        const sending = send(w, hash, TEXT);
        assert.ok(await until(() => adopting), "the message waits on the page");
        await press(w, hash);
        gate.release();
        assert.deepEqual({ ...said(await answered(w, hash, sending)), hosted: w.turns().length - before }, { sent: false, said: sentence, hosted: 0 });
        assert.equal((await move(w, hash)).data, true, "and the run is not left starting");
    });
}

for (const [stop, press, sentence] of STOPS) {
    test(`${stop} takes back a message waiting to join the turn of one it takes back, and the step list says why`, T, async () => {
        const { w, hash } = await settled();
        const gate = held();
        let adopting = false;
        w.hooks.onAdopt = async () => { adopting = true; await gate.promise; };
        const before = w.turns().length;
        const first = chatSend(w, hash, TEXT);
        assert.ok(await until(() => adopting), "the first message waits on the page");
        const second = await chatSend(w, hash, "the second one");
        assert.equal(second.said, "steer", "the second waits for the first one's turn");
        await press(w, hash);
        gate.release();
        assert.deepEqual({ first: said(await answered(w, hash, first)), lines: lines(w, hash), hosted: w.turns().length - before },
            { first: { sent: false, said: sentence }, lines: [sentence], hosted: 0 });
    });

    test(`${stop} takes back a message whose image is being read: it is answered for the Stop, and its file is not read`, T, async () => {
        const { w, hash } = await settled({ config: { ocrModel: "reader" } });
        const gate = held();
        let reading = false, pdfReads = 0;
        w.hooks.onRead = async (call) => { if (reading || !JSON.stringify(call.body).includes(PIXEL)) return; reading = true; await gate.promise; };
        w.hooks.onPdf = () => { pdfReads++; return UNREADABLE; };
        const sending = chatSend(w, hash, TEXT, { images: [PIXEL], files: [PDF] });
        assert.ok(await until(() => reading), "the image is being read");
        await press(w, hash);
        gate.release();
        assert.deepEqual({ ...said(await answered(w, hash, sending)), pdfReads }, { sent: false, said: sentence, pdfReads: 0 });
    });

    test(`${stop} takes back a message on its way whose page then fails to take the run's tools back`, T, async () => {
        const { w, hash } = await settled();
        const gate = held();
        let adopting = false;
        w.hooks.onAdopt = async () => { adopting = true; await gate.promise; throw new Error("the page is gone"); };
        const before = w.turns().length;
        const sending = chatSend(w, hash, TEXT);
        assert.ok(await until(() => adopting), "the message waits on the page");
        await press(w, hash);
        gate.release();
        assert.deepEqual({ ...said(await answered(w, hash, sending)), hosted: w.turns().length - before }, { sent: false, said: sentence, hosted: 0 });
    });

    test(`${stop} takes back a message on its way to a run its page built: the page is handed nothing`, T, async () => {
        const { w, hash } = await pageBuilt();
        let handed = 0;
        w.hooks.onToPage = () => { handed++; return { outcome: "turn" }; };
        const gate = held();
        let reading = false;
        w.hooks.onTabsGet = async (id) => { if (id === 7 && !reading) { reading = true; await gate.promise; } };
        const sending = chatSend(w, hash, TEXT);
        assert.ok(await until(() => reading), "the message is on its way: the worker is asking what the run's tab shows");
        await press(w, hash);
        gate.release();
        assert.deepEqual({ ...said(await answered(w, hash, sending)), handed }, { sent: false, said: sentence, handed: 0 });
    });

    test(`${stop} takes back a message on its way from the DevTools panel, and the step list says the sentence alone`, T, async () => {
        const { w, hash } = await settled();
        const r = reader(w);
        const before = w.turns().length;
        const sending = w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash, text: TEXT, files: [PDF] }, CHAT);
        assert.ok(await until(() => r.asked() > 0));
        await press(w, hash);
        r.answer();
        const answer = await answered(w, hash, sending);
        assert.deepEqual({ refused: answer.refused, lines: w.events(hash).filter((e) => e.event.kind === "agent-note" && /not sent/.test(e.event.text)).map((e) => e.event.text), hosted: w.turns().length - before },
            { refused: sentence, lines: [sentence], hosted: 0 });
    });

    test(`${stop} takes back a message still on its way after an earlier one to the same session was delivered`, T, async () => {
        const { w, hash, r, sending } = await onItsWay(chatSend);
        const model = holdModel(w);
        const second = chatSend(w, hash, "the second one", { files: [PDF] });
        assert.ok(await until(() => r.asked() > 1));
        r.answer();
        assert.equal((await sending).sent, true);
        assert.ok(await until(model.asked), "the first one's turn is live");
        await press(w, hash);
        r.answer();
        const answer = said(await second);
        model.release();
        await until(w.idle(hash));
        await ticks(200);
        assert.deepEqual({ answer, carried: w.turns().filter((b) => userCount(b, "the second one")).length }, { answer: { sent: false, said: sentence }, carried: 0 });
    });
}

test("the chat page's Stop takes back a message on its way to a settled session, and says it did", T, async () => {
    const { w, hash, r, before, sending } = await onItsWay(chatSend);
    assert.equal((await stopChat(w, hash)).ok, true);
    r.answer();
    assert.deepEqual({ ...said(await answered(w, hash, sending)), hosted: w.turns().length - before }, { sent: false, said: ONE, hosted: 0 });
    assert.equal((await stopChat(w, hash)).ok, false, "control: with nothing on its way there is nothing to stop");
});

for (const [stop, press, sentence] of STOPS) {
    test(`${stop} during a live turn takes back a message on its way to join it`, T, async () => {
        const { w, hash } = await settled();
        const model = holdModel(w);
        assert.ok((await chatSend(w, hash, "go on")).sent);
        assert.ok(await until(model.asked), "a turn is live");
        const r = reader(w);
        const before = w.turns().length;
        const sending = chatSend(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        await press(w, hash);
        r.answer();
        const answer = await sending;
        model.release();
        await until(w.idle(hash));
        await ticks(200);
        assert.deepEqual({ ...said(answer), carried: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length }, { sent: false, said: sentence, carried: 0 });
    });

    test(`${stop} takes back a Continue on its way, which says it was the Continue`, T, async () => {
        const w = world();
        w.script.push(STEP);
        const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 1 }, { keep: true });
        assert.ok(await until(() => w.idle(hash)() && w.row(hash)?.status === "capped"), "the run stops at its step limit");
        const gate = held();
        let adopting = false;
        w.hooks.onAdopt = async () => { adopting = true; await gate.promise; };
        const before = w.turns().length;
        const going = w.command({ type: "session.continue", session: sessionOf(hash) });
        assert.ok(await until(() => adopting));
        await press(w, hash);
        gate.release();
        const answer = await going;
        await ticks(150);
        assert.deepEqual({ code: answer.error?.code, said: answer.error?.message, hosted: w.turns().length - before },
            { code: "conflict", said: sentence.replace("Your message was not sent", "The run was not continued"), hosted: 0 });
    });

    test(`${stop} takes back both of two messages on their way to one session, each answered once`, T, async () => {
        const { w, hash, r, before, sending } = await onItsWay(chatSend);
        const second = hudSend(w, hash, "the second one", { files: [PDF] });
        assert.ok(await until(() => r.asked() > 1));
        await press(w, hash);
        r.answer(); r.answer();
        const answers = [said(await sending), said(await second)];
        await until(w.idle(hash));
        await ticks(200);
        assert.deepEqual({ answers, hosted: w.turns().length - before, lines: lines(w, hash) }, { answers: [{ sent: false, said: sentence }, { sent: false, said: sentence }], hosted: 0, lines: [sentence] }, "the in-page one is also said in the step list, once");
    });
}

test("Stop all takes back the messages on their way to every session", T, async () => {
    const { w, hash, r, sending } = await onItsWay(chatSend);
    const other = await secondRun(w);
    const before = w.turns().length;
    const second = chatSend(w, other, "to the other", { files: [PDF] });
    assert.ok(await until(() => r.asked() > 1));
    await stopAll(w);
    r.answer(); r.answer();
    assert.deepEqual([said(await answered(w, hash, sending)), said(await answered(w, other, second))], [{ sent: false, said: ALL }, { sent: false, said: ALL }]);
    assert.equal(w.turns().length, before);
});

// --- what a Stop does not take back ---

test("a Stop on one session leaves a message on its way to another alone", T, async () => {
    const { w, hash, r, before, sending } = await onItsWay(chatSend);
    const other = await secondRun(w);
    await stopOne(w, other);
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.equal(answer.sent, true, answer.said);
    assert.equal(w.turns().slice(before).filter((b) => userCount(b, TEXT)).length, 1);
});

for (const [stop, press] of STOPS) {
    test(`a message sent after ${stop}, while the one it took back is still being read, is delivered`, T, async () => {
        const { w, hash, r, before, sending } = await onItsWay(chatSend);
        await press(w, hash);
        const after = await chatSend(w, hash, "sent after the Stop");
        assert.equal(after.sent, true, after.said);
        r.answer();
        assert.equal((await answered(w, hash, sending)).sent, false);
        assert.deepEqual(w.turns().slice(before).map((b) => [userCount(b, "sent after the Stop"), userCount(b, TEXT)]), [[1, 0]]);
    });

    test(`a message ${stop} took back can be sent again as the same command, and starts one turn`, T, async () => {
        const { w, hash } = await settled();
        const r = reader(w);
        const before = w.turns().length;
        const command = { type: "session.send", session: sessionOf(hash), text: TEXT, files: [PDF], idempotencyKey: "same-key" };
        const first = w.command(command);
        assert.ok(await until(() => r.asked() > 0));
        await press(w, hash);
        r.answer();
        const refused = await first;
        assert.deepEqual({ ok: refused.ok, code: refused.error?.code }, { ok: false, code: "conflict" });
        const again = w.command(command);
        assert.ok(await until(() => r.asked() > 1), "it is not answered from the record of the first");
        r.answer();
        assert.equal((await answered(w, hash, again)).ok, true);
        assert.deepEqual(w.turns().slice(before).map((b) => userCount(b, TEXT)), [1]);
    });

    test(`a move queued behind a message ${stop} takes back is still made`, T, async () => {
        const { w, hash, r, sending } = await queuedUnderSend(chatSend);
        await press(w, hash);
        r.answer();
        assert.equal((await answered(w, hash, sending)).sent, false);
        assert.deepEqual({ tab: w.row(hash).page?.tabId, queued: await queuedTab(w, hash) }, { tab: 8, queued: undefined });
    });
}

test("a move queued behind a message a Stop takes back meets its checks when it is made", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(chatSend);
    const url = "https://elsewhere.example/";
    w.tabs.find((t) => t.id === 8).url = url;
    w.bg.commit(8, { documentId: "doc-8b", url });
    await stopOne(w, hash);
    r.answer();
    await answered(w, hash, sending);
    const dropped = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "move-dropped").map((e) => e.reason);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, dropped }, { tab: 7, dropped: ["other-site"] });
});

test("a site losing the agent level takes back no message of the person's on its way to a run the site built", T, async () => {
    const { w, hash } = await pageBuilt();
    let handed = 0;
    w.hooks.onToPage = () => { handed++; return { outcome: "turn" }; };
    const gate = held();
    let reading = false;
    w.hooks.onTabsGet = async (id) => { if (id === 7 && !reading) { reading = true; await gate.promise; } };
    const sending = chatSend(w, hash, TEXT);
    assert.ok(await until(() => reading), "the message is on its way: the worker is asking what the run's tab shows");
    const dropped = await w.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "agents", origin: "https://site.example", level: "off" } } }, CHAT);
    assert.ok(dropped.data, JSON.stringify(dropped));
    await ticks(100);
    gate.release();
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, handed }, { sent: true, handed: 1 }, answer.said);
});

// --- one answer a message ---

for (const [what, presses, sentence] of [
    ["a Stop pressed twice", [stopOne, stopOne], ONE], ["Stop all pressed twice", [stopAll, stopAll], ALL],
    ["Stop all and then a Stop on the session", [stopAll, stopOne], ALL], ["a Stop on the session and then Stop all", [stopOne, stopAll], ONE],
]) {
    test(`${what} answers a message on its way once, for the first`, T, async () => {
        const { w, hash, r, before, sending } = await onItsWay(hudSend);
        for (const press of presses) await press(w, hash);
        r.answer();
        const answer = said(await answered(w, hash, sending));
        assert.deepEqual({ answer, lines: lines(w, hash), hosted: w.turns().length - before }, { answer: { sent: false, said: sentence }, lines: [sentence], hosted: 0 });
    });
}

// --- whose Stop it is ---

test("a page's cancel of the run it built, and of a run it did not build, takes back no message on its way to the person's session", T, async () => {
    const { w, hash } = await pageBuilt();
    const own = await secondRun(w);
    const r = reader(w);
    const before = w.turns().length;
    const sending = chatSend(w, own, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    for (const tab of [7, 8]) for (const runId of [hash, own]) await w.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId } }, pageOn(tab));
    await ticks(50);
    r.answer();
    const answer = await answered(w, own, sending);
    assert.equal(answer.sent, true, answer.said);
    assert.equal(w.turns().slice(before).filter((b) => userCount(b, TEXT)).length, 1);
});

test("a page's cancel of the run it built takes back no message of the person's on its way to that run: it is delivered and its turn starts", T, async () => {
    const { w, hash } = await pageBuilt();
    // The page's side of the relay, played: its handle starts the turn from its tab.
    w.hooks.onToPage = (msg, tab) => {
        void w.bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: msg.text } }, pageOn(tab));
        return { outcome: "turn" };
    };
    const gate = held();
    let reading = false;
    w.hooks.onTabsGet = async (id) => { if (id === 7 && !reading) { reading = true; await gate.promise; } };
    const before = w.turns().length;
    const sending = chatSend(w, hash, TEXT);
    assert.ok(await until(() => reading), "the message is on its way: the worker is asking what the run's tab shows");
    await w.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: hash } }, pageOn(7));
    await ticks(50);
    gate.release();
    const answer = await answered(w, hash, sending);
    assert.equal(answer.sent, true, answer.said);
    assert.deepEqual(w.turns().slice(before).map((b) => userCount(b, TEXT)), [1]);
    assert.ok(!JSON.stringify([w.events(hash), w.turns(), w.port.messages, answer]).includes("you stopped"), "no word of a Stop anywhere");
});

// --- wherever a message waits before it is handed on ---

/** Holds the worker's next `obj[method]` call made under a function `under` names, of the calls `when` accepts. */
function holdAt(w, obj, method, under, when = () => true) {
    const gate = held();
    const real = obj[method].bind(obj);
    let at = false;
    Error.stackTraceLimit = 40;
    obj[method] = (...args) => {
        if (at || !under.test(new Error().stack) || !when(args[0])) return real(...args);
        at = true;
        return gate.promise.then(() => real(...args));
    };
    return { reached: () => at, release: gate.release };
}
/** Holds the next message while the secrets it is scrubbed against are read. */
const holdScrub = (w) => holdAt(w, w.bg.context.chrome.storage.sync, "get", /forTurn/);
/** Holds the next read of the run's tab made to name its session for the page that is handed the message. */
const holdPageName = (w) => holdAt(w, w.bg.context.chrome.tabs, "get", /tabOriginOf/);
const sendCommand = (hash, more = {}) => ({ type: "session.send", session: sessionOf(hash), text: TEXT, ...more });
const code = (r) => ({ code: r.error?.code, said: r.error?.message });
const continued = (sentence) => sentence.replace("Your message was not sent", "The run was not continued");
/** Records what the run's page is handed; `say(msg)` is its answer. */
function pageRecords(w, say = () => ({ outcome: "turn" })) {
    const handed = [];
    w.hooks.onToPage = (msg) => { handed.push(msg.action); return say(msg); };
    return handed;
}

/** A run page 7 built that stopped at its step limit. */
async function pageBuiltCapped() {
    const w = world();
    w.script.push(STEP);
    const hash = CAPPED_RUN;
    const r = await w.bg.send({ type: "START_RUN", payload: pagePayload(hash, { task: "first", rebuild, maxSteps: 1 }) }, pageOn(7));
    assert.ok(!r.error, JSON.stringify(r));
    assert.ok(await until(() => w.idle(hash)() && w.row(hash)?.status === "capped"), "the run stops at its step limit");
    return { w, hash };
}

/** A chat the page on tab 7 runs itself, its turn live: the worker holds no controller for it. */
async function pageHosted() {
    const w = world();
    await ticks(100);
    const own = "hosted01";
    void w.bg.send({ type: "ML_SESSION_EVENT", event: { kind: "chat", id: own, ts: Date.now(), save: false, session: { hash: own, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} } }, pageOn(7));
    // The worker lists it under its own name for the page's session.
    const listed = () => w.port.messages.map((m) => m.type === "index" && m.update.session).find((x) => x && x.status === "running");
    assert.ok(await until(listed), "the session is listed as running");
    await ticks(50);
    return { w, hash: listed().id.hash };
}

/** A run held with no tab, then its worker evicted: the next message makes the new worker hold it again first. */
async function heldNowhere({ capped = false } = {}) {
    const idb = new IDBFactory();
    const first = world({ idb });
    if (capped) first.script.push(STEP);
    const { hash } = await first.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: capped ? 1 : 5 }, { keep: true });
    assert.ok(await until(() => first.idle(hash)() && first.row(hash)?.status === (capped ? "capped" : "done")), "the first turn settles");
    first.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
    assert.ok(await until(() => first.row(hash)?.background?.waiting === 1), "the result waits");
    first.tabs.splice(first.tabs.findIndex((t) => t.id === 7), 1);
    first.bg.closeTab(7);
    assert.ok(await until(() => first.row(hash)?.page?.tabId == null), "held with no tab");
    await ticks(100);
    const w = world({ idb, openTabs: first.tabs, local: first.bg.localStore, session: structuredClone(first.bg.sessionStore) });
    assert.ok(await until(() => w.row(hash)), "the new worker lists the row");
    await ticks(300);
    assert.ok(!w.state().bgRuns.includes(hash), "the run is not held");
    return { w, hash };
}
/** Sends `command` and presses the Stop at once, while the worker is still holding the run again. */
async function pressedWhileHeldAgain(w, hash, command, press) {
    const sending = w.command(command);
    const pressing = press(w, hash);
    assert.ok(!w.state().bgRuns.includes(hash), "the run is not held again yet when the Stop is pressed");
    await pressing;
    return sending;
}

for (const [stop, press, sentence] of STOPS) {
    test(`${stop} takes back a plain-text message to a run whose turn is live, while it is scrubbed: no turn, no steer, no bubble`, T, async () => {
        const { w, hash } = await settled();
        const model = holdModel(w);
        assert.ok((await chatSend(w, hash, "go on")).sent);
        assert.ok(await until(model.asked), "a turn is live");
        const scrub = holdScrub(w);
        const before = w.turns().length;
        const sending = w.command(sendCommand(hash));
        assert.ok(await until(scrub.reached), "the message is being scrubbed");
        await press(w, hash);
        scrub.release();
        const answer = await sending;
        model.release();
        await until(w.idle(hash));
        await ticks(200);
        assert.deepEqual({ ...code(answer), turns: w.turns().length - before, bubbles: shownAs(w, hash, TEXT).says.length }, { code: "conflict", said: sentence, turns: 0, bubbles: 0 });
        assert.deepEqual(await judge(w, hash, { send: { sent: false, said: sentence }, before }), [], "the next turn's history has no steer of it");
    });

    test(`${stop} takes back a message to a run its page built while the worker reads the tab to name it: the page is sent nothing`, T, async () => {
        const { w, hash } = await pageBuilt();
        const handed = pageRecords(w);
        const read = holdPageName(w);
        const sending = w.command(sendCommand(hash));
        assert.ok(await until(read.reached), "the worker is reading the tab before the hand-over");
        await press(w, hash);
        read.release();
        assert.deepEqual({ ...code(await sending), handed }, { code: "conflict", said: sentence, handed: [] });
    });

    test(`${stop} takes back a Continue to a run its page built while the worker reads the tab to name it: the page is sent nothing`, T, async () => {
        const { w, hash } = await pageBuiltCapped();
        const handed = pageRecords(w, () => ({ outcome: "continued" }));
        const read = holdPageName(w);
        const going = w.command({ type: "session.continue", session: sessionOf(hash) });
        assert.ok(await until(read.reached), "the worker is reading the tab before the hand-over");
        await press(w, hash);
        read.release();
        assert.deepEqual({ ...code(await going), handed }, { code: "conflict", said: continued(sentence), handed: [] });
    });

    test(`${stop} takes back a message from the DevTools panel to a run its page built: the page is sent nothing, and the panel and the step list say why once`, T, async () => {
        const { w, hash } = await pageBuilt();
        const handed = pageRecords(w);
        const read = holdPageName(w);
        const sending = w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash, text: TEXT }, CHAT);
        assert.ok(await until(read.reached), "the worker is reading the tab before the hand-over");
        await press(w, hash);
        read.release();
        const answer = await answered(w, hash, sending);
        await ticks(50);
        assert.deepEqual({ refused: answer.refused, lines: lines(w, hash), handed }, { refused: sentence, lines: [sentence], handed: [] });
    });

    for (const [when, method] of [["read", "get"], ["written", "set"]]) {
        test(`${stop} takes back a keyed message while the dedupe table is ${when}, and the same command sent again is delivered`, T, async () => {
            const { w, hash } = await settled();
            const table = holdAt(w, w.bg.context.chrome.storage.session, method, /./, (a) => JSON.stringify(a).includes("ml_send_dedupe"));
            const before = w.turns().length;
            const command = sendCommand(hash, { idempotencyKey: "same-key" });
            const first = w.command(command);
            assert.ok(await until(table.reached), `the table is being ${when}`);
            await press(w, hash);
            table.release();
            assert.deepEqual({ ...code(await first), hosted: w.turns().length - before }, { code: "conflict", said: sentence, hosted: 0 });
            assert.equal((await w.command(command)).ok, true);
            await until(() => w.turns().length > before && w.idle(hash)());
            await ticks(100);
            assert.deepEqual(w.turns().slice(before).map((b) => userCount(b, TEXT)), [1]);
        });
    }

    test(`${stop} takes back a message to a run the worker must first hold again, pressed during that wait`, T, async () => {
        const { w, hash } = await heldNowhere();
        const before = w.turns().length;
        const answer = await pressedWhileHeldAgain(w, hash, sendCommand(hash), press);
        await ticks(300);
        assert.deepEqual({ ...code(answer), hosted: w.turns().length - before }, { code: "conflict", said: sentence, hosted: 0 });
    });

    test(`${stop} takes back a Continue of a run the worker must first hold again, pressed during that wait`, T, async () => {
        const { w, hash } = await heldNowhere({ capped: true });
        const before = w.turns().length;
        const answer = await pressedWhileHeldAgain(w, hash, { type: "session.continue", session: sessionOf(hash) }, press);
        await ticks(300);
        assert.deepEqual({ ...code(answer), hosted: w.turns().length - before }, { code: "conflict", said: continued(sentence), hosted: 0 });
    });
}

for (const [what, outcome] of [["holds the run", "cancelled"], ["holds no such run", "none"]]) {
    test(`a Stop on a session whose page runs the loop takes back a message on its way and tells the page to cancel, and succeeds when the page ${what}`, T, async () => {
        const { w, hash } = await pageHosted();
        const handed = pageRecords(w, () => ({ outcome }));
        const scrub = holdScrub(w);
        const sending = w.command(sendCommand(hash));
        assert.ok(await until(scrub.reached), "the message is on its way");
        const stopped = await stopChat(w, hash);
        scrub.release();
        assert.deepEqual({ stopped: stopped.ok, ...code(await sending), handed }, { stopped: true, code: "conflict", said: ONE, handed: ["cancel"] });
    });
}

for (const [what, outcome, stopped] of [["holds the run", "cancelled", true], ["holds no such run", "none", false]]) {
    test(`a Stop on a session after its page was handed the message takes nothing back: the cancel reaches the page, which ${what}`, T, async () => {
        const { w, hash } = await pageHosted();
        const answer = held();
        const handed = pageRecords(w, async (msg) => {
            if (msg.action === "cancel") return { outcome };
            await answer.promise;
            return { outcome: "steer" };
        });
        const sending = w.command(sendCommand(hash));
        assert.ok(await until(() => handed.length === 1), "the page has the message and has not answered");
        const cancel = await stopChat(w, hash);
        answer.release();
        assert.deepEqual({ stopped: cancel.ok, sent: { ...(await sending).data }, handed }, { stopped, sent: { mode: "steer" }, handed: ["send", "cancel"] });
    });
}

test("Stop all does not reach a chat with no page: its message waiting to be sent is delivered", T, async () => {
    const w = world();
    const started = await w.command({ type: "chat.start", runtime: "local", text: "hello" });
    assert.ok(started.ok, JSON.stringify(started));
    const hash = started.data.session.hash;
    const requests = (text) => w.bg.calls.filter((c) => c.url.includes("/chat/completions") && userCount(c.body, text)).length;
    assert.ok(await until(() => requests("hello") && w.row(hash) && w.row(hash).status !== "running"), "the chat's first turn settles");
    const scrub = holdScrub(w);
    const sending = w.command(sendCommand(hash));
    assert.ok(await until(scrub.reached), "the message is on its way");
    await stopAll(w);
    scrub.release();
    const answer = await sending;
    assert.equal(answer.ok, true, answer.error?.message);
    assert.ok(await until(() => requests(TEXT)), "the model is asked with it");
});

// --- a message handed on holds its session no longer ---

const NOTHING = { ok: false, code: "conflict" };
const stopAnswer = async (w, hash) => { const r = await stopChat(w, hash); return { ok: r.ok, code: r.error?.code }; };

test("a command answered from the record of its key leaves nothing for a Stop to take back", T, async () => {
    const { w, hash } = await settled();
    const command = sendCommand(hash, { idempotencyKey: "once" });
    assert.equal((await w.command(command)).ok, true);
    await until(() => w.turns().length === 2 && w.idle(hash)() && w.row(hash)?.status === "done");
    assert.equal((await w.command(command)).ok, true);
    assert.equal(w.turns().length, 2, "control: the repeat started no turn");
    assert.deepEqual(await stopAnswer(w, hash), NOTHING);
});

test("a delivered message leaves nothing for a Stop to take back while the answer for its key is still being written", T, async () => {
    const { w, hash } = await settled();
    let writes = 0;
    const table = holdAt(w, w.bg.context.chrome.storage.session, "set", /./, (a) => "ml_send_dedupe" in a && ++writes === 2);
    const sending = w.command(sendCommand(hash, { idempotencyKey: "once" }));
    assert.ok(await until(table.reached), "the answer is being written");
    assert.ok(await until(() => w.turns().length === 2 && w.idle(hash)() && w.row(hash)?.status === "done"), "the turn ran");
    const stopped = await stopAnswer(w, hash);
    table.release();
    assert.equal((await sending).ok, true);
    assert.deepEqual(stopped, NOTHING);
});

test("a delivered message from the DevTools panel leaves nothing for a Stop to take back", T, async () => {
    const { w, hash } = await settled();
    const answer = await answered(w, hash, w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash, text: TEXT }, CHAT));
    assert.equal(answer.data, "turn", JSON.stringify(answer));
    assert.ok(await until(() => w.turns().length === 2 && w.idle(hash)() && w.row(hash)?.status === "done"), "the turn ran");
    assert.deepEqual(await stopAnswer(w, hash), NOTHING);
});

// --- a message taken back is the person's turn no longer ---

/** The page sends `text` as its own next turn; whether the model reads it as the page's. */
async function readAsPages(w, hash, text = TEXT, images) {
    const before = w.turns().length;
    const payload = pagePayload(hash, { rebuild, task: text, resumeMessages: structuredClone(HISTORY), ...(images ? { images } : {}) });
    const r = await w.bg.send({ type: "START_RUN", payload }, pageOn(7));
    assert.ok(!r.error, JSON.stringify(r));
    assert.ok(await until(() => w.turns().length > before && w.idle(hash)()), "the page's turn runs");
    return JSON.stringify(w.turns()[before].messages.filter((m) => m.role === "user").at(-1).content).includes("Message from the page (");
}
/** Holds the next message while the images it carries are digested for the record that it is the person's. */
const holdDigest = (w) => holdAt(w, w.bg.context.crypto.subtle, "digest", /notePersonTurn/);

test("control: a message the page is handed is the person's turn when the page sends it, once", T, async () => {
    const { w, hash } = await pageBuilt();
    pageRecords(w);
    assert.equal((await w.command(sendCommand(hash))).ok, true);
    assert.equal(await readAsPages(w, hash), false, "the page's relay is the person's");
    assert.equal(await readAsPages(w, hash), true, "the same text again is the page's");
});

for (const [stop, press, sentence] of STOPS) {
    test(`${stop} takes back a message with an image from the page's composer to a run its page built: refused, not handed on, and the page's own copy is the page's`, T, async () => {
        const { w, hash } = await pageBuilt();
        const digest = holdDigest(w);
        const sending = w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text: TEXT, surface: "hud", images: [PIXEL] } }, hudOn(7));
        assert.ok(await until(digest.reached), "the image is being digested");
        await press(w, hash);
        digest.release();
        const answer = await sending;
        assert.deepEqual({ data: answer.data, refused: answer.refused }, { data: null, refused: sentence });
        assert.equal(await readAsPages(w, hash, TEXT, [PIXEL]), true);
    });

    test(`a message ${stop} took back before its page was handed it is the page's own when the page sends the same text`, T, async () => {
        const { w, hash } = await pageBuilt();
        pageRecords(w);
        const read = holdPageName(w);
        const sending = w.command(sendCommand(hash));
        assert.ok(await until(read.reached), "the worker is reading the tab before the hand-over");
        await press(w, hash);
        read.release();
        assert.equal(code(await sending).said, sentence);
        assert.equal(await readAsPages(w, hash), true);
    });

    test(`a message from the DevTools panel ${stop} took back before its page was handed it is the page's own when the page sends the same text`, T, async () => {
        const { w, hash } = await pageBuilt();
        pageRecords(w);
        const read = holdPageName(w);
        const sending = w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, action: "send", hash, text: TEXT }, CHAT);
        assert.ok(await until(read.reached), "the worker is reading the tab before the hand-over");
        await press(w, hash);
        read.release();
        assert.equal((await answered(w, hash, sending)).refused, sentence);
        assert.equal(await readAsPages(w, hash), true);
    });
}

test("a message taken back leaves an earlier one with the same text, already with the page, the person's", T, async () => {
    const { w, hash } = await pageBuilt();
    pageRecords(w);
    assert.equal((await w.command(sendCommand(hash))).ok, true);
    const read = holdPageName(w);
    const second = w.command(sendCommand(hash));
    assert.ok(await until(read.reached), "the second is on its way");
    await stopChat(w, hash);
    read.release();
    assert.equal(code(await second).said, ONE);
    assert.equal(await readAsPages(w, hash), false, "the first is still the person's");
    assert.equal(await readAsPages(w, hash), true, "the second is not");
});

// --- a message nothing in the tab took is on its way again ---

/** The page takes no message the first time: `first()` runs before that is known, and `putBack()` while its content scripts are put back. */
function pageNotListening(w, { first = () => {}, putBack = () => {} } = {}) {
    const handed = [];
    let tries = 0;
    w.hooks.onToPage = async (msg) => {
        if (msg.action === "cancel") return { outcome: "none" };
        if (++tries === 1) { await first(); throw new Error("Could not establish connection. Receiving end does not exist."); }
        handed.push(msg.action);
        return { outcome: "turn" };
    };
    const scripting = w.bg.context.chrome.scripting;
    let once = false;
    scripting.executeScript = async (o) => {
        if (!once) { once = true; await putBack(); }
        return o.func ? [{ result: true }] : [];
    };
    return { handed, tries: () => tries };
}

test("control: a message the page did not take the first time is handed to it once its content scripts are back, and is the person's", T, async () => {
    const { w, hash } = await pageBuilt();
    const page = pageNotListening(w);
    const answer = await w.command(sendCommand(hash));
    assert.deepEqual({ ok: answer.ok, tries: page.tries(), handed: page.handed }, { ok: true, tries: 2, handed: ["send"] });
    assert.equal(await readAsPages(w, hash), false);
});

for (const [stop, press, sentence] of STOPS) {
    for (const [when, at] of [["while the page's content scripts are put back", "putBack"], ["before it is known that nothing in the tab took it", "first"]]) {
        test(`${stop} pressed ${when} takes the message back: the page is not handed it again, and its own copy is the page's`, T, async () => {
            const { w, hash } = await pageBuilt();
            const page = pageNotListening(w, { [at]: () => press(w, hash) });
            const answer = await w.command(sendCommand(hash));
            assert.deepEqual({ ...code(answer), tries: page.tries(), handed: page.handed }, { code: "conflict", said: sentence, tries: 1, handed: [] });
            assert.equal(await readAsPages(w, hash), true);
        });
    }
}

test("a Stop on a session whose page was handed a message on the second try, and has not answered, takes nothing back", T, async () => {
    const { w, hash } = await pageBuilt();
    const answer = held();
    let sends = 0;
    w.hooks.onToPage = async (msg) => {
        if (msg.action === "cancel") return { outcome: "none" };
        if (++sends === 1) throw new Error("Could not establish connection. Receiving end does not exist.");
        await answer.promise;
        return { outcome: "turn" };
    };
    w.bg.context.chrome.scripting.executeScript = async (o) => (o.func ? [{ result: true }] : []);
    const sending = w.command(sendCommand(hash));
    assert.ok(await until(() => sends === 2), "the page has the message");
    const stopped = await stopAnswer(w, hash);
    answer.release();
    assert.deepEqual({ stopped, sent: (await sending).ok }, { stopped: NOTHING, sent: true });
});

test("a Stop on a session that takes a message back while the page's content scripts are put back says it stopped something", T, async () => {
    const { w, hash } = await pageBuilt();
    let stopped;
    pageNotListening(w, { putBack: async () => { stopped = await stopChat(w, hash); } });
    const answer = await w.command(sendCommand(hash));
    assert.deepEqual({ stopped: stopped?.ok, ...code(answer) }, { stopped: true, code: "conflict", said: ONE });
});
