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
    assert.ok(el.querySelector(".rulec-warn") && el.querySelector(".rulec-also.warn"));
});

test("the card is drawn in the spec's order: what the rule does, its rows, what else it covers, the count, the model's name, the sentence", async () => {
    const w = await shown("rc2", step("rc2", {}, card({ sentenceOpen: true })));
    const el = w.shadow.querySelector(".rulec");
    const parts = [".rulec-title", ".rulec-under", ".rulec-rows", ".rulec-also", ".rulec-matches", ".rulec-name", ".rulec-sentence"].map((s) => [s, el.querySelector(s)]);
    assert.deepEqual(parts.filter(([, n]) => !n).map(([s]) => s), []);
    const { DOCUMENT_POSITION_FOLLOWING: AFTER } = el.ownerDocument.defaultView.Node;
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

// --- the code switch: the rule as it is stored and run, and the model's own text under it ----------------

const WRITTEN = "(c) => c.argv[0] == 'git' // only reads";
const codeSwitch = (root) => root.querySelector(".rulec button.rulec-switch");

test("the code side keeps what the rule does, the lines under it and what else it covers, and shows the stored rule", async () => {
    const w = await shown("cs1", step("cs1"));
    const el = () => w.shadow.querySelector(".rulec"), sw = () => codeSwitch(w.shadow);
    assert.equal(sw().textContent.trim(), "code");
    assert.equal(sw().getAttribute("aria-pressed"), "false", "a card opens on its first side");
    assert.equal(el().querySelector(".rulec-code"), null, "the code is on the other side");
    sw().click();
    await w.flush();
    assert.equal(sw().getAttribute("aria-pressed"), "true");
    for (const s of ["Run matching ml.sh calls", "does not describe still asks", "This also allows", "--ext-diff", "--output", "a secret file"]) assert.ok(el().textContent.includes(s), `missing: ${s}`);
    assert.ok(el().querySelector(".rulec-also.warn"), "the box keeps its warning colour");
    assert.equal(el().querySelector(".rulec-rows"), null);
    assert.equal(el().querySelector(".rulec-code .code").textContent.trim(), SOURCE);
    assert.ok(el().querySelector(".rulec-code .code-tools"), "its tools sit over the code, not the title");
    assert.equal(el().querySelector(".rulec-written"), null, "no second text where the worker sent none");
    sw().click();
    await w.flush();
    assert.ok(el().querySelector(".rulec-rows") && !el().querySelector(".rulec-code"));
});

test("where the model wrote the rule differently its own text is under the stored rule, headed, and Accept does not wait for it", async () => {
    const w = await shown("cs2", step("cs2", {}, card({ written: WRITTEN })));
    assert.ok(!w.shadow.querySelector(".rulec").textContent.includes("only reads"), "not on the first side");
    assert.equal(w.shadow.querySelector(".astep-approve .appr-btn.yes").getAttribute("aria-disabled"), null);
    codeSwitch(w.shadow).click();
    await w.flush();
    const code = w.shadow.querySelector(".rulec-code"), own = w.shadow.querySelector(".rulec-written");
    assert.equal(own.querySelector(".rulec-written-title").textContent, "As the model wrote it");
    assert.equal(own.querySelector("pre").textContent, WRITTEN);
    assert.ok(code.compareDocumentPosition(own) & own.ownerDocument.defaultView.Node.DOCUMENT_POSITION_FOLLOWING, "under the stored rule");
    assert.ok(!code.textContent.includes("only reads"));
});

test("the model's own text is drawn as text only: no element, no link, and a direction override is shown as a mark", async () => {
    const w = await shown("cs3", step("cs3", {}, card({ written: `(c) => true // ${MARKUP} https://evil.example/x \u202Egnp.exe` })));
    codeSwitch(w.shadow).click();
    await w.flush();
    const own = w.shadow.querySelector(".rulec-written");
    assert.ok(own.textContent.includes(MARKUP) && own.textContent.includes("https://evil.example/x"));
    assert.equal(own.querySelector("a, img, [title], [data-tip]"), null);
    assert.ok(!own.textContent.includes("\u202E"), "the character itself is not drawn");
    assert.match(own.textContent, /U\+202E/);
});

// --- several rules: a deck, and Accept waits until each card was shown ------------------------------------

/** A proposal of rules, one card each: the first `held` of them in the session already. */
const proposal = (effects, held = 0) => ({
    type: "code", lang: "javascript", note: "N", adds: effects.length - held,
    text: effects.map((e, i) => `// Rule ${i + 1} of ${effects.length}: ${e}\n${SOURCE}`).join("\n\n"),
    rules: effects.map((effect, i) => ({ effect, source: SOURCE, note: `N${i}`, card: card({ effect, title: `Title ${i + 1}`, ...(i < held ? { under: ["Already in this session, so nothing is added for this one."] } : {}) }) })),
});
const line = (root) => root.querySelector(".appr-wait")?.textContent;
const cards = (root) => [...root.querySelectorAll(".rulec-title")].map((n) => n.textContent);

test("several rules are a deck: one card in sight, and a line for each rule that says in words which carries a warning", async () => {
    const w = await shown("dk1", step("dk1", { renderIn: proposal(["allow", "deny"]) }));
    const deck = () => w.shadow.querySelector(".rule-deck");
    assert.deepEqual(cards(deck()), ["Title 1"]);
    const lines = () => [...w.shadow.querySelectorAll(".rule-list .rule-line")];
    assert.equal(lines().length, 2);
    for (const [i, effect] of ["allow", "deny"].entries()) for (const t of [String(i + 1), effect, `Title ${i + 1}`]) assert.ok(lines()[i].textContent.includes(t), `line ${i + 1}: ${t}`);
    assert.deepEqual(lines().map((l) => /carries a warning/.test(l.textContent)), [true, false], "a deny lets nothing run");
    lines()[1].click();
    await w.flush();
    assert.deepEqual(cards(deck()), ["Title 2"], "a line opens its card");
    assert.equal(lines().length, 2, "the list stays");
    assert.equal(w.shadow.querySelector(".astep-approve .appr-ask").textContent, "Accept these 2 policies?");
    w.shadow.querySelector(".astep-approve .appr-info").click();
    await w.flush();
    assert.match(w.shadow.querySelector(".chat-dialog .appr-why").textContent, /One Accept adds these 2 policies to this session/);
});

test("each card of a deck opens on its first side, also after the one before was turned to its code", async () => {
    const w = await shown("dk2", step("dk2", { renderIn: proposal(["allow", "ask"]) }));
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.ok(w.shadow.querySelector(".rulec-code"));
    w.shadow.querySelector(".rule-deck-next").click();
    await w.flush();
    assert.ok(w.shadow.querySelector(".rulec-rows") && !w.shadow.querySelector(".rulec-code"));
});

test("the step: Accept does nothing until each card was shown, one already held included, and the line counts what is left", async () => {
    const w = await shown("dk3", step("dk3", { renderIn: proposal(["allow", "deny", "ask"], 1) }));
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    const gate = () => w.shadow.querySelector(".astep-approve"), yes = () => gate().querySelector(".appr-btn.yes");
    const answers = () => posted.filter((m) => m.__mlSidebarApp === "approval");
    for (const left of [2, 1]) {
        assert.equal(line(gate()), `See every policy to accept. ${left} of 3 not seen yet.`);
        assert.equal(yes().getAttribute("aria-disabled"), "true");
        yes().click();
        await w.flush();
        assert.deepEqual(answers(), []);
        w.shadow.querySelector(".rule-deck-next").click();
        await w.flush();
    }
    assert.equal(line(gate()), undefined);
    assert.equal(yes().getAttribute("aria-disabled"), null);
    w.shadow.querySelector(".rule-deck-prev").click();
    await w.flush();
    assert.equal(line(gate()), undefined, "shown once is enough");
    yes().click();
    await w.flush();
    assert.deepEqual(answers().map((m) => m.decision), [true]);
});

/** The corner card over one pending step, with what it posts and a key press at a target. */
async function corner(hash, renderIn) {
    const w = await loadSidebarWorld();
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart(hash, "propose"));
    await w.dispatch(step(hash, { renderIn }));
    await w.flush();
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    const key = async (k, over = {}, at = w.window) => { at.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: k, bubbles: true, composed: true, cancelable: true, ...over })); await w.flush(); };
    return { w, key, foot: () => w.shadow.querySelector(".card-foot"), answers: () => posted.filter((m) => m.__mlSidebarApp === "approval").map((m) => m.decision), next: () => w.shadow.querySelector(".rule-deck-next") };
}

test("the corner card: neither Accept nor Enter answers until each card was shown, one already held included", async () => {
    const c = await corner("dk4", proposal(["allow", "deny", "ask"], 1));
    assert.deepEqual(cards(c.w.shadow), ["Title 1"]);
    for (const left of [2, 1]) {
        assert.equal(line(c.foot()), `See every policy to accept. ${left} of 3 not seen yet.`);
        assert.equal(c.foot().querySelector(".appr-btn.yes").getAttribute("aria-disabled"), "true");
        c.foot().querySelector(".appr-btn.yes").click();
        await c.key("Enter");
        assert.deepEqual(c.answers(), []);
        c.next().click();
        await c.w.flush();
    }
    assert.equal(line(c.foot()), undefined);
    await c.key("Enter", { repeat: true });
    assert.deepEqual(c.answers(), [], "a held Enter is not an answer");
    await c.key("Enter");
    assert.deepEqual(c.answers(), [true]);
});

test("the corner card: Enter on a control of the deck, or on the code switch, never answers", async () => {
    const c = await corner("dk5", proposal(["allow", "deny"]));
    c.next().click();
    await c.w.flush();
    for (const at of [".rule-deck-prev", ".rule-line", ".rulec-switch"]) await c.key("Enter", {}, c.w.shadow.querySelector(at));
    assert.deepEqual(c.answers(), []);
    await c.key("Enter");
    assert.deepEqual(c.answers(), [true], "the same card takes an Enter pressed elsewhere");
});

test("Deny answers at once, on the step and on the corner card, by button and by Escape", async () => {
    const w = await shown("dk6", step("dk6", { renderIn: proposal(["allow", "deny"]) }));
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    w.shadow.querySelector(".astep-approve .appr-btn.no").click();
    await w.flush();
    assert.equal(posted.find((m) => m.__mlSidebarApp === "approval")?.decision, false);
    const b = await corner("dk7", proposal(["allow", "deny"]));
    b.foot().querySelector(".appr-btn.no").click();
    const k = await corner("dk8", proposal(["allow", "deny"]));
    await k.key("Escape");
    assert.deepEqual([b.answers(), k.answers()], [[false], [false]]);
});

test("a proposal with a rule that has no card of fields is no deck: every rule is drawn at once and Accept answers", async () => {
    const d = proposal(["allow", "deny"]);
    const w = await shown("dk9", step("dk9", { renderIn: { ...d, rules: [d.rules[0], { effect: "deny", source: "c.host === 'x.example'", note: "THE FETCH NOTE" }] } }));
    assert.equal(w.shadow.querySelector(".rule-deck, .rule-list"), null);
    assert.equal(w.shadow.querySelectorAll(".rule-section").length, 2);
    assert.match(w.shadow.querySelector(".astep.tool").textContent, /Title 1[\s\S]*THE FETCH NOTE/);
    assert.equal(line(w.shadow), undefined);
    assert.equal(w.shadow.querySelector(".astep-approve .appr-btn.yes").getAttribute("aria-disabled"), null);
});

test("a deck drawn with no step to keep what was shown for draws every rule at once, and nothing holds Accept back", async () => {
    const d = proposal(["allow", "deny"]);
    const w = await shown("dk10", { ...step("dk10", { renderIn: d }), seq: undefined });
    assert.equal(w.shadow.querySelector(".rule-deck"), null);
    assert.deepEqual(cards(w.shadow), ["Title 1", "Title 2"]);
    const { unseenRules } = await import("../src/sidebar/card/rule-seen.ts");
    assert.equal(unseenRules(undefined, d), 0);
    assert.equal(unseenRules("h:1", d), 2, "the control: with a step they are kept");
});

test("another proposal on the same step starts unseen", async () => {
    const { noteRuleShown, unseenRules } = await import("../src/sidebar/card/rule-seen.ts");
    const a = proposal(["allow", "deny"]), b = proposal(["allow", "ask"]);
    noteRuleShown("h:2", a, 0); noteRuleShown("h:2", a, 1);
    assert.deepEqual([unseenRules("h:2", a), unseenRules("h:2", b), unseenRules("h:3", a)], [0, 2, 2]);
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
