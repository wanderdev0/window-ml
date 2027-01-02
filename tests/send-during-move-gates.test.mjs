// send-during-move-gates.test.mjs — the checks a held-back move meets, and who may make, replace or delay it (docs/spec/MOVE_RUN.md).
//
// Each row is a run in the real bundle (send-during-move-world.mjs). A move of a run waits while a person's message to it
// is on its way, or while its turn has not reached a step boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    T, TEXT, UNREADABLE, PDF, ticks, until, held, hudOn, pageOn, sessionOf, world, settled, move, chatSend, userCount, judge, pageBuilt,
    holdModel, queuedOnLiveTurn, queuedUnderSend, queuedTab, movedNotes, reader, answered, STEP, holdMove, pagePayload, rebuild,
} from "./send-during-move-world.mjs";
const { runIdOf } = (await import("node:module")).createRequire(import.meta.url)("./helpers");

const SALT = "0123456789abcdef0123456789abcdef0123";
const PRIVATE = { local: { privacyModeSalt: SALT }, session: { privacyModeSession: true } };
const NEWS = "https://news.example/";

/** The run's tab records in the execution log, as [kind, reason, tab gone to]. */
const log = async (w, hash) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.subsystem === "tab").map((e) => [e.kind, e.reason, e.detail?.to]);
/** The types of the messages sent to a tab, from the `mark`th message of the worker on. */
const sentTo = (w, tab, mark = 0) => w.bg.tabMessages.slice(mark).filter(([t]) => t === tab).map(([, m]) => m.type);

// --- a held-back move is checked when it is made ---

/** The state of tab 8 changing while the move waits, the world it needs, and the log record's reason by each way the move is made. */
const GATES = [
    ["privacy mode now covers the target tab", PRIVATE, (w) => w.bg.setLocal({ privacyMode: { all: false, tabs: [8], urls: {}, pending: [] } }), ["no-adopt", "after-turn"]],
    ["the target tab now shows a page of the extension's", undefined, (w) => {
        const url = "chrome-extension://test/sidebar/chat.html";
        w.tabs.find((t) => t.id === 8).url = url;
        w.bg.commit(8, { documentId: "doc-8b", url });
    }, ["not-a-page", "after-turn"]],
    ["the target tab was closed", undefined, (w) => { w.tabs.splice(w.tabs.findIndex((t) => t.id === 8), 1); w.bg.closeTab(8); }, ["not-a-page", "after-turn"]],
    ["the target tab now shows another site", undefined, (w) => {
        const url = "https://elsewhere.example/";
        w.tabs.find((t) => t.id === 8).url = url;
        w.bg.commit(8, { documentId: "doc-8b", url });
    }, ["other-site", "other-site"]],
];
const WAYS = [["by the turn the message starts", true], ["once the send is refused", false]];

for (const [gate, over, change, reasons] of GATES) {
    for (const [way, delivered] of WAYS) {
        test(`a held-back move made ${way} is not made when ${gate}`, T, async () => {
            const { w, hash, r, sending } = await queuedUnderSend(chatSend, over);
            change(w);
            await ticks(50);
            const mark = w.bg.tabMessages.length;
            const before = w.turns().length;
            r.answer(delivered ? undefined : UNREADABLE);
            const answer = await answered(w, hash, sending);
            const mine = w.turns().slice(before);
            const seen = {
                sent: answer.sent, requests: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId,
                queued: await queuedTab(w, hash), onTarget: sentTo(w, 8, mark), record: (await log(w, hash)).filter(([kind]) => kind === "move-dropped" || kind === "moved"),
            };
            const record = [["move-dropped", reasons[delivered ? 0 : 1], 8]];
            const message = delivered ? { sent: true, requests: [1], movedToldIn: [0] } : { sent: false, requests: [], movedToldIn: [] };
            assert.deepEqual(seen, { ...message, tab: 7, queued: undefined, onTarget: [], record }, answer.said);
            if (delivered) assert.deepEqual(await judge(w, hash, { send: answer, before }), []);
            else assert.equal(answer.said, `report.pdf: ${UNREADABLE.refusal}`);
        });
    }
}

// --- what a page sends while the person's move waits ---

const PAGE_WORDS = "page words";
const WORKER_RUN = "Refused: this run was started from the extension, and only the extension can drive it.";
/** A page on each of tab 7 and tab 8 names the run in every message that would give it a turn or a word. */
async function pageSends(w, hash) {
    const got = [];
    for (const tab of [7, 8]) {
        for (const [type, payload] of [
            ["RESUME_RUN", { runId: hash, task: PAGE_WORDS }],
            ["START_RUN", { runId: hash, task: PAGE_WORDS, tools: [], systemPrompt: "S", model: "m", maxSteps: 2 }],
            ["INJECT_MESSAGE", { runId: hash, text: PAGE_WORDS }],
        ]) {
            const r = await w.bg.send({ type, payload }, pageOn(tab));
            got.push({ answer: r.error ?? r.data, queued: await queuedTab(w, hash) });
        }
    }
    return got;
}
const REFUSED_SENDS = [7, 8].flatMap(() => [WORKER_RUN, WORKER_RUN, false].map((answer) => ({ answer, queued: 8 })));
const pageWords = (w) => w.turns().filter((b) => JSON.stringify(b).includes(PAGE_WORDS)).length;

test("a page's send naming a run the worker built is refused while a move waits for the turn's step, and the move is made", T, async () => {
    const { w, hash, release } = await queuedOnLiveTurn();
    assert.deepEqual(await pageSends(w, hash), REFUSED_SENDS);
    release();
    assert.ok(await until(() => w.idle(hash)() && w.row(hash)?.page?.tabId === 8), "the run is moved");
    assert.deepEqual({ words: pageWords(w), queued: await queuedTab(w, hash) }, { words: 0, queued: undefined });
});

test("a page's send naming a run the worker built is refused while a move waits for a message, and does not delay the move", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(chatSend);
    assert.deepEqual(await pageSends(w, hash), REFUSED_SENDS);
    const before = w.turns().length;
    r.answer();
    const answer = await answered(w, hash, sending);
    const seen = { sent: answer.sent, movedToldIn: w.turns().slice(before).map(movedNotes), tab: w.row(hash).page?.tabId, words: pageWords(w) };
    assert.deepEqual(seen, { sent: true, movedToldIn: [1], tab: 8, words: 0 });
});

test("a move asked while a page's own turn runs on a run it built is refused, the turn answers on its tab, and the run can then be moved", T, async () => {
    const { w, hash } = await pageBuilt();
    const model = holdModel(w);
    const turn = w.bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: PAGE_WORDS } }, pageOn(7));
    assert.ok(await until(model.asked), "the page's turn is asking the model");
    const moved = await move(w, hash);
    const stays = "A run a page script started moves only between its turns: wait for its turn to end, then move it.";
    assert.deepEqual({ said: moved.error, queued: await queuedTab(w, hash) }, { said: stays, queued: undefined });
    model.release();
    const answer = await turn;
    assert.ok(await until(w.idle(hash)));
    assert.deepEqual({ summary: answer.data?.summary, tab: w.row(hash).page?.tabId }, { summary: "done", tab: 7 });
    assert.equal((await move(w, hash)).data, true);
});

// --- who may replace a waiting move ---

test("a page's move and detach messages are refused, and the person's waiting move stays and is made", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(chatSend);
    const got = [];
    for (const tab of [7, 8]) {
        for (const type of ["MOVE_RUN", "DETACH_RUN"]) {
            const { error } = await w.bg.send({ type, payload: { runId: hash } }, pageOn(tab));
            got.push({ refused: /^Refused: /.test(error), queued: await queuedTab(w, hash) });
        }
    }
    assert.deepEqual(got, Array(4).fill({ refused: true, queued: 8 }));
    r.answer();
    await answered(w, hash, sending);
    assert.equal(w.row(hash).page?.tabId, 8);
});

/** A run started with no tab, its navigate approved. `hold` holds the new tab's first read while it loads. */
async function noTabRun({ maxSteps = 5, over, first = { name: "navigate", args: { url: "https://news.example/" } } } = {}) {
    const w = world(over);
    w.script.push(first);
    const start = await w.command({ type: "agent.start", runtime: "local", task: "probe", maxSteps, target: { kind: "detached" } });
    assert.ok(start.ok, JSON.stringify(start));
    const hash = start.data.session.hash;
    w.port.send({ type: "events", sub: 7, hash });
    const card = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).find((e) => e?.awaitingApproval && e.tool === "navigate");
    assert.ok(await until(card), "the navigate card");
    const approve = async () => assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq: card().seq, decision: "approve" })).ok);
    return { w, hash, approve };
}

/** Holds the first read of the tab a navigate opened that `when` accepts: `holding()`, then `release()`. */
function holdOpened(w, when = async () => true) {
    const gate = held();
    let holding = false;
    w.hooks.onTabsGet = async (id) => {
        if (holding || id !== 4243 || !await when()) return;
        holding = true;
        await gate.promise;
    };
    return { holding: () => holding, release: gate.release };
}

/** A run whose navigate's move to the tab it opened waits for a message in the PDF reader. */
async function navMoveWaits() {
    const { w, hash, approve } = await noTabRun({ maxSteps: 1 });
    const opened = holdOpened(w, async () => !w.state().controllers.includes(hash) && (await w.bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.kind === "nav-opened"));
    await approve();
    assert.ok(await until(opened.holding), "the turn ended at its cap and the navigate's move is being made");
    const r = reader(w);
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    opened.release();
    await ticks(100);
    assert.equal(await queuedTab(w, hash), 4243, "the navigate's move waits");
    return { w, hash, r, sending };
}

for (const [what, ask, queued, tab] of [
    ["a move", (w, hash) => move(w, hash, 8), 8, 8],
    ["a detach", (w, hash) => w.command({ type: "session.resume", session: sessionOf(hash), target: { kind: "detached", fromTab: true } }), -1, null],
]) {
    test(`${what} the person asks for replaces a move the run's own navigate queued`, T, async () => {
        const { w, hash, r, sending } = await navMoveWaits();
        const asked = await ask(w, hash);
        const waiting = await queuedTab(w, hash);
        assert.equal(asked.error?.code ?? "queued", queued === 8 ? "queued" : "conflict", JSON.stringify(asked));
        r.answer(UNREADABLE);
        await answered(w, hash, sending);
        assert.deepEqual({ waiting, tab: w.row(hash).page?.tabId ?? null, onOpened: sentTo(w, 4243), queued: await queuedTab(w, hash) }, { waiting: queued, tab, onOpened: [], queued: undefined });
    });
}

// --- the run's own navigate and the person's move ---

const PERSON_MOVES = "The person asked to move this run to another tab: it goes there before your next step, and you are told what is on it then.";
/** The last request's tool result, and the move's notes in it. */
const nextRequest = (w) => {
    const messages = w.turns().at(-1).messages;
    return { result: messages.filter((m) => m.role === "tool").at(-1)?.content, notes: messages.filter((m) => m.role === "system" && /moved this run/.test(m.content)).map((m) => String(m.content)) };
};
const namesTab8 = (notes) => notes.length === 1 && notes[0].includes("to the tab at https://other.example/doc");

test("the run's own navigate opens no tab while the person's move waits, and the person's move is made at the step boundary", T, async () => {
    const { w, hash, approve } = await noTabRun();
    const moved = await move(w, hash, 8);
    assert.ok(moved.data?.queued, `queued: ${JSON.stringify(moved)}`);
    await approve();
    assert.ok(await until(() => w.turns().length === 2 && w.idle(hash)()), "the turn ends");
    const { result, notes } = nextRequest(w);
    const seen = { result, told: namesTab8(notes), opened: w.bg.tabsCreated.length, tab: w.row(hash).page?.tabId };
    assert.deepEqual(seen, { result: `Error: no tab was opened. ${PERSON_MOVES}`, told: true, opened: 0, tab: 8 });
    assert.doesNotMatch(result, / {2}/);
});

test("a second navigate in the same step is not told that the person asked for a move", T, async () => {
    const go = (url) => ({ name: "navigate", args: { url } });
    const { w, hash } = await noTabRun({ first: [go("https://news.example/"), go("https://news.example/two")] });
    const done = new Set();
    const cards = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).filter((e) => e?.awaitingApproval && e.tool === "navigate" && !done.has(e.seq));
    for (let i = 0; i < 2; i++) {
        assert.ok(await until(() => cards().length), `card ${i + 1}`);
        const { seq } = cards()[0];
        done.add(seq);
        assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq, decision: "approve" })).ok);
    }
    assert.ok(await until(() => w.turns().length === 2 && w.idle(hash)()), "the turn ends");
    const results = w.turns()[1].messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.equal(results.length, 2);
    for (const r of results) { assert.match(r, /^Opened /); assert.ok(!r.includes(PERSON_MOVES), r); }
});

test("a move the person asks for while the navigate's tab loads is the one made, and the opened tab stays open with nothing of the run", T, async () => {
    const { w, hash, approve } = await noTabRun();
    const opened = holdOpened(w);
    await approve();
    assert.ok(await until(opened.holding), "the navigate's tab is loading");
    const moved = await move(w, hash, 8);
    assert.ok(moved.data?.queued, `queued: ${JSON.stringify(moved)}`);
    opened.release();
    assert.ok(await until(() => w.turns().length === 2 && w.idle(hash)()), "the turn ends");
    await ticks(100);
    const { result, notes } = nextRequest(w);
    const seen = { result, told: namesTab8(notes), tab: w.row(hash).page?.tabId, open: w.tabs.some((t) => t.id === 4243), closed: w.bg.tabsRemoved, onOpened: sentTo(w, 4243) };
    const stays = `Opened ${NEWS} in a new tab, but this run does not move onto it; the tab stays open. ${PERSON_MOVES}`;
    assert.deepEqual(seen, { result: stays, told: true, tab: 8, open: true, closed: [], onOpened: [] });
    assert.doesNotMatch(result, / {2}/);
});

test("a detach still queued when the run's tab closed does not count as a waiting move: its navigate opens a tab and moves onto it", T, async () => {
    const { w, hash } = await settled();
    const model = holdModel(w);
    w.script.push({ name: "navigate", args: { url: NEWS } });
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(model.asked), "the turn is asking the model");
    const detached = await w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7));
    assert.ok(detached.data?.queued, `queued: ${JSON.stringify(detached)}`);
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    await ticks(50);
    assert.equal(await queuedTab(w, hash), -1, "the detach is still queued");
    w.port.send({ type: "events", sub: 7, hash });
    const card = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).find((e) => e?.awaitingApproval && e.tool === "navigate");
    model.release();
    assert.ok(await until(card), "the navigate card");
    assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq: card().seq, decision: "approve" })).ok);
    assert.ok(await until(() => w.idle(hash)() && w.row(hash)?.page?.tabId === 4243), "the run is on the opened tab");
    const { result } = nextRequest(w);
    assert.equal(result, `Opened ${NEWS} in a new tab. The run moves onto it before your next step, and you are told what is on it then.`);
});

// --- a queued move put back in the queue keeps every field ---

const LANDED = "https://landed.example/home";
/** A saved policy over fetch on landed.example, as the policy page stores one. */
const onLanded = (effect) => ({ local: { ml_policies_global: [{ id: `p-${effect}`, scope: "global", consumer: "fetch", effect, source: '(c) => c.host === "landed.example"', label: "On landed.example", origin: "person", created: 1760000000000 }] } });
/** Whether each move of the run was made by a live turn, at a step boundary. */
const madeLive = async (w, hash) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.live === true);
/** The notes on a move in the model's requests, from the `from`th on. */
const moveNotes = (w, from) => [...new Set(w.turns().slice(from).flatMap((b) => b.messages).filter((m) => m.role === "system").map((m) => String(m.content)).filter((c) => /the person moved this run|its navigate opened the tab/.test(c)))];

/**
 * A move being made when a message's turn starts: it goes back in the queue of that turn, whose model has not answered.
 * @param steps the tool calls that turn's model makes: with none, the turn ends with no step boundary
 * @param landed the page the opened tab shows by the time the move is made
 */
async function navPutBack({ landed, over, steps = [] } = {}) {
    const { w, hash, approve } = await noTabRun({ maxSteps: 1, over });
    const gate = held();
    let holding = false;
    const page = { url: undefined };
    w.hooks.onTabsGet = async (id, answer) => {
        if (id !== 4243) return;
        if (!holding && !w.state().controllers.includes(hash) && (await w.bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.kind === "nav-opened")) { holding = true; await gate.promise; }
        if (page.url) { answer.url = page.url; answer.title = "Landed"; }
    };
    await approve();
    assert.ok(await until(() => holding), "the turn ended and the navigate's move is being made");
    const before = w.turns().length;
    const model = holdModel(w);
    w.script.push(...steps);
    // The first turn ended at its cap of one step; from here on a turn may take more.
    const sending = w.bg.context.__mlUserRunActionForTest(hash, "send", { text: TEXT, maxSteps: 5 }).then((how) => ({ sent: how === "turn", said: how }));
    assert.ok(await until(model.asked), "the message's turn asks the model");
    page.url = landed;
    gate.release();
    await ticks(100);
    assert.equal(await queuedTab(w, hash), 4243, "the move is in the queue of the turn");
    return { w, hash, page, model, sending, before };
}

for (const [way, steps] of [["at the turn's step boundary", [STEP]], ["after the turn", []]]) {
    test(`a navigate's move put back in the queue is still made as the navigate's, ${way}`, T, async () => {
        const { w, hash, model, sending, before } = await navPutBack({ steps });
        model.release();
        assert.ok((await answered(w, hash, sending)).sent);
        assert.equal(w.row(hash).page?.tabId, 4243);
        assert.deepEqual(await madeLive(w, hash), [steps.length > 0], "control: when it was made");
        assert.ok((await chatSend(w, hash, "next")).sent);
        await until(w.idle(hash));
        const notes = moveNotes(w, before);
        assert.equal(notes.length, 1, notes.join("\n"));
        assert.match(notes[0], /its navigate opened the tab at https:\/\/news\.example\//);
    });

    for (const effect of ["deny", "ask"]) {
        test(`a navigate's move put back in the queue, its tab on a page a policy ${effect === "deny" ? "denies" : "asks about"}: the arrival is held, ${way}`, T, async () => {
            const { w, hash, model, sending } = await navPutBack({ landed: LANDED, over: onLanded(effect), steps });
            model.release();
            assert.ok((await answered(w, hash, sending)).sent);
            const reached = () => w.bg.tabMessages.filter(([t, m]) => t === 4243 && (m?.type === "ADOPT_RUN_NOW" || (m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.finish))).map(([, m]) => m.type);
            assert.deepEqual({ reached: reached(), tab: w.row(hash).page?.tabId, live: await madeLive(w, hash) }, { reached: [], tab: 4243, live: [steps.length > 0] }, "the run is on the tab, and nothing of it reached the page");
            // Its next page tool meets the arrival.
            const asks = () => [...w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event), ...w.bg.tabMessages.map(([, m]) => m?.event)].flatMap((e) => e?.asks ?? []).filter((x) => x.kind === "arrival" && /On landed\.example/.test(JSON.stringify(x)));
            const told = () => w.turns().at(-1).messages.filter((m) => m.role === "tool").some((m) => /^The tab is now on https:\/\/landed\.example\/home, which the policy "On landed\.example" denies: no tool runs on this page\./.test(m.content));
            w.script.push({ name: "scroll", args: {} });
            const next = chatSend(w, hash, "go on");
            next.catch(() => {});
            assert.ok(await until(() => (effect === "deny" ? told() : asks().length > 0)), effect === "deny" ? "the model reads that the policy denies the page" : "the person is asked about the arrival");
            assert.deepEqual(reached(), [], "still nothing of the run reached the page");
            await w.bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, hudOn(8));
            await until(w.idle(hash));
        });
    }

    test(`a navigate's move put back in the queue grants the run nothing for the page its tab landed on, ${way}`, T, async () => {
        const { w, hash, page, model, sending } = await navPutBack({ landed: LANDED, steps });
        model.release();
        assert.ok((await answered(w, hash, sending)).sent);
        assert.deepEqual(await madeLive(w, hash), [steps.length > 0], "control: when it was made");
        assert.equal(w.row(hash).page?.tabId, 4243, "control: no policy holds it, so the run moved onto the tab");
        // Read once the tab has gone on: the page a run is on is free to read, whatever got it there.
        page.url = "https://fourth.example/";
        w.bg.commit(4243, { documentId: "doc-fourth", url: page.url });
        const asks = (host) => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).filter((e) => e?.awaitingApproval && e.tool === "fetch_url" && JSON.stringify(e.args ?? e).includes(host)).length;
        w.script.push({ name: "fetch_url", args: { url: "https://news.example/data", credentials: true } }, { name: "fetch_url", args: { url: "https://landed.example/data", credentials: true } });
        const turns = w.turns().length;
        const next = chatSend(w, hash, "go on");
        assert.ok(await until(() => asks("landed.example/data") > 0 || (w.turns().length > turns + 2 && w.idle(hash)())));
        assert.deepEqual({ landed: asks("landed.example/data") > 0, named: asks("news.example/data") > 0 }, { landed: true, named: false }, "a credentialed read of the landed site asks, of the site the card named does not");
        await w.bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, hudOn(8));
        await next.catch(() => {});
        await until(w.idle(hash));
    });
}

/** A person's move to tab 8 being made when a message's turn starts, back in the queue of that turn. */
async function personPutBack() {
    const { w, hash, release } = await queuedOnLiveTurn();
    const making = holdMove(w, hash, 8);
    release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()));
    const before = w.turns().length;
    const model = holdModel(w);
    w.script.push(STEP);
    const sending = chatSend(w, hash, TEXT);
    assert.ok(await until(model.asked), "the message's turn asks the model");
    making.release();
    await ticks(100);
    assert.equal(await queuedTab(w, hash), 8, "the move is in the queue of the turn");
    return { w, hash, model, sending, before };
}

test("a person's move put back in the queue is still made as the person's", T, async () => {
    const { w, hash, model, sending, before } = await personPutBack();
    model.release();
    assert.ok((await answered(w, hash, sending)).sent);
    const notes = moveNotes(w, before);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, notes: notes.length }, { tab: 8, notes: 1 });
    assert.match(notes[0], /the person moved this run/);
});

test("a person's move put back in the queue is still for the site they asked for", T, async () => {
    const { w, hash, model, sending } = await personPutBack();
    const url = "https://elsewhere.example/";
    w.tabs.find((t) => t.id === 8).url = url;
    w.bg.commit(8, { documentId: "doc-8b", url });
    model.release();
    assert.ok((await answered(w, hash, sending)).sent);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, dropped: (await log(w, hash)).filter(([k]) => k === "move-dropped") }, { tab: 7, dropped: [["move-dropped", "other-site", 8]] });
});

test("a newer move that takes a waiting one's place is still for the site the person asked for", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(chatSend);
    assert.ok((await move(w, hash, 10)).data?.queued);
    assert.equal(await queuedTab(w, hash), 10, "it waits in the older one's place");
    const url = "https://elsewhere.example/";
    w.tabs.find((t) => t.id === 10).url = url;
    w.bg.commit(10, { documentId: "doc-10b", url });
    r.answer(UNREADABLE);
    await answered(w, hash, sending);
    await ticks(300);
    assert.deepEqual({ tab: w.row(hash).page?.tabId, dropped: (await log(w, hash)).filter(([k]) => k === "move-dropped") }, { tab: 7, dropped: [["move-dropped", "other-site", 10]] });
});

// --- moves the person may make ---

/** Tab 8's site. */
const OTHER_SITE = "https://other.example";
/** A value of the worker's own realm, as one of this one's. */
const plain = (x) => JSON.parse(JSON.stringify(x));
const deny = (w, origin) => w.bg.setLocal({ ml_site_schema: 2, ml_site_denied: [origin] });
/** A turn of the person's that calls one page tool: whether it was sent, and the tab each delegated call went to. */
async function pageCall(w, hash) {
    const mark = w.bg.tabMessages.length;
    w.script.push({ name: "findByText", args: { text: "x" } });
    const sent = (await chatSend(w, hash, "go on")).sent;
    await until(w.idle(hash));
    const calls = w.bg.tabMessages.slice(mark).filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.name === "findByText" && !m.payload.precheck && !m.payload.renderOnly);
    return { sent, calls: plain([...new Set(calls.map(([tab]) => tab))]) };
}
/** A hidden page's content script (site presence): it asks for the run's tools before it takes the run. */
function asHidden(w) {
    const adopts = [];
    w.hooks.onAdopt = (tab, msg) => { adopts.push([tab, !!msg.payload.injected]); return msg.payload.injected ? undefined : { needInject: true }; };
    return adopts;
}
/** The scripts the worker put into tabs, as [tab, world, files]. */
const injected = (w) => plain(w.bg.scriptingCalls.filter(([k]) => k === "executeScript").map(([, i]) => [i.target.tabId, i.world, i.files]));
const TOOLS_IN_OURS = [[8, "ISOLATED", ["injected-isolated.js"]]];
/** Where a placed run is before its next turn: its row's tab and the tabs that track it. */
const where = (w, hash) => plain({ tab: w.row(hash).page?.tabId, tracked: w.state().activeRuns.filter(([, ids]) => ids.includes(hash)).map(([tab]) => tab) });

/**
 * The person resumes, on the chat page, a settled run of tab 7 onto tab 8, which the browser discarded: a send to it
 * gets no answer, and a reload brings it back showing `url`.
 */
async function resumeOntoDiscarded(url) {
    const { w, hash } = await settled();
    const tab = w.tabs.find((t) => t.id === 8);
    Object.assign(tab, { discarded: true, noDocument: true });
    w.bg.activate(8, { url: tab.url });
    const adopts = [];
    w.hooks.onAdopt = (t) => { adopts.push({ tab: t, discarded: !!tab.discarded }); return tab.discarded ? new Promise(() => {}) : undefined; };
    let reloads = 0;
    w.bg.context.chrome.tabs.reload = async () => {
        reloads++;
        Object.assign(tab, { discarded: false, noDocument: false, url });
        w.bg.commit(8, { documentId: "doc-8b", url });
        void w.bg.send({ type: "CONTENT_READY" }, { tab: { id: 8, url }, url, origin: new URL(url).origin, frameId: 0, documentId: "doc-8b" });
    };
    w.port.send({ type: "cmd", id: 9000, command: { type: "session.resume", session: sessionOf(hash), target: { kind: "tab", tabId: 8 } } });
    const result = () => w.port.messages.find((m) => m.type === "result" && m.id === 9000)?.result;
    // By the clock: the worker asks about a tab that gives no answer only after some seconds.
    for (const end = Date.now() + 30000; !result() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    assert.ok(result(), "the resume is answered");
    await ticks(100);
    return { w, hash, result: result(), adopts, reloads };
}
const ASKED_TWICE = [{ tab: 8, discarded: true }, { tab: 8, discarded: false }];

// pin: a person's move onto a discarded tab rebuilds it, and places the session only if it then shows the site asked for
test("a person's move of a settled session onto a discarded tab is made once the rebuilt tab shows the site asked for", T, async () => {
    {
        const { w, hash, result, adopts, reloads } = await resumeOntoDiscarded("https://other.example/doc");
        assert.deepEqual({ ok: result.ok, reloads, adopts, ...where(w, hash) }, { ok: true, reloads: 1, adopts: ASKED_TWICE, tab: 8, tracked: [8] }, JSON.stringify(result));
        assert.deepEqual(await pageCall(w, hash), { sent: true, calls: [8] });
    }
    // The other side: the rebuilt tab shows another site.
    const { w, hash, result, adopts, reloads } = await resumeOntoDiscarded("https://elsewhere.example/");
    const moves = plain((await log(w, hash)).filter(([kind]) => kind === "move-dropped" || kind === "moved"));
    assert.deepEqual({ ok: result.ok, reloads, adopts, moves, ...where(w, hash), page: w.row(hash).page?.url },
        { ok: false, reloads: 1, adopts: ASKED_TWICE.slice(0, 1), moves: [["move-dropped", "other-site", 8]], tab: 7, tracked: [], page: "https://site.example/page" }, JSON.stringify(result));
    const before = w.turns().length;
    assert.deepEqual(await pageCall(w, hash), { sent: true, calls: [7] });
    assert.deepEqual(w.turns().slice(before).map(movedNotes), [0, 0]);
});

// pin: a run the person started may be moved by them onto a site on their denied list
test("a person's move of a session they started onto a site they denied is made", T, async () => {
    const { w, hash } = await settled();
    deny(w, OTHER_SITE);
    const adopts = asHidden(w);
    assert.deepEqual(plain(await move(w, hash)), { data: true });
    assert.deepEqual(await pageCall(w, hash), { sent: true, calls: [8] });
    assert.deepEqual({ adopts, injected: injected(w), tab: w.row(hash).page?.tabId }, { adopts: [[8, false], [8, true]], injected: TOOLS_IN_OURS, tab: 8 });
});

// pin: a person's move of a page-built run onto a denied site is made, and the denial still refuses that site's page
test("a person's move of a session a page built onto a site they denied is made, and that site's page is still refused", T, async () => {
    const { w, hash } = await pageBuilt();
    deny(w, OTHER_SITE);
    const adopts = asHidden(w);
    assert.deepEqual(plain(await move(w, hash)), { data: true });
    assert.deepEqual(await pageCall(w, hash), { sent: true, calls: [8] });
    assert.deepEqual({ adopts, injected: injected(w), tab: w.row(hash).page?.tabId }, { adopts: [[8, false], [8, true]], injected: TOOLS_IN_OURS, tab: 8 });
    const denied = { tab: { id: 8, url: `${OTHER_SITE}/doc` }, url: `${OTHER_SITE}/doc`, origin: OTHER_SITE, frameId: 0 };
    const before = w.turns().length, calls = w.bg.calls.length;
    const answers = [];
    for (const [type, payload] of [
        ["START_RUN", pagePayload(runIdOf("fromdenied1"), { rebuild })],
        ["RESUME_RUN", { runId: hash, task: PAGE_WORDS }],
        ["INJECT_MESSAGE", { runId: hash, text: PAGE_WORDS }],
        ["LIST_MODELS", {}],
    ]) answers.push((await w.bg.send({ type, payload }, denied)).error);
    await ticks(100);
    assert.deepEqual(answers, Array(4).fill(`Refused: ${OTHER_SITE} is not allowed to use window.ml.`));
    assert.deepEqual({ turns: w.turns().length - before, requests: w.bg.calls.length - calls, tab: w.row(hash).page?.tabId }, { turns: 0, requests: 0, tab: 8 });
});
