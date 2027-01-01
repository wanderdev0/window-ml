// redteam-renderin-card.test.mjs — RED TEAM (e4): the APPROVAL CARD's own In emission. A step's In has three
// emissions (small-fixes, 2026-11-30): the loop's pending START (`preIn`), its DONE (`tr.renderIn`), and the card,
// which sw-run-host builds ITSELF — `sendTool({ renderOnly: true })` to the page, whose `render` (builtin-tools.ts
// click → `actionRender`) draws the element it is about to act on. The card does not reuse the loop's preIn, so a
// START scrubbed by the loop says nothing about it. This file drives that path in the real worker: a gated call on
// an element whose label is the registered value, the person DENIES it, and nothing the card drew, the panel keeps,
// or either export writes holds the value.
//
// The page's answer to `renderOnly` is played by `onRender` (there is no DOM in this harness); the descriptor is the
// shape `actionRender` returns — a `target` naming the element, with the element's label in it. Everything after the
// answer is the real bundle: the gate, the scrub, the store, the panel's reducer, both exports.
//
// Fails while the card emits its In unscrubbed (c096f775) and passes once it is scrubbed exactly as renderOut is
// (`forStored`: `[REDACTED:<NAME>]` markers, a field the scrub cannot read dropped rather than kept raw).
// The gate has two emissions: the call's own card first, and the page's words (masked) beside it in a second
// emission while it waits — each is checked here, and the stored step and both exports hold the marker, never the value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { runOn } from "./isolated-harness.mjs";

const T = { timeout: 60000 };

const VALUE = "REALSECRET-4b1d-77";
const NAME = "PLUG_PASSWORD";
const MARK = `[REDACTED:${NAME}]`;
/** No text a person's card, log or export gets may hold the value, or any front of it long enough to mean something. */
const leaks = (s) => typeof s === "string" && (s.includes(VALUE) || s.includes(VALUE.slice(0, 6)));

// The panel's own reducer and exports: what a person reads back after the run, from the events the worker sent.
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
await import("./stub-css.mjs");   // export.ts imports the panel's CSS
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");

/** The card's In as the page draws it for a click on the element labelled with the value. */
const CARD_IN = { type: "action", verb: "Click", kind: "button", target: VALUE, selector: "#plug" };

/**
 * The events in the order the worker emits them: START, the card, the page's words, the decision, the DONE. The harness
 * awaits the approval answer inside `onStep`, so a card emission that lands while the gate waits is handed over after
 * the DONE; the panel's reducer sees the emission order.
 */
const emissionOrder = (events) => {
    const rank = (e) => e.result !== undefined ? 4 : e.approval !== undefined ? 3 : e.awaitingApproval ? (e.renderIn?.page ? 2 : 1) : 0;
    return [...events].sort((a, b) => rank(a) - rank(b) || (a.seq ?? 0) - (b.seq ?? 0));
};

test("a denied gated call: the card's In, the stored step and both exports hold the marker, never the value", T, async () => {
    const events = [];
    const { hash } = await runOn("none", [{ name: "click", args: { selector: "#plug" } }], {
        fetches: [],
        localExtra: { ml_secret_registry: [{ name: NAME, value: VALUE }] },
        onRender: () => ({ renderIn: CARD_IN }),          // the page's `render` output (actionRender)
        onStep: (_bg, ev) => events.push(ev),
        // The person says no, after a pause: the page's words are asked for once the card is up, so the gate is still
        // waiting when the second emission lands.
        onApproval: async () => { await new Promise((r) => setTimeout(r, 40)); return false; },
    });

    // 1. The card's own emissions, the steps every surface draws approve/deny from: the call alone first, never the value.
    const cards = events.filter((e) => e.tool === "click" && e.awaitingApproval === true);
    assert.ok(cards.length >= 1, `the card's awaiting-approval step was emitted; got ${JSON.stringify(events.map((e) => [e.tool, e.awaitingApproval, e.approval]))}`);
    const first = JSON.stringify(cards[0].renderIn ?? null);
    assert.ok(!leaks(first), `the card's first In holds the value — ${first.slice(0, 400)}`);
    assert.equal(cards[0].renderIn?.page, undefined, "the first emission is the call's own card, before the page's words");
    // 1b. The page's words follow while the gate waits, scrubbed: the marker is there, never the value.
    const withWords = cards.find((e) => e.renderIn && typeof e.renderIn === "object" && e.renderIn.page);
    assert.ok(withWords, `a second emission carries the page's words; got ${JSON.stringify(cards.map((e) => e.renderIn))}`);
    const shown = JSON.stringify(withWords.renderIn);
    assert.ok(!leaks(shown), `the card's In holds the value — ${shown.slice(0, 400)}`);
    assert.ok(shown.includes(MARK), `the card's In says what was cut — ${shown.slice(0, 400)}`);

    // 2. The denial, and a DONE that carries no In of its own: the reducer's carry-over keeps the card's.
    const denied = events.find((e) => e.tool === "click" && e.approval === "denied");
    assert.ok(denied, "the denial was emitted");
    assert.equal(denied.renderIn, undefined, "the DONE after a denial has no In (the tool never ran)");

    // 3. The stored step, through the panel's REAL reducer, in the order the surfaces get them.
    onDebug({ kind: "agent", id: hash, ts: 1, session: { hash }, task: "probe", model: "m", maxSteps: 80 });
    for (const ev of emissionOrder(events)) onDebug(ev);
    const stored = sessionMap.get(hash);
    assert.ok(stored, "the panel stored the session");
    const step = (stored.steps || []).find((s) => s.tool === "click");
    assert.ok(step, "the panel stored the step");
    const kept = JSON.stringify(step.renderIn ?? null);
    assert.ok(!leaks(kept), `the stored step's In holds the value — ${kept.slice(0, 400)}`);
    assert.ok(kept.includes(MARK), `the stored step's In says what was cut — ${kept.slice(0, 400)}`);

    // 4. Both exports of what is stored: the recorded step (a denied call finishes as a step too) and the Markdown
    //    export say what was cut, and neither holds the value.
    const doc = sessionToJson(stored);
    const json = JSON.stringify(doc);
    assert.ok(!leaks(json), `the JSON export holds the value — ${json.slice(0, 400)}`);
    const jsteps = (doc.session.steps || []).filter((s) => s.tool === "click");
    assert.equal(jsteps.length, 1, `the JSON export records the click step — ${JSON.stringify((doc.session.steps || []).map((s) => s.tool))}`);
    const jstep = JSON.stringify(jsteps[0]);
    assert.ok(jstep.includes(MARK), `the JSON export says what was cut — ${jstep.slice(0, 400)}`);
    const { md } = serializeSession(stored);
    assert.ok(!leaks(md), `the Markdown export holds the value — ${md.slice(0, 400)}`);
    const mdMark = MARK.replace(/[[\]]/g, "\\$&");   // Markdown escapes the brackets
    assert.ok(md.includes(mdMark), `the Markdown export says what was cut — ${md.slice(0, 400)}`);
});

test("an approved gated call: the recorded step's JSON export holds the marker, never the value", T, async () => {
    const events = [];
    const { hash } = await runOn("none", [{ name: "click", args: { selector: "#plug" } }], {
        fetches: [],
        localExtra: { ml_secret_registry: [{ name: NAME, value: VALUE }] },
        onRender: () => ({ renderIn: CARD_IN }),
        onStep: (_bg, ev) => events.push(ev),
        // The person says yes, after a pause: the page's words are asked for once the card is up, so the gate is still
        // waiting when the second emission lands.
        onApproval: async () => { await new Promise((r) => setTimeout(r, 40)); return true; },
    });

    // 1. The card's own emissions, as in the denied case: the call alone first, the page's words (masked) second.
    const cards = events.filter((e) => e.tool === "click" && e.awaitingApproval === true);
    assert.ok(cards.length >= 1, `the card's awaiting-approval step was emitted; got ${JSON.stringify(events.map((e) => [e.tool, e.awaitingApproval]))}`);
    for (const c of cards) {
        const shown = JSON.stringify(c.renderIn ?? null);
        assert.ok(!leaks(shown), `the card's In holds the value — ${shown.slice(0, 400)}`);
    }
    const withWords = cards.find((e) => e.renderIn && typeof e.renderIn === "object" && e.renderIn.page);
    assert.ok(withWords, `a second emission carries the page's words; got ${JSON.stringify(cards.map((e) => e.renderIn))}`);
    assert.ok(JSON.stringify(withWords.renderIn).includes(MARK), "the card's In says what was cut");

    // 2. The call ran: its DONE is recorded with the approval given.
    const done = events.find((e) => e.tool === "click" && e.approval === "user" && e.result !== undefined);
    assert.ok(done, `the approved call's DONE was emitted; got ${JSON.stringify(events.map((e) => [e.tool, e.approval, e.result !== undefined]))}`);

    // 3. The stored step and both exports: the record exists, says what was cut, and never holds the value.
    onDebug({ kind: "agent", id: hash, ts: 1, session: { hash }, task: "probe", model: "m", maxSteps: 80 });
    for (const ev of emissionOrder(events)) onDebug(ev);
    const stored = sessionMap.get(hash);
    assert.ok(stored, "the panel stored the session");
    const step = (stored.steps || []).find((s) => s.tool === "click");
    assert.ok(step, "the panel stored the step");
    const kept = JSON.stringify(step.renderIn ?? null);
    assert.ok(!leaks(kept), `the stored step's In holds the value — ${kept.slice(0, 400)}`);
    assert.ok(kept.includes(MARK), `the stored step's In says what was cut — ${kept.slice(0, 400)}`);

    const doc = sessionToJson(stored);
    const json = JSON.stringify(doc);
    assert.ok(!leaks(json), `the JSON export holds the value — ${json.slice(0, 400)}`);
    const jsteps = (doc.session.steps || []).filter((s) => s.tool === "click");
    assert.equal(jsteps.length, 1, `the approved call records one step in the JSON export — ${JSON.stringify((doc.session.steps || []).map((s) => s.tool))}`);
    const jstep = JSON.stringify(jsteps[0]);
    assert.ok(jstep.includes(MARK), `the JSON export says what was cut — ${jstep.slice(0, 400)}`);
    const { md } = serializeSession(stored);
    assert.ok(!leaks(md), `the Markdown export holds the value — ${md.slice(0, 400)}`);
    const mdMark = MARK.replace(/[[\]]/g, "\\$&");
    assert.ok(md.includes(mdMark), `the Markdown export says what was cut — ${md.slice(0, 400)}`);
});
