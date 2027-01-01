// Which `unavailable` answers the dedupe table remembers (src/session/send-dedupe.ts, src/session/session-commands.ts;
// docs/spec/DRAFTS.md G6 items 2 and 5): one given AFTER the command was handed on may have arrived, so a repeat under
// its key gets the same answer and the handler does not run again; one given BEFORE is forgotten and a retry runs.
// The table branches on where the answer was given, never on its code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import * as dedupeModule from "../src/session/send-dedupe.ts";
const { createSendDedupe } = dedupeModule;
/** Was this answer given after the command was handed on (the internal mark)? Absent before the repair: reads false. */
const wasHandedOn = (r) => dedupeModule.wasHandedOn?.(r) ?? false;
import { TurnUnreadable } from "../src/secret-registry.ts";

const TAB = 7;
const HASH = "aaaa0001";
const HUB = { via: "hub", principal: "ab".repeat(32) };
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });

/** A store over one in-memory value, as `chrome.storage.session` would hold it (structured clone on each side). */
function memStore() {
    let v;
    return { get: async () => (v === undefined ? undefined : structuredClone(v)), set: async (t) => { v = structuredClone(t); } };
}

/** The real command handler over a fresh index, its dependencies the ones a path needs, wrapped by the dedupe table. */
function world(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    // A page-hosted run on TAB, not running: a send goes to the page.
    index.ingest(ev(HASH, "agent", { task: "t", model: "m", maxSteps: 3, config: null }), { tabId: TAB, trusted: false });
    index.ingest(ev(HASH, "agent-result", { summary: "ok", steps: 1, hitCap: false }), { tabId: TAB, trusted: false });
    index.markSaved(HASH);
    const deps = {
        runtime: "local", index,
        getTab: async (id) => (id === TAB ? { tabId: TAB, url: "https://a.example/", title: "A", active: true, windowId: 1 } : null),
        toPage: async () => "turn",
        steer: async () => false,
        hostsChat: () => false,
        startChat: async () => "beef0001",
        sendChat: async () => "turn",
        startAgent: async () => ({ outcome: "started", hash: "ab120001" }),
        startDetached: async () => ({ outcome: "started", hash: "ab120002" }),
        keepSession: () => {},
        history: async () => ({ kind: "agent", messages: [], payload: { runId: HASH, task: "t", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5 } }),
        adoptSession: async () => "adopted",
        noteResumed: () => {},
        startPage: () => "https://start.example/",
        now: () => 42,
        ...over,
    };
    const handler = createCommandHandler(deps);
    const dedupe = createSendDedupe(memStore());
    let runs = 0;
    /** One command through the table, as the worker's runCommand sends it; counts the handler's runs. */
    const send = (command) => dedupe(command, HUB, () => { runs++; return handler(command, HUB); });
    return { index, deps, handler, send, runs: () => runs };
}
const code = (r) => (r.ok ? "ok" : r.error.code);
const keyed = (c, key = "K1") => ({ ...c, idempotencyKey: key });
const SEND = { type: "session.send", session: { runtime: "local", hash: HASH }, text: "x" };
const AGENT_TAB = { type: "agent.start", runtime: "local", task: "go", target: { kind: "tab", tabId: TAB } };
const AGENT_DETACHED = { type: "agent.start", runtime: "local", task: "go", target: { kind: "detached" } };
const CHAT = { type: "chat.start", runtime: "local", text: "hi" };

/** A run restored from disk (an eviction): its row names an open tab, and the worker does not hold it. */
const SEND_STORED = { ...SEND, session: { runtime: "local", hash: "eeee0005" } };
const STORED = {
    history: async () => ({ kind: "agent", payload: { task: "t", pageUrl: "https://ran.example/" }, messages: [] }),
    getTab: async () => ({ id: TAB, url: "https://ran.example/" }),
};
const storedOnTab = (w) => w.index.restore([{ count: 1, summary: { id: { runtime: "local", hash: "eeee0005" }, kind: "agent", status: "done", saved: true, task: "t", lastTs: 1, page: { url: "https://ran.example/", tabId: TAB } } }]);

/**
 * Every `unavailable` a deduped command (session.send, agent.start, chat.start) can be answered with, each driven to,
 * and whether it was given after the command was handed on. `src` is the second argument of its `fail("unavailable",
 * …)` in session-commands.ts, so a new one that is not classed here fails the census row below.
 */
const DEDUPED_UNAVAILABLE = [
    { name: "session.send: the tab it ran on is closed", handedOn: false, src: "TAB_CLOSED",
      command: SEND, setup: (w) => w.index.pageGone(TAB, { closed: true }) },
    { name: "session.send: the open tab its restored row names is on another site, on a runtime that holds no run without a tab", handedOn: false, src: "TAB_MOVED",
      command: SEND_STORED, setup: storedOnTab, over: { ...STORED, getTab: async () => ({ id: TAB, url: "https://moved.example/" }), resumeDetached: undefined } },
    { name: "session.send: the open tab its restored row names did not answer", handedOn: false, src: `"that page did not answer; it may still be loading"`,
      command: SEND_STORED, setup: storedOnTab, over: { ...STORED, adoptSession: async () => "no-answer" } },
    { name: "session.send: the open tab its restored row names is not reachable", handedOn: false, src: `"that page is not reachable; the extension may not run there"`,
      command: SEND_STORED, setup: storedOnTab, over: { ...STORED, adoptSession: async () => { throw new Error("no receiver"); } } },
    { name: "session.send: the page did not answer", handedOn: true, src: `"the page this session runs on did not answer; it may still be loading"`,
      command: SEND, over: { toPage: async () => "no-answer" } },
    { name: "session.send: handing it to the page threw", handedOn: true, src: `"the page this session ran on is not reachable (reloaded, or the extension cannot run there)"`,
      command: SEND, over: { toPage: async () => { throw new Error("The message port closed before a response was received."); } } },
    { name: "session.send: the secret store was unreadable at the page hand-off", handedOn: false, src: "e.message",
      command: SEND, over: { toPage: async () => { throw new TurnUnreadable(true); } } },
    { name: "session.send: the secret store was unreadable for a chat this worker hosts", handedOn: false, src: "err.message", srcAt: 1,
      command: SEND, over: { hostsChat: () => true, sendChat: async () => { throw new TurnUnreadable(true); } } },
    { name: "session.send: the secret store was unreadable for a steer", handedOn: false, src: "err.message", srcAt: 2,
      command: { ...SEND, session: { runtime: "local", hash: "cccc0003" } },
      setup: (w) => w.index.ingest(ev("cccc0003", "agent", { task: "t", model: "m", maxSteps: 3, config: null }), { tabId: TAB, trusted: true }),
      over: { steer: async () => { throw new TurnUnreadable(true); } } },
    { name: "session.send: the saved sessions could not be read, and this worker does not hold the session", handedOn: false, src: "SESSIONS_UNREAD",
      command: { ...SEND, session: { runtime: "local", hash: "dddd0004" } }, setup: (w) => { w.index.savedUnread = true; } },
    { name: "agent.start on a tab: the page did not answer", handedOn: true, src: `"the page did not answer; it may still be loading, or the extension cannot run there"`,
      command: AGENT_TAB, over: { startAgent: async () => ({ outcome: "no-answer" }) } },
    { name: "agent.start with no tab: no answer", handedOn: true, src: `"the page did not answer; it may still be loading, or the extension cannot run there"`,
      command: AGENT_DETACHED, over: { startDetached: async () => ({ outcome: "no-answer" }) } },
    { name: "chat.start: the secret store was unreadable", handedOn: false, src: "err.message", srcAt: 0,
      command: CHAT, over: { startChat: async () => { throw new TurnUnreadable(true); } } },
];

/**
 * The third class: `unavailable` answers of commands that are not deduped, one entry per site, so the census is total.
 * Their answers carry no mark, since nothing would read it.
 */
const NOT_DEDUPED_UNAVAILABLE = [
    `"this session's run has no tab"`,                                         // page.highlight, tab.screenshot
    `"the session's files could not be read"`, `"the session's files could not be read"`,   // files.list
    "THUMB_SENTENCE.unavailable", "THUMB_SENTENCE.unavailable",               // files.thumb
    "PREVIEW_SENTENCE.unavailable", "PREVIEW_SENTENCE.unavailable",           // files.preview of a shelf file
    "MOUNT_SENTENCE.unavailable", "MOUNT_SENTENCE.unavailable",               // files.list of a mount
    "THUMB_SENTENCE.unavailable", "THUMB_SENTENCE.unavailable",               // files.thumbnail of a mount
    "PREVIEW_SENTENCE.unavailable", "PREVIEW_SENTENCE.unavailable",           // files.preview of a mount
    "MANAGE_SENTENCE.unavailable", "MANAGE_SENTENCE.unavailable",             // files.delete, files.rename
    "READ_SENTENCE.unavailable",                                              // files.read
];

// --- an unavailable after the hand-off is remembered; one before it is forgotten ---

test("every unavailable a deduped command can be answered with is classed: after the hand-off the repeat is answered and the handler does not run; before it the retry runs", async () => {
    for (const row of DEDUPED_UNAVAILABLE) {
        const w = world(row.over);
        row.setup?.(w);
        const first = await w.send(keyed(row.command));
        assert.equal(code(first), "unavailable", `${row.name}: the path is reached`);
        const again = await w.send(keyed(row.command));
        if (row.handedOn) {
            assert.equal(w.runs(), 1, `${row.name}: the repeat does not run the handler`);
            assert.deepEqual(again, first, `${row.name}: the repeat gets the first answer`);
        } else {
            assert.equal(w.runs(), 2, `${row.name}: the retry runs, since nothing was handed on`);
        }
    }
});

test("census: the sites above are exactly the fail(\"unavailable\", …) sites in session-commands.ts, so a new one cannot go unclassed", () => {
    const src = readFileSync(new URL("../src/session/session-commands.ts", import.meta.url), "utf8");
    const found = [...src.matchAll(/fail\("unavailable",\s*("(?:[^"\\]|\\.)*"|[\w.]+)\s*\)/g)].map((m) => m[1]);
    // One site per distinct (src, srcAt): two rows that drive the same line (agent.start on a tab, and with none) are one site.
    const deduped = [...new Map(DEDUPED_UNAVAILABLE.map((r) => [`${r.src}#${r.srcAt ?? 0}`, r.src])).values()];
    assert.deepEqual(found.slice().sort(), [...deduped, ...NOT_DEDUPED_UNAVAILABLE].sort());
});

// --- reviews-3's five sites: the first try gives the post-send answer ---

test("the page did not answer a session.send: the first try is unavailable, the repeat gets it and does not run the handler", async () => {
    let delivered = 0;
    const w = world({ toPage: async () => { delivered++; return "no-answer"; } });
    const first = await w.send(keyed(SEND));
    assert.deepEqual(first, { ok: false, error: { code: "unavailable", message: "the page this session runs on did not answer; it may still be loading" } });
    assert.deepEqual(await w.send(keyed(SEND)), first);
    assert.equal(delivered, 1, "handed to the page once");
});

test("handing a session.send to the page threw (not a missing receiver): the repeat gets the answer and does not run the handler", async () => {
    let delivered = 0;
    const w = world({ toPage: async () => { delivered++; throw new Error("The message port closed before a response was received."); } });
    const first = await w.send(keyed(SEND));
    assert.equal(code(first), "unavailable");
    assert.deepEqual(await w.send(keyed(SEND)), first);
    assert.equal(delivered, 1);
});

test("agent.start's page did not answer (the run may have started): the repeat gets the answer and starts nothing", async () => {
    let started = 0;
    const w = world({ startAgent: async () => { started++; return { outcome: "no-answer" }; } });
    const first = await w.send(keyed(AGENT_TAB));
    assert.equal(code(first), "unavailable");
    assert.deepEqual(await w.send(keyed(AGENT_TAB)), first);
    assert.equal(started, 1);
});

test("a throw inside the hand-off before the send (the tab gone while its origin is read) is counted as handed on: the repeat gets the remembered unavailable, a new key runs", async () => {
    // The limit DRAFTS.md G6 item 2 states: viaPage's catch-all cannot tell a throw before the send from one after it,
    // so it takes the safe side. The cost is one retry under a new key; the person's Send again keeps the old one.
    let tried = 0;
    const w = world({ toPage: async () => { tried++; throw new Error("No tab with id: 7."); } });
    const first = await w.send(keyed(SEND));
    assert.equal(code(first), "unavailable");
    assert.deepEqual(await w.send(keyed(SEND)), first, "the repeat under the same key gets the remembered answer");
    assert.equal(tried, 1, "and does not run the hand-off again");
    await w.send(keyed(SEND, "K2"));
    assert.equal(tried, 2, "a new send under a new key runs");
});

test("session.resume is not deduped, so its answers carry no mark", async () => {
    const resume = { type: "session.resume", session: { runtime: "local", hash: HASH }, target: { kind: "tab", tabId: TAB } };
    const thrown = await world({ adoptSession: async () => { throw new Error("The message port closed before a response was received."); } }).handler(resume, HUB);
    const silent = await world({ adoptSession: async () => "no-answer" }).handler(resume, HUB);
    assert.deepEqual([code(thrown), code(silent)], ["unavailable", "unavailable"], "positive control: both paths are reached");
    assert.deepEqual([wasHandedOn(thrown), wasHandedOn(silent)], [false, false]);
});

test("the mark is not on the wire: a handed-on answer is the plain contract shape, and its JSON names nothing more", async () => {
    const w = world({ toPage: async () => "no-answer" });
    const r = await w.handler(SEND, HUB);
    assert.equal(wasHandedOn(r), true);
    assert.deepEqual(Object.keys(r).sort(), ["error", "ok"]);
    assert.deepEqual(Object.keys(r.error).sort(), ["code", "message"]);
    assert.deepEqual(JSON.parse(JSON.stringify(r)), r);
    assert.equal(wasHandedOn(JSON.parse(JSON.stringify(r))), false, "a copy (the wire, storage) carries no mark");
});
