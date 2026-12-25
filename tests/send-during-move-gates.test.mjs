// send-during-move-gates.test.mjs — the checks a held-back move meets, and who may make, replace or delay it (docs/spec/MOVE_RUN.md).
//
// Each row is a run in the real bundle (send-during-move-world.mjs). A move of a run waits while a person's message to it
// is on its way, or while its turn has not reached a step boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    T, TEXT, UNREADABLE, PDF, ticks, until, held, hudOn, pageOn, sessionOf, world, settled, move, chatSend, userCount, judge, pageBuilt,
    holdModel, queuedOnLiveTurn, queuedUnderSend, queuedTab, movedNotes, reader, answered,
} from "./send-during-move-world.mjs";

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
async function noTabRun({ maxSteps = 5 } = {}) {
    const w = world();
    w.script.push({ name: "navigate", args: { url: "https://news.example/" } });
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
