// session-notes-export.test.mjs — the worker's lines about a session (`Session.notes`) in both exports: where the
// Markdown file and the print document write each, what the JSON export holds, and that a session with none, or an
// export from before the field, is as it was.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { validate } from "./helpers-validate.mjs";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap, rev } = await import("../src/sidebar/store.ts");
const { canonicalizeText, VOLATILE_FIELDS } = await import("../src/export-schema.ts");

const schema = JSON.parse(readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"));
const step = (n) => ({ step: n, seq: n, ts: n * 10, tool: "exec", arguments: { n }, result: `result ${n}` });
const run = (over = {}) => ({ hash: "abc12345", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 90, status: "ok", turns: [], task: "t", steps: [step(1), step(2)], answers: [{ text: "THE ANSWER", ts: 80, atStep: 2, status: "ok" }], summary: "THE ANSWER", ...over });
const NOTES = [{ text: "NOTE before any step", ts: 2, atStep: 0 }, { text: "NOTE after step one", ts: 15, atStep: 1 }, { text: "NOTE after the answer", ts: 85, atStep: 2 }];
/** The order the marks stand in `text`, as the marks found. */
const order = (text, marks) => marks.map((m) => [text.indexOf(m), m]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]).map(([, m]) => m);
const RUN_ORDER = ["NOTE before any step", "result 1", "NOTE after step one", "result 2", "THE ANSWER", "NOTE after the answer"];
const printed = (s) => new JSDOM(sessionToHtml(s, "run")).window.document;

// --- a run: each note after the step that had happened ---

test("the Markdown export writes each note of a run at its place among the steps, as a muted note line", () => {
    const { md } = serializeSession(run({ notes: NOTES }));
    assert.deepEqual(order(md, RUN_ORDER), RUN_ORDER);
    assert.match(md, /^> _NOTE after step one_$/m);
});

test("the print document writes each note of a run at its place among the steps", () => {
    const doc = printed(run({ notes: NOTES }));
    assert.deepEqual(order(doc.body.textContent, RUN_ORDER), RUN_ORDER);
    assert.ok([...doc.querySelectorAll("p.note em")].some((e) => e.textContent === "NOTE after step one"));
});

test("the JSON export holds a run's notes with when and after which step, and the schema takes them", () => {
    const doc = sessionToJson(run({ notes: NOTES }));
    assert.deepEqual(doc.session.notes, NOTES.map((n) => ({ text: n.text, at: new Date(n.ts).toISOString(), atStep: n.atStep })));
    assert.deepEqual(validate(doc, schema), []);
    assert.ok(!doc.session.messages.some((m) => m.text.startsWith("NOTE")), "a note is no message");
    assert.ok(VOLATILE_FIELDS.includes("session.notes[].at"));
    assert.equal(canonicalizeText(doc.session.notes[0].text), "NOTE before any step");
});

// --- a chat: each note after the turns that had begun ---

const chat = (over = {}) => ({ hash: "chat0001", model: "m", tag: "saved", createdTs: 1, lastTs: 90, status: "ok", config: {}, turns: [{ id: "c-1", ts: 20, user: "FIRST question", assistant: "FIRST reply", status: "ok", model: "m" }, { id: "c-2", ts: 60, user: "SECOND question", assistant: "SECOND reply", status: "ok", model: "m" }], ...over });
// Said during the first turn, between the two (before the second began: its time is earlier than that turn's), and after.
const CHAT_NOTES = [{ text: "NOTE during one", ts: 10, atStep: 0, atTurn: 1 }, { text: "NOTE between", ts: 30, atStep: 0, atTurn: 1 }, { text: "NOTE during two", ts: 40, atStep: 0, atTurn: 2 }];
const CHAT_ORDER = ["FIRST reply", "NOTE during one", "NOTE between", "SECOND question", "SECOND reply", "NOTE during two"];

test("both written exports put a chat's notes after the turns that had begun when each was said", () => {
    assert.deepEqual(order(serializeSession(chat({ notes: CHAT_NOTES })).md, CHAT_ORDER), CHAT_ORDER);
    assert.deepEqual(order(printed(chat({ notes: CHAT_NOTES })).body.textContent, CHAT_ORDER), CHAT_ORDER);
});

test("a note with no turn recorded on it is written after the last turn, never dropped", () => {
    const { md } = serializeSession(chat({ notes: [{ text: "NOTE unplaced", ts: 5, atStep: 0 }] }));
    assert.deepEqual(order(md, ["SECOND reply", "NOTE unplaced"]), ["SECOND reply", "NOTE unplaced"]);
});

test("the JSON export holds a chat's notes with no step number", () => {
    const doc = sessionToJson(chat({ notes: CHAT_NOTES }));
    assert.deepEqual(doc.session.notes.map((n) => Object.keys(n)), [["text", "at"], ["text", "at"], ["text", "at"]]);
    assert.deepEqual(validate(doc, schema), []);
});

test("the reducer records how many turns had begun, so a chat's note lands where it was said", () => {
    const H = "aaaabbbbccccdddd";
    const ev = (kind, id, over = {}) => ({ kind, id, ts: 1, save: true, session: { hash: H, turn: 0 }, ...over });
    onDebug(ev("chat", "c-1", { request: { model: "m", messages: [{ role: "user", content: "FIRST question" }] }, config: {} }));
    onDebug(ev("chat-result", "c-1", { content: "FIRST reply", ts: 20 }));
    onDebug(ev("agent-note", H, { text: "NOTE between", ts: 30 }));
    onDebug(ev("chat", "c-2", { ts: 40, request: { model: "m", messages: [{ role: "user", content: "SECOND question" }] }, config: {} }));
    onDebug(ev("chat-result", "c-2", { content: "SECOND reply", ts: 60 }));
    const s = sessionMap.get(H);
    assert.equal(s.notes[0].atTurn, 1);
    const marks = ["FIRST reply", "NOTE between", "SECOND question"];
    assert.deepEqual(order(serializeSession(s).md, marks), marks);
});

// --- a note is not activity: the times an export gives stay the session's own ---

test("a note said half an hour after a run or a chat ended leaves both exports' times where they were", () => {
    const LATE = 1_800_000, base = Date.UTC(2026, 0, 1);
    const said = (hash) => onDebug({ kind: "agent-note", id: hash, ts: base + LATE, save: true, session: { hash, turn: 0 }, text: "NOTE late" });
    const R = "a0a0a0a0b1b1b1b1", C = "c0c0c0c0d1d1d1d1";
    onDebug({ kind: "agent", id: R, ts: base, save: true, session: { hash: R, turn: 0 }, task: "t", model: "m", tools: [], maxSteps: 5 });
    onDebug({ kind: "agent-result", id: R, ts: base + 2000, save: true, session: { hash: R, turn: 0 }, result: "THE ANSWER", steps: 1 });
    onDebug({ kind: "chat", id: "late-1", ts: base, save: true, session: { hash: C, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "Q" }] }, config: {} });
    onDebug({ kind: "chat-result", id: "late-1", ts: base + 2000, save: true, session: { hash: C, turn: 0 }, content: "A" });
    for (const [hash, label] of [[R, "Finished"], [C, "Last activity"]]) {
        const times = () => {
            const s = sessionMap.get(hash), { session } = sessionToJson(s);
            return { line: serializeSession(s).md.split("\n").find((l) => l.includes(label)), lastAt: session.lastAt, wallMs: session.totals.wallMs };
        };
        const before = times();
        assert.ok(before.line, `the Markdown export has a "${label}" line`);
        assert.equal(before.lastAt, new Date(base + 2000).toISOString());
        const drawn = rev.value;
        said(hash);
        assert.equal(sessionMap.get(hash).notes.length, 1, "the note was taken");
        assert.equal(rev.value, drawn + 1, "an open view is told to draw it");
        assert.deepEqual(times(), before);
    }
});

// --- upgrade: no notes, nothing changed ---

test("UPGRADE: a session with no notes is written as before, and its JSON has no notes key", () => {
    for (const s of [run(), chat()]) {
        const empty = { ...s, notes: [] };
        assert.equal(serializeSession(empty).md, serializeSession(s).md);
        assert.equal(sessionToHtml(empty, "run"), sessionToHtml(s, "run"));
        assert.equal("notes" in sessionToJson(s).session, false);
        assert.equal("notes" in sessionToJson(empty).session, false);
    }
});

test("UPGRADE: a JSON export written before the field, with no notes, still validates", () => {
    const old = JSON.parse(JSON.stringify(sessionToJson(run({ notes: NOTES }))));
    delete old.session.notes;
    assert.deepEqual(validate(old, schema), []);
    assert.ok(!schema.$defs.ExportSession.required.includes("notes"));
});
