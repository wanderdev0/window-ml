// step-names.test.mjs — which names a python_exec cell set, as its step keeps them (docs/spec/CELL_FACTS.md, "The names a cell
// set"): the one check, what a page may write or read of them, the session index, the panel's reducer and the JSON export.
// The built worker's side is step-names-host.test.mjs; the record's own making is name-record.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

import { placedNames, stepNames, withoutStepNames } from "../src/session/step-names.ts";
import { NAME_CHARS, NAME_RECORD_MAX } from "../src/python/name-record.ts";
import { pageMayWrite, withoutPageCuts } from "../src/event-admission.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { batchReduce, onDebug } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { serializeSessionJson } from "../src/sidebar/export/export-json.ts";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below
const { serializeSession } = await import("../src/sidebar/export/export.ts");

const NS = "11111111-2222-3333-4444-555555555555";
const OK = { ns: NS, order: 2, set: ["df", "total"], gone: ["old"], others: 1 };
const CODE = "df = load()\ntotal = 1\ndel old";

// --- the check ---

test("a record of names the source holds is kept, as a clean copy", () => {
    const got = stepNames(OK, CODE);
    assert.deepEqual(got, OK);
    assert.notEqual(got.set, OK.set);
});

test("a record that is off in any one way is dropped whole", () => {
    const many = Array.from({ length: NAME_RECORD_MAX + 1 }, (_, i) => `n${i}`);
    const wide = Array.from({ length: 40 }, (_, i) => `${"w".repeat(NAME_CHARS - 3)}${100 + i}`);
    const long = "x".repeat(NAME_CHARS + 1);
    const bad = {
        "not an object": "df", "a list": [], "another key": { ...OK, line: 3 }, "a position": { ...OK, at: [[0, 2]] },
        "no ns": { ...OK, ns: undefined }, "a bad ns": { ...OK, ns: "run-1" }, "a negative order": { ...OK, order: -1 }, "a fractional order": { ...OK, order: 1.5 },
        "a name not in the source": { ...OK, set: ["df", "secret"] }, "a part of a word": { ...OK, set: ["tot"] }, "a name twice": { ...OK, gone: ["df"] },
        "a name that is no string": { ...OK, set: [1] }, "a private name": { ...OK, set: ["_x"] }, "result": { ...OK, set: ["result"] },
        "too many names": { ...OK, set: many, gone: [] }, "too many characters": { ...OK, set: wide, gone: [] }, "a name too long": { ...OK, set: [long], gone: [] },
        "a zero count": { ...OK, others: 0 }, "a text count": { ...OK, cut: "3" }, "unsure false": { ...OK, unsure: false },
    };
    const source = [CODE, "_x result", ...many, ...wide, long].join("\n");
    for (const [why, raw] of Object.entries(bad)) assert.equal(stepNames(raw, source), undefined, why);
    assert.equal(stepNames(OK, undefined), undefined, "no source");
    assert.ok(stepNames({ ...OK, set: many.slice(1), gone: [] }, source), "control: the most names a record holds");
});

test("__proto__ is refused, and constructor is an ordinary name", () => {
    assert.equal(stepNames({ ...OK, set: ["__proto__"], gone: [] }, "__proto__ = 1"), undefined);
    assert.deepEqual(stepNames({ ...OK, set: ["constructor"], gone: [] }, "constructor = 1").set, ["constructor"]);
});

test("a name the stored source has masked drops the record", () => {
    assert.equal(stepNames(OK, "[REDACTED:KEY] = load()\ntotal = 1\ndel old"), undefined);
});

test("the place is the document's: one the sandbox wrote is overwritten, and with none there is no record", () => {
    assert.deepEqual(placedNames({ set: [], gone: [], ns: "x", order: 9 }, { ns: NS, order: 0 }), { set: [], gone: [], ns: NS, order: 0 });
    assert.equal(placedNames({ set: [], gone: [] }, undefined), undefined);
    assert.equal(placedNames("x", { ns: NS, order: 0 }), undefined);
});

// --- what a page may write or read ---

const H = "chat-names1";
const base = { id: H, ts: 1000, save: false, session: { hash: H, turn: 0 } };
const start = { ...base, kind: "agent", model: "m", task: "t", maxSteps: 10 };
const done = (over = {}) => ({ ...base, kind: "agent-step", step: 1, seq: 4, tool: "python_exec", arguments: { code: CODE }, result: "ok", ts: 1100, ...over });
const late = (over = {}) => ({ ...base, kind: "agent-step-names", step: 4, names: OK, ts: 9000, ...over });

test("a page may not write the event, and its step loses the field", () => {
    assert.equal(pageMayWrite(late().kind, "none"), false);
    assert.equal("names" in withoutPageCuts(done({ names: OK })), false);
    assert.equal(withoutPageCuts(done({ names: OK })).tool, "python_exec");
});

test("what a page reads back holds neither the event nor the field", () => {
    assert.equal(withoutStepNames(late()), null);
    assert.equal("names" in withoutStepNames(done({ names: OK })), false);
    const other = done();
    assert.equal(withoutStepNames(other), other, "an event without names is the same object");
});

// --- the session index ---

test("the index keeps the event once per step, only from the worker, for a session it holds, and nothing of the session moves", () => {
    let now = 5000;
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => now });
    const trusted = { trusted: true, hosts: false };
    assert.equal(ix.ingest(late(), trusted).accepted, false, "no session: none is made");
    ix.ingest(start, { trusted: true });
    ix.ingest(done(), { trusted: true });
    ix.ingest({ ...base, kind: "agent-result", summary: "done", steps: 1, ts: 1200 }, { trusted: true });
    const before = JSON.stringify(ix.get(H));
    now = 99_000;
    assert.equal(ix.ingest(late(), {}).accepted, false, "not the worker's");
    assert.equal(ix.ingest(late(), trusted).accepted, true);
    assert.equal(ix.ingest(late({ names: { ...OK, set: [] }, ts: 9100 }), trusted).accepted, false, "a second record");
    assert.equal(JSON.stringify(ix.get(H)), before, "status and times as they were");
});

// --- the panel's reducer ---

const reduce = (events, batch = false) => {
    sessionMap.clear();
    const all = () => { for (const e of events) onDebug(e); };
    if (batch) batchReduce(all); else all();
    return sessionMap.get(H);
};

for (const batch of [false, true]) test(`a step's own record and a late one land on their step${batch ? ", in a replayed history" : ""}`, () => {
    assert.deepEqual(reduce([start, done({ names: OK })], batch).steps[0].names, OK);
    const s = reduce([start, done(), done({ seq: 5, step: 2 }), late()], batch);
    assert.deepEqual(s.steps.map((x) => x.names), [OK, undefined]);
    assert.equal(s.lastTs, 1100, "no activity");
});

test("a late record changes nothing where it does not belong", () => {
    const none = (events, why) => { const s = reduce([start, ...events]); assert.ok(s.steps.every((x) => !x.names), why); return s; };
    assert.equal(none([done(), late({ step: 77 })], "a step the run has not").steps.length, 1);
    none([done({ tool: "exec" }), late()], "a step that is no python_exec");
    none([done({ pending: true, result: undefined }), late()], "a step still running");
    none([done(), late({ names: { ...OK, set: ["secret"] } })], "a name the step's source does not hold");
    none([done(), late({ names: { ...OK, line: 1 } })], "another key");
    const s = reduce([start, done({ names: OK }), late({ names: { ...OK, set: ["df"], gone: [] } })]);
    assert.deepEqual(s.steps[0].names, OK, "the first record stands");
});

test("a replay of the step keeps the record that came late, and a bad record on a step is none", () => {
    assert.deepEqual(reduce([start, done(), late(), done()]).steps[0].names, OK);
    const s = reduce([start, done({ names: { ...OK, set: ["secret"] } })]);
    assert.equal(s.steps[0].names, undefined);
    assert.equal(s.steps[0].result, "ok", "the step itself is whole");
});

// --- the exports, and what older code wrote ---

test("the JSON export carries a step's names; the Markdown export carries nothing of them", () => {
    const s = reduce([start, done({ names: OK })]);
    assert.deepEqual(JSON.parse(serializeSessionJson(s)).session.steps[0].names, OK);
    const without = serializeSession(reduce([start, done()])).md;
    assert.equal(serializeSession(reduce([start, done({ names: OK })])).md, without);
});

test("a session stored before names were recorded reads as it did: no names, and no such key in its export", () => {
    const s = reduce([start, done()], true);
    assert.equal(s.steps[0].names, undefined);
    assert.equal("names" in JSON.parse(serializeSessionJson(s)).session.steps[0], false);
});
