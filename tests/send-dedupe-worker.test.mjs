// send-dedupe-worker.test.mjs — the dedupe table as the BUILT worker wires it (src/sw/sw-sessions.ts `runCommand`,
// docs/spec/DRAFTS.md G6 item 5): a keyed command sent twice runs once, and the table is kept in
// chrome.storage.session, never chrome.storage.local. The table's rules are send-dedupe.test.mjs's; these rows hold the
// wiring a unit test cannot see. The sessions port is the way in: it ends at the same `runCommand` the hub's
// `runSessionCommand` calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground, jsonResponse } = require("./helpers");

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await tick(); };
const config = { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai" };
const EXT = { url: "chrome-extension://test/chat.html" };

/** An extension page on the sessions port; `cmd` sends one command and waits for its answer. */
function openPage(bg) {
    const port = bg.connect("ml-sessions", EXT);
    let id = 0;
    const cmd = async (command) => {
        const my = ++id;
        port.send({ type: "cmd", id: my, command });
        for (let i = 0; i < 400; i++) { const r = port.messages.find((m) => m.type === "result" && m.id === my); if (r) return r.result; await tick(); }
        return null;
    };
    return { port, cmd };
}

// --- the worker's wiring: one run per key, the table in session storage ---

test("a keyed chat.start sent twice through the worker starts one chat, and the table is in storage.session, not storage.local", T, async () => {
    const bg = loadBackground({ config, onFetch: () => jsonResponse({ choices: [{ message: { content: "hello back" } }] }) });
    await settle();
    const page = openPage(bg);
    const command = { type: "chat.start", runtime: "local", text: "hello", idempotencyKey: "K-worker-1" };
    const first = await page.cmd(command);
    assert.equal(first?.ok, true, `positive control: the chat started, got ${JSON.stringify(first)}`);
    await settle();
    const again = await page.cmd(command);
    // Compared as JSON: the repeat is read back from storage, a copy made outside the worker's realm.
    assert.equal(JSON.stringify(again), JSON.stringify(first), "the repeat is answered with the first try's session");
    // Positive control: a new key is a new command, so the handler is reachable and makes a new session.
    const other = await page.cmd({ ...command, idempotencyKey: "K-worker-2" });
    assert.equal(other?.ok, true);
    assert.notEqual(other.data.session.hash, first.data.session.hash, "a new key starts a new chat");
    await settle();
    assert.ok(bg.sessionStore.ml_send_dedupe, `the table is in chrome.storage.session, which holds ${JSON.stringify(Object.keys(bg.sessionStore))}`);
    assert.equal("ml_send_dedupe" in bg.localStore, false, "and never in chrome.storage.local, which outlives the browser");
});
