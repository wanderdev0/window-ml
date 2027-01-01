// A proposed rule's approval card drawn from its fields (`RuleCard`), and the words its approval is asked in.

import { test, after } from "node:test";
import assert from "node:assert";
import { sameNodeLoose, sameNodes } from "./same-node.mjs";
import { readFileSync } from "node:fs";
import helpers from "./helpers.js";
import sidebar from "./sidebar-helpers.js";

const { closeSidebarWorlds, loadSidebarWorld } = helpers;
const { agentStart, agentStep, untilUnheld, actInCard, fire } = sidebar;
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
    await untilUnheld(w.shadow);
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
    sameNodeLoose(el.querySelector("img, a"), null, "no element is made from a string");
    sameNodeLoose(el.querySelector("details"), null);
    for (const n of el.querySelectorAll(".rulec-row, .rulec-flag, .rulec-line")) sameNodeLoose(n.closest('[aria-hidden="true"], details:not([open])'), null);
    assert.ok(!w.shadow.querySelector(".astep.tool").textContent.includes("THE PROSE NOTE"), "the note is not drawn beside the card");
    assert.ok(el.querySelector(".rulec-warn") && el.querySelector(".rulec-also.warn"));
});

// --- the "also" box: closed only where the worker sent a closed line ----------------------------------------

const CLOSED = "This also covers: runs a program (2), writes a file (1), a secret file";
const quietCard = (effect, over = {}) => {
    const c = card({ effect });
    return { ...c, also: { ...c.also, title: "This also covers", closed: CLOSED, lines: [{ code: "frob", text: "no manifest describes this program", outside: true }, { text: "a secret file" }], ...over } };
};
const hidden = (n) => !!n.closest('[aria-hidden="true"]');

test("an ask or a deny draws its box closed under the worker's line, and one click opens the whole list, on both sides", async () => {
    for (const effect of ["ask", "deny"]) {
        const w = await shown(`af-${effect}`, step(`af-${effect}`, {}, quietCard(effect)));
        const box = () => w.shadow.querySelector(".rulec-also"), head = () => box().querySelector(".disc-head");
        const inside = () => [...box().querySelectorAll(".rulec-flag, .rulec-line")].filter((n) => !n.textContent.includes("frob"));
        const check = async (side) => {
            assert.equal(head().textContent.trim(), CLOSED, side);
            assert.equal(head().getAttribute("aria-expanded"), "false", side);
            assert.equal(inside().length, 4, side);
            assert.ok(inside().every(hidden), `${side}: the list is closed`);
            const out = [...box().querySelectorAll(".rulec-line")].filter((n) => !hidden(n)).map((n) => n.textContent);
            assert.deepEqual(out, ["frob: no manifest describes this program"], `${side}: outside, in full`);
            head().click();
            await w.flush();
            assert.ok(inside().length === 4 && !inside().some(hidden), `${side}: open`);
        };
        await check("first side");
        head().click();
        await w.flush();
        codeSwitch(w.shadow).click();
        await w.flush();
        await check("code side");
    }
});

test("an allow's box is closed as well, in the warning's colour, with every line outside it", async () => {
    const c = card(), closed = "This also allows: runs a program (2), writes a file (1)";
    const w = await shown("ac1", step("ac1", {}, { ...c, also: { ...c.also, closed, lines: c.also.lines.map((l) => ({ ...l, outside: true })) } }));
    const box = w.shadow.querySelector(".rulec-also.warn"), flags = [...box.querySelectorAll(".rulec-flag")], lines = [...box.querySelectorAll(".rulec-line")];
    assert.equal(box.querySelector(".disc-head").textContent.trim(), closed);
    assert.ok(flags.length === 3 && flags.every(hidden));
    assert.ok(lines.length === 2 && !lines.some(hidden));
    box.querySelector(".disc-head").click();
    await w.flush();
    assert.ok(!flags.some(hidden));
});

test("on the code side too the card stands in place of the note", async () => {
    const w = await shown("rc3", step("rc3"));
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.ok(w.shadow.querySelector(".rulec-code"), "control: the code side");
    assert.ok(!w.shadow.querySelector(".astep.tool").textContent.includes("THE PROSE NOTE"));
});

/** A deny's card exactly as the version before the closed line stored it. */
const STORED = JSON.parse(String.raw`{"effect":"deny","title":"Refuse matching ml.sh calls without asking, in this session","under":[],"rows":[{"label":"Program","value":"git or frob","code":true},{"label":"Subcommand","value":"any subcommand"},{"label":"Argument 1","value":"log","code":true},{"label":"Arguments","value":"1 or more"},{"label":"Paths","value":"also outside your workspace folders, also secret files"},{"label":"Working folder","value":"/w/proj","code":true},{"label":"Repositories whose config can run a program","value":"matched, also when the config could not be read"},{"label":"Runs","value":"in the sandbox on this computer, on this computer without the sandbox or in a container"}],"also":{"title":"This also covers","effects":[{"label":"Writes a file","flags":["git log --output"]},{"label":"Names a path","flags":["git log --output","git log -O"]},{"label":"Runs a program","flags":["git log --ext-diff","git log --textconv","git log --show-signature"]}],"lines":[{"code":"frob","text":"no manifest describes this program, so what it can do is unknown"},{"text":"a working folder outside your workspace folders"}]},"matches":"No ml.sh calls in this run yet.","label":{"title":"The model calls this rule","text":"No log"},"sentence":"argv[0] is one of \"git\" or \"frob\", and argv[1] is \"log\", and cwd.path is \"/w/proj\"","sentenceOpen":false}`);

test("a card stored before there was a closed line is drawn open, whole", async () => {
    const w = await shown("st1", step("st1", {}, STORED));
    const box = w.shadow.querySelector(".rulec-also"), flags = [...box.querySelectorAll(".rulec-flag")], lines = [...box.querySelectorAll(".rulec-line")];
    assert.deepEqual(flags.map((n) => n.textContent), STORED.also.effects.flatMap((x) => x.flags));
    assert.equal(lines.length, STORED.also.lines.length);
    assert.ok(flags.length && lines.length && ![...flags, ...lines].some(hidden));
    assert.equal(box.querySelector(".rulec-also-title").textContent, "This also covers");
    sameNodeLoose(box.querySelector(".disc-head"), null);
});

test("a card stored before an API write had a phrase of its own is drawn with its stored words, and none is added", async () => {
    const { card: old } = JSON.parse(readFileSync(new URL("./fixtures/rule-card-before-api-writes.json", import.meta.url), "utf8")).renderIn;
    const w = await shown("st2", step("st2", {}, old)), box = w.shadow.querySelector(".rulec-also");
    assert.equal(box.querySelector(".disc-head").textContent.trim(), old.also.closed);
    assert.deepEqual([...box.querySelectorAll(".rulec-flag")].map((n) => n.textContent), old.also.effects.flatMap((e) => e.flags));
    assert.ok(!w.shadow.querySelector(".rulec").textContent.toLowerCase().includes("changes data online"));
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
        sameNodeLoose(w.shadow.querySelector(".rulec-warn"), null);
        assert.ok(w.shadow.querySelector(".rulec").textContent.includes("--ext-diff"), "the warnings are still listed");
    }
});

test("a card from another version with fields missing draws what it has", async () => {
    const w = await shown("old", step("old", {}, { effect: "allow", title: "T", also: { lines: [{ text: "a secret file" }] } }));
    assert.match(w.shadow.querySelector(".rulec").textContent, /a secret file/);
});

// --- the code switch: the rule as it is stored and run, or the model's own text of it --------------------

const WRITTEN = "(c) => c.argv[0] == 'git' // only reads";
const codeSwitch = (root) => root.querySelector(".rulec button.rulec-switch");
/** The two buttons over the code, [what runs, the model's own]; none where the texts do not differ. */
const which = (root) => [...root.querySelectorAll(".rulec .rulec-which button")];
/** The code side, then the model's own text where the card offers it: that text, or undefined. */
const ownText = async (w) => {
    codeSwitch(w.shadow).click();
    await w.flush();
    which(w.shadow)[1]?.click();
    await w.flush();
    return w.shadow.querySelector(".rulec-written pre")?.textContent;
};

test("the code side keeps what the rule does, the lines under it and what else it covers, and shows the stored rule", async () => {
    const w = await shown("cs1", step("cs1"));
    const el = () => w.shadow.querySelector(".rulec"), sw = () => codeSwitch(w.shadow);
    assert.equal(sw().textContent.trim(), "code");
    assert.equal(sw().getAttribute("aria-pressed"), "false", "a card opens on its first side");
    sameNodeLoose(el().querySelector(".rulec-code"), null, "the code is on the other side");
    sw().click();
    await w.flush();
    assert.equal(sw().getAttribute("aria-pressed"), "true");
    for (const s of ["Run matching ml.sh calls", "does not describe still asks", "This also allows", "--ext-diff", "--output", "a secret file"]) assert.ok(el().textContent.includes(s), `missing: ${s}`);
    assert.ok(el().querySelector(".rulec-also.warn"), "the box keeps its warning colour");
    sameNodeLoose(el().querySelector(".rulec-rows"), null);
    assert.equal(el().querySelector(".rulec-code .code").textContent.trim(), SOURCE);
    assert.ok(el().querySelector(".rulec-code .code-tools"), "its tools sit over the code, not the title");
    sameNodes(which(w.shadow), [], "no choice where the worker sent no second text");
    sameNodeLoose(el().querySelector(".rulec-written"), null);
    sw().click();
    await w.flush();
    assert.ok(el().querySelector(".rulec-rows") && !el().querySelector(".rulec-code"));
});

test("where the model wrote the rule differently two buttons choose the text, the code that runs first, and Accept does not wait for it", async () => {
    const STRICTER = "A stricter rule that matches the call still wins.";
    const w = await shown("cs2", step("cs2", { arguments: { effect: "allow", when: WRITTEN, label: "x" } }, card({ written: 0, under: ["A call its manifest does not describe still asks.", STRICTER] })));
    /** Under either button: the lines under the title and the whole amber box. */
    const both = (side) => {
        const el = w.shadow.querySelector(".rulec"), box = el.querySelector(".rulec-also.warn").textContent;
        assert.deepEqual([...el.querySelectorAll(".rulec-under")].map((n) => n.textContent), ["A call its manifest does not describe still asks.", STRICTER], side);
        for (const t of ["This also allows", "--ext-diff", "--textconv", "--output", "frob", "a secret file"]) assert.ok(box.includes(t), `${side}, missing: ${t}`);
    };
    const code = () => w.shadow.querySelector(".rulec-code .code").textContent.trim(), pressed = () => which(w.shadow).map((b) => b.getAttribute("aria-pressed"));
    assert.ok(!w.shadow.querySelector(".rulec").textContent.includes("only reads"), "not on the first side");
    assert.equal(w.shadow.querySelector(".astep-approve .appr-btn.yes").getAttribute("aria-disabled"), null);
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.deepEqual(which(w.shadow).map((b) => b.textContent), ["What runs", "As the model wrote it"]);
    assert.deepEqual(pressed(), ["true", "false"]);
    assert.equal(code(), SOURCE);
    sameNodeLoose(w.shadow.querySelector(".rulec-written"), null, "one text at a time");
    both("what runs");
    which(w.shadow)[1].click();
    await w.flush();
    assert.deepEqual(pressed(), ["false", "true"]);
    assert.equal(w.shadow.querySelectorAll(".rulec-code .code").length, 1);
    assert.equal(w.shadow.querySelector(".rulec-written pre").textContent, WRITTEN, "the exact characters, not laid out again");
    assert.match(w.shadow.querySelector(".rulec-written .hljs-comment").textContent, /only reads/, "coloured as code, its comment too");
    both("the model's own text");
    which(w.shadow)[0].click();
    await w.flush();
    assert.equal(code(), SOURCE);
    which(w.shadow)[1].click();
    await w.flush();
    codeSwitch(w.shadow).click();
    await w.flush();
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.deepEqual(pressed(), ["true", "false"], "the code side opens on the code that runs each time");
    assert.equal(code(), SOURCE);
});

test("the model's own text keeps its own layout, however it was spaced", async () => {
    const when = "(c)=>{return c.argv[0]=='git'&&c.argv.length<3}   // packed";
    const w = await shown("cs4b", step("cs4b", { arguments: { effect: "allow", when, label: "x" } }, card({ written: 0 })));
    assert.equal(await ownText(w), when);
});

test("the model's own text is drawn as text only, coloured or not: no element, no control, and a hidden or direction character is a mark", async () => {
    const body = (n) => `${MARKUP} https://evil.example/x 192.168.1.9 @tool:abc123 ${n}\u202Egnp\u200B.exe`;
    const when = `(c) => c.argv[0] === "${body("in a string").replaceAll('"', "'")}" // ${body("in a comment")}`;
    const w = await shown("cs3", step("cs3", { arguments: { rules: [{ effect: "allow", when, label: "x" }] } }, card({ written: 0 })));
    await ownText(w);
    const own = w.shadow.querySelector(".rulec-written");
    sameNodeLoose(own.querySelector("a, button, img, script, input, [title], [data-tip], [onclick], [role], [tabindex], .tt, .code-tools"), null);
    assert.ok(!/[\u202E\u200B]/.test(own.textContent), "the characters themselves are not drawn");
    const drawn = (t) => t.replaceAll("\u202E", "\u27E8U+202E\u27E9").replaceAll("\u200B", "\u27E8U+200B\u27E9");
    assert.equal(own.querySelector("pre").textContent, drawn(when), "every other character is there as written");
    for (const kind of ["hljs-string", "hljs-comment"]) assert.deepEqual([...own.querySelectorAll(`.${kind} .ctl-mark`)].map((m) => m.textContent), ["\u27E8U+202E\u27E9", "\u27E8U+200B\u27E9"], kind);
});

test("the model's own text is the one at the place the worker names, so a repeat left out of the deck shifts no text to another rule", async () => {
    const rules = ["(c) => 'first'", "(c) => 'a repeat'", "(c) => 'third'"].map((when) => ({ effect: "allow", when, label: "x" }));
    const d = proposal(["allow", "deny"]);
    d.rules[0].card.written = 0; d.rules[1].card.written = 2;
    const w = await shown("cs4", step("cs4", { arguments: { rules }, renderIn: d }));
    const own = () => ownText(w);
    assert.equal(await own(), rules[0].when);
    w.shadow.querySelectorAll(".rule-list .rule-line")[1].click();
    await w.flush();
    assert.equal(await own(), rules[2].when);
    w.shadow.querySelectorAll(".rule-list .rule-line")[0].click();
    await w.flush();
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.deepEqual(which(w.shadow).map((b) => b.getAttribute("aria-pressed")), ["true", "false"], "back on the first card, the code that runs is first again");
    assert.equal(w.shadow.querySelector(".rulec-code .code").textContent.trim(), SOURCE);
});

test("the two buttons over the code carry no tooltip", async () => {
    const w = await shown("cs10", step("cs10", { arguments: { effect: "allow", when: WRITTEN, label: "x" } }, card({ written: 0 })));
    codeSwitch(w.shadow).click();
    await w.flush();
    assert.equal(which(w.shadow).length, 2, "control: the buttons are drawn");
    sameNodeLoose(w.shadow.querySelector(".rulec-which .tt-pop, .rulec-which [role='tooltip']"), null);
});

test("a proposal drawn a section per rule offers the model's own text too", async () => {
    const d = proposal(["allow", "deny"]);
    d.rules[0].card.written = 0;
    delete d.rules[1].card;
    const w = await shown("cs11", step("cs11", { arguments: { rules: [{ when: WRITTEN }] }, renderIn: d }));
    assert.equal(w.shadow.querySelectorAll(".rule-section").length, 2, "control: sections, not a deck");
    assert.equal(await ownText(w), WRITTEN);
});

test("arguments that hold no text at the named place draw the stored rule alone", async () => {
    for (const [hash, args] of [["cs5", {}], ["cs6", { rules: [null] }], ["cs7", { rules: [{ when: 5 }] }], ["cs8", undefined], ["cs9", { rules: "x" }]]) {
        const w = await shown(hash, step(hash, { arguments: args }, card({ written: 0 })));
        codeSwitch(w.shadow).click();
        await w.flush();
        assert.equal(w.shadow.querySelector(".rulec-code .code").textContent.trim(), SOURCE, hash);
        sameNodeLoose(w.shadow.querySelector(".rulec-which"), null, hash);
    }
});

test("a place that is no rule of the call draws the stored rule alone", async () => {
    const args = { rules: [{ effect: "allow", when: WRITTEN, label: "x" }] };
    const own = async (hash, written, a) => { const w = await shown(hash, step(hash, { arguments: a }, card({ written }))); const got = await ownText(w); if (got === undefined) { sameNodes(which(w.shadow), []); assert.equal(w.shadow.querySelector(".rulec-code .code").textContent.trim(), SOURCE); } return got; };
    assert.equal(await own("pl", 0, args), WRITTEN, "the control: a real place");
    for (const [i, bad] of [1, -1, 0.5, "0", null, true, {}, [0], WRITTEN].entries()) assert.equal(await own(`pl${i}`, bad, args), undefined, JSON.stringify(bad));
    assert.equal(await own("plone", 1, { when: WRITTEN }), undefined, "the one-rule form has place 0 alone");
});

test("the corner card shows the model's own text from the step's arguments, and without them the stored rule alone", async () => {
    for (const [hash, args, want] of [["cc1", { rules: [{ when: WRITTEN }] }, WRITTEN], ["cc2", null, undefined]]) {
        const c = await corner(hash, { type: "code", text: SOURCE, lang: "javascript", format: true, note: "N", card: card({ written: 0 }) }, args);
        codeSwitch(c.w.shadow).click();
        await c.w.flush();
        assert.equal(c.w.shadow.querySelector(".rulec-code .code").textContent.trim(), SOURCE);
        assert.equal(which(c.w.shadow).length, want ? 2 : 0);
        which(c.w.shadow)[1]?.click();
        await c.w.flush();
        assert.equal(c.w.shadow.querySelector(".rulec-written pre")?.textContent, want);
        assert.equal(/as the model wrote it/i.test(c.w.shadow.querySelector(".rulec").textContent), !!want, "no word of a difference it cannot show");
    }
});

// --- several rules: a deck, and Accept waits until each card was shown ------------------------------------

/** A proposal of rules, one card each: the first `held` of them in the session already. */
const proposal = (effects, held = 0) => ({
    type: "code", lang: "javascript", note: "N", adds: effects.length - held,
    text: effects.map((e, i) => `// Rule ${i + 1} of ${effects.length}: ${e}\n${SOURCE}`).join("\n\n"),
    rules: effects.map((effect, i) => ({ effect, source: SOURCE, note: `N${i}`, card: card({ effect, title: `Title ${i + 1}`, ...(i < held ? { under: ["Already in this session, so nothing is added for this one."] } : {}) }) })),
});
const line = (root) => root.querySelector(".appr-wait")?.textContent;
/** Waits, by a counted bound, until `left` lines say "not seen yet": a card counts as shown only once it was painted, after the render. */
const unseen = async (w, left) => { for (let i = 0; i < 500 && w.shadow.querySelectorAll(".rule-line-seen.unseen").length !== left; i++) await w.tick(); };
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

test("the words on the lines and the count beside Accept agree at every step", async () => {
    const w = await shown("dk11", step("dk11", { renderIn: proposal(["allow", "deny", "ask"], 1) }));
    const words = () => [...w.shadow.querySelectorAll(".rule-list .rule-line")].map((l) => /not seen yet/.test(l.textContent) ? "not" : /seen/.test(l.textContent) ? "seen" : "none");
    const agree = async (want) => { await unseen(w, want.filter((x) => x === "not").length); assert.deepEqual(words(), want); const n = want.filter((x) => x === "not").length; assert.equal(line(w.shadow.querySelector(".astep-approve")), n ? `See every policy to accept. ${n} of 3 not seen yet.` : undefined); };
    await agree(["seen", "not", "not"]);
    for (const [at, want] of [[2, ["seen", "not", "seen"]], [0, ["seen", "not", "seen"]], [1, ["seen", "seen", "seen"]]]) {
        w.shadow.querySelectorAll(".rule-list .rule-line")[at].click();
        await w.flush();
        await agree(want);
    }
});

test("a line carries a warning for each reason alone, and an allow with none carries no warning", async () => {
    const plain = [{ label: "Program", value: "git", code: true }], d = proposal(["allow", "allow", "allow", "allow"]);
    const only = [{ also: { title: "T", effects: [{ label: "Runs a program", flags: ["--x"] }] } }, { also: { title: "T", lines: [{ text: "a secret file" }] } }, { rows: [...plain, { label: "Paths", value: "V", wide: true }] }, {}];
    d.rules.forEach((r, i) => { r.card = { ...r.card, also: undefined, rows: plain, ...only[i] }; });
    const w = await shown("dk12", step("dk12", { renderIn: d }));
    assert.deepEqual([...w.shadow.querySelectorAll(".rule-list .rule-line")].map((l) => /carries a warning/.test(l.textContent)), [true, true, true, false]);
});

test("a rule already held counts as not seen until its card is shown, wherever it stands in the deck", async () => {
    const d = proposal(["allow", "deny", "ask"]);
    d.adds = 2;
    d.rules[1].card.under = ["Already in this session, so nothing is added for this one."];
    const c = await corner("dk13", d);
    await unseen(c.w, 2);
    c.w.shadow.querySelectorAll(".rule-list .rule-line")[2].click();
    await unseen(c.w, 1);
    assert.equal(line(c.foot()), "See every policy to accept. 1 of 3 not seen yet.");
    await c.key("Enter");
    assert.deepEqual(c.answers(), [], "only the held one is left");
    c.w.shadow.querySelectorAll(".rule-list .rule-line")[1].click();
    await unseen(c.w, 0);
    await c.key("Enter");
    assert.deepEqual(c.answers(), [true]);
});

test("a move onto the last card disables Next, and the deck takes the focus from it", async () => {
    const w = await shown("dk14", step("dk14", { renderIn: proposal(["allow", "deny"]) }));
    const next = w.shadow.querySelector(".rule-deck-next");
    next.focus();
    sameNodeLoose(w.shadow.activeElement, next, "the control: Next has the focus");
    next.click();
    await w.flush();
    assert.equal(next.disabled, true);
    sameNodeLoose(w.shadow.activeElement, w.shadow.querySelector(".card-deck"));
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

test("another proposal drawn on the same step starts its deck at the first card", async () => {
    const w = await shown("dk16", step("dk16", { renderIn: proposal(["allow", "deny"]) }));
    w.shadow.querySelector(".rule-deck-next").click();
    await w.flush();
    assert.deepEqual(cards(w.shadow.querySelector(".rule-deck")), ["Title 2"], "control");
    await w.dispatch(step("dk16", { renderIn: proposal(["allow", "ask"]) }));
    await w.flush();
    assert.deepEqual(cards(w.shadow.querySelector(".rule-deck")), ["Title 1"]);
});

test("no answer of the step that approves is sent while a rule is unseen, Keep included", async () => {
    const grants = [{ kind: "fetch-url", urls: ["https://a.test/x"] }];
    const w = await shown("dk17", step("dk17", { renderIn: proposal(["allow", "deny"]), grants }));
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    const keep = () => w.shadow.querySelector(".astep-approve .appr-btn.remember");
    const answers = () => posted.filter((m) => m.__mlSidebarApp === "approval");
    await unseen(w, 1);
    keep().click();
    await w.flush();
    assert.deepEqual(answers(), []);
    w.shadow.querySelector(".rule-deck-next").click();
    await unseen(w, 0);
    keep().click();
    await w.flush();
    assert.deepEqual(answers().map((m) => m.decision), [true], "the control: with each card seen it answers");
});

test("the step: Accept does nothing until each card was shown, one already held included, and the line counts what is left", async () => {
    const w = await shown("dk3", step("dk3", { renderIn: proposal(["allow", "deny", "ask"], 1) }));
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    const gate = () => w.shadow.querySelector(".astep-approve"), yes = () => gate().querySelector(".appr-btn.yes");
    const answers = () => posted.filter((m) => m.__mlSidebarApp === "approval");
    for (const left of [2, 1]) {
        await unseen(w, left);
        assert.equal(line(gate()), `See every policy to accept. ${left} of 3 not seen yet.`);
        assert.equal(yes().getAttribute("aria-disabled"), "true");
        yes().click();
        await w.flush();
        assert.deepEqual(answers(), []);
        w.shadow.querySelector(".rule-deck-next").click();
        await w.flush();
    }
    await unseen(w, 0);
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
async function corner(hash, renderIn, args = { rules: [] }) {
    const w = await loadSidebarWorld();
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart(hash, "propose"));
    await w.dispatch(step(hash, { renderIn, arguments: args ?? undefined }));
    await w.flush();
    const posted = [];
    w.window.postMessage = (d) => posted.push(d);
    await actInCard(w.window);
    const key = async (k, over = {}, at = w.window.document.body) => { await actInCard(w.window); fire(at, new w.window.KeyboardEvent("keydown", { key: k, bubbles: true, composed: true, cancelable: true, ...over })); await w.flush(); };
    return { w, key, foot: () => w.shadow.querySelector(".card-foot"), answers: () => posted.filter((m) => m.__mlSidebarApp === "approval").map((m) => m.decision), next: () => w.shadow.querySelector(".rule-deck-next") };
}

test("the corner card: neither Accept nor Enter answers until each card was shown, one already held included", async () => {
    const c = await corner("dk4", proposal(["allow", "deny", "ask"], 1));
    assert.deepEqual(cards(c.w.shadow), ["Title 1"]);
    for (const left of [2, 1]) {
        await unseen(c.w, left);
        assert.equal(line(c.foot()), `See every policy to accept. ${left} of 3 not seen yet.`);
        assert.equal(c.foot().querySelector(".appr-btn.yes").getAttribute("aria-disabled"), "true");
        c.foot().querySelector(".appr-btn.yes").click();
        await c.key("Enter");
        assert.deepEqual(c.answers(), []);
        c.next().click();
        await c.w.flush();
    }
    await unseen(c.w, 0);
    assert.equal(line(c.foot()), undefined);
    await c.key("Enter", { repeat: true });
    assert.deepEqual(c.answers(), [], "a held Enter is not an answer");
    await c.key("Enter");
    assert.deepEqual(c.answers(), [true]);
});

test("the corner card: Enter on a control of the deck, or on the code switch, never answers", async () => {
    const c = await corner("dk5", proposal(["allow", "deny"]));
    c.next().click();
    await unseen(c.w, 0);
    for (const at of [".rule-deck-prev", ".rule-line", ".rulec-switch"]) await c.key("Enter", {}, c.w.shadow.querySelector(at));
    assert.deepEqual(c.answers(), []);
    await c.key("Enter");
    assert.deepEqual(c.answers(), [true], "the same card takes an Enter pressed elsewhere");
});

test("the corner card with one rule: Enter on the code switch never answers, and on the card's text it does", async () => {
    const one = () => ({ type: "code", text: SOURCE, lang: "javascript", format: true, note: "N", card: card() });
    const c = await corner("dk15", one());
    sameNodeLoose(c.w.shadow.querySelector(".rule-deck"), null);
    await c.key("Enter", {}, codeSwitch(c.w.shadow));
    assert.deepEqual(c.answers(), []);
    await c.key("Enter", {}, c.w.shadow.querySelector(".rulec-title"));
    assert.deepEqual(c.answers(), [true]);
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
    sameNodeLoose(w.shadow.querySelector(".rule-deck, .rule-list"), null);
    assert.equal(w.shadow.querySelectorAll(".rule-section").length, 2);
    assert.match(w.shadow.querySelector(".astep.tool").textContent, /Title 1[\s\S]*THE FETCH NOTE/);
    assert.equal(line(w.shadow), undefined);
    assert.equal(w.shadow.querySelector(".astep-approve .appr-btn.yes").getAttribute("aria-disabled"), null);
});

test("with no step to keep what was shown for, nothing is counted as unseen", async () => {
    const d = proposal(["allow", "deny"]);
    const { unseenRules } = await import("../src/sidebar/card/rule-seen.ts");
    assert.equal(unseenRules(undefined, "propose_policy", d), 0);
    assert.equal(unseenRules("h:1", "propose_policy", d), 2, "the control: with a step they are kept");
});

test("another proposal on the same step starts unseen", async () => {
    const { noteRuleShown, unseenRules } = await import("../src/sidebar/card/rule-seen.ts");
    const a = proposal(["allow", "deny"]), b = proposal(["allow", "ask"]);
    noteRuleShown("h:2", a, 0); noteRuleShown("h:2", a, 1);
    assert.deepEqual(["h:2", "h:2", "h:3"].map((gate, i) => unseenRules(gate, "propose_policy", i === 1 ? b : a)), [0, 2, 2]);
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
    await actInCard(w.window);
    fire(w.window.document.body, new w.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(posted.find((m) => m.__mlSidebarApp === "approval")?.decision, true);
});

test("the corner card counts the rules one Accept adds", async () => {
    const c = await corner("q4", proposal(["allow", "deny"]));
    assert.equal(c.foot().querySelector(".appr-ask").textContent, "Accept these 2 policies?");
});

test("a proposal drawn with no count of what it adds is not called new", async () => {
    const { approvalWords } = await import("../src/sidebar/transcript/approval-row.tsx");
    const { adds: _, ...stored } = proposal(["allow", "deny"]);
    const words = approvalWords("propose_policy", stored);
    assert.doesNotMatch(`${words.ask} ${words.does}`, /\bnew\b/);
});

test("another tool whose descriptor has a card keeps the ordinary question and Approve", async () => {
    const w = await shown("q3", step("q3", { tool: "page_tool" }));
    const gate = w.shadow.querySelector(".astep-approve");
    assert.equal(gate.querySelector(".action-sentence").textContent, "Agent wants to run the tool “page_tool”.");
    assert.equal(gate.querySelector(".appr-btn.yes").textContent, "Approve");
});
