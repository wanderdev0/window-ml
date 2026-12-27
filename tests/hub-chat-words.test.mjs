// hub-chat-words.test.mjs — a chat turn's own message over a hub: a `chat` event carries the whole conversation in
// `request.messages`, so a long chat's event is over the hub's budget (fit-event.ts), and what a client then draws,
// exports and says of the message the person sent. Live and backfilled copies are both fitted here.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { fitEvent, jsonBytes, OMITTED_NOTE } from "../src/session/fit-event.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import "./stub-css.mjs";   // the transcript and the export import a bundled .css (hljs theme)

const require_ = createRequire(import.meta.url);
let onDebug, forgetSessionReduced, sessionMap, sessionToJson, serializeSession, draw, bubble;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.Node = dom.window.Node;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
    ({ onDebug, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts"));
    ({ sessionMap } = await import("../src/sidebar/store.ts"));
    ({ sessionToJson } = await import("../src/sidebar/export/export-json.ts"));
    ({ serializeSession } = await import("../src/sidebar/export/export.ts"));
    const { h, render } = require_("preact"), { MessageTurn } = await import("../src/sidebar/transcript/reply.tsx");
    draw = (t) => { const el = document.createElement("div"); render(h(MessageTurn, { t }), el); const text = el.textContent; bubble = el.querySelector(".msg.user").textContent; render(null, el); return text; };
});

const BUDGET = 20_000;
const old = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `old ${i} ${"x".repeat(2_000)}` }));
/** The `chat` event of a turn sent after `history`, saying `content`. */
const chat = (hash, content, { history = old(30), ...extra } = {}) => ({ kind: "chat", id: `t-${hash}`, ts: 1000, save: true, session: { hash, turn: 0 }, streaming: false, config: {}, ...extra,
    request: { model: "m", extend: null, messages: [...history, { role: "user", content }], images: null } });
const turnOf = (ev) => { forgetSessionReduced(ev.session.hash); onDebug(ev); return sessionMap.get(ev.session.hash).turns[0]; };

// --- what crosses the hub ---

test("a chat event over the budget keeps the last user message and drops the conversation before it", () => {
    const out = fitEvent(chat("a1", "what I asked"), BUDGET);
    assert.deepEqual(out.request, { model: "m", messages: [{ role: "user", content: "what I asked" }] });
    assert.deepEqual(out.omitted, ["request"]);
    assert.ok(jsonBytes(out) <= BUDGET);
    assert.equal(turnOf(out).user, "what I asked");
    assert.equal(turnOf(out).omitted, undefined);
});

test("around the budget's edge the message is kept exactly while the event with it fits, and every copy is within the budget", () => {
    let kept = 0, dropped = 0;
    for (let n = BUDGET - 400; n <= BUDGET; n++) {
        const out = fitEvent(chat("a2", "y".repeat(n)), BUDGET);
        assert.ok(jsonBytes(out) <= BUDGET, String(n));
        if (out.request.messages.length) { kept++; assert.equal(dropped, 0, "once too large, always too large"); assert.equal(out.request.messages[0].content.length, n); } else dropped++;
    }
    assert.ok(kept && dropped, `${kept} kept, ${dropped} dropped`);
});

test("a message too large to go beside the words and files shown for it gives way to them", () => {
    const display = { typed: "sum this up", context: [{ kind: "file", name: "a.txt", chars: 5 }] };
    const out = fitEvent(chat("a3", "z".repeat(BUDGET), { display }), BUDGET);
    assert.deepEqual(out.display, display);
    assert.deepEqual(out.request.messages, []);
});

const filesOf = (n) => ({ typed: "sum this up", context: [{ kind: "file", name: "f".repeat(n), chars: 5 }] });

test("kept words and the files sent with them both stay, and the settings go first even when they are smaller", () => {
    for (const [words, files, config] of [[8_000, 10_000, 5_000], [9_000, 9_000, 3_000]]) {
        const display = filesOf(files);
        const out = fitEvent(chat("a5", "w".repeat(words), { display, config: { system: "c".repeat(config) } }), BUDGET);
        assert.equal(out.request.messages[0]?.content.length, words);
        assert.deepEqual(out.display, display);
        assert.deepEqual(out.omitted, ["request", "config"]);
        assert.ok(jsonBytes(out) <= BUDGET);
    }
});

test("words that do not fit beside the files sent with them give way to the files", () => {
    const display = filesOf(10_000);
    const out = fitEvent(chat("a6", "w".repeat(12_000), { display, config: { system: "c".repeat(10) } }), BUDGET);
    assert.deepEqual(out.display, display);
    assert.deepEqual(out.request.messages, []);
});

test("only a message the person sent is kept: one after it from a tool is not taken for it", () => {
    const ev = chat("a7", "what I asked");
    ev.request.messages.push({ role: "tool", content: "a tool's result" });
    assert.deepEqual(fitEvent(ev, BUDGET).request.messages, [{ role: "user", content: "what I asked" }]);
});

test("a page of history carries the same copy as the live stream", async () => {
    const h = "00000a40", id = { runtime: "r", hash: h }, ev = chat(h, "what I asked");
    const index = new SessionIndex({ runtime: "r" });
    index.ingest(ev, { trusted: true });
    const handle = createCommandHandler({ runtime: "r", index, storedEvents: async () => [ev] });
    const hubPayloadBytes = BUDGET + 16 * 1024;
    const r = await handle({ type: "session.backfill", session: id }, { via: "hub", scopes: ["view"], resultBytes: hubPayloadBytes, hubPayloadBytes });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(r.data.events, [fitEvent(ev, BUDGET)]);
    assert.equal(r.data.events[0].request.messages[0].content, "what I asked");
});

// --- a message that is not here ---

/** What a build before this one sent for any long chat, and what a phone may still hold: no message at all. */
const OLD_SKELETON = { kind: "chat", id: "t-b1", ts: 1000, save: true, session: { hash: "b1", turn: 0 }, streaming: false, config: {}, request: { model: "m", messages: [] }, omitted: ["request"] };
const missing = { "an older build's copy": OLD_SKELETON, "an older build's stub": { ...OLD_SKELETON, omitted: "all" }, "a message too large by itself": fitEvent(chat("b2", "z".repeat(BUDGET * 2)), BUDGET) };

const count = (s) => s.split(OMITTED_NOTE).length - 1;

for (const [what, ev] of Object.entries(missing)) {
    test(`${what} is said to be missing, in the transcript and in both exports, never drawn as empty`, () => {
        const t = turnOf(ev);
        assert.equal(t.user, "");
        assert.equal(t.omitted, true);
        assert.equal(count(draw(t)), 1);
        assert.equal(count(bubble), 1, "said in the bubble itself, which would else be drawn empty");
        const s = sessionMap.get(ev.session.hash);
        assert.equal(count(serializeSession(s).md), 1);
        assert.equal(sessionToJson(s).session.messages[0].omitted, true);
    });
}

test("a message that arrived, one that is only a picture, and one that says nothing on a computer are not called missing", () => {
    const pic = "data:image/png;base64,AAAA";
    for (const ev of [fitEvent(chat("c1", "here"), BUDGET), { ...chat("c2", ""), request: { model: "m", messages: [{ role: "user", content: "" }], images: [pic] }, omitted: ["config"] }, chat("c3", "", { history: [] })]) {
        const t = turnOf(ev);
        assert.equal(t.omitted, undefined, ev.id);
        assert.equal(count(draw(t)), 0, ev.id);
    }
});

test("with the files' own words shown, only the raw view and the raw export say the message is missing", () => {
    const t = turnOf(fitEvent(chat("c4", "z".repeat(BUDGET), { display: { typed: "sum this up", context: [] } }), BUDGET));
    const text = draw(t);
    assert.ok(text.includes("sum this up"));
    assert.equal(count(text), 0);
    const md = serializeSession(sessionMap.get("c4")).md;
    assert.ok(md.includes("sum this up"));
    assert.equal(count(md), 1);
});
