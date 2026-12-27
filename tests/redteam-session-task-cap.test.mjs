// redteam-session-task-cap.test.mjs — a session list's task row (SessionSummary.task), cut at 280 characters as it
// is folded into the summary and masked only when the row leaves (session-index.ts, sw-scrub.ts forRow). The row a
// client on the sessions port, and the paired device's list beside it, is the same shownRow, so one read proves both.
//
// The property: no part of a registered value is in the row a list or a paired device gets, including when the 280
// cap falls inside the value. Every row keeps a positive control: a value whole inside the cap leaves the marker,
// so "sent nothing" and "sent the task unmarked" both fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground, pageKey } = require("./helpers");

// Generated, lowercase hex only, so the filler (uppercase X) and every marker are distinguishable from any part of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await tick(); };

const config = { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai" };
const REG = { ml_secret_registry: [{ name: NAME, value: VALUE }] };
const EXT = { url: "chrome-extension://test/chat.html" };
const tab = (id, url) => ({ tab: { id, url }, url });
const K = (hash) => pageKey("https://site.example", hash);

/** A value cut at 280: the first characters of the value end the fold's task. */
const splitTask = (filler = "X") => `${filler.repeat(280 - 6)}${VALUE} END`;
/** A positive control: the value whole inside the cap. */
const wholeTask = () => `${"X".repeat(100)}${VALUE} END`;

/** Whether a text holds any lowercase character: the value is lowercase only and everything else is uppercase. */
const hasPart = (text) => /[a-z]/.test(String(text ?? ""));

/** An extension page subscribed to the session index on the sessions port. */
function openPage(bg) {
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    return port;
}

/** Every row of `hash` the port has been sent, oldest first. */
function rowsOf(port, hash) {
    const want = K(hash);
    return port.messages
        .filter((m) => m.type === "index")
        .flatMap((m) => m.update.type === "snapshot" ? m.update.sessions : m.update.type === "upsert" ? [m.update.session] : [])
        .filter((s) => s.id?.hash === want);
}

/** Send one debug event from a tab on site.example and return the last row of its hash the port holds. */
async function rowAfter(bg, port, hash, event) {
    void bg.send({ type: "ML_DEBUG_EVENT", event }, tab(9, "https://site.example/"));
    await settle();
    const rows = rowsOf(port, hash);
    assert.ok(rows.length, `positive control: the session row was sent, got ${JSON.stringify(port.messages).slice(0, 400)}`);
    return rows.at(-1);
}

const agentEvent = (hash, task) => ({ kind: "agent", id: `${hash}-0`, ts: 1, save: false, session: { hash, turn: 0 }, task, model: "m", maxSteps: 5, config: null });

// --- the fold at the cap: an agent's task ---

// guards: a registered value the 280 cap divides leaves no part of it in the session row sent to a list or a paired device.
test("a session row whose agent task is cut inside a registered value holds no part of the value", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0060"));
    const row = await rowAfter(bg, port, "abcd0060", agentEvent("abcd0060", splitTask()));
    assert.ok(row.task.length > 0, "positive control: the folded task is in the row");
    assert.equal(hasPart(row.task), false, `a part of the registered value is in the row: ${JSON.stringify(row.task)}`);
});

// pin: an agent task whose registered value is whole inside the 280 carries the marker.
test("control: a session row whose agent task holds a registered value whole inside the cap carries the marker", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0061"));
    const row = await rowAfter(bg, port, "abcd0061", agentEvent("abcd0061", wholeTask()));
    assert.equal(hasPart(row.task), false, `the value is in the row: ${JSON.stringify(row.task)}`);
    assert.ok(row.task.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(row.task)}`);
});

// --- the fold at the cap: a run opened by agent-say ---

// guards: a registered value the 280 cap divides leaves no part of it in the session row a run opened by agent-say is listed with.
test("a session row whose opening agent-say is cut inside a registered value holds no part of the value", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0062"));
    const say = { kind: "agent-say", id: "s0", ts: 1, save: false, session: { hash: "abcd0062", turn: 0 }, text: splitTask() };
    const row = await rowAfter(bg, port, "abcd0062", say);
    assert.ok(row.task.length > 0, "positive control: the folded text is in the row");
    assert.equal(hasPart(row.task), false, `a part of the registered value is in the row: ${JSON.stringify(row.task)}`);
});

// pin: an agent-say whose registered value is whole inside the 280 carries the marker.
test("control: a session row whose opening agent-say holds a registered value whole inside the cap carries the marker", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0063"));
    const say = { kind: "agent-say", id: "s0", ts: 1, save: false, session: { hash: "abcd0063", turn: 0 }, text: wholeTask() };
    const row = await rowAfter(bg, port, "abcd0063", say);
    assert.equal(hasPart(row.task), false, `the value is in the row: ${JSON.stringify(row.task)}`);
    assert.ok(row.task.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(row.task)}`);
});

// --- the fold at the cap: a chat's last user message ---

const chatEvent = (hash, content) => ({ kind: "chat", id: `${hash}-0`, ts: 1, save: false, session: { hash, turn: 0 }, streaming: false, request: { model: "m", messages: [{ role: "user", content }] }, config: {} });

// guards: a registered value the 280 cap divides leaves no part of it in the session row a chat turn is listed with.
test("a session row whose chat user message is cut inside a registered value holds no part of the value", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0064"));
    const row = await rowAfter(bg, port, "abcd0064", chatEvent("abcd0064", splitTask()));
    assert.ok(row.task.length > 0, "positive control: the folded message is in the row");
    assert.equal(hasPart(row.task), false, `a part of the registered value is in the row: ${JSON.stringify(row.task)}`);
});

// pin: a chat message whose registered value is whole inside the 280 carries the marker.
test("control: a session row whose chat user message holds a registered value whole inside the cap carries the marker", T, async () => {
    const bg = loadBackground({ config, local: REG });
    await settle();
    const port = openPage(bg);
    bg.context.__mlKeepSessionForTest(K("abcd0065"));
    const row = await rowAfter(bg, port, "abcd0065", chatEvent("abcd0065", wholeTask()));
    assert.equal(hasPart(row.task), false, `the value is in the row: ${JSON.stringify(row.task)}`);
    assert.ok(row.task.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(row.task)}`);
});
