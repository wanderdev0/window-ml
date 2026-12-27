// stopped-call-runs.test.mjs — a call that was stopped writes nothing after its stop, on a run the worker built.

// Stop ends a turn at once and does not wait for the call that is running (agent-loop.ts `orStopped`), so a call can go
// on after it, beside the next turn's call. Each row holds a call at one place, stops its turn, lets it on while the next
// call is on its way, and asks what the next call or the page then finds. The built worker in node:vm.
// The rows of a run a page started are in stopped-call-writes.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, SITE, DATA_URL } from "./ml-wire-harness.mjs";
import { MAX_TABLE_ROWS } from "../src/table/table-data.ts";

const { jsonResponse, loadBackground } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
const py = (s) => `import js\nprint('${s}')`;
/** Stops the run and waits for its turn to end. */
async function stopTurn(bg, hash) {
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
    await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended");
}
const goOn = async (bg, hash) => assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");

// --- a cell stopped before its approval was recorded ---

/** The first cell waits before its approval is recorded and is stopped there; it goes on before the next turn, or beside the next cell. @returns the cells the sandbox was sent */
async function atItsMark(beside) {
    let hash, second = false, heldMark = false, heldNext = false, goMark, goNext;
    const mark = new Promise((r) => { goMark = r; }), next = new Promise((r) => { goNext = r; });
    const r = await wireRun(async () => {}, {
        calls: [{ name: "python_exec", args: { code: py("one") } }, { name: "python_exec", args: { code: py("two") } }],
        onEvent: (e) => { hash ??= e?.id; }, stopped: () => heldMark,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            const area = w.context.chrome.storage.session ?? w.context.chrome.storage.local, set = area.set;
            area.set = async (...a) => { if (!heldMark && /bridged/i.test(Object.keys(a[0] ?? {}).join())) { heldMark = true; await mark; } return set.apply(area, a); };
            const nav = w.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...a) => { const st = String(new Error().stack); if (second && !heldNext && st.includes("at documentOn") && st.includes("runTool")) { heldNext = true; await next; } return getFrame.apply(nav, a); };
        },
    });
    const { bg, pyRuns, toolResults } = r;
    try {
        await until(() => heldMark, "the first call waits on its bridge mark");
        await stopTurn(bg, hash);
        if (!beside) { goMark(); await sleep(150); }
        second = true;
        await goOn(bg, hash);
        // The marks are stored in order, so the next cell gets to its grant once the stopped one's is.
        if (beside) { await sleep(150); assert.equal(heldNext, false, "control: the next cell waits for its own mark to be stored"); goMark(); }
        await until(() => heldNext, "the next call is held after its grant");
        if (beside) await sleep(150);
        goNext();
        await until(() => toolResults.length >= 2, "the model read the next result");
        await sleep(100);
        return pyRuns.map((m) => m.code);
    } finally { goMark(); goNext(); await bg.context.__mlCancelAllRunsForTest(); }
}
test("control: the stopped cell went on before the next turn, and only the next cell runs", T, async () => { assert.deepEqual(await atItsMark(false), [py("two")]); });
test("a cell stopped before its approval was recorded leaves the next cell its own", T, async () => { assert.deepEqual(await atItsMark(true), [py("two")]); });

// --- a call stopped before its tool started ---

const A = "https://a.example/one", B = "https://b.example/two";
const STARTS = {
    fetch: [["fetch_url", { url: A }], ["fetch_url", { url: B }]],
    python: [["python_exec", { code: py("one") }], ["python_exec", { code: py("two") }]],
    same: [["python_exec", { code: py("one") }], ["python_exec", { code: py("one") }]],
};
/** Call 1 is held after its writes, before its tool starts, and stopped; call 2 is held at the same place; call 1 goes on first. */
async function atItsStart(kind, beside) {
    let hash, holds = 0, go1, go2; const p1 = new Promise((r) => { go1 = r; }), p2 = new Promise((r) => { go2 = r; }), fetched = [];
    const { bg, pyRuns, toolResults } = await wireRun(async () => {}, {
        calls: STARTS[kind].map(([name, args]) => ({ name, args })), bodies: { [A]: "text one", [B]: "text two" },
        respond: (c) => { if (c.url === A || c.url === B) fetched.push(c.url); return undefined; },
        onEvent: (e) => { hash ??= e?.id; }, stopped: () => holds > 0,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            const nav = w.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...x) => {
                const st = String(new Error().stack);
                if (st.includes("at documentOn") && st.includes("runTool") && holds < 2) { holds++; await (holds === 1 ? p1 : p2); }
                return getFrame.apply(nav, x);
            };
        },
    });
    try {
        await until(() => holds === 1, "call 1 is held");
        await stopTurn(bg, hash);
        if (!beside) { go1(); await sleep(200); }
        await goOn(bg, hash);
        await until(() => holds === 2, "call 2 is held");
        if (beside) { go1(); await sleep(400); }
        const mid = [...fetched, ...pyRuns.map((m) => m.code)];
        go2();
        await until(() => toolResults.length >= 2, "the model read call 2's result");
        const all = [...fetched, ...pyRuns.map((m) => m.code)];
        return { mid, all };
    } finally { go1(); go2(); await bg.context.__mlCancelAllRunsForTest(); }
}
const START_NAMES = { fetch: "fetch", python: "cell", same: "cell with the next one's code" };
for (const kind of Object.keys(STARTS)) for (const beside of [false, true])
    test(`a ${START_NAMES[kind]} stopped before it started does not start${beside ? " beside the next call" : ", and the next call does (control)"}`, T, async () => {
        const { mid, all } = await atItsStart(kind, beside);
        assert.deepEqual(mid, []);
        assert.equal(all.length, 1);
    });

// --- a script stopped before what it named was lent to the page ---

/** A script that names a stored table and a URL runs (`own`: what the page was answered while it did); the same script again is held and stopped, and the next turn's plain script asks. */
async function atItsReads(beside) {
    const TABLE = "https://data.example/table.csv", F = "https://other.example/named";
    const csv = `region,total\n${"n,1\n".repeat(MAX_TABLE_ROWS + 1)}`;
    const NAMED = (n) => `const t = await ml.dereference("@tool:fetch_url"); const u = await ml.fetch("${F}"); document.title = "${n}" + t.length;`;
    const CALLS = [["fetch_url", { url: TABLE }], ["exec", { js: NAMED(1) }], ["exec", { js: NAMED(2) }], ["exec", { js: "document.title = 'plain'" }]];
    let hash, turns = 0, key, ran = [], stage = "", answers, goA, goB;
    const a = new Promise((r) => { goA = r; }), b = new Promise((r) => { goB = r; });
    const from = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 };
    const ask = async (w) => {
        const cols = await w.send({ type: "VALUE_COLUMNS", runId: hash, key, names: ["total"] }, from);
        const got = await w.send({ type: "FETCH_URL", payload: { url: F } }, from);
        return { columns: cols?.columns?.total?.length ?? cols?.error, fetch: JSON.stringify(got)?.slice(0, 200) };
    };
    const { bg, toolResults } = await wireRun(async () => {}, {
        local: { ml_site_always: ["https://site.example"] }, configExtra: { cdp: false }, store: true,
        onEvent: (e) => { hash ??= e?.id; }, stopped: () => stage !== "",
        respond: (c) => {
            if (c.url === TABLE) return Object.defineProperty(new Response(csv, { status: 200, headers: { "content-type": "text/csv" } }), "url", { value: TABLE });
            if (c.url === F) return new Response("named text", { status: 200, headers: { "content-type": "text/plain" } });
            if (!c.url.includes("/chat/completions")) return undefined;
            const n = turns++, call = CALLS[n];
            if (!call) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } }] });
        },
        pageAnswer: async (msg, w) => {
            if (!w.held) { w.held = true;
            const nav = w.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = async (...x) => {
                const st = String(new Error().stack);
                if (st.includes("at documentOn") && (turns === 3 || stage === "released")) {
                    if (turns === 3 && stage === "") { stage = "before the writes"; await a; }
                    else if (stage === "released") { stage = "after the writes"; await b; }
                }
                return getFrame.apply(nav, x);
            };
            }
            const p = msg.payload;
            if (p?.name !== "exec" || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            ran.push(p.args.js.slice(-14));
            if (ran.length === 1) { key = p.reads?.find((r) => r.meta?.table)?.meta.value; ran.own = await ask(w); return { result: "first" }; }
            if (beside) { stage = "released"; goA(); await sleep(200); }
            if (beside) await until(() => stage === "after the writes", "wrote", 1500).catch(() => { /* it wrote nothing */ });
            answers = await ask(w);
            goB();
            return { result: "plain" };
        },
    });
    try {
        await until(() => stage === "before the writes", "the second script is held");
        await stopTurn(bg, hash);
        if (!beside) { goA(); goB(); await sleep(200); }
        await goOn(bg, hash);
        await until(() => answers, "the page asked");
        return { own: ran.own, answers };
    } finally { goA(); goB(); await bg.context.__mlCancelAllRunsForTest(); }
}
for (const beside of [false, true]) test(`a script stopped before it was lent what it names lends the page nothing${beside ? " beside the next script" : " before the next turn"}`, T, async () => {
    const { own, answers } = await atItsReads(beside);
    assert.equal(own.columns, MAX_TABLE_ROWS + 1, `control: the live script reads the table it named: ${JSON.stringify(own)}`);
    assert.match(own.fetch, /named text/, "control: the live script reads the URL it named");
    assert.equal(typeof answers.columns, "string", "the table");
    assert.match(answers.fetch, /Refused/);
});

// --- a script whose page moved on ---

const NEWS = "https://news.example/today", OTHER = "https://other.example/landing", NAMED = "https://api.example/named";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const ASKOTHER = { id: "p-ask", scope: "global", consumer: "fetch", effect: "ask", source: `(c) => c.host === "other.example"`, label: "asks", origin: "person", created: 1760000000000 };
/** A detached run started from the chat page, whose tab holds the page `at()` names. */
async function movingRun({ first, at, policies, onExec }) {
    const script = [...first];
    let bg;
    bg = loadBackground({
        openCreated: true,
        local: { ml_site_schema: 2, ml_site_always: ["https://news.example", "https://other.example"], ml_policies_global: policies },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (call.url === NAMED) return new Response("named text", { status: 200, headers: { "content-type": "text/plain" } });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (t, msg) => {
            // The exec's card, answered the way the overlay answers one. The cards the rows answer themselves (the
            // navigate's, and a credentialed fetch's) are left alone.
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval && msg.event.tool !== "navigate" && msg.event.tool !== "fetch_url") {
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, { tab: { id: t, url: NEWS }, url: "chrome-extension://test/sidebar.html", frameId: 1 });
            }
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            if (msg.payload.name === "exec") return onExec(bg, t);
            return { result: `ran on ${t}` };
        },
        onTabsGet: (id, answer) => { if (id === 4243) { answer.url = at(); answer.title = new URL(at()).host; } },
    });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 900, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 6, target: { kind: "detached" } } });
    await until(() => port.messages.some((m) => m.type === "result" && m.id === 900), "the run starts");
    const answer = port.messages.find((m) => m.type === "result" && m.id === 900).result;
    assert.equal(answer.ok, true, `a detached run starts: ${JSON.stringify(answer)}`);
    const hash = answer.data.session.hash;
    port.send({ type: "events", sub: 1, hash });
    const portEvents = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const tabEvents = () => bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    /** Every card the run raised, on either surface, once each (a moved run's replay shows a card again). */
    const cardList = (tool) => {
        const seen = new Map();
        for (const e of [...portEvents(), ...tabEvents()]) if (e?.awaitingApproval && e.tool === tool && !seen.has(e.seq)) seen.set(e.seq, e);
        return [...seen.values()];
    };
    const cards = (tool = "navigate") => cardList(tool);
    /** A nested ask (an arrival's) on either surface: the step's seq, the ask, and the event it rode on. */
    const ask = (kind, re) => {
        for (const e of [...portEvents(), ...tabEvents()]) for (const a of e?.asks ?? []) if (a.kind === kind && (!re || re.test(JSON.stringify(a)))) return { seq: e.seq, ask: a, event: e };
        return undefined;
    };
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    return { bg, hash, port, cards, ask, live };
}
async function answerCard(r, decision, id = 50) {
    if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
    await until(() => r.cards().length > 0, "the navigate card is shown");
    const card = r.cards().at(-1);
    r.port.send({ type: "cmd", id, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: card.seq, decision } });
    await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id), "the answer is taken");
    return card;
}
/** Answers a nested ask (an arrival's) by its id beside the step's seq; asserts the gate actually took it. */
async function answerAsk(r, found, decision, id = 61) {
    r.port.send({ type: "cmd", id, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: found.seq, ask: found.ask.id, decision } });
    await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id), "the ask's answer is taken");
    const result = r.port.messages.find((m) => m.type === "result" && m.id === id).result;
    assert.equal(result.data?.resolved, true, `the ask's answer resolved its gate: ${JSON.stringify(result)}`);
}
for (const back of [true, false]) test(`an approved script whose page moved on lends the page nothing once its turn is over, with ${back ? "a" : "no"} page to go back to`, T, async () => {
    let at = NEWS, sent = 0, during;
    const page = (t) => ({ tab: { id: t, url: at }, url: at, origin: new URL(at).origin, frameId: 0 });
    const probe = (bg) => bg.send({ type: "FETCH_URL", payload: { url: NAMED } }, page(4243));
    const r = await movingRun({ policies: [ASKOTHER], at: () => at,
        first: [{ name: "navigate", args: { url: NEWS } }, { name: "exec", args: { js: `document.body.remove(); await ml.fetch(${JSON.stringify(NAMED)})` } }],
        onExec: async (bg, t) => { sent++; during = await probe(bg); at = OTHER; bg.commit(t, { documentId: "doc-other", url: OTHER }); throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"); } });
    r.bg.context.chrome.tabs.goBack = async () => {
        if (!back) throw new Error("Cannot find a next page in history.");
        at = NEWS; r.bg.commit(4243, { documentId: "doc-news", url: NEWS });
        const from = { ...page(4243), documentId: "doc-news" };
        setTimeout(() => void r.bg.send({ type: "CONTENT_READY" }, from).then(() => r.bg.send({ type: "RUN_READOPTED", payload: { pageInfo: "" } }, from)), 5);
    };
    try {
        await answerCard(r, "approve");
        await until(() => r.ask("arrival", /other\.example/), "the arrival asks", 8000);
        await answerAsk(r, r.ask("arrival", /other\.example/), "deny");
        await until(() => !r.live(), "the turn ends", 8000);
        assert.equal(sent, 1);
        assert.match(JSON.stringify(during), /named text/, "control: the live script reads the URL it named");
        assert.match(String((await probe(r.bg)).error), /^Refused/);
    } finally { await r.bg.context.__mlCancelAllRunsForTest(); }
});

// --- a call stopped while the page it would act on is being judged ---

/** A second turn's call waits for the judgement of a page the run must ask about; stopped there or not. @returns how often the tab was sent back, and whether the arrival asked */
async function atItsArrival(stop) {
    let at = NEWS, backs = 0, held = false, go; const judged = new Promise((r) => { go = r; });
    const r = await movingRun({ policies: [ASKOTHER], at: () => at, first: [{ name: "navigate", args: { url: NEWS } }, null, { name: "scroll", args: { to: "bottom" } }] });
    const tabs = r.bg.context.chrome.tabs, get = tabs.get;
    tabs.goBack = async () => { backs++; throw new Error("Cannot find a next page in history."); };
    try {
        await answerCard(r, "approve");
        await until(() => !r.live(), "the first turn ends", 8000);
        tabs.get = async (...x) => {
            // The turn's own judgement of its page is the one asked from no named function (judgeTurnStart, nav-arrival.ts).
            const by = String(new Error().stack).split("\n").find((l, i, all) => /\btabNow\b/.test(all[i - 1] ?? ""));
            if (!held && r.live() && by && !/at (async )?[\w.]+ \(/.test(by)) { held = true; at = OTHER; await judged; }
            return get.apply(tabs, x);
        };
        await goOn(r.bg, r.hash);
        await until(() => held, "the page is being judged");
        // The step's start goes out once its preview gave up waiting for the page; the call itself then waits for it.
        await until(() => r.port.messages.some((m) => m.message?.event?.tool === "scroll" && m.message.event.pending), "the call's step starts", 8000);
        await sleep(50);
        if (stop) await stopTurn(r.bg, r.hash);
        go();
        if (stop) await sleep(400); else await until(() => r.ask("arrival", /other\.example/), "the arrival asks", 8000);
        return { backs, asked: !!r.ask("arrival", /other\.example/) };
    } finally { go(); await r.bg.context.__mlCancelAllRunsForTest(); }
}
test("control: a call that is not stopped asks about the page it waited for", T, async () => { assert.deepEqual(await atItsArrival(false), { backs: 0, asked: true }); });
test("a call stopped while its page was being judged leaves the tab where it is", T, async () => { assert.deepEqual(await atItsArrival(true), { backs: 0, asked: false }); });

// --- a view compiled by a call that was stopped ---

/** A compile_view call, stopped as it reads the registered secrets for the view's name when `stop` is set. @returns how often the view's record was being made, and the views its step's events carry */
async function atItsView(stop) {
    let hash, stopped = false, records = 0; const views = [];
    const { bg } = await wireRun(async () => {}, {
        calls: [{ name: "fetch_url", args: { url: DATA_URL } }, { name: "compile_view", args: { template: "({ data }) => <Text>hello</Text>", tokens: ["@tool:fetch_url"], name: "greeting" } }],
        onEvent: (e) => { hash ??= e?.id; if (e?.tool === "compile_view") views.push(...(e.views ?? [])); }, stopped: () => stopped,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            const area = w.context.chrome.storage.sync, get = area.get;
            area.get = (...a) => {
                const at = String(new Error().stack);
                if (at.includes("viewRecordOf")) records++;
                if (stop && !stopped && at.includes("keptName")) { stopped = true; void stopTurn(w, hash); }
                return get.apply(area, a);
            };
        },
    });
    try { await sleep(200); assert.equal(stopped, stop); return { records: records > 0, views: views.length }; }
    finally { await bg.context.__mlCancelAllRunsForTest(); }
}
test("control: a compile_view call that is not stopped makes its view's record", T, async () => { assert.deepEqual(await atItsView(false), { records: true, views: 1 }); });
test("a stopped compile_view call makes no record of a view", T, async () => { assert.deepEqual(await atItsView(true), { records: false, views: 0 }); });
