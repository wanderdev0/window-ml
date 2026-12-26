// notice-say.test.mjs — a line the worker said to the model (`agent-notice-say`, a file discarded unsaved) as the person sees it: only the worker writes the event, and the transcript and both exports show the exact line under its source's heading, never as the person's words.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { pageMayWrite, WORKER_ONLY_KINDS } from "../src/event-admission.ts";
import { SessionIndex } from "../src/session/session-index.ts";
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const LINE = "[files: '/files/agent/out.csv' was not saved: it was opened for writing and never closed. Nothing of that write was kept.]";
const LATER = "[later: **not markup** <b>x</b>]";
const noticeSay = (hash, over = {}) => ({ kind: "agent-notice-say", id: hash, ts: Date.now() + 1, save: false, session: { hash, turn: 0 }, text: LINE, source: "files", ...over });

const session = (says) => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], steps: [],
    task: "build it", says, answers: [{ text: "done", ts: 5, atStep: 2, status: "ok" }],
});
const filesSession = () => session([{ text: LINE, ts: 3, atStep: 1, seen: true, notice: "files" }]);
const laterSession = () => session([{ text: LATER, ts: 3, atStep: 1, seen: true, notice: "later" }]);

/** Opens the only run's transcript in a fresh sidebar world, after dispatching `events` for it. */
async function openRun(h, events) {
    const s = await loadSidebarWorld({});
    await s.dispatch(agentStart(h, "build it", "m"));
    for (const ev of events) await s.dispatch(ev);
    await s.flush();
    s.shadow.querySelector(".row").click();
    await s.flush();
    return s;
}

// --- the event: only the worker writes it ---

test("agent-notice-say is worker-only: pageMayWrite refuses it under none, hosts and owns", () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-notice-say", claim), false, claim);
    assert.ok(WORKER_ONLY_KINDS.has("agent-notice-say"));
});

test("the session index refuses agent-notice-say from an untrusted source and takes it from the worker, once", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0010";
    assert.equal(ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 1, trusted: true }).accepted, true);
    const ev = noticeSay(h, { ts: 50 });
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: false, page: { url: "https://site/", title: "x" } }).accepted, false, "a page wrote a worker's line");
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: true }).accepted, true, "positive control: the worker's is taken");
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: true }).accepted, false, "a replay of the same line was kept twice");
});

test("the session index takes agent-crashed from no source, the worker's included: the crash reaches a row only as its crashed field", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0011";
    assert.equal(ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 1, trusted: true }).accepted, true);
    const ev = { kind: "agent-crashed", id: h, ts: 50, save: false, session: { hash: h, turn: 0 }, crashed: true, tabId: 1 };
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: false, page: { url: "https://site/", title: "x" } }).accepted, false, "a page wrote the worker's crash event into the stream");
    assert.equal(ix.ingest(ev, { tabId: 1, trusted: true }).accepted, false, "the worker's crash event entered the stream, which the ring and every replay would then carry");
    assert.equal(ix.get(h)?.crashed, undefined, "an ingested event set the row's crashed field");
});
// --- what the person sees: the line the model read, word for word ---

test("the sidebar, the Markdown export and the JSON export each show the files line word for word, as the worker's and never as the person's", async () => {
    const s = await openRun("noticerun1", [noticeSay("noticerun1")]);
    const doc = s.window.document;
    const line = doc.querySelector('.notice-line[data-notice="files"]');
    assert.ok(line, "no notice line in the transcript");
    assert.ok(line.textContent.includes("Files not saved"), "the heading is missing");
    assert.ok(line.textContent.includes(LINE), "the line the model read is not shown whole");
    sameNode(line.closest(".msg.user"), null, "the worker's line is drawn inside a bubble on the person's side");
    assert.equal(doc.querySelectorAll(".msg.user").length, 1, "only the person's own task is a bubble");

    const { md } = serializeSession(filesSession());
    const lines = md.split("\n");
    const at = lines.findIndex((l) => /^#+ .*Files not saved/.test(l));
    assert.ok(at >= 0, "no Files not saved heading in the Markdown");
    assert.match(lines.slice(at + 1, at + 6).join("\n"), /^\s*```[^\n]*\n/, "the line is not in a code block");
    assert.ok(lines.slice(at + 1, at + 6).includes(LINE), "the line is not verbatim under its heading");
    assert.equal((md.match(/User Asked/g) || []).length, 0, "the worker's line was put under User Asked");

    const msgs = sessionToJson(filesSession()).session.messages;
    const m = msgs.find((x) => x.text === LINE);
    assert.ok(m, "the line is not in the JSON export");
    assert.equal(m.role, "user");
    assert.equal(m.notice, "files");
    assert.equal(m.task, undefined);
});

test("a source this build does not know is drawn as its plain text, with no heading, in the sidebar and both exports", async () => {
    const s = await openRun("noticerun2", [noticeSay("noticerun2", { source: "later", text: LATER })]);
    const line = s.window.document.querySelector(".notice-line");
    assert.ok(line, "an unknown source drew nothing");
    assert.equal(line.hasAttribute("data-notice"), false);
    assert.equal(line.textContent, LATER, "the text was changed or decorated");
    sameNode(line.querySelector("b"), null, "the text was parsed as markup");
    assert.ok(!s.window.document.body.textContent.includes("Files not saved"), "an unknown source got the files heading");

    const { md } = serializeSession(laterSession());
    assert.ok(md.split("\n").includes(LATER), "the text is not verbatim in the Markdown");
    assert.match(md, /```[^\n]*\n\[later: \*\*not markup\*\* <b>x<\/b>\]\n```/, "the text is not inside a code block");
    assert.ok(!md.includes("Files not saved"));

    const m = sessionToJson(laterSession()).session.messages.find((x) => x.text === LATER);
    assert.ok(m, "the text is not in the JSON export");
    assert.equal(m.notice, "later");
    assert.equal(m.role, "user");
});

// --- the upgrade: a session saved before the kind ---

test("a session saved before agent-notice-say existed draws and exports as it did: no notice line, the says as they were", async () => {
    const old = session([
        { text: "and the tests?", ts: 3, atStep: 1 },
        { text: "[task t1a2b3c done after 47 s: ml.sh exit 0, ok; stdout empty; stderr empty]", ts: 4, atStep: 1, seen: true, task: "t1a2b3c" },
    ]);
    const s = await openRun("noticerun3", [{ kind: "agent-task-say", id: "noticerun3", ts: Date.now() + 1, save: false, session: { hash: "noticerun3", turn: 0 }, text: "[task t1a2b3c done]", task: "t1a2b3c", status: "done", ms: 47000, code: 0 }]);
    sameNode(s.window.document.querySelector(".notice-line"), null, "a notice line drawn with no notice event");

    const { md } = serializeSession(old);
    assert.ok(!md.includes("Files not saved"));
    assert.match(md, /Task t1a2b3c Result/);
    assert.equal((md.match(/User Asked/g) || []).length, 1);
    const msgs = sessionToJson(old).session.messages;
    for (const m of msgs) assert.equal("notice" in m, false, "a notice key on a message with none");
    const texts = msgs.filter((m) => m.role === "user").map((m) => m.text);
    assert.deepEqual(texts.slice(-2), ["and the tests?", old.says[1].text], "the says changed order");
});

// --- a replay is the same line ---

test("a replayed agent-notice-say (a cross-page run's buffer) is drawn once", async () => {
    const ev = noticeSay("noticerun4", { ts: 777 });
    const s = await openRun("noticerun4", [ev, { ...ev }]);
    assert.equal(s.window.document.querySelectorAll(".notice-line").length, 1, "the same line was drawn twice");
    // CHECK: the JSON-export half of this row is not driven here (the sidebar world's sessionMap is not reachable from this file); the reducer's dedupe by ts+text is what the one-line count shows.
});

// --- a replay is an identical ts AND text: two lines at one instant, or one line at two, are both kept ---

test("the session index takes two different lines said at the same instant, and the same line said at two instants: only an identical ts AND text is a replay", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0011";
    assert.equal(ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 1, trusted: true }).accepted, true);
    const ok = (ev) => ix.ingest(ev, { tabId: 1, trusted: true }).accepted;
    // ROW 7: one ts, two texts.
    assert.equal(ok(noticeSay(h, { ts: 60 })), true);
    assert.equal(ok(noticeSay(h, { ts: 60, text: LATER, source: "later" })), true, "a second, different line with the same ts was refused as a replay");
    // ROW 8: one text, two ts (the same path discarded in two turns).
    assert.equal(ok(noticeSay(h, { ts: 61 })), true, "the same line at a later ts was refused as a replay");
    assert.equal(ok(noticeSay(h, { ts: 61 })), false, "control: the exact replay is still refused");
});


test("the sidebar draws two different lines said at one instant, and the same line said at two instants, each as its own notice line", async () => {
    const s = await openRun("noticerun5", [
        noticeSay("noticerun5", { ts: 900 }),
        noticeSay("noticerun5", { ts: 900, text: LATER, source: "later" }),   // ROW 9: same ts, other text
        noticeSay("noticerun5", { ts: 901 }),                                // ROW 10: same text as the first, other ts
    ]);
    const lines = [...s.window.document.querySelectorAll(".notice-line")].map((n) => n.textContent);
    assert.equal(lines.length, 3, `${lines.length} notice lines drawn: ${JSON.stringify(lines)}`);
    assert.equal(lines.filter((t) => t.includes(LINE)).length, 2, "the same line at two instants was drawn once");
    assert.equal(lines.filter((t) => t === LATER).length, 1, "a different line at the same instant was dropped as a replay");
});
