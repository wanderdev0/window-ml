// A tool NAME in an answer (`![v](@tool:python_exec)`) means that tool's last call at or before the answer's own step, in
// every reader: the panel, the Result block, the HUD card's trace, the Markdown export and the JSON export.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { validate } from "./helpers-validate.mjs";

const dom = new JSDOM("<!doctype html><body></body>", { pretendToBeVisual: true });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Element: w.Element, Event: w.Event, ShadowRoot: w.ShadowRoot, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame: (t) => clearTimeout(t) });
const { h, render } = createRequire(import.meta.url)("preact");   // the copy the TSX modules load
const { AgentRunView, RawArgs } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { CardTraceMsg } = await import("../src/sidebar/card/card-showwork.tsx");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { AnswerSet, answerItemFromString, finalizeAnswer, resolveOutputs } = await import("../src/pointers/answer-set.ts");
test.after(() => w.close());

const NAME = "python_exec";
const cite = (name) => `It is ![v](@tool:${name}:out).`;
const set = (name) => `![result](@tool:${name})`;
const step = (n, tool, token, value) => ({ seq: n, step: n, localStep: 1, tool, token, arguments: {}, result: value, renderOut: { type: "python-out", value }, ts: n });
const FIRST = step(1, NAME, "a1b2c3f", "FIRST"), OTHER = step(2, "exec", "d4e5f6b", "OTHER"), SECOND = step(2, NAME, "d4e5f6b", "SECOND");
const answer = (text, atStep) => ({ text, ts: 100 + atStep, atStep, status: "ok" });
const session = (steps, answers, more = {}) => ({
    hash: "h1", kind: "agent", model: "m", task: "t", createdTs: 1, lastTs: 200, status: "ok", turns: [],
    config: { system: "", model: "m", think: false, schema: false, toolIds: [], maxTokens: 1, save: false },
    steps, answers, says: [], summary: answers.at(-1)?.text, ...more,
});

/** What a text shows for a citation: the call's value, "unresolved", or the citation as it was written. */
const reads = (text) => /unresolved @tool/.test(text) ? "unresolved" : ["FIRST", "SECOND"].find((v) => text.includes(v)) ?? (/It is .*\bv\b/.test(text) ? "as written" : null);
const mounted = (node) => { const el = document.createElement("div"); document.body.appendChild(el); render(node, el); return el; };

const panel = (s, i) => reads(mounted(h(AgentRunView, { s })).querySelectorAll(".msg.asst")[i].querySelector(".asst-answer, .md").textContent);
const card = (s, i) => {
    const a = s.answers[i], el = mounted(h(CardTraceMsg, { label: "answered", text: a.text, cls: "acard-ans", run: s, atStep: a.atStep }));
    return new Promise((done) => { el.querySelector(".astep-head").click(); setTimeout(() => done(reads(el.querySelector(".astep-body").textContent)), 20); });
};
const markdown = (s, i) => {
    const parts = serializeSession(s).md.split(/^## /m).filter((p) => /^Answer/.test(p));
    return reads(parts[i].split("<details>")[0].replace(/!\[v\]\(@tool:\w+:out\)/, "v"));
};
const jsonMessage = (s, i) => JSON.parse(serializeSessionJson(s)).session.messages.filter((m) => m.role === "assistant")[i];
const json = (s, i) => {
    const m = jsonMessage(s, i), c = m.cites?.[0];
    if (!c) return "as written";
    return c.token === null ? "unresolved" : s.steps.find((st) => st.token === c.token).result;
};
/** What every reader shows for answer `i` of `s`, asserted to be `expected` in each. Each argument is one stage, `[s, i, expected, why]`; all are read before any is judged, so a failure names every stage and reader that is wrong. */
async function everyReader(...stages) {
    const got = {}, want = {};
    for (const [s, i, expected, why = "shown"] of stages) {
        got[why] = { panel: panel(s, i), card: await card(s, i), markdown: markdown(s, i), json: json(s, i) };
        want[why] = { panel: expected, card: expected, markdown: expected, json: expected };
    }
    assert.deepEqual(got, want);
}

// --- one call in every reader ---------------------------------------------------------------------------

test("A: an answer names a tool only an earlier turn ran: every reader shows that call, as the latest answer and as an older one", async () => {
    const two = [answer("one", 1), answer(cite(NAME), 2)];
    await everyReader(
        [session([FIRST, OTHER], two), 1, "FIRST", "the latest answer"],
        [session([FIRST, OTHER, step(3, NAME, "e5f6a7c", "SECOND")], [...two, answer("three", 3)]), 1, "FIRST", "the same answer once a later turn ran the tool again"],
    );
});

test("B: an answer names its own turn's call: a later call of the tool changes nothing it shows", async () => {
    await everyReader(
        [session([FIRST], [answer(cite(NAME), 1)]), 0, "FIRST", "before the later call"],
        [session([FIRST, SECOND], [answer(cite(NAME), 1), answer("two", 2)]), 0, "FIRST", "after it"],
    );
});

test("C: the Result block under an answer keeps its call while the next turn runs the tool again", () => {
    const result = (s) => ({
        panel: reads(mounted(h(AgentRunView, { s })).querySelector(".card-result")?.textContent ?? ""),
        markdown: reads(serializeSession(s).md.split(/^## /m).find((p) => /^Result/.test(p)) ?? ""),
    });
    const one = { answer: set(NAME) };
    assert.deepEqual(result(session([FIRST], [answer("one", 1)], one)), { panel: "FIRST", markdown: "FIRST" }, "the control: nothing after it");
    assert.deepEqual(result(session([FIRST, SECOND], [answer("one", 1)], { ...one, status: "pending" })), { panel: "FIRST", markdown: "FIRST" }, "a later call, not answered yet");
});

test("an answer names a tool its own turn ran twice: the last of the two", async () => {
    await everyReader(
        [session([FIRST, SECOND], [answer(cite(NAME), 2)]), 0, "SECOND"],
    );
});

// --- a name with no call to stand for ---------------------------------------------------------------------

test("a citable builtin that never ran reads unresolved, and a later turn's call does not change it", async () => {
    const one = answer(cite(NAME), 1), page = step(1, "exec", "d4e5f6b", "OTHER");
    await everyReader(
        [session([page], [one]), 0, "unresolved", "never ran"],
        [session([page, SECOND], [one, answer("two", 2)]), 0, "unresolved", "a later turn ran it"],
    );
});

test("a site's own tool that had not run by the answer's step stays text as written, and a later turn's call does not change it", async () => {
    const one = answer(cite("site_tool"), 1), page = step(1, "exec", "d4e5f6b", "OTHER");
    await everyReader(
        [session([page], [one]), 0, "as written", "never ran"],
        [session([page, step(2, "site_tool", "e5f6a7c", "SECOND")], [one, answer("two", 2)]), 0, "as written", "a later turn ran it"],
        [session([step(1, "site_tool", "a1b2c3f", "FIRST")], [one]), 0, "FIRST", "the control: it had run"],
    );
});

test("the Markdown export opens no Result block for a site's own tool that first ran after the last answer", () => {
    const results = (...steps) => serializeSession(session(steps, [answer("one", 1)], { answer: set("site_tool"), status: "pending" })).md.match(/^## Result/gm)?.length ?? 0;
    assert.equal(results(step(1, "site_tool", "a1b2c3f", "FIRST")), 1, "the control: it had run by the answer's step");
    assert.equal(results(step(1, "exec", "d4e5f6b", "OTHER"), step(2, "site_tool", "e5f6a7c", "SECOND")), 0);
});

test("a session that lost the earlier step: a builtin reads unresolved, a site's own tool as written; neither takes a later call", async () => {
    const later = (tool) => session([step(2, tool, "e5f6a7c", "SECOND")], [answer(cite(tool), 1), answer("two", 2)]);
    await everyReader(
        [later(NAME), 0, "unresolved", "a builtin"],
        [later("site_tool"), 0, "as written", "a site tool"],
    );
});

test("a builtin's bare name in prose is no citation", () => {
    const s = session([OTHER], [answer("I did not use python_exec here.", 2)]);
    assert.match(mounted(h(AgentRunView, { s })).querySelector(".msg.asst").textContent, /I did not use python_exec here\./);
    assert.equal(jsonMessage(s, 0).cites, undefined);
});

// TOOL_TOKENS.md, "Tool-name alias": "The Result block does not repeat what the reply cites. [...] a citable builtin's name
// the reply shows as unresolved is one of them", and the `answer` call keeps it as the model wrote it.
test("a citable builtin that never ran, cited in the reply and added to the answer set: the reply shows it and the Result block does not repeat it, while the call that added it keeps it as written", () => {
    const now = { id: "d4e5f6b", tool: "look", result: "42" }, added = `@tool:${NAME}:out`, block = new AnswerSet();
    block.add(answerItemFromString(added)); block.add(answerItemFromString(`@tool:${now.id}:out`));
    const left = finalizeAnswer(block, cite(NAME), [now]);
    assert.ok(!left.includes(added), "shown in the reply, as unresolved");
    assert.ok(left.includes(now.id), "an output the reply does not cite is kept");
    assert.ok(finalizeAnswer(block, "the total", [now]).includes(added), "the control: not cited in the reply, it stays in the block");
    assert.deepEqual(resolveOutputs("", cite(NAME), [now]), []);
    // The call that added it, read from the call's own place in each reader: the reply carries the same reference, so finding it anywhere proves nothing.
    const call = { seq: 1, step: 1, localStep: 1, tool: "answer", arguments: { text: added }, result: "ok", ts: 1 };
    const kept = (reply) => {
        const shown = finalizeAnswer(block, reply, [now]), s = session([call], [answer(reply, 1)], { answer: shown });
        const md = serializeSession(s).md.split(/^## /m), part = (name) => md.find((p) => p.startsWith(name)) ?? "";
        return {
            block: { set: shown.includes(added), panel: /unresolved @tool:python_exec/.test(mounted(h(AgentRunView, { s })).querySelector(".card-result")?.textContent ?? ""), markdown: part("Result").includes(NAME) },
            call: { raw: mounted(h(RawArgs, { args: s.steps[0].arguments })).textContent.includes(added), markdown: part("Step 1 · answer").includes(added), json: JSON.parse(serializeSessionJson(s)).session.steps[0].arguments.text === added },
        };
    };
    const inCall = { raw: true, markdown: true, json: true };
    assert.deepEqual(kept(cite(NAME)), { block: { set: false, panel: false, markdown: false }, call: inCall }, "the reply cites it: the block drops it, the call keeps it");
    assert.deepEqual(kept("The total is 42."), { block: { set: true, panel: true, markdown: true }, call: inCall }, "the control: the reply does not, so both carry it");
});

// --- the JSON export's field --------------------------------------------------------------------------------

test("JSON export: an answer lists each name it cites once, no hex id, and keeps its text as the model wrote it", () => {
    const text = `${cite(NAME)} Again [here](@tool:${NAME}). By id ![w](@tool:a1b2c3f:out). Missing ![x](@tool:look).`;
    const m = jsonMessage(session([FIRST], [answer(text, 1)]), 0);
    assert.equal(m.text, text);
    assert.deepEqual(m.cites, [{ name: NAME, token: "a1b2c3f" }, { name: "look", token: null }]);
    assert.equal("cites" in jsonMessage(session([FIRST], [answer("By id ![w](@tool:a1b2c3f:out).", 1)]), 0), false, "an answer that cites no name has no field");
});

// --- the upgrade: a session and an export that the code before `cites` wrote --------------------------------

// Written by that code's reducer and JSON export: turn 1 runs python_exec and cites it, turn 2 runs something else and
// cites python_exec, turn 3 runs python_exec again.
const STORED = JSON.parse(readFileSync(new URL("./fixtures/cited-name-stored.json", import.meta.url), "utf8"));

test("a stored session reads in every reader as a fresh one does: a later turn's call changes no earlier answer", async () => {
    const fresh = session([FIRST, OTHER, step(3, NAME, "e5f6a7c", "SECOND")], [answer(cite(NAME), 1), answer(cite(NAME), 2), answer("Recounted.", 3)]);
    assert.deepEqual(STORED.session.answers.map((a) => [a.atStep, a.text.includes(NAME)]), [[1, true], [2, true], [3, false]], "the fixture: two answers cite the name, then the tool runs again");
    await everyReader(
        [STORED.session, 0, "FIRST", "stored: an answer citing its own turn's call"],
        [STORED.session, 1, "FIRST", "stored: an answer citing a call only turn 1 had run"],
        [fresh, 0, "FIRST", "fresh: its own turn's call"],
        [fresh, 1, "FIRST", "fresh: the earlier turn's call"],
    );
});

test("an export written before `cites` still validates, and says nothing about what a name meant", () => {
    const schema = JSON.parse(readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"));
    const answers = STORED.export.session.messages.filter((m) => m.role === "assistant");
    assert.deepEqual(answers.map((m) => "cites" in m), [false, false, false], "the old export has no such key, on answers that cite a name too");
    assert.deepEqual(validate(STORED.export, schema), [], "the old export conforms to today's schema");
    assert.equal(schema.$defs.ExportMessage.required.includes("cites"), false, "so a consumer reads its absence as not stated, not as a fault");
    assert.deepEqual(jsonMessage(STORED.session, 1).cites, [{ name: NAME, token: "a1b2c3f" }], "exported again, the same session states the call");
});
