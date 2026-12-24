// A proposed rule's approval card drawn from its fields (`RuleCard`), and the words its approval is asked in.

import { test, after } from "node:test";
import assert from "node:assert";
import helpers from "./helpers.js";
import sidebar from "./sidebar-helpers.js";

const { closeSidebarWorlds, loadSidebarWorld } = helpers;
const { agentStart, agentStep } = sidebar;
after(closeSidebarWorlds);

const MARKUP = "<img src=x onerror=alert(1)> [a](javascript:alert(1)) **b**";
const card = (over = {}) => ({
    effect: "allow", title: "Run matching ml.sh calls without asking, in this session", under: ["A call its manifest does not describe still asks."],
    rows: [{ label: "Program", value: "git", code: true }, { label: "Paths", value: "also secret files", wide: true }, { label: MARKUP, value: MARKUP }],
    also: { title: "This also allows", effects: [{ label: "Runs a program", flags: ["--ext-diff", "--textconv"] }, { label: "Writes a file", flags: ["--output"] }], lines: [{ code: "frob", text: "no manifest describes this program" }, { text: "a secret file" }] },
    matches: "Matches 1 of this run's 3 ml.sh calls.", label: { title: "The model calls this rule", text: MARKUP },
    sentence: "argv[0] is git.", sentenceOpen: false, ...over,
});
const SOURCE = 'c.argv[0] === "git"';
const step = (hash, over = {}, c = card()) => agentStep(hash, 1, {
    seq: 1, pending: true, awaitingApproval: true, tool: "propose_policy", arguments: { rules: [] },
    renderIn: { type: "code", text: SOURCE, lang: "javascript", format: true, note: "THE PROSE NOTE", card: c }, ...over,
});

/** The transcript of one run with one pending step. */
async function shown(hash, st) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "propose"));
    await w.dispatch(st);
    w.shadow.querySelector(".row").click();
    await w.flush();
    return w;
}
const EVERY = ["Run matching ml.sh calls", "does not describe still asks", "Program", "git", "also secret files", "This also allows", "Runs a program", "--ext-diff", "--textconv", "Writes a file", "--output", "frob", "no manifest describes this program", "a secret file", "Matches 1 of", "The model calls this rule"];

// --- the card: everything is on screen, only the rule in words folds ------------------------------------

test("every row, chip and line of a rule card is drawn, in place of the note, and markup stays text", async () => {
    const w = await shown("rc1", step("rc1"));
    const el = w.shadow.querySelector(".rulec");
    assert.ok(el, "the card is drawn");
    for (const s of EVERY) assert.ok(el.textContent.includes(s), `missing: ${s}`);
    assert.ok(el.textContent.includes(MARKUP), "a label and a value keep their markup as typed");
    assert.equal(el.querySelector("img, a"), null, "no element is made from a string");
    assert.equal(el.querySelector("details"), null);
    for (const n of el.querySelectorAll(".rulec-row, .rulec-flag, .rulec-line")) assert.equal(n.closest('[aria-hidden="true"], details:not([open])'), null);
    assert.ok(!w.shadow.querySelector(".astep.tool").textContent.includes("THE PROSE NOTE"), "the note is not drawn beside the card");
    assert.ok(el.querySelector(".rulec-code .code"), "the rule's code");
    assert.ok(el.querySelector(".rulec-code .code-tools"), "its tools sit over the code, not the title");
    assert.ok(el.querySelector(".rulec-warn") && el.querySelector(".rulec-also.warn"));
});

test("the card is drawn in the spec's order: what the rule does, its rows, what else it covers, the count, the model's name, the code, the sentence", async () => {
    const w = await shown("rc2", step("rc2", {}, card({ sentenceOpen: true })));
    const el = w.shadow.querySelector(".rulec");
    const parts = [".rulec-title", ".rulec-under", ".rulec-rows", ".rulec-also", ".rulec-matches", ".rulec-name", ".rulec-code", ".rulec-sentence"].map((s) => [s, el.querySelector(s)]);
    assert.deepEqual(parts.filter(([, n]) => !n).map(([s]) => s), []);
    const { DOCUMENT_POSITION_FOLLOWING: AFTER } = w.shadow.ownerDocument.defaultView.Node;
    for (let i = 1; i < parts.length; i++) assert.ok(parts[i - 1][1].compareDocumentPosition(parts[i][1]) & AFTER, `${parts[i][0]} after ${parts[i - 1][0]}`);
});

test("the rule in words is open when `sentenceOpen` is true or missing, closed when false", async () => {
    for (const [hash, sentenceOpen, want] of [["so1", true, "true"], ["so2", false, "false"], ["so3", undefined, "true"]]) {
        const w = await shown(hash, step(hash, {}, card({ sentenceOpen })));
        const head = w.shadow.querySelector(".rulec .disc-head");
        assert.match(head.textContent, /The rule in words/);
        assert.equal(head.getAttribute("aria-expanded"), want, String(sentenceOpen));
    }
});

test("ask and deny carry no warning class; an effect this version does not know keeps the amber box", async () => {
    const rows = [{ label: "Program", value: "git" }];
    for (const [hash, effect, amber] of [["ef1", "ask", false], ["ef2", "deny", false], ["ef3", "later-effect", true]]) {
        const w = await shown(hash, step(hash, {}, card({ effect, rows })));
        assert.equal(!!w.shadow.querySelector(".rulec-also.warn"), amber, effect);
        assert.equal(w.shadow.querySelector(".rulec-warn"), null);
        assert.ok(w.shadow.querySelector(".rulec").textContent.includes("--ext-diff"), "the warnings are still listed");
    }
});

test("a card from another version with fields missing draws what it has", async () => {
    const w = await shown("old", step("old", {}, { effect: "allow", title: "T", also: { lines: [{ text: "a secret file" }] } }));
    assert.match(w.shadow.querySelector(".rulec").textContent, /a secret file/);
});

test("several rules draw one card each", async () => {
    const rules = ["allow", "deny"].map((effect) => ({ effect, source: SOURCE, note: "N", card: card({ effect }) }));
    const w = await shown("two", step("two", { renderIn: { type: "code", text: SOURCE, lang: "javascript", note: "N", rules, adds: 2 } }));
    assert.equal(w.shadow.querySelectorAll(".rule-section .rulec").length, 2);
    assert.equal(w.shadow.querySelector(".astep-approve .appr-ask").textContent, "Accept these 2 policies?");
    w.shadow.querySelector(".astep-approve .appr-info").click();
    await w.flush();
    assert.match(w.shadow.querySelector(".chat-dialog .appr-why").textContent, /One Accept adds these 2 policies to this session/);
});

// --- the question and the button, by the step's tool name -----------------------------------------------

test("the step asks 'Accept this policy?' with Accept and Deny, for every kind of rule", async () => {
    const w = await shown("q1", step("q1", { renderIn: { type: "code", text: SOURCE, lang: "javascript", note: "a fetch rule" } }));
    const gate = w.shadow.querySelector(".astep-approve");
    assert.equal(gate.querySelector(".appr-ask").textContent, "Accept this policy?");
    assert.equal(gate.querySelector(".appr-btn.yes").textContent, "Accept");
    assert.match(gate.textContent, /Deny/);
    gate.querySelector(".appr-info").click();
    await w.flush();
    const why = w.shadow.querySelector(".chat-dialog .appr-why").textContent;
    assert.match(why, /Accept adds what is proposed here to this session/);
    assert.doesNotMatch(why, /Approve runs this one call/);
});

test("the corner card asks the same, and Enter still accepts", async () => {
    const w = await loadSidebarWorld();
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("q2", "propose"));
    await w.dispatch(step("q2"));
    await w.flush();
    const foot = w.shadow.querySelector(".card-foot");
    assert.equal(foot.querySelector(".appr-ask").textContent, "Accept this policy?");
    assert.match(foot.querySelector(".appr-btn.yes").textContent, /^Accept /);
    assert.ok(w.shadow.querySelector(".card-body .rulec"), "the card's body is the rule card");
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    w.window.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(posted.find((m) => m.__mlSidebarApp === "approval")?.decision, true);
});

test("another tool whose descriptor has a card keeps the ordinary question and Approve", async () => {
    const w = await shown("q3", step("q3", { tool: "page_tool" }));
    const gate = w.shadow.querySelector(".astep-approve");
    assert.match(gate.querySelector(".appr-ask").textContent, /Approve running page_tool\?/);
    assert.equal(gate.querySelector(".appr-btn.yes").textContent, "Approve");
});
