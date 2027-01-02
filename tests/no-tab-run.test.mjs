// no-tab-run.test.mjs — a run with NO tab (docs/spec/TABLESS_RUN.md): a worker-built run whose tab closes goes on with
// none, its page tools answered with how it gets a page, its session row marked held with no tab, and a move onto a tab
// gives it one again.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), the page
// played by `onTabMessage` and the model by `script`, one reply per model call.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const HUD_URL = "chrome-extension://test/sidebar.html";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** Not read-only, so it goes to the gate and then to the page. With no tab it is refused as outside the read-only dialect (TABLESS_RUN.md, "As built, part 7"). */
const exec = { name: "exec", args: { js: "document.body.remove()" } };
/** A page tool for a run with no tab: answered with how the run gets a page (no-tab.ts `noPageText`). */
const click = { name: "click", args: { selector: "#go" } };
const hudOn = (tabId) => { const url = tabId === 7 ? SITE_URL : OTHER_URL; return { tab: { id: tabId, url }, url: HUD_URL, frameId: 1 }; };
const shellOn = (tabId) => ({ tab: { id: tabId, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 });

/**
 * A worker-built run on tab 7 ("Site"), with tab 8 ("Other") open. `script` is the model's replies (tool calls, then
 * "done" once it runs out). `onReply(step)` is told each reply as it is served (`undefined` for "done"). `onExec(tab, msg)`
 * answers a page exec (default "ran on <tab>").
 * @returns the worker, the run id, `script`, `turns()`, `pageCalls()` (every RUN_TOOL_IN_PAGE call that is not a
 *  preview), `bodies()` (every model request), `rows()` (the session list as a chat page sees it)
 */
async function run({ first = [exec], onReply, onExec, indexedDB, keep = false, detached = false, openCreated = false, deniedOrigins = [], holdFirst, onAdopt, req = {}, local, redirectTo, ask, holdAt = 0, onPyRun } = {}) {
    const script = [...first];
    let bg;
    let modelCalls = 0;
    bg = loadBackground({
        openCreated, deniedOrigins,
        ...(local ? { local } : {}),
        ...(onPyRun ? { onPyRun } : {}),
        // `redirectTo`: the tab a navigate opens (4243) reports that page once loaded, as after a server redirect.
        // A function is read at each answer, so a row can move the tab on.
        ...(redirectTo ? { onTabsGet: (id, answer) => { const to = typeof redirectTo === "function" ? redirectTo() : redirectTo; if (id === 4243 && to) { answer.url = to; answer.title = new URL(to).host; } } } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        ...(indexedDB ? { indexedDB } : {}),
        openTabs: [
            { id: 7, windowId: 3, active: false, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" },
        ],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (modelCalls++ === holdAt && holdFirst) await holdFirst;
            const step = script.shift();
            onReply?.(step);
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return onAdopt ? onAdopt(t) : { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(t));
            // `ask(kind)`: a nested ask (an arrival's) answered as the card answers it; true approves.
            if (ask && msg.type === "ML_DEBUG_TO_PAGE") for (const a of msg.event?.asks ?? []) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, ask: a.id, decision: ask(a.kind) === true } }, shellOn(t));
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return onExec ? onExec(t, msg) : { result: `ran on ${t}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    // `detached`: started the chat page's way with "No tab" (`agent.start`, a `detached` target), not on tab 7.
    const { hash } = detached ? await startDetached(port, 900, req.maxSteps) : await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6, ...req }, keep ? { keep: true } : undefined);
    const turns = () => bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash).length
        + port.messages.filter((m) => m.type === "event" && m.event?.kind === "agent-result" && m.event.id === hash).length;
    const pageCalls = () => bg.tabMessages.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.precheck && !m.payload.readonlyTry && !m.payload.renderOnly && !m.payload.finish);
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    return { bg, hash, script, turns, pageCalls, bodies, rows, live, port };
}
/** Starts a run with no tab over the session channel, as the start form's "No tab" does; returns its hash. */
async function startDetached(port, id = 900, maxSteps = 6) {
    port.send({ type: "cmd", id, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps, target: { kind: "detached" } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), "agent.start is answered");
    const answer = port.messages.find((m) => m.type === "result" && m.id === id).result;
    assert.equal(answer.ok, true, `agent.start with no tab starts: ${JSON.stringify(answer)}`);
    return { hash: answer.data.session.hash };
}
/** What the model read back for each tool call, oldest first. */
const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
/** Sends a message to the session the way the chat page does, and waits for the turn it starts to end. */
async function send(r, text, id = 1) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    const answer = r.port.messages.find((m) => m.type === "result" && m.id === id).result;
    if (answer.ok) assert.ok(await until(() => !r.live()), "the turn it started ends");
    return answer;
}

// --- a worker-built run whose tab closes: it is held with no tab ---

test("a settled run whose tab closes is held with no tab: its row says so, keeps its page, and is not interrupted", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()), "the first turn settles");
    r.bg.closeTab(7);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the row is marked held with no tab");
    const row = r.rows().get(r.hash);
    // The closing also set the release's deadline (sw-release.ts), which the same row carries.
    const { releaseAt, ...rest } = row.background;
    assert.deepEqual(rest, { running: 0, waiting: 0, noTab: true });
    assert.equal(typeof releaseAt, "number", "the release deadline is on the row too");
    assert.equal(row.page?.tabId, undefined, "no tab is named");
    assert.equal(row.page?.url, SITE_URL, "the page it worked on still is");
    assert.notEqual(row.status, "interrupted", "a held run is not over");
    const log = (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab" && e.kind === "no-tab");
    assert.equal(log.length, 1, "the execution log says why");
    assert.equal(log[0].reason, "tab-closed");
});

test("the next message to a run with no tab is a turn with no page: a page tool is answered with how it gets one, the worker's tools still run", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    r.bg.closeTab(7);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true));
    const sent = r.pageCalls().length;
    r.script.push(click, { name: "agent_api_docs", args: {} });
    const answer = await send(r, "go on");
    assert.deepEqual(answer, { ok: true, data: { mode: "turn" } }, "the chat page's message is a turn, not 'the tab is closed'");
    assert.equal(r.pageCalls().length, sent, "nothing went to any tab");
    const read = toolResults(r.bodies().at(-1));
    assert.ok(read.some((t) => /"click" needs a page, and this run has no tab/.test(t)), "the model is told the page tool needs a page");
    assert.ok(read.some((t) => /bring this session to a tab/.test(t)), "and how the run gets one");
    assert.ok(!read.at(-1).includes("needs a page"), "a worker tool after it ran");
    assert.equal(r.rows().get(r.hash)?.background?.noTab, true, "still held with no tab after the turn");
});

test("an exec that is not read-only, from a run with no tab (its tab closed, detached from the start, or detached between turns): one that needs the page is answered C2 in the worker; one that reaches no page asks on the session channel, and denied it reaches no tab", T, async () => {
    // JS_SANDBOX.md, P3: `document.body.remove()` reaches for the page, so it reads that a script here has none, before
    // any gate. A script that changes nothing of a page but is outside the read-only dialect goes to the gate, as a card on
    // the session channel (it ran in the worker's sandbox once approved); here it is denied.
    const NO_DOCUMENT = "Error: this run has no tab, so a script here has no `document` or page, and `exec` runs only scripts that use neither. Use `python_exec` for anything else. The person can bring this session to a tab.";
    const OUTSIDE_C3 = "Error: with no tab, `exec` runs only a read-only script, and this one is not: ";
    const writes = { name: "exec", args: { js: "JSON.parse = null" } };
    /** Answers every exec card of the run on the session channel with a denial, until stopped. */
    const denying = (r) => {
        if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
        const done = new Set();
        let id = 8000;
        const t = setInterval(() => {
            for (const c of cards(r, "exec")) if (!done.has(c.seq)) {
                done.add(c.seq);
                r.port.send({ type: "cmd", id: ++id, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: c.seq, decision: "deny" } });
            }
        }, 1);
        return () => clearInterval(t);
    };
    const closed = await run();
    assert.ok(await until(() => closed.turns() >= 1 && !closed.live()));
    closed.bg.closeTab(7);
    assert.ok(await until(() => closed.rows().get(closed.hash)?.background?.noTab === true));
    const since = closed.bg.tabMessages.length;
    const cardsBefore = allCards(closed).length;   // its first turn's exec asked on the tab, before the close
    closed.script.push(exec, writes);
    let stop = denying(closed);
    await send(closed, "go on");
    stop();
    const detached = await run({ detached: true, first: [exec, writes] });
    stop = denying(detached);
    assert.ok(await until(() => !detached.live() && detached.bodies().length >= 3), "the turn ends");
    stop();
    // Detached by the person between turns (TABLESS_RUN.md, part 5): its next turn runs with no tab too.
    const left = await run();
    assert.ok(await until(() => left.turns() >= 1 && !left.live()));
    await detach(left);
    assert.ok(await until(() => left.rows().get(left.hash)?.background?.noTab === true));
    const leftSince = left.bg.tabMessages.length;
    const leftCards = allCards(left).length;
    left.script.push(exec, writes);
    stop = denying(left);
    await send(left, "go on");
    stop();
    for (const [label, r, from, before] of [["closed", closed, since, cardsBefore], ["detached", detached, 0, 0], ["detached between turns", left, leftSince, leftCards]]) {
        const read = toolResults(r.bodies().at(-1));
        assert.ok(read.includes(NO_DOCUMENT), `${label}: ${read.join("\n")}`);
        assert.ok(!read.some((t) => t.startsWith(OUTSIDE_C3)), `${label}: C3 is retired: ${read.join("\n")}`);
        assert.ok(!read.some((t) => t.includes("needs a page")), `${label}: answered as a page tool`);
        assert.deepEqual(r.bg.tabMessages.slice(from).filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE"), [], `${label}: a message reached a tab`);
        // Only the script that reaches no page asked, and as a card of the session channel; the page script asked nobody.
        assert.equal(allCards(r).length, before + 1, `${label}: one card, for the script outside the dialect`);
        assert.equal(cards(r, "exec").length >= 1, true, `${label}: it was shown on the session channel`);
    }
});

test("an exec of a run with no tab whose read-only try throws is answered C2 in the worker, logged once, with no card and no tab reached", T, async () => {
    // The try's own awaits are not all guarded: its default-world check reads the settings (sw-run-host.ts, `getConfig`).
    // The storage double rejects the first settings read made from inside the try (its stack runs through `tryReadonly`)
    // once the exec is served; the wrapper (no-tab.ts `noTabExecOnly`) answers it, where the loop would have sent the
    // throw on to the gate. A double, not a hook: nothing in the product is told it is under test.
    const NO_DOCUMENT = "Error: this run has no tab, so a script here has no `document` or page, and `exec` runs only scripts that use neither. Use `python_exec` for anything else. The person can bring this session to a tab.";
    let armed = false;
    const r = await run({ detached: true, first: [], onReply: (step) => { armed = step?.name === "exec"; } });
    assert.ok(await until(() => !r.live() && r.bodies().length >= 1), "the first turn ends");
    const sync = r.bg.context.chrome.storage.sync;
    const get = sync.get.bind(sync);
    sync.get = (...a) => {
        if (!armed || !/\btryReadonly\b/.test(new Error().stack)) return get(...a);
        armed = false;
        return Promise.reject(new Error("storage unavailable"));
    };
    const cardsBefore = allCards(r).length;
    r.script.push({ name: "exec", args: { js: "1 + 1" } });
    await send(r, "go on");
    assert.deepEqual(toolResults(r.bodies().at(-1)), [NO_DOCUMENT]);
    const threw = (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "routing" && e.kind === "no-tab-exec-threw");
    assert.equal(threw.length, 1, JSON.stringify(threw));
    assert.equal(threw[0].detail?.tool, "exec");
    assert.deepEqual(r.bg.tabMessages.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE"), [], "a message reached a tab");
    assert.equal(allCards(r).length, cardsBefore, "a card was raised");
});

test("a RUNNING turn whose tab closes goes on with no tab: its next page tool is answered, the turn ends as itself, not interrupted", T, async () => {
    let release;
    const held = new Promise((res) => { release = res; });
    let n = 0;
    const r = await run({ first: [exec, click], onExec: async (t) => { if (n++ === 0) { await held; return { error: "the tab closed" }; } return { result: `ran on ${t}` }; } });
    assert.ok(await until(() => r.pageCalls().length === 1), "the first exec is out");
    r.bg.closeTab(7);
    release();
    // Its result goes to no tab's surfaces, so the turn is seen to end by the worker: no loop, and the model's last reply read.
    assert.ok(await until(() => !r.live() && r.bodies().length >= 3), "the turn ends");
    assert.equal(r.pageCalls().length, 1, "the click went to no tab");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /needs a page, and this run has no tab/.test(t)));
    const row = r.rows().get(r.hash);
    assert.notEqual(row.status, "interrupted", "it reported its own end");
    assert.equal(row.background?.noTab, true);
});

// --- a run with no tab gets one: the person brings it to a tab ---

test("bring a session here onto a run with no tab: the next turn runs on that tab, the card is rebuilt, the row drops noTab", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    r.bg.closeTab(7);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true));
    const since = r.bg.tabMessages.length;
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    const replayed = r.bg.tabMessages.slice(since).filter(([t, m]) => t === 8 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === r.hash);
    assert.ok(replayed.some(([, m]) => m.event.kind === "agent"), "the destination's card gets the run's history, its start included");
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "the row no longer says no tab");
    r.script.push(exec);
    const before = r.bg.tabMessages.length;
    assert.deepEqual(await send(r, "now here", 2), { ok: true, data: { mode: "turn" } });
    const turn = r.bg.tabMessages.slice(before);
    // other.example may not use window.ml, so the exec itself runs in an isolated world: its precheck is the page message.
    assert.ok(turn.some(([t, m]) => t === 8 && m?.type === "ADOPT_RUN_NOW"), "the tab it was brought to was given the run's tools");
    assert.ok(turn.some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the next turn's exec went to that tab");
    assert.ok(!toolResults(r.bodies().at(-1)).some((t) => /needs a page/.test(t)), "and was not answered as having no page");
    const state = await r.bg.context.__mlRunLog.all();
    assert.ok(state.some((e) => e.run === r.hash && e.subsystem === "tab" && e.kind === "moved" && e.detail?.from === -1 && e.detail?.to === 8));
});

test("session.resume with a tab target gives a run with no tab that tab: the chat page's way, the same move", T, async () => {
    // A resume is of a SAVED session, so this one is kept.
    const { IDBFactory } = require("fake-indexeddb");
    const r = await run({ indexedDB: new IDBFactory(), keep: true });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    r.bg.closeTab(7);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true));
    r.port.send({ type: "cmd", id: 5, command: { type: "session.resume", session: { runtime: "local", hash: r.hash }, target: { kind: "tab", tabId: 8 } } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 5)));
    const answer = r.port.messages.find((m) => m.type === "result" && m.id === 5).result;
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "the row no longer says no tab");
    const moved = (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab" && e.kind === "moved");
    assert.deepEqual(moved.map((e) => [e.detail.from, e.detail.to]), [[-1, 8]], "moved from no tab, not hosted a second time");
});

// --- a run that STARTS with no tab: agent.start with a detached target ("No tab" in the start form) ---

test("the runtime says it can start a run with no tab (capabilities.detached)", T, async () => {
    const r = await run();
    r.port.send({ type: "cmd", id: 1, command: { type: "runtime.info", runtime: "local" } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 1)));
    const info = r.port.messages.find((m) => m.type === "result" && m.id === 1).result;
    assert.equal(info.data?.capabilities?.detached, true);
});

test("agent.start with no tab opens and adopts nothing, tells the model it has no page, answers its page tools, and runs its worker tools", T, async () => {
    const r = await run({ detached: true, first: [click, { name: "agent_api_docs", args: {} }] });
    // Its result goes to no tab's surfaces: the turn is seen to end by the worker, with the model's last reply read.
    assert.ok(await until(() => !r.live() && r.bodies().length >= 3), "the turn ends");
    assert.equal(r.bg.tabsCreated.length, 0, "no tab was opened");
    assert.equal(r.bg.tabMessages.filter(([, m]) => m?.type === "ADOPT_RUN_NOW").length, 0, "no page was adopted");
    assert.equal(r.pageCalls().length, 0, "nothing went to any tab");
    const first = JSON.stringify(r.bodies()[0].messages);
    assert.match(first, /This run has no tab: it started with no page/, "the model is told it has no page");
    const read = toolResults(r.bodies().at(-1));
    assert.ok(read.some((t) => /"click" needs a page, and this run has no tab/.test(t)), "a page tool is answered with how the run gets a page");
    assert.ok(!read.at(-1).includes("needs a page"), "a worker tool ran");
    const row = r.rows().get(r.hash);
    assert.equal(row?.kind, "agent");
    assert.equal(row.page, undefined, "a run that started with no page names none");
    assert.equal(row.background?.noTab, true, "and is held with no tab");
    assert.notEqual(row.status, "interrupted");
});

test("a run started with no tab takes its next message as a turn with no page, and bring a session here gives it a tab", T, async () => {
    const r = await run({ detached: true, first: [] });
    assert.ok(await until(() => !r.live() && r.bodies().length >= 1));
    r.script.push(exec);
    assert.deepEqual(await send(r, "go on"), { ok: true, data: { mode: "turn" } });
    assert.equal(r.pageCalls().length, 0, "the second turn had no page either");
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    r.script.push(exec);
    const before = r.bg.tabMessages.length;
    assert.deepEqual(await send(r, "now here", 2), { ok: true, data: { mode: "turn" } });
    // other.example may not use window.ml, so the exec runs in an isolated world: its precheck is the page message.
    assert.ok(r.bg.tabMessages.slice(before).some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the next turn's exec went to the tab it was brought to");
    assert.ok(!/needs a page/.test(toolResults(r.bodies().at(-1)).at(-1)), "and was not answered as having no page");
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "the row no longer says no tab");
});

// --- a saved session this worker no longer holds, resumed with no tab (TABLESS_RUN.md, "Resuming with no page") ---

/**
 * A run saved on tab 7, its first turn settled, then a NEW worker over the same store with tab 7 gone: what a browser
 * restart, or a worker evicted after the turn, leaves (a settled run lives in worker memory only). `pyHeld(run)` plays the
 * offscreen side's answer to whether the run's namespace survived. `first`: the calls the saved turn makes (none by default,
 * so a run that never ran Python). The new worker's model is played by `script`.
 * @returns the new worker, the run's hash, its port, `command(c)` and the model requests
 */
async function restarted({ first: calls = [], script = [], pyHeld, tools, py } = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const first = await run({ first: calls, indexedDB, keep: true, ...(tools ? { req: { tools } } : {}) });
    assert.ok(await until(() => !first.live() && first.bodies().length >= 1), "the first turn settles");
    assert.ok(await storedRow(indexedDB, first.hash), "the session is in the store before the restart reads it");
    // A restart keeps local storage (the session index's rows, the handed-over runs) and the store; it loses worker memory.
    return boot({ indexedDB, from: first.bg, hash: first.hash, script, pyHeld, py });
}

/**
 * A NEW worker over another's store and local storage, with its worker memory gone (the `ml_bgrun_` snapshots too: a
 * settled run's is deleted when its turn ends), as an eviction leaves it. Tab 7 is gone; tab 8 is open unless `tab8` is
 * false; `extraTabs` are open too, and take a run as tab 8 does; `openCreated`: a tab the run opens is open (helpers.js).
 * `keepSnapshots` keeps the `ml_bgrun_` snapshots (a run live when the worker stopped); `session` seeds
 * `chrome.storage.session` (absent: empty, a new browser session); `sessionFails` makes its reads or writes reject
 * (helpers.js); `listed: false` for an unsaved run, which no row lists.
 * @returns as {@link restarted}
 */
async function boot({ indexedDB, from, hash, script = [], pyHeld, tab8 = true, extraTabs = [], openCreated = false, py = {}, apiKey = "k", keepSnapshots = false, session, sessionFails, listed = true, configExtra = {} }) {
    const local = structuredClone(from.localStore);
    // `keepSnapshots`: a run live when the worker or the browser stopped keeps its snapshot (a settled one has none).
    if (!keepSnapshots) for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    const bg = loadBackground({
        // `session`: chrome.storage.session as the worker finds it; absent, empty (a new browser session).
        indexedDB, local, openCreated, ...(pyHeld ? { pyHeld } : {}), ...py, session: session ?? {}, ...(sessionFails ? { sessionFails } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey, model: "m", apiFormat: "openai", debugMode: "off", ...configExtra },
        openTabs: [...(tab8 ? [{ id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" }] : []), ...extraTabs],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            // `wait`: the call is answered once it settles; `fail`: the call throws it.
            if (step.wait) await step.wait;
            if (step.fail) throw step.fail;
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        // Tab 8 takes a run as `run`'s tabs do: it adopts, and a page tool runs there.
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: `ran on ${t}` };
        },
    });
    if (tab8) bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    for (const t of extraTabs) bg.commit?.(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const x of u.sessions) map.set(x.id.hash, x); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
        }
        return map;
    };
    // `listed`: false for an unsaved run, which no row lists.
    if (listed) assert.ok(await until(() => rows().get(hash)), "the saved session is listed by the new worker");
    let ids = 700;
    const command = async (c) => {
        const id = ++ids;
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    return { bg, hash, port, rows, command, bodies, live, script, indexedDB };
}
const session = (hash) => ({ runtime: "local", hash });
/** The stored row of a saved session, once the worker has written it (tests/background-sessions.test.js `storedRow`). */
async function storedRow(idb, hash, tries = 60) {
    for (let i = 0; i < tries; i++) {
        // Never OPEN a database the worker has not created: opening one creates it empty, and the worker's stores never exist.
        if ((await idb.databases()).some((d) => d.name === "ml-saved-sessions")) {
            const row = await new Promise((resolve, reject) => {
                const open = idb.open("ml-saved-sessions");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    if (!db.objectStoreNames.contains("sessions")) { db.close(); resolve(null); return; }
                    const req = db.transaction("sessions", "readonly").objectStore("sessions").get(hash);
                    req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
                    req.onerror = () => { db.close(); reject(req.error); };
                };
            });
            if (row) return row;
        }
        await new Promise((r) => setTimeout(r, 50));
    }
    return null;
}

/** How many messages of a session's history the store holds (the `history` store, keyed `[hash, pos]`). */
async function storedCount(idb, hash) {
    if (!(await idb.databases()).some((d) => d.name === "ml-saved-sessions")) return 0;
    return new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("history")) { db.close(); resolve(0); return; }
            const req = db.transaction("history", "readonly").objectStore("history").count(require("fake-indexeddb").IDBKeyRange.bound([hash, 0], [hash, Infinity]));
            req.onsuccess = () => { db.close(); resolve(req.result); };
            req.onerror = () => { db.close(); reject(req.error); };
        };
    });
}

/** Wait for a worker's last turn to be in the store: its last request's messages and the reply, as an eviction would find them. */
async function stored(w) {
    const want = (w.bodies().at(-1)?.messages.length ?? 0) + 1;
    for (let i = 0; i < 80; i++) { if (await storedCount(w.indexedDB, w.hash) >= want) return true; await new Promise((r) => setTimeout(r, 50)); }
    return false;
}

test("session.resume with no tab: a saved session this worker no longer holds is held with no tab, opens nothing, and its next message is a turn with no page", T, async () => {
    const r = await restarted({ script: [click] });
    assert.equal(r.rows().get(r.hash)?.page?.tabId, undefined, "control: its tab is gone");
    const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(r.bg.tabsCreated, [], "no tab was opened");
    assert.ok(!r.bg.tabMessages.some(([, m]) => m?.type === "ADOPT_RUN_NOW"), "nothing was adopted");
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the row says it is held with no tab");
    const sent = await r.command({ type: "session.send", session: session(r.hash), text: "go on" });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.ok(await until(() => !r.live() && r.bodies().length >= 2), "the turn ends");
    const read = readText(r.bodies()[0]);
    assert.match(read, /\[this session was resumed with no tab: the tab it ran on \(https:\/\/site\.example\/page\) is not open\. The tools that need a page answer that they need one; the others work\./);
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => t.startsWith('Error: "click" needs a page, and this run has no tab.')), "its page tool is answered with no tab");
    assert.ok(!r.bg.tabMessages.some(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" && !m.payload?.finish), "nothing was sent to any tab");
});

test("the resume note says the Python names are gone only when the run ran a cell and the offscreen side holds no namespace for it", T, async () => {
    for (const [ran, held, said] of [[true, false, true], [true, true, false], [false, false, false]]) {
        const r = await restarted({ first: ran ? [PY] : [], pyHeld: () => held });
        const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
        assert.equal(res.ok, true, JSON.stringify(res));
        await r.command({ type: "session.send", session: session(r.hash), text: "go on" });
        assert.ok(await until(() => !r.live() && r.bodies().length >= 1));
        const body = r.bodies()[0];
        const python = (body.tools ?? []).some((t) => t.function?.name === "python_exec");
        assert.ok(python, `control: the run offers python_exec (${(body.tools ?? []).map((t) => t.function?.name).join(", ")})`);
        const note = readText(body).match(/\[this session was resumed with no tab:[^\]]*\]/)?.[0] ?? "";
        assert.equal(/Its Python namespace was not kept: names defined in earlier cells are gone\./.test(note), said, `ran a cell: ${ran}, namespace held: ${held}; ${note}`);
        assert.ok(!/ {2}/.test(note), "no run of two spaces in the note");
    }
});

test("a run resumed with no tab and evicted before its next message is not held: its row drops noTab, a plain send is refused, and resuming again gives the model the line once", T, async () => {
    const r = await restarted();
    const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "control: held with no tab");
    // The hold and its note are worker memory (`bgRuns`, `moved`): nothing of them is stored, so the eviction takes both.
    assert.ok(!Object.keys(r.bg.localStore).some((k) => k === `ml_bgrun_${r.hash}`), "the hold writes no run snapshot");
    const e = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash });
    assert.ok(await until(() => e.rows().get(r.hash)), "the session is listed after the eviction");
    assert.equal(e.rows().get(r.hash).background, undefined, "its row no longer says it is held with no tab");
    assert.equal(e.rows().get(r.hash).page?.tabId, undefined, "nor on a tab: the chat page offers the resume on send again");
    // A page that sends from the row it had before the eviction is refused, and keeps its text (`sendHeld`).
    const stale = await e.command({ type: "session.send", session: session(r.hash), text: "go on" });
    assert.equal(stale.ok, false, JSON.stringify(stale));
    assert.equal(stale.error.code, "unavailable", JSON.stringify(stale));
    assert.match(stale.error.message, /the tab this session ran on is closed/);
    const again = await e.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
    assert.equal(again.ok, true, JSON.stringify(again));
    const sent = await e.command({ type: "session.send", session: session(r.hash), text: "go on" });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.ok(await until(() => !e.live() && e.bodies().length >= 1), "the turn ends");
    assert.equal(readText(e.bodies()[0]).split("[this session was resumed with no tab:").length - 1, 1, "the model reads the line once");
});

test("a run resumed with no tab after it worked on another tab is told that tab's page, as its divider says, not the page it started on", T, async () => {
    const r = await restarted();
    assert.equal((await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } })).ok, true);
    assert.equal((await r.command({ type: "session.send", session: session(r.hash), text: "one" })).ok, true);
    assert.ok(await until(() => !r.live() && r.bodies().length >= 1));
    assert.ok(await stored(r), "turn one is stored");
    // Evicted, then resumed onto tab 8 (other.example), where its next turn runs.
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    const onTab = await e1.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 8 } });
    assert.equal(onTab.ok, true, JSON.stringify(onTab));
    assert.equal((await e1.command({ type: "session.send", session: session(r.hash), text: "two" })).ok, true);
    assert.ok(await until(() => !e1.live() && e1.bodies().length >= 1));
    assert.ok(await stored(e1), "turn two is stored");
    // Evicted again with tab 8 closed, and resumed with no tab.
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.equal(e2.rows().get(r.hash).page?.url, OTHER_URL, "control: the row's page is the tab it last ran on");
    assert.equal((await e2.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } })).ok, true);
    assert.equal((await e2.command({ type: "session.send", session: session(r.hash), text: "three" })).ok, true);
    assert.ok(await until(() => !e2.live() && e2.bodies().length >= 1));
    const notes = readText(e2.bodies().at(-1)).match(/\[this session was resumed with no tab: the tab it ran on \([^)]*\)/g) ?? [];
    assert.deepEqual(notes.map((n) => n.match(/\(([^)]*)\)/)[1]), [SITE_URL, OTHER_URL], "the first resume named the first page, this one the tab it last ran on");
});

// --- the no-tab note given once: `noTabTold` on the payload, cleared by every way onto a tab ---

/** The no-tab notes in a request, by the page each names. */
const noTabNotes = (body) => (readText(body).match(/\[this session was resumed with no tab: the tab it ran on \(([^)]*)\)/g) ?? []).map((n) => n.match(/\(([^)]*)\)$/)[1]);

/** Resume with no tab, send, wait for the turn and its store write; returns the turn's request. */
async function noTabTurn(w, text) {
    const res = await w.command({ type: "session.resume", session: session(w.hash), target: { kind: "detached" } });
    assert.equal(res.ok, true, JSON.stringify(res));
    return await turnOf(w, text);
}

/** Send, wait for the turn and its store write; returns the turn's request. */
async function turnOf(w, text) {
    const before = w.bodies().length;
    const sent = await w.command({ type: "session.send", session: session(w.hash), text });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    assert.ok(await until(() => !w.live() && w.bodies().length > before), `the turn "${text}" ends`);
    assert.ok(await stored(w), `the turn "${text}" is stored`);
    return w.bodies().at(-1);
}

/** Rewrite a saved session's payload in the store (`runmeta`), as an older build wrote it. */
async function patchPayload(idb, hash, fn) {
    await new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("runmeta", "readwrite");
            const store = tx.objectStore("runmeta");
            const get = store.get(hash);
            get.onsuccess = () => { const meta = get.result; fn(meta.payload); store.put(meta, hash); };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
        };
    });
}

test("the no-tab note is given once: resumed with no tab, evicted, resumed with no tab again, the model reads the line once", T, async () => {
    const r = await restarted();
    assert.deepEqual(noTabNotes(await noTabTurn(r, "one")), [SITE_URL], "control: the first resume gives the line");
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e1, "two")), [SITE_URL], "the second resume gives none: the history holds the first");
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e2, "three")), [SITE_URL], "nor the third");
});

test("a run that took a tab and lost it is told again, even when the note reads the same as the last one", T, async () => {
    const r = await restarted();
    // Onto tab 8 (other.example) and a turn there, then no tab: the note names other.example.
    assert.equal((await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 8 } })).ok, true);
    await turnOf(r, "on eight");
    const e2 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e2, "no tab")), [OTHER_URL]);
    // Onto tab 8 again, the same page, and no tab again: the same words, and told again, because it had a tab since.
    const e3 = await boot({ indexedDB: r.indexedDB, from: e2.bg, hash: r.hash });
    assert.ok(await until(() => e3.rows().get(r.hash)));
    assert.equal((await e3.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 8 } })).ok, true);
    await turnOf(e3, "on eight again");
    const e4 = await boot({ indexedDB: r.indexedDB, from: e3.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e4.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e4, "no tab again")), [OTHER_URL, OTHER_URL]);
});

test("a run brought onto a tab while it is held with no tab (moveRun) is told again after it loses that tab", T, async () => {
    const r = await restarted();
    // Tab 9 is on the page the first note names, so the second note reads the same: only the clear tells them apart.
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false, extraTabs: [{ id: 9, windowId: 3, active: true, url: SITE_URL, title: "Site" }] });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e1, "one")), [SITE_URL]);
    // Still held with no tab, so the resume onto tab 9 is a move between turns, not a rehydrate.
    assert.equal((await e1.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 9 } })).ok, true);
    await turnOf(e1, "on nine");
    e1.bg.closeTab(9);
    assert.ok(await until(() => e1.rows().get(r.hash)?.background?.noTab === true), "control: tab 9 closed, held with no tab");
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e2, "two")), [SITE_URL, SITE_URL]);
});

test("a run whose navigate from no tab put it on a tab is told again after it loses that tab", T, async () => {
    const r = await restarted();
    // Its navigate goes back to the page the first note names, so the second note reads the same.
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false, openCreated: true, script: [nav(SITE_URL)] });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    assert.equal((await e1.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } })).ok, true);
    assert.equal((await e1.command({ type: "session.send", session: session(r.hash), text: "go back" })).ok, true);
    await answerCard(e1, "navigate", "approve");
    assert.ok(await until(() => !e1.live() && e1.bodies().length >= 2), "the turn ends");
    assert.deepEqual(noTabNotes(e1.bodies()[0]), [SITE_URL], "control: the resume gave the line");
    assert.deepEqual(e1.bg.tabsCreated.map((t) => t.url), [SITE_URL], "control: its navigate opened a tab");
    assert.ok(await stored(e1), "the turn is stored");
    e1.bg.closeTab(4243);
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e2, "two")), [SITE_URL, SITE_URL]);
});

test("UPGRADE: a session saved before noTabTold, its history ending in the no-tab line, is given the line once more at most", T, async () => {
    const r = await restarted();
    await noTabTurn(r, "one");
    // The payload as a build before the flag stored it: the line in the history, nothing on the payload.
    await patchPayload(r.indexedDB, r.hash, (p) => { assert.equal(typeof p.noTabTold, "string", "control: this build stores it"); delete p.noTabTold; });
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e1, "two")), [SITE_URL, SITE_URL], "once more: the old payload says nothing was told");
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    assert.deepEqual(noTabNotes(await noTabTurn(e2, "three")), [SITE_URL, SITE_URL], "and no more");
});

/** Rewrite the no-tab note in a saved session's history (`history`, one message a row) and on its payload, as an older build worded it. */
async function patchNote(idb, hash, reword) {
    let rows = 0;
    await new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("history", "readwrite");
            const cursor = tx.objectStore("history").openCursor(require("fake-indexeddb").IDBKeyRange.bound([hash, 0], [hash, Infinity]));
            cursor.onsuccess = () => {
                const c = cursor.result;
                if (!c) return;
                const was = JSON.stringify(c.value);
                const now = JSON.stringify(c.value, (_k, v) => (typeof v === "string" && v.includes("[this session was resumed with no tab:") ? reword(v) : v));
                if (now !== was) { rows++; c.update(JSON.parse(now)); }
                c.continue();
            };
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
        };
    });
    await patchPayload(idb, hash, (p) => { p.noTabTold = reword(p.noTabTold); });
    return rows;
}

test("UPGRADE: a run that never called python_exec, stored with the old note that said its names were gone, is told once without it and then no more", T, async () => {
    const GONE = " Its Python namespace was not kept: names defined in earlier cells are gone.";
    const count = (body) => readText(body).split(GONE).length - 1;
    const r = await restarted();
    assert.equal(count(await noTabTurn(r, "one")), 0, "control: this build's note says nothing of names");
    // What the old build stored: the same note with the names clause before the navigate one, in the history and as told.
    assert.equal(await patchNote(r.indexedDB, r.hash, (note) => { const to = note.replace(" `navigate`", `${GONE} \`navigate\``); assert.notEqual(to, note); return to; }), 1);
    const e1 = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e1.rows().get(r.hash)));
    const two = await noTabTurn(e1, "two");
    assert.deepEqual(noTabNotes(two), [SITE_URL, SITE_URL], "told once more: the note reads differently now");
    assert.equal(count(two), 1, "the old line stays in the history, and the new note does not repeat it");
    const e2 = await boot({ indexedDB: r.indexedDB, from: e1.bg, hash: r.hash, tab8: false });
    assert.ok(await until(() => e2.rows().get(r.hash)));
    const three = await noTabTurn(e2, "three");
    assert.deepEqual([noTabNotes(three).length, count(three)], [2, 1], "and no more");
});

test("session.resume with no tab of a run held on an open tab is refused; one already held with no tab is answered as done", T, async () => {
    const onTab = await run({ first: [], indexedDB: new (require("fake-indexeddb").IDBFactory)(), keep: true });
    assert.ok(await until(() => !onTab.live() && onTab.bodies().length >= 1));
    onTab.port.send({ type: "cmd", id: 71, command: { type: "session.resume", session: session(onTab.hash), target: { kind: "detached" } } });
    assert.ok(await until(() => onTab.port.messages.some((m) => m.type === "result" && m.id === 71)));
    assert.equal(onTab.port.messages.find((m) => m.type === "result" && m.id === 71).result.error?.code, "conflict");
    const none = await run({ detached: true, first: [], indexedDB: new (require("fake-indexeddb").IDBFactory)() });
    assert.ok(await until(() => !none.live() && none.bodies().length >= 1));
    none.port.send({ type: "cmd", id: 72, command: { type: "session.resume", session: session(none.hash), target: { kind: "detached" } } });
    assert.ok(await until(() => none.port.messages.some((m) => m.type === "result" && m.id === 72)));
    assert.equal(none.port.messages.find((m) => m.type === "result" && m.id === 72).result.ok, true);
});

// --- navigate from no tab: the worker opens the tab, and the run moves onto it at its next step ---

const NEWS = "https://news.example/today";
const nav = (url = NEWS) => ({ name: "navigate", args: { url } });
/** The approval cards the session channel showed for the run, by tool. */
const cards = (r, tool) => r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event)
    .filter((e) => e?.awaitingApproval && e.tool === tool);
/** Waits for the run's card for `tool` and answers it the chat page's way. */
async function answerCard(r, tool, decision, id = 50) {
    // The session's events reach a chat page only once it subscribes to that session.
    if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
    assert.ok(await until(() => cards(r, tool).length > 0), `the ${tool} card is shown`);
    const card = cards(r, tool).at(-1);
    r.port.send({ type: "cmd", id, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: card.seq, decision } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the answer is taken");
    return card;
}
/** Every message of a model request, as the text the model read. */
const readText = (body) => (body?.messages ?? []).map((m) => String(m.content ?? "")).join("\n");
/** The run's `tab` records in the execution log. */
const tabLog = async (r) => (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "tab");

test("navigate from no tab asks, opens the tab once approved, and the next step runs on it: the model is told it is there", T, async () => {
    const r = await run({ detached: true, first: [nav(), exec], openCreated: true });
    const card = await answerCard(r, "navigate", "approve");
    assert.equal(card.renderIn?.target, NEWS, "the card names where the tab opens");
    assert.equal(card.renderIn?.note, undefined, "and says nothing of site access the browser grants");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.deepEqual(r.bg.tabsCreated.map((t) => t.url), [NEWS], "one tab was opened, at the URL");
    const opened = 4243;
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === opened && m?.type === "ADOPT_RUN_NOW"), "the opened tab was given the run's tools");
    // news.example may not use window.ml, so the exec runs in an isolated world: its precheck is the page message.
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === opened && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the next step's exec went to the opened tab");
    assert.match(readText(r.bodies().at(-1)), /this run had no tab; its navigate opened the tab at https:\/\/news\.example\/today, and the run is on it now/);
    assert.ok(!toolResults(r.bodies().at(-1)).some((t) => /needs a page/.test(t)), "the exec was not answered as having no page");
    const moved = (await tabLog(r)).filter((e) => e.kind === "moved");
    assert.deepEqual(moved.map((e) => [e.detail.from, e.detail.to, e.reason]), [[-1, opened, "navigate"]]);
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "the row no longer says no tab");
});

test("navigate from no tab with a relative or malformed URL is refused before any card, and opens nothing", T, async () => {
    const r = await run({ detached: true, first: [nav("/inbox"), nav("https:news.example"), nav("https:\\\\news.example"), nav("chrome-extension://test/sidebar.html"), nav("javascript:alert(1)")], openCreated: true });
    assert.ok(await until(() => !r.live() && r.bodies().length >= 6), "the turn ends");
    r.port.send({ type: "events", sub: 1, hash: r.hash });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "stream")));
    assert.equal(cards(r, "navigate").length, 0, "no card was shown on the chat page");
    assert.equal(r.bg.tabMessages.filter(([, m]) => m?.event?.awaitingApproval).length, 0, "nor on any tab");
    assert.equal(r.bg.tabMessages.filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "navigate").length, 0, "and no page was asked to draw one");
    assert.equal(r.bg.tabsCreated.length, 0, "no tab was opened");
    const read = toolResults(r.bodies().at(-1));
    assert.equal(read.filter((t) => /^Error: this run has no tab, so navigate needs an absolute http\(s\) URL: there is no page to resolve this one against\.(\n|$)/.test(t)).length, 5, read.join("\n"));
    assert.equal(r.rows().get(r.hash)?.background?.noTab, true, "the run still has no tab");
});

test("Stop between an approved navigate from no tab and its open: no tab is opened", T, async () => {
    const r = await run({ detached: true, first: [nav()], openCreated: true });
    // Held in the last wait before the open, the browser's answer about the site, then let go on once the Stop has landed.
    const perms = r.bg.context.chrome.permissions, contains = perms.contains;
    let landed = false;
    perms.contains = async (...a) => {
        if (!landed && /navigateFromNoTab/.test(String(new Error().stack))) {
            void r.bg.send({ type: "CANCEL_RUN", payload: { runId: r.hash } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
            await new Promise((ok) => setTimeout(ok, 150));
            landed = true;
        }
        return contains(...a);
    };
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => landed && !r.live()), "control: the Stop landed there, and the turn ends");
    await new Promise((ok) => setTimeout(ok, 100));
    assert.equal(r.bg.tabsCreated.length, 0);
});

test("a navigate from no tab the person refuses opens no tab", T, async () => {
    const r = await run({ detached: true, first: [nav()], openCreated: true });
    await answerCard(r, "navigate", "deny");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal(r.bg.tabsCreated.length, 0, "no tab was opened");
    assert.equal((await tabLog(r)).filter((e) => e.kind === "moved" || e.kind === "nav-opened").length, 0);
    assert.equal(r.rows().get(r.hash)?.background?.noTab, true, "the run still has no tab");
});

test("navigate from no tab asks even where a same-site navigate would not: the closed tab's site is not the run's", T, async () => {
    // A run on site.example whose tab closed: a navigate back to site.example has no site to be the same as.
    const r = await run({ first: [], openCreated: true });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    r.bg.closeTab(7);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true));
    r.script.push(nav(SITE_URL));
    r.port.send({ type: "cmd", id: 3, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text: "back" } });
    await answerCard(r, "navigate", "deny");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal(r.bg.tabsCreated.length, 0, "refused, so nothing opened");
});

test("navigate from no tab to a site this browser keeps the extension off: the card says so, and approving opens nothing", T, async () => {
    const r = await run({ detached: true, first: [nav()], openCreated: true, deniedOrigins: ["https://news.example/*"] });
    const card = await answerCard(r, "navigate", "approve");
    assert.match(card.renderIn?.note ?? "", /does not let window\.ml run on https:\/\/news\.example/);
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal(r.bg.tabsCreated.length, 0, "no tab was opened");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /No tab was opened/.test(t)));
    assert.equal(r.rows().get(r.hash)?.background?.noTab, true);
});

test("a tab the navigate opened that does not load: the model is told, and the run keeps no tab", T, async () => {
    // Not `openCreated`: the browser answers no such tab, as for one closed before it loaded.
    const r = await run({ detached: true, first: [nav(), click] });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal(r.bg.tabsCreated.length, 1);
    const read = toolResults(r.bodies().at(-1));
    assert.ok(read.some((t) => /did not finish loading\. The run still has no tab/.test(t)), read.join("\n"));
    assert.ok(read.some((t) => /"click" needs a page, and this run has no tab/.test(t)), "and its next page tool still needs one");
    assert.ok((await tabLog(r)).some((e) => e.kind === "nav-open-failed"));
});

test("a tab the navigate opened that will not take the run's tools: the model is told the move did not happen", T, async () => {
    const r = await run({ detached: true, first: [nav(), click], openCreated: true, onAdopt: (t) => (t === 4243 ? { error: "no tools here" } : { pageInfo: "" }) });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.match(readText(r.bodies().at(-1)), /the tab your navigate opened could not take this run \(no-adopt\); the run still has no tab/);
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /"click" needs a page/.test(t)), "its next page tool went to no tab");
    assert.equal(r.rows().get(r.hash)?.background?.noTab, true);
});

test("navigate as the turn's last step: the run moves onto the opened tab after the turn, and its next turn is told", T, async () => {
    const r = await run({ detached: true, first: [nav()], openCreated: true });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "moved after the turn: the row no longer says no tab");
    r.script.push(exec);
    assert.deepEqual(await send(r, "go on", 2), { ok: true, data: { mode: "turn" } });
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the next turn runs on the opened tab");
    assert.match(readText(r.bodies().at(-1)), /its navigate opened the tab at https:\/\/news\.example\/today/);
});

test("navigate as the last step a turn may take, to a page that redirects while the move is made after it: the run still moves, onto the tab the arrival judge passed", T, async () => {
    const r = await run({ detached: true, first: [nav()], openCreated: true, redirectTo: "https://landed.example/home", req: { maxSteps: 1 } });
    // The frame still names the page the card named while the tab names the one it was redirected to.
    r.bg.commit(4243, { documentId: "doc-4243", url: "https://news.example/today" });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal((await r.bg.context.chrome.webNavigation.getFrame({ tabId: 4243, frameId: 0 }))?.url, "https://news.example/today", "control: the frame's URL is not the tab's");
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "moved after the turn");
    r.script.push(exec);
    await send(r, "go on", 2);
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the next turn runs on the opened tab");
});

// --- navigate from no tab: the page its tab lands on is judged before the move, and granted only what the judge grants ---

const LANDED = "https://landed.example/home";
/** A saved global policy over fetch, as the policy page stores one. */
const policy = (id, effect, source, label) => ({ id, scope: "global", consumer: "fetch", effect, source, label, origin: "person", created: 1760000000000 });
const credFetch = (url) => ({ name: "fetch_url", args: { url, credentials: true } });
/** Every card the run raised, on the session channel or on a tab, once each (a moved run's replay shows a card again),
 *  as [tool, text of the event]; a nested ask is [its kind, its text]. */
function allCards(r) {
    const seen = new Map();
    const events = [
        ...r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event),
        ...r.bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event),
    ];
    for (const e of events) {
        if (e?.awaitingApproval && !seen.has(`card:${e.seq}`)) seen.set(`card:${e.seq}`, [e.tool, JSON.stringify(e)]);
        for (const a of e?.asks ?? []) if (!seen.has(`ask:${a.id}`)) seen.set(`ask:${a.id}`, [a.kind, JSON.stringify(a)]);
    }
    return [...seen.values()];
}
const adopted = (r) => r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "ADOPT_RUN_NOW");

test("a navigate from no tab whose tab lands on another site no policy covers: the run moves, and the landed site gets no as-you grant", T, async () => {
    // A tab run's arrival no policy covers passes as it is (tests/nav-arrival-host.test.mjs): so does this one. What the
    // card granted is the page it named; a credentialed read of the landed site still asks, of the named one does not.
    // The reads are made once the tab has gone on to a third page: a read of the page the tab is ON is free, whatever got it there.
    let landed = LANDED;
    const r = await run({ detached: true, first: [nav(), exec], openCreated: true, redirectTo: () => landed });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(adopted(r), "control: no policy holds it, so the run moved onto the tab");
    assert.match(readText(r.bodies().at(-1)), /its navigate opened the tab at https:\/\/landed\.example\/home,/);
    landed = "https://third.example/";
    r.bg.commit?.(4243, { documentId: "doc-third", url: landed });
    r.script.push(credFetch("https://landed.example/data"), credFetch("https://news.example/data"));
    await send(r, "go on", 2);
    const fetchCards = allCards(r).filter(([tool]) => tool === "fetch_url").map(([, e]) => e);
    assert.equal(fetchCards.filter((e) => /landed\.example\/data/.test(e)).length, 1, "a credentialed read of the landed site asks");
    assert.equal(fetchCards.filter((e) => /news\.example\/data/.test(e)).length, 0, "control: the site the card named was granted");
});

test("a navigate from no tab whose tab lands on a page a policy asks about: held, unadopted, until the person answers the arrival card", T, async () => {
    const ASK = policy("p-ask", "ask", '(c) => c.host === "landed.example"', "Check with me on landed.example");
    // An ungated tool, as tests/nav-arrival-host.test.mjs uses: a gated one's card answers the arrival first.
    const r = await run({ detached: true, first: [nav(), { name: "scroll", args: {} }], openCreated: true, redirectTo: LANDED, local: { ml_policies_global: [ASK] }, ask: () => true });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    // A nested ask rides on the step's event (`asks`), not as a card of its own.
    const arrival = r.bg.tabMessages.findIndex(([t, m]) => t === 4243 && m?.type === "ML_DEBUG_TO_PAGE" && (m.event?.asks ?? []).some((a) => a.kind === "arrival" && /Check with me on landed\.example/.test(JSON.stringify(a))));
    const adopt = r.bg.tabMessages.findIndex(([t, m]) => t === 4243 && m?.type === "ADOPT_RUN_NOW");
    assert.ok(arrival >= 0, "the arrival card names the policy that asks");
    assert.ok(adopt > arrival, `nothing of the run reached the page before the person answered (card at ${arrival}, adopt at ${adopt})`);
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /^The tab moved to https:\/\/landed\.example, a page the run did not open by name, which the policy "Check with me on landed\.example" asks about\. The person approved the run acting on it\./.test(t)), "the model reads the tab run's own answer");
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "scroll"), "approved, the scroll runs there");
});

test("a navigate from no tab whose tab lands on a page a policy denies: held, never adopted, and no tool runs there", T, async () => {
    const DENY = policy("p-deny", "deny", '(c) => c.host === "landed.example"', "Not landed.example");
    const r = await run({ detached: true, first: [nav(), exec], openCreated: true, redirectTo: LANDED, local: { ml_policies_global: [DENY] } });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(!adopted(r), "the denied page was never given the run's tools");
    assert.ok(!r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "and the exec never reached it");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /^The tab is now on https:\/\/landed\.example\/home, which the policy "Not landed\.example" denies: no tool runs on this page\./.test(t)), "the model reads the tab run's deny text");
});

test("a declined arrival on the tab a navigate from no tab opened: it has no page to go back to, so the run has no tab again and the tab is left as it is", T, async () => {
    const ASK = policy("p-ask", "ask", '(c) => c.host === "landed.example"', "Check with me on landed.example");
    const r = await run({ detached: true, first: [nav(), { name: "scroll", args: {} }, click], openCreated: true, redirectTo: LANDED, local: { ml_policies_global: [ASK] }, ask: () => false });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    const read = toolResults(r.bodies().at(-1));
    assert.ok(read.includes("The person declined. The run has no page again."), read.join("\n"));
    assert.ok(read.some((t) => t.startsWith('Error: "click" needs a page, and this run has no tab.')), "the next page tool is answered with no tab");
    assert.ok(!adopted(r), "the page never took the run");
    assert.ok(!r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.finish), "no call reached the tab");
    assert.deepEqual(r.bg.tabsRemoved ?? [], [], "the tab is left open");
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the row says no tab again");
    assert.ok((await tabLog(r)).some((e) => e.kind === "no-tab" && e.reason === "no-back"), "the log records why");
});

test("Go back on a deny card on the tab a navigate from no tab opened: the run has no tab again, and its next page tool says so", T, async () => {
    const DENY = policy("p-deny", "deny", '(c) => c.host === "landed.example"', "Not landed.example");
    const r = await run({ detached: true, first: [nav(), { name: "scroll", args: {} }, click], openCreated: true, redirectTo: LANDED, local: { ml_policies_global: [DENY] }, ask: () => true });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => t.startsWith('Error: "click" needs a page, and this run has no tab.')), toolResults(r.bodies().at(-1)).join("\n"));
    assert.ok(!r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.finish), "no call reached the tab");
});

test("a navigate from no tab to a page a policy asks about: its card is the one ask, and its arrival on the named page is not asked about again", T, async () => {
    const ASK = policy("p-ask", "ask", '(c) => c.host === "news.example"', "Check with me on news.example");
    const r = await run({ detached: true, first: [nav(), exec], openCreated: true, local: { ml_policies_global: [ASK] } });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.deepEqual(allCards(r).filter(([tool]) => tool !== "exec").map(([tool]) => tool), ["navigate"], "no arrival card after the navigate's own");
    assert.ok(adopted(r), "the named page took the run");
});

test("navigate as the turn's last step onto a page a policy denies: the move after the turn holds the run, and its next turn runs nothing there", T, async () => {
    const DENY = policy("p-deny", "deny", '(c) => c.host === "landed.example"', "Not landed.example");
    const r = await run({ detached: true, first: [nav()], openCreated: true, redirectTo: LANDED, local: { ml_policies_global: [DENY] } });
    await answerCard(r, "navigate", "approve");
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "moved after the turn");
    r.script.push(exec);
    await send(r, "go on", 2);
    assert.ok(!r.bg.tabMessages.some(([t, m]) => t === 4243 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the exec never reached the denied page");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /"Not landed\.example" denies: no tool runs on this page/.test(t)), "the model reads why");
});

test("a run with no tab that has navigate is told how it gets a page: at its start, and when a page tool needs one", T, async () => {
    const r = await run({ detached: true, first: [click] });
    assert.ok(await until(() => !r.live() && r.bodies().length >= 2), "the turn ends");
    assert.match(readText(r.bodies()[0]), /This run has no tab: it started with no page\. .* `navigate` to an absolute http\(s\) URL opens a tab there once the person approves, and the run goes on there\./);
    assert.ok(toolResults(r.bodies().at(-1)).includes('Error: "click" needs a page, and this run has no tab. The tools that need no page still work. A `navigate` to an absolute http(s) URL opens a tab once the person approves, or the person can bring this session to a tab.'));
});

test("a run with no tab and no navigate keeps the page tool's answer as it was: only the person can bring it to a tab", T, async () => {
    // Every run the worker builds has navigate (run-assembly.ts `userRunOptions`), and a run a page built ends with its page,
    // so no such run reaches here today: the answer is held to its old text for when one does.
    const { noPageText } = await import("../src/sw/no-tab.ts");
    assert.equal(noPageText("exec"), 'Error: "exec" needs a page, and this run has no tab. The tools that need no page still work. The person can bring this session to a tab.');
    assert.equal(noPageText("exec", false), noPageText("exec"));
    assert.match(noPageText("exec", true), /A `navigate` to an absolute http\(s\) URL opens a tab once the person approves, or the person can bring this session to a tab\.$/);
});

// --- a FIRST turn moved while it runs: queued, not refused as a resume (bring-here.ts; a tab run's first turn too) ---

test("a tab run's first turn brought to another tab while it runs is queued and moves at its next step, not refused as still going", T, async () => {
    let release;
    const holdFirst = new Promise((res) => { release = res; });
    const r = await run({ first: [{ name: "agent_api_docs", args: {} }, exec], holdFirst });
    assert.ok(await until(() => r.live() && r.bodies().length === 1), "the first turn's first model call is out");
    const answer = await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8));
    assert.ok("queued" in (answer.data ?? {}), `queued: ${JSON.stringify(answer)}`);
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the exec after the move went to tab 8");
    const moved = (await tabLog(r)).filter((e) => e.kind === "moved");
    assert.deepEqual(moved.map((e) => [e.detail.from, e.detail.to, e.detail.live]), [[7, 8, true]]);
});

// --- a running turn with no tab, brought to a tab by the person (MOVE_RUN.md, shape (b) from no tab) ---

test("a running turn with no tab, brought to a tab: it moves at its next step, nothing is sent to no tab, and no tab it left is recorded", T, async () => {
    let release;
    const holdFirst = new Promise((res) => { release = res; });
    const r = await run({ detached: true, first: [{ name: "agent_api_docs", args: {} }, exec], holdFirst });
    assert.ok(await until(() => r.live() && r.bodies().length === 1), "the turn's first model call is out");
    assert.ok("queued" in ((await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8))).data ?? {}), "a first turn's move is queued, not refused as a resume");
    assert.ok((await tabLog(r)).some((e) => e.kind === "move-queued"), "queued for its next step");
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the exec after the move went to tab 8");
    assert.equal(r.bg.tabMessages.filter(([t]) => t === -1).length, 0, "nothing was sent to the sentinel: no leave note, no finish");
    const moved = (await tabLog(r)).filter((e) => e.kind === "moved");
    assert.deepEqual(moved.map((e) => [e.detail.from, e.detail.to, e.detail.live]), [[-1, 8, true]]);
    assert.match(readText(r.bodies().at(-1)), /the person moved this run from a tab to the tab at https:\/\/other\.example\/doc;/);
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), "the row no longer says no tab");
});

// --- detaching a run from an open tab (TABLESS_RUN.md, "As built, part 5"): a move to no tab, the tab left open ---

/** Detaches the run from the HUD on `tabId`, as the card's "Detach from this tab" does. */
const detach = (r, tabId = 7) => r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(tabId));
/** The system notes the model read that say the person detached the run. */
const detachedNotes = (body) => (body?.messages ?? []).filter((m) => m.role === "system" && /the person detached this run from its tab/.test(String(m.content)));
/** The clause a detach note adds for a run that has `navigate` (no-tab.ts NO_TAB_NAV_CLAUSE). */
const NAV_CLAUSE = "`navigate` to an absolute http(s) URL opens a tab there once the person approves";
/** What the tab was told on its card when the run left it. */
const leaveNotes = (r, tabId = 7) => r.bg.tabMessages.filter(([t, m]) => t === tabId && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-note" && /left this tab/.test(m.event.text ?? ""));

test("detach from the HUD between turns: the run is held with no tab, the tab stays open and is told, the release is armed", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    assert.deepEqual(await detach(r), { data: true });
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the row says it is held with no tab");
    assert.equal(typeof r.rows().get(r.hash).background.releaseAt, "number", "the release deadline is set, as a closed tab's is");
    assert.equal(r.rows().get(r.hash).page?.url, SITE_URL, "the page it worked on still is its page");
    assert.equal(r.bg.tabsRemoved.length, 0, "the tab is not closed");
    const told = leaveNotes(r);
    assert.equal(told.length, 1, "the tab's card says where it went");
    assert.match(told[0][1].event.text, /within 10 minutes, its Python names and saved values are let go; its transcript is kept/);
    const log = (await tabLog(r)).filter((e) => e.kind === "no-tab");
    assert.deepEqual(log.map((e) => [e.reason, e.detail.wasTab]), [["detached", 7]]);
});

test("a detached run's next turn has no page, and the model is told once, by URL, that the person detached it", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await detach(r);
    const sent = r.pageCalls().length;
    r.script.push(click);
    assert.deepEqual(await send(r, "go on"), { ok: true, data: { mode: "turn" } });
    assert.equal(r.pageCalls().length, sent, "nothing went to the tab it left");
    assert.ok(toolResults(r.bodies().at(-1)).some((t) => /"click" needs a page, and this run has no tab/.test(t)));
    const notes = detachedNotes(r.bodies().at(-1));
    assert.equal(notes.length, 1);
    assert.match(notes[0].content, /^\[the person detached this run from its tab \(https:\/\/site\.example\/page\): it has no tab now\./);
    assert.doesNotMatch(notes[0].content, /"Site"/, "no title");
    await send(r, "and again", 2);
    assert.equal(detachedNotes(r.bodies().at(-1)).length, 1, "told once: the note stays in the history, not added again");
});

test("the detach note is given once: the turn that reads it takes it off the run, and a later turn is not told again", T, async () => {
    let release;
    const held = new Promise((res) => { release = res; });
    const r = await run({ first: [], holdAt: 1, holdFirst: held });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await detach(r);
    // The state inspector's "run.moved": what the run's next turn will tell the model.
    const pending = async () => (await r.bg.send({ type: "DUMP_RUN_STATE", payload: { run: r.hash } }, { url: "chrome-extension://test/chat.html" })).data.entries.find((e) => e.id === "run.moved")?.value;
    assert.match(String(await pending()), /the person detached this run from its tab/, "control: the note waits for the next turn");
    r.port.send({ type: "cmd", id: 61, command: { type: "session.send", session: session(r.hash), text: "go on" } });
    assert.ok(await until(() => r.live() && r.bodies().length >= 1), "the follow-up turn is running, its model call held");
    assert.equal(await pending(), undefined, "the turn took the note: it is not left on the run for the next one");
    release();
    assert.ok(await until(() => !r.live()));
    assert.equal(detachedNotes(r.bodies().at(-1)).length, 1, "the turn told the model once");
});

test("detach is refused from a page, and from the HUD of a tab the run is not on", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    assert.match((await detach(r, 8)).error ?? "", /only from the extension's own surface in the tab it is on/, "tab 8's card names tab 7's run");
    assert.match((await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, shellOn(7))).error ?? "", /Refused/, "the page itself");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "still on its tab");
    assert.equal(leaveNotes(r).length, 0);
});

test("a message typed on the tab a run was detached from is refused with where it went, not 'moved to another tab'", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await detach(r);
    const res = await r.bg.send({ type: "USER_RUN_ACTION", payload: { hash: r.hash, action: "send", text: "still here?", surface: "hud" } }, hudOn(7));
    assert.match(res.refused ?? res.error ?? "", /left this tab and has no tab now/);
    assert.doesNotMatch(res.refused ?? res.error ?? "", /moved to another tab/);
});

test("detached, then brought back to the tab it left: the next turn runs there again", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await detach(r);
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(7)), { data: true });
    assert.ok(await until(() => r.rows().get(r.hash)?.background === undefined), `the row no longer says no tab: ${JSON.stringify(r.rows().get(r.hash)?.background)}`);
    r.script.push(exec);
    await send(r, "go on");
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "the exec went to tab 7");
});

test("detach during a turn from the HUD is queued: the step out finishes on the tab, the next page tool has no page", T, async () => {
    let release;
    const held = new Promise((res) => { release = res; });
    let n = 0;
    const r = await run({ first: [exec, click], onExec: async (t) => { if (n++ === 0) await held; return { result: `ran on ${t}` }; } });
    assert.ok(await until(() => r.pageCalls().length === 1), "the first exec is out, its gate answered on the tab");
    const answer = await detach(r);
    assert.match(answer.data?.queued ?? "", /leaves this tab when its current step ends/);
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "not detached while the step is out");
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.equal(r.pageCalls().length, 1, "the click went nowhere");
    const last = r.bodies().at(-1);
    assert.ok(toolResults(last).some((t) => /needs a page, and this run has no tab/.test(t)));
    assert.equal(detachedNotes(last).length, 1, "the model was told at the step boundary");
    assert.ok(detachedNotes(last)[0].content.includes(NAV_CLAUSE), "a run with navigate is told navigate opens a tab");
    assert.ok(r.bg.tabMessages.some(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.finish), "the old page's registration ended");
    assert.equal(leaveNotes(r).length, 1);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true));
    assert.equal(typeof r.rows().get(r.hash).background.releaseAt, "number", "armed at the turn's end");
});

test("a run without navigate, detached during a turn, is not told navigate opens a tab", T, async () => {
    // Every run the worker builds for the person has navigate, so this one comes from a stored snapshot whose toolset
    // has none (a run handed to the worker with its own tools), restored by a fresh worker and given a turn.
    let releaseFirst;
    const heldFirst = new Promise((res) => { releaseFirst = res; });
    const first = await run({ first: [exec], onExec: async () => { await heldFirst; return { result: "ran" }; } });
    assert.ok(await until(() => first.pageCalls().length === 1), "the first run's exec is out");
    const key = `ml_bgrun_${first.hash}`;
    assert.ok(first.bg.localStore[key], "the turn checkpointed the run");
    const snap = structuredClone(first.bg.localStore[key]);
    releaseFirst();
    assert.ok(snap.p.rebuild?.toolNames?.includes("navigate"), "control: the snapshot's rebuild names navigate");
    snap.p.rebuild.toolNames = snap.p.rebuild.toolNames.filter((n) => n !== "navigate");
    snap.p.tools = (snap.p.tools ?? []).filter((t) => t.name !== "navigate");
    let release;
    const held = new Promise((res) => { release = res; });
    let n = 0;
    const r = await run({ first: [], local: { [key]: snap }, onExec: async () => { if (n++ === 0) await held; return { result: "ran" }; } });
    const hash = first.hash;
    const liveOf = () => r.bg.context.__mlRunStateForTest().controllers.includes(hash);
    assert.ok(await until(() => r.bg.context.__mlRunStateForTest().bgRuns.includes(hash) && !r.live()), "restored, and the new worker's own run has settled");
    r.script.push(exec, exec);
    const sent = await r.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text: "go on", surface: "hud" } }, hudOn(7));
    assert.ok(!sent?.error && !sent?.refused, `the turn starts: ${JSON.stringify(sent)}`);
    assert.ok(await until(() => r.pageCalls().length === 1), "the first exec is out");
    assert.match((await r.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7))).data?.queued ?? "", /leaves this tab when its current step ends/);
    release();
    assert.ok(await until(() => !liveOf()), "the turn ends");
    const notes = detachedNotes(r.bodies().at(-1));
    assert.equal(notes.length, 1, "told at the step boundary");
    assert.ok(!notes[0].content.includes(NAV_CLAUSE), notes[0].content);
});

test("a detach queued in the turn's last model call, which answers with no tool: the run leaves its tab when the turn ends, not dropped", T, async () => {
    // No step boundary follows the detach, so the live move never sees it: the turn's settle makes it (move-run.ts
    // `moveAfterTurn`), as a detach, never as a move to the sentinel's "tab", which would be refused and logged dropped.
    let release;
    const held = new Promise((res) => { release = res; });
    const r = await run({ first: [], holdAt: 0, holdFirst: held });
    assert.ok(await until(() => r.live() && r.bodies().length >= 1), "the turn's only model call is out, and held");
    assert.match((await detach(r)).data?.queued ?? "", /leaves this tab when its current step ends/);
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the run left its tab");
    const log = await tabLog(r);
    assert.equal(log.filter((e) => e.kind === "no-tab" && e.reason === "detached").length, 1, JSON.stringify(log));
    assert.equal(log.filter((e) => e.kind === "move-dropped").length, 0, JSON.stringify(log));
});

test("a move queued in the turn's last model call, to a tab that closes before the turn ends: dropped after the turn and logged, the run left where it was", T, async () => {
    // The turn's settle makes a queued move (move-run.ts `moveAfterTurn`); one it cannot make is logged `move-dropped` /
    // `after-turn`. A queued DETACH has no refusal reachable there: settle clears the turn's controller and inbox first, the
    // worker's snapshot is still held, and the detach was queued only for a worker-built run.
    let release;
    const held = new Promise((res) => { release = res; });
    const r = await run({ first: [], holdAt: 0, holdFirst: held });
    assert.ok(await until(() => r.live() && r.bodies().length >= 1), "the turn's only model call is out, and held");
    const res = await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8));
    assert.match(res.data?.queued ?? "", /when its current step ends/, `queued: ${JSON.stringify(res)}`);
    // Closed: the browser answers no such tab from now on (the harness's `closeTab` fires the event only).
    const get = r.bg.context.chrome.tabs.get;
    r.bg.context.chrome.tabs.get = (id) => (id === 8 ? Promise.reject(new Error("No tab with id: 8.")) : get(id));
    r.bg.closeTab(8);
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    let log = [];
    for (let i = 0; i < 200 && !log.some((e) => e.kind === "move-dropped"); i++) { log = await tabLog(r); await tick(); }
    assert.deepEqual(log.filter((e) => e.kind === "move-dropped").map((e) => [e.reason, e.detail?.to]), [["after-turn", 8]], JSON.stringify(log));
    assert.equal(log.filter((e) => e.kind === "moved").length, 0, "nothing moved");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "the run has its tab");
    assert.equal(r.rows().get(r.hash)?.page?.tabId, 7, "still on tab 7");
});

test("a detach queued in a turn, then the worker evicted before the step ends: the restored run is still on its tab, nothing queued", T, async () => {
    // The queued detach is the queued move's entry (`run.queuedMove`), worker memory only (lostOn worker-eviction): the
    // turn's checkpoint must not carry it either, or a new worker would detach a run nobody is watching any more.
    let release;
    const held = new Promise((res) => { release = res; });
    const key = (h) => `ml_bgrun_${h}`;
    let snap, hash;
    const r = await run({ first: [exec, exec], onExec: async () => { await held; return { result: "ran" }; } });
    hash = r.hash;
    assert.ok(await until(() => r.pageCalls().length === 1), "the first exec is out");
    snap = structuredClone(r.bg.localStore[key(hash)]);
    assert.ok(snap, "the turn checkpointed the run before the step went out");
    assert.match((await detach(r)).data?.queued ?? "", /leaves this tab when its current step ends/);
    // Whatever the worker writes after the detach is queued is the last checkpoint an eviction would leave.
    if (r.bg.localStore[key(hash)]) snap = structuredClone(r.bg.localStore[key(hash)]);
    assert.equal(snap.tabId, 7, "the checkpoint still names the tab");
    assert.equal(JSON.stringify(snap).includes("queuedMove"), false, "the checkpoint carries no queued move");
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        local: { [key(hash)]: snap },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async () => jsonResponse({ data: [] }),
    });
    const state = () => bg.context.__mlRunStateForTest();
    assert.ok(await until(() => state().bgRuns.includes(hash)), "the run is restored");
    assert.deepEqual(state().activeRuns, [[7, [hash]]], "on the tab it was on: the queued detach went with the worker");
    assert.equal(bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && /left this tab/.test(m.event?.text ?? "")).length, 0, "the tab is not told it was left");
    release();
});

test("session.resume detached with fromTab detaches a run on an open tab; without it the same run still answers conflict", T, async () => {
    const r = await run({ first: [], indexedDB: new (require("fake-indexeddb").IDBFactory)(), keep: true });
    assert.ok(await until(() => !r.live() && r.bodies().length >= 1));
    const cmd = (id, target) => { r.port.send({ type: "cmd", id, command: { type: "session.resume", session: session(r.hash), target } }); return until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)).then(() => r.port.messages.find((m) => m.type === "result" && m.id === id).result); };
    // A stale row's first send (part 4's composer, or an old client): no `fromTab`, so it does not pull the run off its tab.
    assert.equal((await cmd(81, { kind: "detached" })).error?.code, "conflict");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true);
    assert.equal((await cmd(82, { kind: "detached", fromTab: true })).ok, true);
    assert.ok(await until(() => r.rows().get(r.hash)?.background?.noTab === true), "the chip's row detached it");
    assert.equal(leaveNotes(r).length, 1);
});

test("the runtime says it can detach a run from its tab (capabilities.detachTab)", T, async () => {
    const r = await run({ first: [] });
    r.port.send({ type: "cmd", id: 83, command: { type: "runtime.info", runtime: "local" } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 83)));
    assert.equal(r.port.messages.find((m) => m.type === "result" && m.id === 83).result.data?.capabilities?.detachTab, true);
});

test("detach while a follow-up turn is STARTING is refused: the run stays on its tab, nothing is queued or told", T, async () => {
    let release;
    const held = new Promise((res) => { release = res; });
    let hold = false, adopting = 0;
    const r = await run({ first: [], onAdopt: async () => { if (hold) { adopting++; await held; } return { pageInfo: "" }; } });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    hold = true;
    const sending = r.bg.send({ type: "USER_RUN_ACTION", payload: { hash: r.hash, action: "send", text: "go on", surface: "hud" } }, hudOn(7));
    assert.ok(await until(() => adopting === 1 && r.bg.context.__mlRunStateForTest().starting.includes(r.hash)), "the follow-up is starting: its page adoption is out");
    const answer = await detach(r);
    assert.match(answer.error ?? answer.refused ?? "", /./, `refused: ${JSON.stringify(answer)}`);
    assert.notEqual(answer.data, true, "not detached");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "still on its tab");
    assert.equal(leaveNotes(r).length, 0, "the tab was not told it was left");
    release();
    await sending;
    assert.ok(await until(() => !r.live() && r.bodies().length >= 2), "the follow-up turn runs and ends");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "the turn that was starting did not end detached");
    assert.equal(detachedNotes(r.bodies().at(-1)).length, 0, "the model was told nothing of a detach");
    assert.equal((await tabLog(r)).filter((e) => e.kind === "no-tab" || e.kind === "move-queued").length, 0);
});

test("a worker run that was started to stay on its page (crossPage false) is not detached during a turn: refused, nothing queued", T, async () => {
    // A page-built run started with `crossPage: false` and later handed to the worker keeps a rebuild in its snapshot but
    // registers none for a turn (`trackRun` is skipped), so nothing could re-point its tools: a worker run, running, with
    // no entry in `runRebuilds`. Played as the neighbouring row does, from a stored snapshot restored by a fresh worker.
    let releaseFirst;
    const heldFirst = new Promise((res) => { releaseFirst = res; });
    const first = await run({ first: [exec], onExec: async () => { await heldFirst; return { result: "ran" }; } });
    assert.ok(await until(() => first.pageCalls().length === 1), "the first run's exec is out");
    const key = `ml_bgrun_${first.hash}`;
    const snap = structuredClone(first.bg.localStore[key]);
    releaseFirst();
    assert.equal(snap.p.builtBy, "worker", "control: the snapshot is a worker run's");
    snap.p.crossPage = false;
    let release;
    const held = new Promise((res) => { release = res; });
    const r = await run({ first: [], local: { [key]: snap }, onExec: async () => { await held; return { result: "ran" }; } });
    const hash = first.hash;
    assert.ok(await until(() => r.bg.context.__mlRunStateForTest().bgRuns.includes(hash) && !r.live()), "restored, and the new worker's own run has settled");
    r.script.push(exec);
    const sent = await r.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text: "go on", surface: "hud" } }, hudOn(7));
    assert.ok(!sent?.error && !sent?.refused, `the turn starts: ${JSON.stringify(sent)}`);
    assert.ok(await until(() => r.pageCalls().length === 1), "the exec is out");
    const state = () => r.bg.context.__mlRunStateForTest();
    assert.ok(state().controllers.includes(hash) && !state().rebuilds.includes(hash), "control: running, with no rebuild registered");
    const answer = await r.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7));
    assert.match(answer.error ?? answer.refused ?? "", /started to stay on its page/, JSON.stringify(answer));
    release();
    assert.ok(await until(() => !state().controllers.includes(hash)), "the turn ends");
    assert.equal(r.rows().get(hash)?.background?.noTab === true, false, "still on its tab: nothing was queued");
    assert.equal(r.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE" && /left this tab/.test(m.event?.text ?? "")).length, 0);
});

test("session.resume detached with fromTab while a follow-up turn is going is refused and the run is not detached, nothing queued", T, async () => {
    // The index row says "running" by then, so the command's own conflict answers first: `detachFromTab`'s running guard
    // (sw-sessions.ts) is the second line behind it, for a turn whose row has not caught up, and no flow reaches it alone.
    let release;
    const held = new Promise((res) => { release = res; });
    const r = await run({ first: [], holdAt: 1, holdFirst: held, indexedDB: new (require("fake-indexeddb").IDBFactory)(), keep: true });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    void r.bg.send({ type: "USER_RUN_ACTION", payload: { hash: r.hash, action: "send", text: "go on", surface: "hud" } }, hudOn(7));
    assert.ok(await until(() => r.live()), "the follow-up turn is running, its model call held");
    r.port.send({ type: "cmd", id: 91, command: { type: "session.resume", session: session(r.hash), target: { kind: "detached", fromTab: true } } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 91)));
    const res = r.port.messages.find((m) => m.type === "result" && m.id === 91).result;
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error?.code, "conflict");
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.notEqual(r.rows().get(r.hash)?.background?.noTab, true, "still on its tab after the turn");
    assert.equal(leaveNotes(r).length, 0, "no leave note: nothing was queued");
    assert.equal((await tabLog(r)).filter((e) => e.kind === "move-queued" || e.kind === "no-tab").length, 0);
});

test("a run detached between turns takes its history off the tab's replay ring: brought to another tab, that card gets it", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    const ring = () => r.bg.context.__mlRunStateForTest().replayTabs;
    assert.ok(ring().includes(7), "control: the settled run's history is on tab 7's ring");
    await detach(r);
    assert.ok(!ring().includes(7), `tab 7's ring no longer holds the run: ${JSON.stringify(ring())}`);
    const since = r.bg.tabMessages.length;
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    const replayed = r.bg.tabMessages.slice(since).filter(([t, m]) => t === 8 && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === r.hash);
    assert.ok(replayed.some(([, m]) => m.event.kind === "agent"), "tab 8's card gets the run's history, its start included");
});

// --- a run with no tab across a worker eviction ---

test("UPGRADE: a stored snapshot on a tab restores as before, and one with no tab restores held with no tab, on no tab", T, async () => {
    // What a turn's checkpoint writes (sw-runs.ts persistRun): the old form names a tab by its number; a run whose tab
    // closed mid-turn is checkpointed with the sentinel, which is a number too, so the restore keeps both.
    const snap = (runId, tabId) => ({ p: { runId, task: "t", tools: [], rebuild: { tools: [] } }, tabId, messages: [], version: "9.9.9", ts: Date.now() });
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        local: { ml_bgrun_onatab01: snap("onatab01", 7), ml_bgrun_notab001: snap("notab001", -1) },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
    });
    const state = () => bg.context.__mlRunStateForTest();
    assert.ok(await until(() => state().bgRuns.includes("onatab01") && state().bgRuns.includes("notab001")), "both are restored");
    assert.deepEqual(state().activeRuns, [[7, ["onatab01"]]], "the run on a tab is registered on it, the one with no tab on none");
    assert.ok(state().rebuilds.includes("notab001"), "and the one with no tab keeps its rebuild, so a move onto a tab can adopt it");
});

// --- a saved session the OLD code moved between open tabs: its stored row still names the tab it left (MOVE_RUN.md) ---

/** Write a stored session row back as given: a fixture of what an older build left in the store. */
async function putStoredRow(idb, row) {
    await new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("sessions", "readwrite");
            tx.objectStore("sessions").put(row);
            tx.oncomplete = () => { db.close(); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
        };
    });
}

/** A saved session on tab 7, moved to tab 8 between turns, its store's writes landed. */
async function savedMovedTo8() {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const r = await run({ first: [], indexedDB, keep: true });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    // The turn's own writes land first: the store holds the index's summary object, so a flush still queued from the
    // turn would write the moved page whether or not the move asked for one.
    await new Promise((res) => setTimeout(res, 400));
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    await new Promise((res) => setTimeout(res, 400));   // the move's write lands, as before a restart
    return { r, indexedDB };
}
/** A new worker over `r`'s storage and store, tabs 7 and 8 open (an eviction: the session mark is kept). */
const nextWorker = (r, indexedDB) => boot({ indexedDB, from: r.bg, hash: r.hash, session: structuredClone(r.bg.sessionStore), extraTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "Seven" }] });

test("a saved session moved to tab 8: its stored row names tab 8 and that page, so a new worker lists it there", T, async () => {
    const { r, indexedDB } = await savedMovedTo8();
    assert.deepEqual((await storedRow(indexedDB, r.hash)).summary.page, { url: OTHER_URL, title: "Other", tabId: 8 });
    const nr = await nextWorker(r, indexedDB);
    assert.deepEqual(nr.rows().get(r.hash)?.page, { url: OTHER_URL, title: "Other", tabId: 8 });
});

test("upgrade: a stored row the old code wrote for a session it moved (still naming tab 7, no ml_row_tabs entry) has its tab id voided, shows its page, and a resume onto tab 7 runs there", T, async () => {
    const { r, indexedDB } = await savedMovedTo8();
    // The fixture: what the old code left, the move never reaching the row, and no ml_row_tabs at all (the old code wrote none).
    const row = await storedRow(indexedDB, r.hash);
    row.summary.page = { url: SITE_URL, title: "Site", tabId: 7 };
    await putStoredRow(indexedDB, row);
    const stored = structuredClone(r.bg.sessionStore);
    delete stored.ml_row_tabs;
    const nr = await boot({ indexedDB, from: r.bg, hash: r.hash, session: stored, extraTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "Seven" }] });
    // What the chat page shows: the page, and no tab, since no entry says this browser session gave the row tab 7 (row-tabs.ts).
    // Flipped from "tab 7, as stored": an extension update clears storage.session, and main then drops the id too.
    assert.deepEqual(nr.rows().get(r.hash)?.page, { url: SITE_URL, title: "Site" });
    const resumed = await nr.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 7 } });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    const since = nr.bg.tabMessages.length;
    assert.equal((await send(nr, "go on", 9)).ok, true);
    const results = (tab) => nr.bg.tabMessages.slice(since).filter(([t, m]) => t === tab && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result").length;
    assert.equal(results(7), 1, "its turn's result went to tab 7's surfaces");
    assert.equal(results(8), 0);
    assert.equal(nr.rows().get(r.hash)?.page?.tabId, 7);
});


test("a stored row naming tab 7 while this browser session gave it tab 8 (an unequal ml_row_tabs entry) has its tab id voided, shows its page, and a resume onto tab 7 runs there", T, async () => {
    const { r, indexedDB } = await savedMovedTo8();
    // The fixture: the row on disk names tab 7, the map the worker left names tab 8 (the move's binding).
    const row = await storedRow(indexedDB, r.hash);
    row.summary.page = { url: SITE_URL, title: "Site", tabId: 7 };
    await putStoredRow(indexedDB, row);
    assert.equal(r.bg.sessionStore.ml_row_tabs?.[r.hash], 8, "the map names the tab this browser session gave the row");
    const nr = await nextWorker(r, indexedDB);
    // What the chat page shows: the page, and no tab: the entry names another id (row-tabs.ts).
    assert.deepEqual(nr.rows().get(r.hash)?.page, { url: SITE_URL, title: "Site" });
    const resumed = await nr.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 7 } });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    const since = nr.bg.tabMessages.length;
    assert.equal((await send(nr, "go on", 9)).ok, true);
    const results = (tab) => nr.bg.tabMessages.slice(since).filter(([t, m]) => t === tab && m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result").length;
    assert.equal(results(7), 1, "its turn's result went to tab 7's surfaces");
    assert.equal(results(8), 0);
    assert.equal(nr.rows().get(r.hash)?.page?.tabId, 7);
});

// --- what does not change ---

test("a run that never lost its tab carries no background field, and its tab is named", T, async () => {
    const r = await run();
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await until(() => r.rows().get(r.hash)?.page?.tabId === 7, 200);
    const row = r.rows().get(r.hash);
    assert.equal(row.background, undefined);
    assert.equal(row.page?.tabId, 7);
});

// --- a run's Python namespace loss, told once (TABLESS_RUN.md, "As built, part 6") ---

// The harness gives the runtime no id, so the offscreen document's sender carries none either.
const OFFSCREEN = { url: "chrome-extension://test/offscreen.html" };
const PY = { name: "python_exec", args: { code: "x = 1" } };
/** The stored drop record of a session (`runmeta`), or undefined. */
async function storedDrop(idb, hash) {
    if (!(await idb.databases()).some((d) => d.name === "ml-saved-sessions")) return undefined;
    return new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains("runmeta")) { db.close(); resolve(undefined); return; }
            const req = db.transaction("runmeta", "readonly").objectStore("runmeta").get(hash);
            req.onsuccess = () => { db.close(); resolve(req.result?.nsDropped); };
            req.onerror = () => { db.close(); reject(req.error); };
        };
    });
}
/** The payload a saved session's `runmeta` holds, or undefined. */
async function storedPayload(idb, hash) {
    return new Promise((resolve, reject) => {
        const open = idb.open("ml-saved-sessions");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction("runmeta", "readonly").objectStore("runmeta").get(hash);
            req.onsuccess = () => { db.close(); resolve(req.result?.payload); };
            req.onerror = () => { db.close(); reject(req.error); };
        };
    });
}
/** The offscreen document reports the run's namespace dropped (`PY_NS_DROPPED`), and the record is in the store. */
async function dropped(r, rec) {
    void r.bg.send({ type: "PY_NS_DROPPED", run: r.hash, ...rec }, OFFSCREEN);   // answers nothing, so never awaited
    let got;
    for (let i = 0; i < 80 && got?.at !== rec.at; i++) { got = await storedDrop(r.indexedDB, r.hash); if (got?.at !== rec.at) await new Promise((x) => setTimeout(x, 25)); }
    assert.equal(got?.at, rec.at, "the record is stored");
}
/** The worker's python_exec cells of the run so far, as the offscreen document received them. */
const cells = (r) => r.bg.pyRuns.filter((m) => m.type === "PY_RUN" && m.principal === `run:${r.hash}` && !m.inside);
const NO_PAGE_PY = { pyInside: () => ({ ok: true, stdout: "" }) };
/** Resume with no tab, then send one message whose turn runs one python_exec cell; the cell count before it, so its own is `cells(r)[n]`. */
async function resumeHeld(r) {
    const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
    assert.equal(res.ok, true, JSON.stringify(res));
}
async function cellTurn(r, text = "go on") {
    const n = cells(r).length, calls = r.bodies().length, asked = cards(r, "python_exec").length;
    r.script.push(PY);
    if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
    const sent = await r.command({ type: "session.send", session: session(r.hash), text });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    // python_exec asks the person unless its cell is inside the dialect, which this harness does not play: approve it.
    assert.ok(await until(() => cards(r, "python_exec").length > asked), "the python_exec card is shown");
    const card = cards(r, "python_exec").at(-1);
    await r.command({ type: "approval.answer", session: session(r.hash), seq: card.seq, decision: "approve" });
    assert.ok(await until(() => !r.live() && r.bodies().length >= calls + 2), "the turn ends");
    assert.equal(cells(r).length, n + 1, "the turn ran one python_exec cell");
    return cells(r)[n];
}

test("a stored drop record the run was not told of rides its next cell as `loss`, and a cell that reports it told stops it", T, async () => {
    const r = await restarted({ py: NO_PAGE_PY });
    await resumeHeld(r);
    await dropped(r, { at: 1700000000000, reason: "idle" });
    const first = await cellTurn(r);
    assert.deepEqual(first.loss, { at: 1700000000000, reason: "idle" });
    // Not told yet: the offscreen document has not answered with a line, so the next cell carries it again.
    assert.deepEqual((await cellTurn(r)).loss, { at: 1700000000000, reason: "idle" }, "an unanswered loss is supplied again");
});

test("a cell result that carries nsResetAt marks that loss told: the following cell carries no `loss`", T, async () => {
    const at = 1700000000000;
    const r = await restarted({ py: { ...NO_PAGE_PY, onPyRun: (m) => (m.loss ? { ok: true, stdout: "namespace reset at x: idle", nsReset: "namespace reset at x: idle", nsResetAt: m.loss.at } : { ok: true, stdout: "" }) } });
    await resumeHeld(r);
    await dropped(r, { at, reason: "idle" });
    assert.equal((await cellTurn(r)).loss?.at, at);
    assert.equal((await cellTurn(r)).loss, undefined, "told once");
    assert.equal((await cellTurn(r)).loss, undefined, "and stays told");
});

test("UPGRADE: a payload saved with no `nsToldAt` (as old code wrote it), resumed with no tab over a stored record, is told once, by the note", T, async () => {
    const at = 1700000000001;
    const r = await restarted({ py: { ...NO_PAGE_PY, onPyRun: (m) => (m.loss ? { ok: true, stdout: "", nsResetAt: m.loss.at } : { ok: true, stdout: "" }) } });
    assert.equal((await storedPayload(r.indexedDB, r.hash))?.nsToldAt, undefined, "control: the saved payload has no nsToldAt");
    await dropped(r, { at, reason: "tab-closed" });
    await resumeHeld(r);
    const first = await cellTurn(r);
    assert.ok(noteOf(r.bodies()[0]).includes(`(reset at ${new Date(at).toISOString()}: tab-closed)`), noteOf(r.bodies()[0]));
    assert.equal(first.loss, undefined, "named by the note, so not supplied by the cell");
    assert.equal((await cellTurn(r)).loss, undefined);
});

test("a second release, a new record with a new `at`, is told again", T, async () => {
    const r = await restarted({ py: { ...NO_PAGE_PY, onPyRun: (m) => (m.loss ? { ok: true, stdout: "", nsResetAt: m.loss.at } : { ok: true, stdout: "" }) } });
    await resumeHeld(r);
    await dropped(r, { at: 1700000000000, reason: "idle" });
    assert.equal((await cellTurn(r)).loss?.at, 1700000000000);
    assert.equal((await cellTurn(r)).loss, undefined);
    await dropped(r, { at: 1700000099999, reason: "person" });
    assert.deepEqual((await cellTurn(r)).loss, { at: 1700000099999, reason: "person" }, "the new record is told");
    assert.equal((await cellTurn(r)).loss, undefined);
});

// --- a session archived and brought back (docs/spec/PYTHON_SNAPSHOT.md, Conditions 4, "A session resumed from the archive") ---

const TOLD_PY = { ...NO_PAGE_PY, onPyRun: (m) => (m.loss ? { ok: true, stdout: "", nsResetAt: m.loss.at } : { ok: true, stdout: "" }) };
/** Save a run whose first turn made `first`, and let a worker with the archive on move it there: what the archive was given. */
async function archived({ first = [PY], held = true } = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const one = await run({ first, indexedDB, keep: true });
    assert.ok(await until(() => !one.live() && one.bodies().length >= 1), "the first turn settles");
    assert.ok(await storedRow(indexedDB, one.hash), "the session is stored");
    let put;
    await boot({ indexedDB, from: one.bg, hash: one.hash, pyHeld: () => held, listed: false, configExtra: { sessionArchive: true, sessionRetentionDays: 1e-9 },
        py: { onArchiveOp: async (m) => { if (m.op === "put") put = structuredClone(m.args); return { ok: true, result: m.op === "list" ? [] : true }; } } });
    assert.ok(await until(() => put, 400), "the session was moved to the archive");
    return { from: one.bg, hash: one.hash, put };
}
/** A worker whose archive holds that session, and the session brought back out of it. */
async function broughtBack({ from, hash, put }) {
    const { IDBFactory } = require("fake-indexeddb");
    const r = await boot({ indexedDB: new IDBFactory(), from, hash, listed: false, configExtra: { sessionArchive: true },
        py: { ...TOLD_PY, onArchiveOp: async (m) => ({ ok: true, result: m.op === "read" && m.args?.hash === hash ? structuredClone(put.input) : m.op === "list" ? [] : null }) } });
    const res = await r.command({ type: "session.unarchive", session: session(hash) });
    assert.equal(res.ok, true, JSON.stringify(res));
    return r;
}
const resumeOn = async (r, target) => {
    const res = await r.command({ type: "session.resume", session: session(r.hash), target });
    assert.equal(res.ok, true, JSON.stringify(res));
};

test("a namespace held when its session is archived is a loss the archive carries; with none held, the history goes as it was", T, async () => {
    const { put } = await archived();
    assert.deepEqual(put.input.history.nsDropped, { at: put.archivedTs, reason: "archived" });
    assert.equal((await archived({ held: false })).put.input.history.nsDropped, undefined);
});

test("brought back onto a tab, the first cell carries the archiving's loss and the second does not", T, async () => {
    const a = await archived(), r = await broughtBack(a);
    await resumeOn(r, { kind: "tab", tabId: 8 });
    assert.deepEqual((await cellTurn(r)).loss, { at: a.put.archivedTs, reason: "archived" });
    assert.equal((await cellTurn(r)).loss, undefined);
});

test("brought back with no tab, the note says the session was archived, and no cell says it again", T, async () => {
    const a = await archived(), r = await broughtBack(a);
    await resumeOn(r, { kind: "detached" });
    const cell = await cellTurn(r);
    assert.ok(noteOf(r.bodies()[0]).includes(` Its Python namespace was not kept (reset at ${new Date(a.put.archivedTs).toISOString()}: the session was archived): names defined in earlier cells are gone.`), noteOf(r.bodies()[0]));
    assert.equal(cell.loss, undefined);
});

test("UPGRADE: a session an older build archived with no record: one line with no reason, by the first cell on a tab or by the note with none", T, async () => {
    const a = await archived();
    delete a.put.input.history.nsDropped;   // as the older build stored it
    const r = await broughtBack(a);
    await resumeOn(r, { kind: "tab", tabId: 8 });
    const { loss } = await cellTurn(r);
    assert.equal(loss?.reason, "unrecorded");
    assert.equal((await cellTurn(r)).loss, undefined);
    const q = await broughtBack(a);
    await resumeOn(q, { kind: "detached" });
    const cell = await cellTurn(q);
    assert.ok(noteOf(q.bodies()[0]).includes(" Its Python namespace was not kept: names defined in earlier cells are gone."), noteOf(q.bodies()[0]));
    assert.equal(cell.loss, undefined, "the note told it");
});

test("UPGRADE: the same session with no Python call comes back with nothing said", T, async () => {
    const a = await archived({ first: [], held: false }), r = await broughtBack(a);
    await resumeOn(r, { kind: "tab", tabId: 8 });
    assert.equal((await cellTurn(r)).loss, undefined);
});

// --- the resume event's `python`, for each branch ---

/** The `python` of the `session-resumed` events the port got (undefined: none came; `null`: one came without it). */
const resumedEvents = (r) => r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event" && m.message.event?.kind === "session-resumed").map((m) => m.message.event);
const resumedPython = (r) => {
    const evs = resumedEvents(r);
    return evs.length ? (evs.at(-1).python ?? null) : undefined;
};
const resumeOnly = async (r, target = { kind: "detached" }) => {
    r.port.send({ type: "events", sub: 1, hash: r.hash });
    const res = await r.command({ type: "session.resume", session: session(r.hash), target });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(await until(() => resumedPython(r) !== undefined, 400), "a session-resumed event came");
    return resumedPython(r);
};

test("session.resume with no tab: `python` is kept with the count when the offscreen document holds the namespace", T, async () => {
    const r = await restarted({ pyHeld: () => ({ count: 12 }) });
    assert.deepEqual(await resumeOnly(r), { kept: { count: 12 } });
});

test("session.resume with no tab: held with no count reported is `kept` with none", T, async () => {
    const r = await restarted({ pyHeld: () => true });
    assert.deepEqual(await resumeOnly(r), { kept: {} });
});

test("session.resume with no tab: not held, with a stored record, is `reset` with it, its names through the scrub", T, async () => {
    const key = "sk-live-0123456789abcdef";
    const r = await restarted();
    await dropped(r, { at: 1700000000000, reason: "tab-closed", names: ["alpha", key, "beta"], total: 5 });
    // The key became a secret after the record was written: the stored name is scrubbed again on the way out.
    await r.bg.setSync({ apiKey: key });
    const py = await resumeOnly(r);
    assert.equal(py.reset.at, 1700000000000);
    assert.equal(py.reset.reason, "tab-closed");
    assert.equal(py.reset.total, 5);
    assert.equal(py.reset.names.length, 3);
    assert.equal(py.reset.names[0], "alpha");
    assert.ok(!JSON.stringify(py).includes(key), `the secret is shown: ${JSON.stringify(py)}`);
    assert.notEqual(py.reset.names[1], key);
});

test("session.resume with no tab: not held and no record is `gone` for a run that ran a cell", T, async () => {
    const r = await restarted({ first: [PY] });
    assert.deepEqual(await resumeOnly(r), { gone: true });
});

test("session.resume, with no tab and onto a tab: a run that offers python_exec and never called it carries no `python`", T, async () => {
    for (const target of [{ kind: "detached" }, { kind: "tab", tabId: 8 }]) {
        const r = await restarted();
        assert.ok((await storedPayload(r.indexedDB, r.hash)).tools.some((t) => t.name === "python_exec"), "control: it offers python_exec");
        assert.equal(await resumeOnly(r, target), null, `${target.kind}: the event came, without \`python\``);
    }
});

/** Strip `python_exec` from the tools of a saved run's payload in the store, as a run saved without it would read. */
async function withoutPython(r) {
    await new Promise((resolve, reject) => {
        const o = r.indexedDB.open("ml-saved-sessions");
        o.onerror = () => reject(o.error);
        o.onsuccess = () => {
            const tx = o.result.transaction("runmeta", "readwrite");
            const st = tx.objectStore("runmeta");
            const g = st.get(r.hash);
            g.onsuccess = () => { const m = g.result; m.payload.tools = m.payload.tools.filter((t) => t.name !== "python_exec"); st.put(m, r.hash); };
            tx.oncomplete = () => { o.result.close(); resolve(); };
            tx.onerror = () => reject(tx.error);
        };
    });
}

test("session.resume: a run without python_exec has no `python` key", T, async () => {
    const r = await restarted({ pyHeld: () => true });
    await withoutPython(r);
    assert.equal(await resumeOnly(r), null, "the event came, without `python`");
    assert.equal("python" in resumedEvents(r).at(-1), false);
});

test("session.resume onto a tab carries `python` too", T, async () => {
    const r = await restarted({ pyHeld: () => ({ count: 4 }) });
    const py = await resumeOnly(r, { kind: "tab", tabId: 8 });
    assert.deepEqual(py, { kept: { count: 4 } });
    const r2 = await restarted();
    await dropped(r2, { at: 1700000000005, reason: "person" });
    assert.deepEqual(await resumeOnly(r2, { kind: "tab", tabId: 8 }), { reset: { at: 1700000000005, reason: "person" } });
});

// --- the no-tab resume note names a stored loss once ---

/** The no-tab note the model read at the head of the request, or "". */
const noteOf = (body) => readText(body).match(/\[this session was resumed with no tab:[^\]]*\]/)?.[0] ?? "";
/** Every no-tab note in the request, in order: a note given on an earlier resume stays in the run's history. */
const notesOf = (body) => [...readText(body).matchAll(/\[this session was resumed with no tab:[^\]]*\]/g)].map((m) => m[0]);

test("the no-tab resume note names the stored loss in the model's words and tells it: the next cell carries no `loss`", T, async () => {
    const at = 1700000000000;
    const r = await restarted();
    await dropped(r, { at, reason: "person" });
    await resumeHeld(r);
    const c = await cellTurn(r);
    assert.ok(noteOf(r.bodies()[0]).includes(` Its Python namespace was not kept (reset at ${new Date(at).toISOString()}: stopped by the person): names defined in earlier cells are gone.`), noteOf(r.bodies()[0]));
    assert.equal(c.loss, undefined, "told by the note, so not supplied again");
});

test("the no-tab resume note of a run already told of the loss gets the plain clause", T, async () => {
    const at = 1700000000000;
    const r = await restarted({ first: [PY], py: { ...NO_PAGE_PY, onPyRun: (m) => (m.loss ? { ok: true, stdout: "", nsResetAt: m.loss.at } : { ok: true, stdout: "" }) } });
    await resumeHeld(r);
    await dropped(r, { at, reason: "idle" });
    assert.equal((await cellTurn(r)).loss?.at, at, "told by a cell");
    for (let i = 0; i < 80 && (await storedPayload(r.indexedDB, r.hash))?.nsToldAt !== at; i++) await new Promise((x) => setTimeout(x, 25));
    assert.equal((await storedPayload(r.indexedDB, r.hash))?.nsToldAt, at, "the told mark is saved with the run");
    // The run is let go and resumed with no tab again (a worker evicted in between would lose the hold, not the told mark: it is on the payload).
    const e = await boot({ indexedDB: r.indexedDB, from: r.bg, hash: r.hash, py: { ...NO_PAGE_PY } });
    assert.ok(await until(() => e.rows().get(e.hash)));
    await resumeHeld(e);
    assert.equal((await cellTurn(e)).loss, undefined, "told already, so no cell supplies it");
    // The first resume's note stays in the run's history, so the request holds every note given so far: none names the
    // reset. A note naming it would be appended after the first one, so reading only the first would not see it.
    const notes = notesOf(e.bodies()[0]);
    assert.ok(notes.length >= 1, "the request holds the no-tab note");
    for (const note of notes) {
        assert.ok(note.includes(" Its Python namespace was not kept: names defined in earlier cells are gone."), note);
        assert.ok(!note.includes("reset at"), note);
    }
});

test("a stored record and a note on a run with no record: the plain clause, and no `loss` on its cells", T, async () => {
    const r = await restarted({ first: [PY] });
    await resumeHeld(r);
    const c = await cellTurn(r);
    assert.ok(noteOf(r.bodies()[0]).includes(" Its Python namespace was not kept: names defined in earlier cells are gone."));
    assert.equal(c.loss, undefined);
});

// --- a run from before the browser restarted (TABLESS_RUN.md, "A run live when the browser restarted") ---
// The restart is built in node:vm: a new worker over the old local storage (the run's `ml_bgrun_` snapshot kept) and
// the store, with `chrome.storage.session` empty. The rule (Shane): a snapshot from an earlier browser session is never
// bound to a tab; its session shows interrupted, and it continues with no tab or is brought to one. No URL matching.

const { noteUrl } = await import("../src/sw/no-tab.ts");
const UNRELATED_URL = "https://unrelated.example/x";
const CUT_RESULT = "[no result: this call was in flight when the run stopped and may or may not have taken effect: check before repeating it]";
const RESTART_HEAD = `[this session was resumed with no tab: the browser restarted after it ran on a tab (${noteUrl(SITE_URL)}). The tools that need a page answer that they need one; the others work.`;

/**
 * A run on tab 7 stopped by the browser mid-turn: the model call `holdAt` (0 = the first) never answers, or `onExec`
 * holds a page tool, or its python_exec cell never answers (`holdCell` is told when it is out). Its snapshot is in local storage, and a saved one's row and history in the store.
 * @returns the old worker, its store, and the run's hash
 */
async function liveAtRestart({ keep = true, holdAt = 1, first = [click], onExec, holdCell, detached = false, ...more } = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const never = new Promise(() => { /* the browser closed: this call never answers */ });
    const old = await run({ first, indexedDB, keep, holdFirst: onExec || holdCell ? undefined : never, holdAt, onExec, detached, ...(holdCell ? { onPyRun: () => { holdCell(); return never; } } : {}), ...more });
    if (onExec) assert.ok(await until(() => old.pageCalls().length >= 1), "the page tool is out");
    else if (holdCell) assert.ok(await until(() => old.bg.pyRuns.some((m) => m.type === "PY_RUN" && !m.inside)), "the cell is out");
    else assert.ok(await until(() => old.bodies().length >= holdAt + 1), "the held model call is out");
    assert.ok(await until(() => !!old.bg.localStore[`ml_bgrun_${old.hash}`]), "the run's snapshot is stored");
    if (keep) assert.ok(await storedRow(indexedDB, old.hash), "the saved session is in the store");
    await new Promise((r) => setTimeout(r, 100));   // the store's queued writes land, as before a real restart
    return { old, indexedDB, hash: old.hash };
}

/** Whether a stored snapshot is held with no tab (no-tab.ts NO_TAB). */
const isNoTabSnap = (snap) => snap?.tabId === -1;
/** The worker the restarted browser starts, over `b`'s storage; `mark` keeps `chrome.storage.session` (an eviction instead). */
const afterRestart = (b, { mark = false, tab7, script = [], listed = true, sessionFails } = {}) => boot({
    indexedDB: b.indexedDB, from: b.old.bg, hash: b.hash, script, keepSnapshots: true, listed, sessionFails,
    session: mark ? structuredClone(b.old.bg.sessionStore) : {},
    extraTabs: tab7 ? [{ id: 7, windowId: 3, active: false, url: tab7, title: "Seven" }] : [],
});

/** A page load on tab 7 as the content script reports it, and a RUN_READOPTED for the run as an old page would send. */
async function pageLoadsOn7(r, url) {
    const reply = await r.bg.send({ type: "CONTENT_READY", payload: {} }, { tab: { id: 7, url }, url, origin: new URL(url).origin, frameId: 0 });
    void r.bg.send({ type: "RUN_READOPTED", payload: { runId: r.hash } }, { tab: { id: 7, url }, url, origin: new URL(url).origin, frameId: 0 });
    for (let i = 0; i < 200; i++) await tick();
    return reply;
}

test("restart: a saved run's snapshot names tab 7 and a tab now holds id 7 (unrelated, or the same page after a disable and enable): nothing re-adopts it or calls the model", T, async () => {
    for (const url of [UNRELATED_URL, SITE_URL]) {
        const b = await liveAtRestart();
        const r = await afterRestart(b, { tab7: url });
        const calls = r.bodies().length;
        const reply = await pageLoadsOn7(r, url);
        assert.ok(!JSON.stringify(reply ?? null).includes(r.hash), `${url}: the page is offered no adopt of the run: ${JSON.stringify(reply)}`);
        assert.equal(r.bodies().length, calls, `${url}: no model call`);
        assert.deepEqual(r.bg.tabMessages.filter(([t, m]) => t === 7 && (m?.type === "ADOPT_RUN_NOW" || m?.type === "RUN_TOOL_IN_PAGE")), [], `${url}: nothing of the run reached tab 7`);
        const row = r.rows().get(r.hash);
        assert.equal(row?.status, "interrupted", `${url}: ${JSON.stringify(row)}`);
        assert.equal(row?.page?.tabId, undefined, `${url}: the row names no tab`);
    }
});

test("restart: a run cut off in its first cell, a call only the newer snapshot holds, is told its Python names are gone", T, async () => {
    // The saved history stops at the step before; the snapshot was written as the cell started.
    let ran = 0;
    const b = await liveAtRestart({ first: [click, PY], holdAt: 1, holdCell: () => { ran++; } });
    assert.ok(ran, "control: the cell was out when the browser stopped");
    const r = await afterRestart(b);
    await resumeHeld(r);
    const res = await send(r, "go on");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.match(notesOf(r.bodies().at(-1))[0], / Its Python namespace was not kept: names defined in earlier cells are gone\./);
});

test("restart: a saved run, no tab holds its id: interrupted with no tab; the first send resumes it with no tab, told of the restart once", T, async () => {
    const b = await liveAtRestart();
    const r = await afterRestart(b);
    assert.equal(r.rows().get(r.hash)?.status, "interrupted");
    assert.equal(r.rows().get(r.hash)?.page?.tabId, undefined);
    const since = r.bg.tabMessages.length;
    await resumeHeld(r);   // the chat page's first message to it: resume with no tab, then send (`resumesOnSend`)
    const res = await send(r, "go on");
    assert.equal(res.ok, true, JSON.stringify(res));
    const notes = notesOf(r.bodies().at(-1));
    assert.equal(notes.length, 1, JSON.stringify(notes));
    // Byte for byte: the restart sentence in the closed tab's place, then the clauses a resume with no tab gives (its
    // read-only exec, navigate). It never called python_exec, so no word of Python names.
    assert.equal(notes[0], `${RESTART_HEAD} \`exec\` runs with no \`document\`: a read-only script that reads the run's own context, its pointers and files (\`ml.fs\`) runs without asking; anything else that needs no page runs once the person approves, in a sandbox whose \`ml\` has \`ml.fetch\` and its pointers. \`navigate\` to an absolute http(s) URL opens a tab there once the person approves, and the run goes on there.]`);
    assert.deepEqual(r.bg.tabMessages.slice(since).filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" || m?.type === "ADOPT_RUN_NOW"), [], "no tab reached");
    const again = await send(r, "and again", 2);
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(notesOf(r.bodies().at(-1)).length, 1, "given once: the note stays in the history, not added again");
});

test("restart: a saved run stopped before its first step completed (a snapshot, no stored history): the send starts the turn again from its task", T, async () => {
    const b = await liveAtRestart({ holdAt: 0 });
    const r = await afterRestart(b);
    await resumeHeld(r);   // the chat page's first message to it: resume with no tab, then send (`resumesOnSend`)
    const res = await send(r, "go on");
    assert.equal(res.ok, true, `not refused as not-found: ${JSON.stringify(res)}`);
    const sent = r.bodies().at(-1);
    assert.ok(sent, "a model call");
    assert.equal(sent.messages.filter((m) => m.role === "user" && JSON.stringify(m.content).includes("probe")).length, 1, `the turn's task is in the request once: ${JSON.stringify(sent.messages.filter((m) => m.role !== "system"))}`);
});

test("restart: a turn cut at its first model call reads its task as the scrub left it, not as it was typed, from the stored message and, with none stored, from the stored task", T, async () => {
    const value = "Zq9SecretValue7731";
    for (const older of [false, true]) {
        const b = await liveAtRestart({ holdAt: 0, req: { task: `sign in with ${value}` }, local: { ml_secret_registry: [{ name: "ACME_TOKEN", value }] } });
        const snap = b.old.bg.localStore[`ml_bgrun_${b.hash}`];
        assert.equal(snap.messages.filter((m) => m.role === "user" && JSON.stringify(m.content).includes("sign in with [REDACTED:ACME_TOKEN]")).length, 1, `the turn's message is stored: ${JSON.stringify(snap.messages)}`);
        assert.ok(snap.p.task.includes("sign in with [REDACTED:ACME_TOKEN]") && !JSON.stringify(snap).includes(value), JSON.stringify(snap.p.task));
        if (older) snap.messages = [];   // as a build stored it that kept no history before the first reply: the task is what starts the turn
        const r = await afterRestart(b);
        await resumeHeld(r);
        assert.equal((await send(r, "go on")).ok, true);
        const users = r.bodies().at(-1).messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content));
        assert.equal(users.filter((u) => u.includes("sign in with [REDACTED:ACME_TOKEN]")).length, 1, `older ${older}: ${users.join("\n")}`);
        assert.ok(!JSON.stringify(r.bodies().at(-1)).includes(value), `older ${older}`);
    }
});

test("restart: a call in flight when the browser closed: the resumed model is sent the resume's result for it, as after an eviction", T, async () => {
    const b = await liveAtRestart({ onExec: () => new Promise(() => { /* the click never answers */ }) });
    assert.equal(b.old.bg.localStore[`ml_bgrun_${b.hash}`]?.inFlight?.tool, "click", "the snapshot names the call in flight");
    const r = await afterRestart(b);
    const since = r.bg.tabMessages.length;
    await resumeHeld(r);   // the chat page's first message to it: resume with no tab, then send (`resumesOnSend`)
    const res = await send(r, "go on");
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(toolResults(r.bodies().at(-1)).includes(CUT_RESULT), toolResults(r.bodies().at(-1)).join("\n"));
    assert.deepEqual(r.bg.tabMessages.slice(since).filter(([, m]) => m?.type === "RUN_TOOL_IN_PAGE" || m?.type === "ADOPT_RUN_NOW"), [], "no tab reached");
});

test("restart: brought to a tab instead, the run moves there and is not resumed until the person sends", T, async () => {
    const b = await liveAtRestart();
    const r = await afterRestart(b);
    const calls = r.bodies().length;
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    for (let i = 0; i < 200; i++) await tick();
    assert.equal(r.bodies().length, calls, "no model call");
    assert.equal(r.live(), false, "no turn runs");
});

test("restart: brought to a tab, then detached and resumed: the model is told of the detach, not of the restart", T, async () => {
    const b = await liveAtRestart();
    const r = await afterRestart(b);
    assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    assert.deepEqual(await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    await resumeHeld(r);
    assert.equal((await send(r, "go on")).ok, true);
    const body = r.bodies().at(-1);
    assert.equal(detachedNotes(body).length, 1, "the detach note");
    assert.equal(notesOf(body).filter((n) => n.includes("the browser restarted")).length, 0, "no restart note");
});

test("restart: a move queued during a live turn of the restarted run, then the turn fails: on its tab it is no longer a restarted run, so a detach and resume is told of the detach", T, async () => {
    const b = await liveAtRestart();
    let release;
    const hold = new Promise((res) => { release = res; });
    // Every model call after the move fails, retries included.
    const fail = new Error("the server went away");
    const r = await afterRestart(b, { script: [{ wait: hold, name: "agent_api_docs", args: {} }, { fail }, { fail }, { fail }, { fail }] });
    // A send with no resume starts a turn on the restarted run, held with no tab.
    r.port.send({ type: "cmd", id: 90, command: { type: "session.send", session: session(r.hash), text: "go on" } });
    assert.ok(await until(() => r.live() && r.bodies().length >= 1), "the turn's first model call is out");
    assert.ok("queued" in ((await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8))).data ?? {}), "queued for its next step");
    release();
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.deepEqual((await tabLog(r)).filter((e) => e.kind === "moved").map((e) => [e.detail.from, e.detail.to, e.detail.live]), [[-1, 8, true]], "the live move was made");
    assert.deepEqual(await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
    await resumeHeld(r);
    r.script.length = 0;
    assert.equal((await send(r, "and on")).ok, true);
    const body = r.bodies().at(-1);
    assert.equal(notesOf(body).filter((n) => n.includes("the browser restarted")).length, 0, `no restart note: ${JSON.stringify(notesOf(body))}`);
});

test("a snapshot is given a real tab only by placeOnTab, which clears `restarted`; `restarted` is set only on a snapshot held with no tab", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f) && !/\.gen\.ts$/.test(f)) files.push(p); } };   // generated files are not source
    walk(new URL("../src", import.meta.url).pathname);
    const lines = files.flatMap((p) => readFileSync(p, "utf8").split("\n").map((line) => ({ p: p.replace(/.*\/src\//, "src/"), line: line.trim() })));
    // Every assignment of a tab id that is not NO_TAB. A new one fails here: say why it is safe, or go through placeOnTab.
    // Limit: it matches `.tabId =` line by line, so Object.assign, bracket access, destructuring, a split line or a spread replacement slips past it.
    const real = lines.filter((u) => /\.tabId\s*=\s*(?!=)/.test(u.line) && !/\.tabId\s*=\s*NO_TAB\b/.test(u.line)).map((u) => `${u.p}: ${u.line}`).sort();
    assert.deepEqual(real, [
        "src/sw/move-run.ts: snap.tabId = tabId;",   // placeOnTab
        "src/sw/page-route.ts: for (const b of Object.values(all)) if (b.tabId === from) { b.tabId = to; changed = true; }",   // a page builder's record, not a snapshot
        // A replaced tab id (a discarded tab restored): only a snapshot already on that real tab, never one held with no tab.
        "src/sw/sw-runs.ts: for (const snap of bgRuns.values()) if (snap.tabId === from) snap.tabId = to;",
        "src/sw/sw-runs.ts: inbox.tabId = to;",   // a run's inbox, not a snapshot
        "src/sw/worker-tools.ts: ctx.tabId = tabId; ctx.tabUrl = tabUrl; ctx.python = names.includes(\"python_exec\");",   // the worker tools' context
        "src/sw/worker-tools.ts: if (ctx) ctx.tabId = to;",   // the worker tools' context
        "src/sw/worker-vision.ts: if (tabId !== undefined) c.tabId = tabId;",   // the grounding cache's tab
    ].sort());
    const mr = readFileSync(new URL("../src/sw/move-run.ts", import.meta.url), "utf8");
    const place = mr.slice(mr.indexOf("function placeOnTab("), mr.indexOf("\n}", mr.indexOf("function placeOnTab(")));
    assert.ok(place.includes("snap.restarted = false;"), "placeOnTab clears the flag");
    const sets = lines.filter((u) => /restarted:\s*true|\.restarted\s*=\s*true/.test(u.line) && !u.line.includes("resumedNoTabNote(")).map((u) => `${u.p}: ${u.line}`);
    assert.deepEqual(sets, ["src/sw/sw-runs.ts: const held = { ...snap, tabId: NO_TAB, restarted: true };"], "set only by hydrate, with no tab (the note's option of the same name is not a snapshot)");
});

test("restart twice before it is resumed: the restart note is given once", T, async () => {
    const b = await liveAtRestart();
    const first = await afterRestart(b);
    assert.ok(await until(() => isNoTabSnap(first.bg.localStore[`ml_bgrun_${first.hash}`])), "held with no tab, stored");
    // The browser restarts again: a new worker over the same storage, storage.session empty.
    const r = await boot({ indexedDB: b.indexedDB, from: first.bg, hash: b.hash, keepSnapshots: true, session: {} });
    await resumeHeld(r);
    assert.equal((await send(r, "go on")).ok, true);
    assert.equal(notesOf(r.bodies().at(-1)).filter((n) => n.includes("the browser restarted")).length, 1);
});

test("restart, then an eviction in the same browser session with a tab holding id 7: the run stays held with no tab", T, async () => {
    const b = await liveAtRestart();
    const r = await afterRestart(b);
    assert.ok(await until(() => isNoTabSnap(r.bg.localStore[`ml_bgrun_${r.hash}`])), "the held snapshot is stored with no tab");
    const again = await boot({ indexedDB: b.indexedDB, from: r.bg, hash: b.hash, keepSnapshots: true, session: structuredClone(r.bg.sessionStore), extraTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "Seven" }] });
    const calls = again.bodies().length;
    await pageLoadsOn7(again, SITE_URL);
    assert.equal(again.bodies().length, calls, "no model call");
    assert.deepEqual(again.bg.tabMessages.filter(([t, m]) => t === 7 && (m?.type === "ADOPT_RUN_NOW" || m?.type === "RUN_TOOL_IN_PAGE")), [], "nothing of the run reached tab 7");
});

test("restart: a saved run already held with no tab when the browser restarted is resumed with the ordinary no-tab note, not the restart one", T, async () => {
    // Cut after its first step, so its saved history exists (one cut before has none to resume from).
    const b = await liveAtRestart({ detached: true });
    const r = await afterRestart(b);
    assert.ok(!r.bg.localStore[`ml_bgrun_${r.hash}`]?.restarted, "not marked restarted");
    await resumeHeld(r);
    assert.equal((await send(r, "go on")).ok, true);
    const notes = notesOf(r.bodies().at(-1));
    assert.ok(notes.every((n) => !n.includes("the browser restarted")), JSON.stringify(notes));
});

test("an eviction, the mark present, of an unsaved run (no row lists it): its snapshot is kept and it is re-adopted on its tab", T, async () => {
    const b = await liveAtRestart({ keep: false });
    const r = await afterRestart(b, { mark: true, tab7: SITE_URL, listed: false });
    for (let i = 0; i < 200; i++) await tick();
    assert.ok(r.bg.localStore[`ml_bgrun_${r.hash}`], "the snapshot is kept");
    await pageLoadsOn7(r, SITE_URL);
    assert.ok(await until(() => r.bodies().length >= 1), "the re-adopted run calls the model");
});

test("restart: resumed onto a tab with no stored history (cut before its first step), the chat page is told there is none, and the run stays held with no tab", T, async () => {
    const b = await liveAtRestart({ holdAt: 0 });
    const r = await afterRestart(b);
    const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "tab", tabId: 8 } });
    assert.deepEqual(res, { ok: false, error: { code: "not-found", message: "this browser kept no history for that session" } });
    for (let i = 0; i < 200; i++) await tick();
    assert.equal(r.bodies().length, 0, "no model call");
    assert.equal(r.bg.localStore[`ml_bgrun_${r.hash}`]?.tabId, -1, "still held with no tab");
    assert.equal(r.bg.localStore[`ml_bgrun_${r.hash}`]?.restarted, true, "and still held since the restart, for a resume with no tab");
});

test("restart: an unsaved run's snapshot (a page's run, no row) is deleted at the worker's start, with a housekeeping record", T, async () => {
    const b = await liveAtRestart({ keep: false });
    const r = await afterRestart(b, { listed: false });
    assert.ok(await until(() => !r.bg.localStore[`ml_bgrun_${r.hash}`]), "the snapshot is deleted");
    assert.ok(!r.bg.context.__mlRunStateForTest().bgRuns.includes(r.hash), "and the worker holds it in memory no longer");
    // The housekeeping log as its panel reads it (DUMP_HOUSEKEEPING flushes what is buffered).
    const { data } = await r.bg.send({ type: "DUMP_HOUSEKEEPING", payload: {} }, { url: "chrome-extension://test/sidebar/devtools.html" });
    const rec = data.find((e) => e.subsystem === "run-state" && e.kind === "drop" && e.key === r.hash);
    assert.ok(rec, JSON.stringify(data));
    assert.equal(rec.reason, "restarted");
});

test("an eviction, the mark present: the run is re-adopted on its own tab and resumed, as before", T, async () => {
    const b = await liveAtRestart();
    const r = await afterRestart(b, { mark: true, tab7: SITE_URL });
    await pageLoadsOn7(r, SITE_URL);
    assert.ok(await until(() => r.bodies().length >= 1), "the re-adopted run calls the model");
});

test("restart: a failed storage.session read is a new browser session: the saved run's row drops tab 7 though a tab holds id 7, and the run is not re-adopted", T, async () => {
    const b = await liveAtRestart();
    const fails = { get: (keys) => JSON.stringify(keys ?? null).includes("ml_sessions_browser_seen") };
    const r = await afterRestart(b, { mark: true, tab7: SITE_URL, sessionFails: fails });
    assert.equal(r.rows().get(r.hash)?.page?.tabId, undefined, JSON.stringify(r.rows().get(r.hash)));
    const calls = r.bodies().length;
    await pageLoadsOn7(r, SITE_URL);
    assert.equal(r.bodies().length, calls, "no model call");
});

test("restart: a failed write of the mark: the next worker reads a new browser session again, never \"seen\"", T, async () => {
    const b = await liveAtRestart();
    const fails = { set: (obj) => "ml_sessions_browser_seen" in (obj ?? {}) };
    const first = await afterRestart(b, { sessionFails: fails });
    assert.ok(!("ml_sessions_browser_seen" in first.bg.sessionStore), "the mark was never written");
    // The same browser session, the worker evicted: it finds no mark, so the run is still bound to no tab.
    const again = await boot({ indexedDB: b.indexedDB, from: first.bg, hash: b.hash, keepSnapshots: true, session: structuredClone(first.bg.sessionStore), extraTabs: [{ id: 7, windowId: 3, active: false, url: SITE_URL, title: "Seven" }] });
    const calls = again.bodies().length;
    await pageLoadsOn7(again, SITE_URL);
    assert.equal(again.bodies().length, calls, "not re-adopted");
    assert.equal(again.rows().get(b.hash)?.page?.tabId, undefined);
});

// --- privacy mode: a resumed session's last page, covered, reads as no page (PRIVACY_MODE.md, gate 6) ---

const { createHash } = require("node:crypto");
const SALT = "a".repeat(64);
/** The switch's hash of `url` under {@link SALT} (sw-privacy.ts `urlHash`). */
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");

/** A saved session on tab 7 whose turn ended, the browser restarted, and `privacy` the stored switch (with its salt). */
async function restartedCovered(privacy) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const first = await run({ first: [], indexedDB, keep: true });
    assert.ok(await until(() => !first.live() && first.bodies().length >= 1), "the first turn settles");
    assert.ok(await storedRow(indexedDB, first.hash), "the session is in the store");
    if (privacy) Object.assign(first.bg.localStore, { privacyMode: privacy, privacyModeSalt: SALT });
    return boot({ indexedDB, from: first.bg, hash: first.hash });
}

test("privacy: a session resumed with no tab whose last page privacy mode covers is told of no page by its URL; an uncovered one still is", T, async () => {
    for (const [label, privacy, covered] of [
        ["covered (\"this tab\", pending after the restart)", { all: false, tabs: [7], urls: { 7: hashOf(SITE_URL) }, pending: [] }, true],
        ["another page covered", { all: false, tabs: [7], urls: { 7: hashOf(OTHER_URL) }, pending: [] }, false],
        ["off", undefined, false],
    ]) {
        const r = await restartedCovered(privacy);
        const res = await r.command({ type: "session.resume", session: session(r.hash), target: { kind: "detached" } });
        assert.equal(res.ok, true, `${label}: ${JSON.stringify(res)}`);
        r.port.send({ type: "cmd", id: 1, command: { type: "session.send", session: session(r.hash), text: "go on" } });
        assert.ok(await until(() => r.bodies().length >= 1 && !r.live()), `${label}: the turn runs`);
        const note = noteOf(r.bodies().at(-1));
        assert.ok(note.startsWith(covered ? "[this session was resumed with no tab: the tab it ran on is not open." : `[this session was resumed with no tab: the tab it ran on (${SITE_URL}) is not open.`), `${label}: ${note}`);
        if (covered) assert.ok(!note.includes("site.example"), `${label}: ${note}`);
    }
});

test("privacy: a run from before the browser restarted, its last page covered: the restart note names no page; uncovered, it names it", T, async () => {
    for (const [label, privacy, covered] of [
        ["covered (\"this tab\", pending after the restart)", { all: false, tabs: [7], urls: { 7: hashOf(SITE_URL) }, pending: [] }, true],
        ["another page covered", { all: false, tabs: [7], urls: { 7: hashOf(OTHER_URL) }, pending: [] }, false],
    ]) {
        const b = await liveAtRestart();
        Object.assign(b.old.bg.localStore, { privacyMode: privacy, privacyModeSalt: SALT });
        const r = await afterRestart(b);
        await resumeHeld(r);   // the chat page's first message to it: resume with no tab, then send (`resumesOnSend`)
        const res = await send(r, "go on");
        assert.equal(res.ok, true, `${label}: ${JSON.stringify(res)}`);
        const notes = notesOf(r.bodies().at(-1));
        assert.equal(notes.length, 1, `${label}: ${JSON.stringify(notes)}`);
        assert.ok(notes[0].startsWith(covered ? "[this session was resumed with no tab: the browser restarted after it ran on a tab. " : RESTART_HEAD), `${label}: ${notes[0]}`);
        if (covered) assert.ok(!notes[0].includes("site.example"), `${label}: ${notes[0]}`);
    }
});

// --- privacy mode: the page a run left, or has with no tab, reads as none when covered (PRIVACY_MODE.md, gate 6) ---

/** "This tab" on tab 7, set after the run's first turn as the person's switch would: stored, and storage.onChanged fires. */
async function cover7(r) {
    await r.bg.context.chrome.storage.local.set({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    // The worker hashes the newly covered tab's URL (privacyTabFill); wait for that write.
    assert.ok(await until(() => /^[0-9a-f]{64}$/.test(r.bg.localStore.privacyMode?.urls?.[7] ?? "")), "tab 7's URL is hashed");
}
/** The texts the model was sent after `from` that name the covered page. */
const namesSite = (r, from) => r.bodies().slice(from).map((b) => readText(b)).filter((t) => t.includes("site.example"));
/** The requests the worker made to the covered page's origin. */
const siteRequests = (r) => r.bg.calls.filter((c) => /^https?:\/\/site\.example\//.test(c.url)).map((c) => c.url);
/**
 * Sends a message whose turn's fetch_url asks (a run with no tab is on no page, so the page it was on is not free):
 * nothing reaches site.example before the card, which is then approved the chat page's way, and the turn ends.
 * @param calls the request count before the send, for the "nothing before the card" check
 */
async function sendAsked(r, text, id, calls) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    const answer = r.port.messages.find((m) => m.type === "result" && m.id === id).result;
    if (!answer.ok) return answer;
    if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
    assert.ok(await until(() => cards(r, "fetch_url").length > 0), "the fetch asks");
    assert.deepEqual([...siteRequests({ bg: { calls: r.bg.calls.slice(calls) } })], [], "nothing reached the stored page's site before the card was answered");
    await answerCard(r, "fetch_url", "approve", id + 1000);
    assert.ok(await until(() => !r.live()), "the turn it started ends");
    return answer;
}
/** A relative fetch_url, which only a page could resolve. */
const relFetch = { name: "fetch_url", args: { url: "/secret" } };

test("privacy: detached from a covered tab, the detach note names no page; uncovered, it names it", T, async () => {
    for (const covered of [true, false]) {
        const r = await run({ first: [] });
        assert.ok(await until(() => r.turns() >= 1 && !r.live()));
        if (covered) await cover7(r);
        const from = r.bodies().length;
        await detach(r);
        await send(r, "go on");
        const notes = detachedNotes(r.bodies().at(-1));
        assert.equal(notes.length, 1, `${covered}: ${JSON.stringify(notes)}`);
        if (covered) {
            assert.match(notes[0].content, /^\[the person detached this run from its tab: it has no tab now\./);
            assert.deepEqual(namesSite(r, from), [], "nothing the model was sent names the covered page");
        } else assert.match(notes[0].content, /^\[the person detached this run from its tab \(https:\/\/site\.example\/page\)/);
    }
});

test("privacy: moved off a covered tab to tab 8, the moved note names no page it left; uncovered, it names it", T, async () => {
    for (const covered of [true, false]) {
        const r = await run({ first: [] });
        assert.ok(await until(() => r.turns() >= 1 && !r.live()));
        if (covered) await cover7(r);
        const from = r.bodies().length;
        assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
        // The next turn from the HUD on tab 8 (the chat page's send after a move between open tabs is the row PR's).
        await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => r.bodies().length > from && !r.live()));
        const moved = (r.bodies().at(-1)?.messages ?? []).filter((m) => m.role === "system" && /moved this run/.test(String(m.content)));
        assert.equal(moved.length, 1, `${covered}: ${JSON.stringify(moved)}`);
        assert.match(moved[0].content, covered ? /^\[the person moved this run from a tab to the tab at https:\/\/other\.example\/doc;/ : /from the tab at https:\/\/site\.example\/page to the tab at https:\/\/other\.example\/doc;/);
        if (covered) assert.deepEqual(namesSite(r, from), []);
    }
});

test("privacy: the run's tab is not covered, and the page it is recorded at is held under another tab: the moved and the detach note name no page; another page held, both name it", T, async () => {
    for (const [held, url] of [[true, SITE_URL], [false, UNRELATED_URL]]) for (const how of ["moved", "detached"]) {
        const r = await run({ first: [] });
        assert.ok(await until(() => r.turns() >= 1 && !r.live()));
        await r.bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [99], urls: { 99: hashOf(url) }, pending: [] } });
        const from = r.bodies().length;
        if (how === "moved") {
            assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
            await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
            assert.ok(await until(() => r.bodies().length > from && !r.live()));
        } else { await detach(r); await send(r, "go on"); }
        const note = (r.bodies().at(-1)?.messages ?? []).filter((m) => m.role === "system" && /moved this run|the person detached this run/.test(String(m.content)));
        assert.equal(note.length, 1, `${how}, ${held}: ${JSON.stringify(note)}`);
        assert.equal(note[0].content.includes("site.example"), !held, `${how}, ${held}: ${note[0].content}`);
        if (held) assert.deepEqual(namesSite(r, from), [], how);
    }
});

test("privacy: detached from a covered tab, then moved to tab 8, the moved note names no page it left; on but not covering it, it names it", T, async () => {
    for (const covered of [true, false]) {
        const r = await run({ first: [] });
        assert.ok(await until(() => r.turns() >= 1 && !r.live()));
        // Uncovered, the switch is still on (a pending hash of another page), so the answer comes from the move's own fill.
        if (covered) await cover7(r);
        else await r.bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [], urls: {}, pending: [hashOf(UNRELATED_URL)] } });
        assert.deepEqual(await detach(r), { data: true });
        const from = r.bodies().length;
        // From no tab, the page it left is its stored URL, judged by its hash (move-run.ts `warmRunCover`, `shownUrl`).
        assert.deepEqual(await r.bg.send({ type: "MOVE_RUN", payload: { runId: r.hash } }, hudOn(8)), { data: true });
        await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => r.bodies().length > from && !r.live()));
        const moved = (r.bodies().at(-1)?.messages ?? []).filter((m) => m.role === "system" && /moved this run/.test(String(m.content)));
        assert.equal(moved.length, 1, `${covered}: ${JSON.stringify(moved)}`);
        assert.match(moved[0].content, covered ? /^\[the person moved this run from a tab to the tab at https:\/\/other\.example\/doc;/ : /from the tab at https:\/\/site\.example\/page to the tab at https:\/\/other\.example\/doc;/);
        if (covered) assert.deepEqual(namesSite(r, from), []);
    }
});

test("privacy: detached from a covered tab, a relative fetch_url is refused as having no page: no request leaves for the covered page, and the text names none", T, async () => {
    const r = await run({ first: [] });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await cover7(r);
    await detach(r);
    const from = r.bodies().length, calls = r.bg.calls.length;
    r.script.push(relFetch);
    r.port.send({ type: "cmd", id: 70, command: { type: "session.send", session: session(r.hash), text: "go on" } });
    // With no page, "/secret" is on no page's origin, so the call asks the person as any fetch would; the card names none.
    const card = await answerCard(r, "fetch_url", "approve");
    assert.ok(!JSON.stringify(card).includes("site.example"), JSON.stringify(card));
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.deepEqual(siteRequests({ bg: { calls: r.bg.calls.slice(calls) } }), [], "no request for the resolved URL: " + JSON.stringify({ calls: r.bg.calls.slice(calls).map((c) => c.url), results: toolResults(r.bodies().at(-1)), priv: r.bg.localStore.privacyMode }));
    const results = toolResults(r.bodies().at(-1));
    assert.ok(results.some((t) => t.includes('"/secret" is a relative URL, and this call has no page to resolve it against. Give the full URL')), JSON.stringify(results));
    assert.deepEqual(namesSite(r, from), []);
});

test("privacy: detached from a covered tab, a person's allow policy for the covered site does not judge a relative fetch_url: it still asks", T, async () => {
    const r = await run({ first: [] });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    // The worker reads the saved policies once at load and replaces its list: let that land before adding one.
    for (let i = 0; i < 40; i++) await new Promise((res) => setTimeout(res, 0));
    const added = await r.bg.send({ type: "POLICIES", payload: { op: "add", effect: "allow", source: '(c) => c.host === "site.example"', label: "Read site.example" } }, { url: "chrome-extension://test/sidebar.html" });
    assert.ok(!added?.error, JSON.stringify(added));
    await cover7(r);
    await detach(r);
    const from = r.bodies().length;
    r.script.push(relFetch);
    r.port.send({ type: "cmd", id: 70, command: { type: "session.send", session: session(r.hash), text: "go on" } });
    // Judged against the covered page, "/secret" would be site.example's and the allow would skip the card.
    const card = await answerCard(r, "fetch_url", "approve");
    assert.ok(!JSON.stringify(card).includes("site.example"), JSON.stringify(card));
    assert.ok(await until(() => !r.live()), "the turn ends");
    const log = (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "policy");
    assert.ok(!JSON.stringify(log).includes("site.example"), JSON.stringify(log));
    assert.deepEqual(namesSite(r, from), []);
});

test("privacy off: a detached run's relative fetch_url resolves against its stored page as on main, and is fetched only once its card is approved, the first call after a cold worker too", T, async () => {
    for (const evict of [false, true]) {
        // A session resumed after an eviction is a saved one.
        const { IDBFactory } = require("fake-indexeddb");
        const r = await run({ first: [], ...(evict ? { indexedDB: new IDBFactory(), keep: true } : {}) });
        assert.ok(await until(() => r.turns() >= 1 && !r.live()));
        await detach(r);
        if (evict) {
            await r.bg.context.__mlEvictForTest();
            // A run held with no tab after an eviction is resumed with no tab before its first send, as the chat page does.
            r.port.send({ type: "cmd", id: 71, command: { type: "session.resume", session: session(r.hash), target: { kind: "detached" } } });
            assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 71)), "the resume is answered");
        }
        const calls = r.bg.calls.length;
        r.script.push(relFetch);
        const sent = await sendAsked(r, "go on", 72, calls);
        assert.equal(sent.ok, true, JSON.stringify({ evict, sent, resumed: r.port.messages.find((m) => m.type === "result" && m.id === 71)?.result }));
        assert.deepEqual(siteRequests({ bg: { calls: r.bg.calls.slice(calls) } }), ["https://site.example/secret"], `evict=${evict}: the relative URL resolved against the stored page and was fetched`);
    }
});

test("UPGRADE: a session saved with no tab and a stored page, resumed by a worker that restarted (as on an update), asks before it fetches that page's origin", T, async () => {
    // What the old code left: the saved session (its payload's pageUrl) and the tab's grants, which lived in the worker's
    // memory only (sw-consent.ts, lost on eviction), so an update never carries one into the new code.
    const { IDBFactory } = require("fake-indexeddb");
    const r = await run({ first: [], indexedDB: new IDBFactory(), keep: true });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    await detach(r);
    await r.bg.context.__mlEvictForTest();
    r.port.send({ type: "cmd", id: 81, command: { type: "session.resume", session: session(r.hash), target: { kind: "detached" } } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 81)), "the resume is answered");
    const calls = r.bg.calls.length;
    r.script.push({ name: "fetch_url", args: { url: "https://site.example/other" } });
    r.port.send({ type: "cmd", id: 82, command: { type: "session.send", session: session(r.hash), text: "go on" } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === 82)), "the send is answered");
    if (!r.port.messages.some((m) => m.type === "stream")) r.port.send({ type: "events", sub: 1, hash: r.hash });
    assert.ok(await until(() => cards(r, "fetch_url").length > 0), "the fetch of the stored page's origin asks");
    assert.deepEqual([...siteRequests({ bg: { calls: r.bg.calls.slice(calls) } })], [], "nothing reached it before the card");
    await answerCard(r, "fetch_url", "deny", 83);
    assert.ok(await until(() => !r.live()), "the turn ends");
    assert.deepEqual([...siteRequests({ bg: { calls: r.bg.calls.slice(calls) } })], [], "denied, nothing was fetched");
});

test("privacy on for another tab only: a detached run's relative fetch_url resolves against its stored page as on main, and is fetched only once its card is approved", T, async () => {
    const r = await run({ first: [] });
    assert.ok(await until(() => r.turns() >= 1 && !r.live()));
    // Tab 8 covered, not tab 7: the stored page is not covered, and must not read as none.
    await r.bg.context.chrome.storage.local.set({ privacyMode: { all: false, tabs: [8], urls: {}, pending: [] } });
    assert.ok(await until(() => /^[0-9a-f]{64}$/.test(r.bg.localStore.privacyMode?.urls?.[8] ?? "")), "tab 8's URL is hashed");
    await detach(r);
    const calls = r.bg.calls.length;
    r.script.push(relFetch);
    assert.equal((await sendAsked(r, "go on", 1, calls)).ok, true);
    assert.deepEqual(siteRequests({ bg: { calls: r.bg.calls.slice(calls) } }), ["https://site.example/secret"]);
});
