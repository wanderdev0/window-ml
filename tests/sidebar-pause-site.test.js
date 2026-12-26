// sidebar-pause-site.test.js — where a python_exec cell paused, drawn on its code in the step card (src/sidebar/code-block.tsx
// `pause`, fed by the step's pending ask's `site`): an amber arrow in the gutter, the line tinted, the exact expression boxed.
// DISPLAY ONLY: the marks are there while the ask waits and gone once it is answered, and a site that does not fit the code
// draws nothing. The sidebar step card is the only surface that draws it.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const ID = "a0123456789abcdef01234567";
const FACTS = {
    argv: ["echo", "hi"], program: { path: "/bin/echo", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false,
    effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
const ask = (over = {}) => ({ id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: 1000, ...over });
const CALL = "ml.sh.run(['echo', 'hi'])";
const CODE = `a = 1\nr = await ${CALL}\nz = 2`;
/** The span of `needle` in `code`. */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}
const step = (hash, code, asks) => agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, asks });

async function show(hash, code, asks) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(step(hash, code, asks));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const boxText = (w) => [...w.shadow.querySelectorAll(".r-py-in .site-box")].map((e) => e.textContent).join("");
const marks = (w) => ({ rows: w.shadow.querySelectorAll(".r-py-in .cline-paused").length, boxes: w.shadow.querySelectorAll(".r-py-in .site-box").length, arrows: w.shadow.querySelectorAll(".r-py-in .cline-pause-arrow").length });

// --- while the ask waits ---

test("a waiting ask with a site: the arrow is in the gutter of its line, the line is tinted, the exact call is boxed", async () => {
    const w = await show("as1", CODE, [ask({ site: spanOf(CODE, CALL) })]);
    const rows = [...w.shadow.querySelectorAll(".r-py-in .cline")];
    assert.equal(rows.length, 3, "the block is numbered while a site points at a line");
    assert.deepEqual(rows.map((r) => r.classList.contains("cline-paused")), [false, true, false]);
    const arrow = rows[1].querySelector(".lno .cline-pause-arrow");
    assert.ok(arrow, "the arrow is in the paused row's gutter cell");
    assert.equal(arrow.getAttribute("role"), "img");
    assert.ok(arrow.getAttribute("aria-label"), "and is named for a screen reader");
    assert.deepEqual(marks(w).arrows, 1);
    assert.equal(boxText(w), CALL, "the box covers the call and nothing around it");
    assert.equal(rows[1].querySelectorAll(".site-box").length > 0, true, "on that row");
});

test("a call in the middle of a line: the box is the call, not the line", async () => {
    const code = "def f(v):\n    return 1\ny = 1 + f(await ml.sh.run(['echo']))";
    const w = await show("as2", code, [ask({ site: spanOf(code, "ml.sh.run(['echo'])") })]);
    assert.equal(boxText(w), "ml.sh.run(['echo'])");
    assert.deepEqual(marks(w).rows, 1);
});

test("a call written over two lines: the box covers both, whichever rows the panel draws them on, and the arrow is on the first covered row", async () => {
    const code = "r = await ml.sh.run(\n    ['echo', 'hi'])\nz = 2";
    const w = await show("as3", code, [ask({ site: spanOf(code, "ml.sh.run(\n    ['echo', 'hi'])") })]);
    const m = marks(w);
    assert.ok(m.rows >= 1);
    assert.equal(m.arrows, 1);
    assert.equal(boxText(w).replace(/\s/g, ""), "ml.sh.run(['echo','hi'])");
    const paused = [...w.shadow.querySelectorAll(".r-py-in .cline-paused")];
    assert.ok(paused[0].querySelector(".cline-pause-arrow"), "the arrow is on the line the call starts");
    for (const r of paused.slice(1)) sameNodeLoose(r.querySelector(".cline-pause-arrow"), null);
    sameNodeLoose(w.shadow.querySelector(".r-py-in .cline:not(.cline-paused) .site-box"), null, "no box outside the tinted rows");
});

test("code the panel reflows for reading keeps the box on the same tokens", async () => {
    const long = "ml.sh.run(['echo', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'cccccccccccccccccccccccccccccc'])";
    const code = `r = await ${long}`;
    const w = await show("as4", code, [ask({ site: spanOf(code, long) })]);
    assert.ok(w.shadow.querySelectorAll(".r-py-in .cline").length > 1, "positive control: the call was broken over several rows");
    assert.ok(marks(w).rows > 1, "and every row it covers is tinted");
    assert.equal(boxText(w).replace(/\s/g, ""), long.replace(/\s/g, ""));
    assert.equal(marks(w).arrows, 1);
});

// --- once answered, or when there is nothing to point at ---

test("the marks go when the ask is answered", async () => {
    const w = await show("as5", CODE, [ask({ site: spanOf(CODE, CALL) })]);
    assert.equal(marks(w).arrows, 1, "positive control: they were there");
    await w.dispatch(step("as5", CODE, [ask({ site: spanOf(CODE, CALL), state: "allowed", answeredAt: 2000 })]));
    await w.tick();
    assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 });
});

test("an ask with no site draws no marks, and a step stored before sites existed renders as it did", async () => {
    const w = await show("as6", CODE, [ask()]);
    assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 });
    assert.ok(w.shadow.querySelector(".r-py-in"), "the code is drawn");
    assert.equal(w.shadow.querySelectorAll(".r-py-in .cline").length, 0, "and not numbered for a mark that is not there");
    assert.match(w.shadow.querySelector(".r-py-in").textContent, /ml\.sh\.run/);
});

test("a site past the end of the code draws nothing", async () => {
    for (const site of [{ line: 9, col: 0, endLine: 9, endCol: 4 }, { line: 3, col: 40, endLine: 3, endCol: 44 }, { line: 4, col: 0, endLine: 4, endCol: 1 }]) {
        const w = await show("as7", CODE, [ask({ site })]);
        assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 }, JSON.stringify(site));
    }
});

test("a site that starts in range and ends past the code is clamped to the code's end", async () => {
    const w = await show("as8", CODE, [ask({ site: { line: 3, col: 2, endLine: 12, endCol: 80 } })]);
    assert.equal(boxText(w), "= 2", "to the end of the code, not past it");
    assert.deepEqual(marks(w), { rows: 1, boxes: marks(w).boxes, arrows: 1 });
});

test("only a waiting ask is drawn: an answered one with a site beside a waiting one without draws nothing", async () => {
    const w = await show("as9", CODE, [ask({ id: "b" + ID.slice(1), state: "allowed", answeredAt: 2000, site: spanOf(CODE, CALL) }), ask()]);
    assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 });
});

// --- a client that does not know `site`, or is sent a shape it does not expect, still shows the ask ---
// A hub carries a step's asks as they are (fit-event.ts), so an older client meets a field it never heard of, and a newer
// runtime may send a site this build cannot read. The ask is what the person answers: it must show, and nothing may throw.

test("an ask with a field this build does not know still shows its card, and its site still draws", async () => {
    const w = await show("as10", CODE, [ask({ site: spanOf(CODE, CALL), futureField: { nested: [1, 2] }, anotherOne: "x" })]);
    assert.ok(w.shadow.querySelector(".astep-approve.ask .appr-btn.yes"), "the card and its Approve are there");
    assert.equal(marks(w).arrows, 1);
});

test("an ask whose site is not a site (a string, a null, an array, wrong types, an end before the start) still shows its card and draws no marks", async () => {
    let n = 0;
    for (const site of ["3:14", null, [3, 14, 3, 38], {}, { line: "3", col: 14, endLine: 3, endCol: 38 }, { line: 3, col: 14, endLine: 2, endCol: 1 }, { line: -1, col: 0, endLine: 1, endCol: 2 }, 42, true]) {
        const w = await show(`as11${n++}`, CODE, [ask({ site })]);
        assert.ok(w.shadow.querySelector(".astep-approve.ask .appr-btn.yes"), `the card shows for ${JSON.stringify(site)}`);
        assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 }, JSON.stringify(site));
    }
});

// --- several asks waiting at once: every one gets its box, tied to its card ---
// `await asyncio.gather(ml.sh.run(a), ml.sh.run(b))` leaves two asks waiting, each on its own card (AskList). The code shows
// every paused call, as a debugger does; with 2+ waiting a small number marks each box and its card, and a card's hover marks
// its own box. One waiting ask looks exactly as it always did.

const ID2 = "a1123456789abcdef01234567";
const TWO = `import asyncio\na = ml.sh.run(['one'])\nb = ml.sh.run(['two'])\nawait asyncio.gather(a, b)`;
const A1 = "ml.sh.run(['one'])", A2 = "ml.sh.run(['two'])";
const twoAsks = (over1 = {}, over2 = {}, code = TWO) => [ask({ site: spanOf(code, A1), ...over1 }), ask({ id: ID2, site: spanOf(code, A2), raisedAt: 1001, ...over2 })];
const badges = (w, where) => [...w.shadow.querySelectorAll(`${where} .pause-badge`)];
const hot = (w) => [...w.shadow.querySelectorAll(".r-py-in .site-box.is-hot")].map((e) => e.textContent).join("");
/** Each waiting ask's box as text, by the ask it belongs to (a box is several adjacent pieces where the highlighter's tags cut it). */
const boxesByAsk = (w) => { const m = new Map(); for (const e of w.shadow.querySelectorAll(".r-py-in .site-box")) m.set(e.getAttribute("data-ask"), (m.get(e.getAttribute("data-ask")) ?? "") + e.textContent); return [...m.values()]; };
const fire = (el, type) => el.dispatchEvent(new (el.ownerDocument.defaultView.Event)(type, { bubbles: type !== "pointerenter" && type !== "pointerleave" }));

test("two waiting asks on different lines: two boxes, two arrows, two tinted rows, and the badges in the cards' order", async () => {
    const w = await show("ms1", TWO, twoAsks());
    assert.deepEqual(marks(w).rows, 2);
    assert.deepEqual(marks(w).arrows, 2);
    assert.deepEqual(boxesByAsk(w), [A1, A2]);
    const inCode = badges(w, ".r-py-in"), onCards = badges(w, ".astep-approve.ask");
    assert.deepEqual(inCode.map((b) => b.textContent), ["1", "2"]);
    assert.deepEqual(onCards.map((b) => b.textContent), ["1", "2"], "the cards are numbered in the order they are listed");
    for (const b of [...inCode, ...onCards]) { assert.equal(b.getAttribute("role"), "img"); assert.ok(b.getAttribute("aria-label")); }
    assert.equal(boxText(w), A1 + A2, "the badges are not inside a box's text");
});

test("two waiting asks on one line: both boxes on the row, one arrow", async () => {
    const code = "import asyncio\nawait asyncio.gather(ml.sh.run(['one']), ml.sh.run(['two']))";
    const w = await show("ms2", code, twoAsks({}, {}, code));
    assert.deepEqual(marks(w).rows, 1);
    assert.deepEqual(marks(w).arrows, 1);
    assert.deepEqual(boxesByAsk(w), [A1, A2]);
    assert.deepEqual(badges(w, ".r-py-in").map((b) => b.textContent), ["1", "2"]);
});

test("a boxed call the highlighter cuts into several pieces: each ask's badge sits after its box's LAST piece, not after the first", async () => {
    const code = "import asyncio\na = ml.sh.run(['one', 'two', 3])\nb = ml.sh.run(['x'])\nawait asyncio.gather(a, b)";
    const first = "ml.sh.run(['one', 'two', 3])";
    const w = await show("ms3b", code, [ask({ site: spanOf(code, first) }), ask({ id: ID2, site: spanOf(code, "ml.sh.run(['x'])"), raisedAt: 1001 })]);
    const pieces = [...w.shadow.querySelectorAll(`.r-py-in .site-box[data-ask$="${ID}"]`)];
    assert.ok(pieces.length >= 3, `positive control: the highlighter cut the first call's box into pieces (${pieces.length})`);
    assert.equal(pieces.map((e) => e.textContent).join(""), first);
    for (const [id, b] of [[ID, badges(w, ".r-py-in")[0]], [ID2, badges(w, ".r-py-in")[1]]]) {
        const before = b.previousElementSibling;
        assert.ok(before?.classList.contains("site-box-last"), `the badge of ${id} follows the last piece of a box`);
        assert.ok(before.getAttribute("data-ask").endsWith(id), "and the box of its own ask");
    }
    sameNodeLoose(badges(w, ".r-py-in")[0].previousElementSibling, pieces[pieces.length - 1], "the first ask's badge follows its box's last piece");
    assert.equal(boxText(w), first + "ml.sh.run(['x'])", "no badge inside a box's text");
});

test("answering one: its box, arrow and badges go and the other's stay, with no badge left to number a single one", async () => {
    const w = await show("ms3", TWO, twoAsks());
    await w.dispatch(step("ms3", TWO, twoAsks({ state: "allowed", answeredAt: 2000 })));
    await w.tick();
    assert.deepEqual([marks(w).rows, marks(w).arrows], [1, 1]);
    assert.deepEqual(boxesByAsk(w), [A2], "the unanswered one's");
    assert.equal(badges(w, "*").length, 0, "one waiting ask: no badge anywhere");
});

test("one waiting ask: no badge on the code or the card, the marks as they were", async () => {
    const w = await show("ms4", CODE, [ask({ site: spanOf(CODE, CALL) })]);
    assert.equal(badges(w, "*").length, 0);
    assert.deepEqual(marks(w), { rows: 1, boxes: marks(w).boxes, arrows: 1 });
    assert.equal(boxText(w), CALL);
});

test("hovering or focusing a card marks only its own box", async () => {
    const w = await show("ms5", TWO, twoAsks());
    const cards = [...w.shadow.querySelectorAll(".astep-approve.ask")];
    assert.equal(cards.length, 2);
    assert.equal(hot(w), "");
    fire(cards[1], "pointerenter"); await w.tick();
    assert.equal(hot(w), A2);
    fire(cards[1], "pointerleave"); await w.tick();
    assert.equal(hot(w), "");
    fire(cards[0].querySelector("button"), "focusin"); await w.tick();
    assert.equal(hot(w), A1);
    fire(cards[0].querySelector("button"), "focusout"); await w.tick();
    assert.equal(hot(w), "");
});

test("a span from one step's seq never draws on another step's code", async () => {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart("ms6", "pause"));
    const codeB = "x = 0\ny = 0\nr = await ml.sh.run(['two'])";
    const mk = (n, code, a) => agentStep("ms6", n, { seq: n, pending: true, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, asks: [a] });
    await w.dispatch(mk(1, CODE, ask({ site: spanOf(CODE, CALL) })));
    await w.dispatch(mk(2, codeB, ask({ id: ID2, site: spanOf(codeB, A2) })));
    w.shadow.querySelector(".row").click();
    await w.tick();
    const blocks = [...w.shadow.querySelectorAll(".r-py-in")];
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks.map((b) => [...b.querySelectorAll(".site-box")].map((e) => e.textContent).join("")), [CALL, A2]);
    assert.deepEqual(blocks.map((b) => b.querySelectorAll(".cline-pause-arrow").length), [1, 1]);
    assert.equal(blocks[0].querySelector(".cline-paused .lno").textContent.includes("2"), true, "step 1's arrow is on its own line 2");
    assert.equal(badges(w, "*").length, 0, "one ask per step: no badge");
});

test("an ask settled `ended` when its turn closed (sw-asks.ts) draws no box, arrow or badge, whether one or two were waiting", async () => {
    const w = await show("ms7", TWO, twoAsks());
    assert.deepEqual(marks(w).arrows, 2, "positive control");
    await w.dispatch(step("ms7", TWO, twoAsks({ state: "ended", answeredAt: 2000 })));
    await w.tick();
    assert.deepEqual(marks(w), { rows: 1, boxes: marks(w).boxes, arrows: 1 }, "only the still-waiting one");
    await w.dispatch(step("ms7", TWO, twoAsks({ state: "ended", answeredAt: 2000 }, { state: "ended", answeredAt: 2000 })));
    await w.tick();
    assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 });
    assert.equal(badges(w, "*").length, 0);
});

// --- two steps waiting at once (concurrent rounds) ---
// Under concurrent rounds two running cells (python_exec + exec, or two python_exec) can each have nested asks waiting at the
// same time. Marks, numbers and hover are per STEP: a cell's boxes never appear on another cell's code, and a badge numbers the
// asks of its own step, never the run's.

const CODE_B = "x = 0\ny = 0\nr = await ml.sh.run(['two'])";
const mkStep = (hash, n, seq, code, asks) => agentStep(hash, n, { seq, pending: true, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, asks });
const ID3 = "a2123456789abcdef01234567";
/** Steps A (step 1) and B (step 2) of one run, open. `asksA`/`asksB` build each step's asks; `seqA`/`seqB` are the steps' wire seqs. */
async function twoSteps(hash, asksA, asksB, seqA = 1, seqB = 2) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(mkStep(hash, 1, seqA, TWO, asksA));
    await w.dispatch(mkStep(hash, 2, seqB, CODE_B, asksB));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const blockBoxes = (w) => [...w.shadow.querySelectorAll(".r-py-in")].map((b) => [...b.querySelectorAll(".site-box")].map((e) => e.textContent).join(""));
const blockArrows = (w) => [...w.shadow.querySelectorAll(".r-py-in")].map((b) => b.querySelectorAll(".cline-pause-arrow").length);
const blockHot = (w) => [...w.shadow.querySelectorAll(".r-py-in")].map((b) => [...b.querySelectorAll(".site-box.is-hot")].map((e) => e.textContent).join(""));
const oneB = (over = {}, id = ID3) => [ask({ id, site: spanOf(CODE_B, A2), ...over })];
const oneA = (over = {}) => [ask({ site: spanOf(TWO, A1), ...over })];

test("two live steps with one waiting ask each: each block draws its own arrow, tint and box, and neither shows a badge", async () => {
    const w = await twoSteps("cr1", oneA(), oneB());
    assert.deepEqual(blockBoxes(w), [A1, A2]);
    assert.deepEqual(blockArrows(w), [1, 1]);
    assert.deepEqual([...w.shadow.querySelectorAll(".r-py-in")].map((b) => b.querySelectorAll(".cline-paused").length), [1, 1]);
    assert.equal(badges(w, "*").length, 0, "one ask per block");
});

test("step A with two waiting asks and step B with one: A's badges are 1 and 2 in A's card order, B has none", async () => {
    const w = await twoSteps("cr2", twoAsks(), oneB());
    const blocks = [...w.shadow.querySelectorAll(".r-py-in")];
    assert.deepEqual([...blocks[0].querySelectorAll(".pause-badge")].map((b) => b.textContent), ["1", "2"]);
    assert.equal(blocks[1].querySelectorAll(".pause-badge").length, 0);
    assert.deepEqual(badges(w, ".astep-approve.ask").map((b) => b.textContent), ["1", "2"], "only A's two cards are numbered, B's card is not");
    assert.deepEqual(blockBoxes(w), [A1 + A2, A2], "A's two boxes, B's one");
});

test("hovering or focusing B's card lights only B's box, and A's boxes are unchanged", async () => {
    const w = await twoSteps("cr3", twoAsks(), oneB());
    const cards = [...w.shadow.querySelectorAll(".astep-approve.ask")];
    assert.equal(cards.length, 3);
    fire(cards[2], "pointerenter"); await w.tick();
    assert.deepEqual(blockHot(w), ["", A2]);
    fire(cards[2], "pointerleave"); await w.tick();
    assert.deepEqual(blockHot(w), ["", ""]);
    fire(cards[2].querySelector("button"), "focusin"); await w.tick();
    assert.deepEqual(blockHot(w), ["", A2]);
    fire(cards[2].querySelector("button"), "focusout"); await w.tick();
    fire(cards[1], "pointerenter"); await w.tick();
    assert.deepEqual(blockHot(w), [A2, ""], "and A's second card lights A's second box only");
});

test("answering A's ask takes A's marks and leaves B's exactly as they were", async () => {
    const w = await twoSteps("cr4", oneA(), oneB());
    const codeB = () => w.shadow.querySelectorAll(".r-py-in")[1].querySelector("pre.code").outerHTML;
    const before = codeB();
    await w.dispatch(mkStep("cr4", 1, 1, TWO, oneA({ state: "allowed", answeredAt: 2000 })));
    await w.tick();
    assert.deepEqual(blockBoxes(w), ["", A2]);
    assert.deepEqual(blockArrows(w), [0, 1]);
    assert.equal(codeB(), before, "B's code is byte-identical");
});

test("equal seqs and equal ask ids in two steps never cross-draw: marks, hover and an answer are keyed by the step", async () => {
    // The per-cell wire counter restarts per cell, so two steps' asks can carry the same ids and numbers; a card and its box are tied by step too.
    const w = await twoSteps("cr5", oneA(), oneB({}, ID));
    assert.deepEqual(blockBoxes(w), [A1, A2]);
    assert.deepEqual(blockArrows(w), [1, 1]);
    const cards = [...w.shadow.querySelectorAll(".astep-approve.ask")];
    fire(cards[1], "pointerenter"); await w.tick();
    assert.deepEqual(blockHot(w), ["", A2], "B's card lights B's box and not A's, though the ask ids are equal");
    fire(cards[1], "pointerleave"); await w.tick();
    await w.dispatch(mkStep("cr5", 2, 2, CODE_B, oneB({ state: "allowed", answeredAt: 2000 }, ID)));
    await w.tick();
    assert.deepEqual(blockBoxes(w), [A1, ""], "answering B leaves A's");
});
