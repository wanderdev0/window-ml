// open-at-file-worker.test.mjs — the worker's half of opening the chat page at a file (src/sw/sw-open-chat.ts), beside the
// red-team rows (redteam-open-at-file.test.mjs): a worker still loading its saved sessions, and which port is the chat page's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const { loadBackground } = require("./helpers");

const CHAT = "chrome-extension://test/chat.html";
const CARD = { url: "chrome-extension://test/sidebar.html", tab: { id: 9 }, frameId: 3 };
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
globalThis.chrome = { runtime: { getURL: (p) => `chrome-extension://test/${p}` } };
const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");
const { attachChatPort, chatFileOf, holdChatFile } = await import("../src/sw/sw-open-chat.ts");

// --- a click that reaches a worker still loading its saved sessions ---

test("a click on a worker that has not loaded its sessions yet waits for them: a saved session opens, an unlisted one is refused", { timeout: 20000 }, async () => {
    const seed = new SessionStore(indexedDbBackend());
    await seed.restoreSession({ id: { runtime: "local", hash: "saved001" }, kind: "agent", status: "done", task: "t", createdTs: 1, lastTs: Date.now(), pendingApprovals: 0, saved: true }, [], null, Date.now());
    const bg = loadBackground({ indexedDB: globalThis.indexedDB });
    const list = bg.connect("ml-sessions", { url: "chrome-extension://test/panel.html" });
    list.send({ type: "sessions" });
    const open = (hash) => bg.send({ type: "OPEN_CHAT_PAGE", payload: { file: { hash, path: "agent/a.txt" } } }, CARD);
    const saved = open("saved001"), unlisted = open("zzzz9999");
    const first = list.messages.find((m) => m.type === "index");
    assert.equal(first?.update.sessions.length, 0, "the fixture: nothing is loaded when the clicks arrive");
    assert.equal((await saved).data, true);
    assert.equal((await unlisted).error, "refused");
    assert.deepEqual(bg.tabsCreated.map((t) => t.url), [`${CHAT}#/s/local:saved001`]);
});

// --- which port is the chat page's own ---

/** A port from `sender` that records what it is sent; `throws` makes every send fail, as on a port already gone. */
function port(sender, throws = false) {
    const sent = [];
    return { sent, sender, onDisconnect: { addListener() {} }, postMessage: (m) => { if (throws) throw new Error("disconnected"); sent.push(m); } };
}
const FILE = { hash: "aaaa0001", path: "agent/a.txt" };
const FRAME = { type: "file", ...FILE };

test("another extension page as the tab's top document gets nothing, and the chat page after it does", () => {
    holdChatFile(101, FILE);
    for (const url of ["chrome-extension://test/sidebar.html", "chrome-extension://test/chat.html.html", "chrome-extension://test/x/chat.html"]) {
        const other = port({ url, tab: { id: 101 }, frameId: 0 });
        attachChatPort(other);
        assert.deepEqual(other.sent, [], url);
    }
    const chat = port({ url: `${CHAT}#/s/local:aaaa0001`, tab: { id: 101 }, frameId: 0 });
    attachChatPort(chat);
    assert.deepEqual(chat.sent, [FRAME]);
});

test("the chat page in a frame of the tab gets nothing, held before or after it attached; the top document does", () => {
    const framed = port({ url: CHAT, tab: { id: 102 }, frameId: 4 });
    attachChatPort(framed);
    holdChatFile(102, FILE);
    const later = port({ url: CHAT, tab: { id: 102 }, frameId: 5 });
    attachChatPort(later);
    assert.deepEqual([framed.sent, later.sent], [[], []]);
    const top = port({ url: CHAT, tab: { id: 102 }, frameId: 0 });
    attachChatPort(top);
    assert.deepEqual(top.sent, [FRAME]);
});

test("a send that fails leaves the file held for the page's next port, which gets it once", () => {
    attachChatPort(port({ url: CHAT, tab: { id: 103 }, frameId: 0 }, true));
    holdChatFile(103, FILE);
    const next = port({ url: CHAT, tab: { id: 103 }, frameId: 0 }), third = port({ url: CHAT, tab: { id: 103 }, frameId: 0 });
    attachChatPort(next);
    attachChatPort(third);
    assert.deepEqual([next.sent, third.sent], [[FRAME], []]);
});

// --- the target's shape ---

test("a path of 4096 characters is taken and one more is refused; only the two fields are kept", () => {
    assert.deepEqual(chatFileOf({ hash: "h", path: "a".repeat(4096), url: "https://x.example/" }), { hash: "h", path: "a".repeat(4096) });
    assert.equal(chatFileOf({ hash: "h", path: "a".repeat(4097) }), null);
});
