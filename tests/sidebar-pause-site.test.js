// sidebar-pause-site.test.js — where a python_exec cell paused, drawn on its code in the step card (src/sidebar/code-block.tsx
// `pause`, fed by the step's pending ask's `site`): an amber arrow in the gutter, the line tinted, the exact expression boxed.
// DISPLAY ONLY: the marks are there while the ask waits and gone once it is answered, and a site that does not fit the code
// draws nothing. The sidebar step card is the only surface that draws it.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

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

// --- what the call's variables held: after the call's last line, the cell's own claim ---
// `ask.values` is what the cell's sandbox reported (ask-values.ts; the worker masks and cuts it). Drawn like a debugger's
// inline values, only while the ask waits and only beside a drawn box. DISPLAY ONLY: the facts are what is approved.

const TIP_STEP = "As the code reports them. The facts below are what you approve.";
const TIP_TASK = "As the code reports them. The facts above are what you approve.";
const FCALL = "ml.fetch(urls[i])";
const FCODE = `urls = ["u0", "u1"]\ni = 1\nr = ${FCALL}\nz = 2`;
const VALUES = [{ name: "urls", text: '["u0", "u1"]' }, { name: "i", text: "1" }];
const fetchAsk = (over = {}) => ask({ kind: "fetch", facts: { url: "https://api.example/u1" }, site: spanOf(FCODE, FCALL), values: VALUES, ...over });
const valuesIn = (w, where = ".r-py-in") => [...w.shadow.querySelectorAll(`${where} .pause-value`)].map((e) => e.textContent);
const groups = (w, where = ".r-py-in") => w.shadow.querySelectorAll(`${where} .pause-values`);
/** The code of a row without what was added after it. */
const codeOfRow = (row) => { const c = row.querySelector(".lcode").cloneNode(true); c.querySelector(".pause-values")?.remove(); return c.textContent; };
const HOSTILE = [{ name: "a", text: '<img src=x onerror="boom()">' }, { name: "b", text: "x\u202ey\u200b\nz" }];

test("the values stand at the end of the call's last line, in the step card's first draw, and the code is as it was", async () => {
    const w = await show("pv1", FCODE, [fetchAsk()]);
    const rows = [...w.shadow.querySelectorAll(".r-py-in .cline")];
    assert.deepEqual(rows.map((r) => r.querySelectorAll(".pause-values").length), [0, 0, 1, 0]);
    assert.deepEqual(valuesIn(w), ['urls = ["u0", "u1"]', "i = 1"]);
    assert.equal(codeOfRow(rows[2]), `r = ${FCALL}`);
    sameNodeLoose(rows[2].querySelector(".lcode").lastElementChild, rows[2].querySelector(".pause-values"), "after the code of the line");
    sameNodeLoose(w.shadow.querySelector(".lno .pause-values"), null, "not in the gutter");
    assert.equal(boxText(w), FCALL);
    const g = groups(w)[0];
    assert.equal(g.getAttribute("aria-description"), TIP_STEP);
    assert.ok(g.hasAttribute("data-tip"), "one tip on the group");
    assert.equal(g.querySelectorAll("[data-tip]").length, 0);
});

test("a call written over two lines: the values are after the last one", async () => {
    const call = "ml.fetch(\n    urls[i])";
    const code = `i = 1\nr = ${call}\nz = 2`;
    const w = await show("pv2", code, [fetchAsk({ site: spanOf(code, call) })]);
    const rows = [...w.shadow.querySelectorAll(".r-py-in .cline")];
    const at = rows.findIndex((r) => r.querySelector(".pause-values"));
    const last = rows.map((r) => r.classList.contains("cline-paused")).lastIndexOf(true);
    assert.equal(at, last);
    assert.equal(groups(w).length, 1);
});

test("no site, no values; a site that fits no code, no values; answered, the values go with the box", async () => {
    const none = await show("pv3", FCODE, [fetchAsk({ site: undefined })]);
    assert.equal(groups(none).length, 0);
    const past = await show("pv4", FCODE, [fetchAsk({ site: { line: 9, col: 0, endLine: 9, endCol: 3 } })]);
    assert.equal(groups(past).length, 0);
    const w = await show("pv5", FCODE, [fetchAsk()]);
    assert.equal(groups(w).length, 1, "positive control");
    await w.dispatch(step("pv5", FCODE, [fetchAsk({ state: "allowed", answeredAt: 2000 })]));
    await w.tick();
    assert.equal(groups(w).length, 0);
});

test("a value of markup or of hidden characters is text, marked, on one line; six of them are six", async () => {
    const six = [...HOSTILE, ...["c", "d", "e", "f", "g"].map((name) => ({ name, text: "<b>\u200b</b>" }))];
    for (const [hash, values, n] of [["pv6", HOSTILE, 2], ["pv7", six, 6]]) {
        const w = await show(hash, FCODE, [fetchAsk({ values })]);
        assert.equal(valuesIn(w).length, n);
        sameNodeLoose(w.shadow.querySelector(".pause-values img, .pause-values b"), null);
        assert.equal(valuesIn(w)[0], 'a = <img src=x onerror="boom()">');
        assert.equal(valuesIn(w)[1], "b = x⟨U+202E⟩y⟨U+200B⟩⟨U+000A⟩z");
        assert.ok(groups(w)[0].querySelectorAll(".ctl-mark").length >= 3);
        assert.doesNotMatch(groups(w)[0].textContent, /[\u202e\u200b\n]/);
    }
});

test("values that are not a list of name and text draw nothing, and the box stays", async () => {
    for (const [i, values] of ["x", {}, [null], [{ name: "i" }], [{ name: "i", text: 3 }]].entries()) {
        const w = await show(`pv8${i}`, FCODE, [fetchAsk({ values })]);
        assert.equal(groups(w).length, 0, JSON.stringify(values));
        assert.equal(boxText(w), FCALL);
    }
});

test("a value that contradicts the call's fact: both are drawn and the fact is unchanged", async () => {
    const lie = [{ name: "urls", text: '["https://good.example/"]' }];
    const w = await show("pv9", FCODE, [fetchAsk({ values: lie, facts: { url: "https://evil.example/x" } })]);
    assert.deepEqual(valuesIn(w), ['urls = ["https://good.example/"]']);
    const card = w.shadow.querySelector(".astep-approve.ask").textContent;
    assert.match(card, /https:\/\/evil\.example\/x/);
    assert.doesNotMatch(card, /good\.example/);
    const code = w.shadow.querySelector(".r-py-in"), facts = w.shadow.querySelector(".astep-approve.ask");
    assert.ok(code.compareDocumentPosition(facts) & 4, "on the step card the facts stand below the code, as the tip says");
});

test("two calls ending on one line: each call's values, in call order, numbered as their cards are", async () => {
    const code = "await asyncio.gather(ml.fetch(a[0]), ml.fetch(b[0]))";
    const one = (id, needle, name) => fetchAsk({ id, site: spanOf(code, needle), values: [{ name, text: "[1]" }] });
    const w = await show("pv10", code, [one(ID, "ml.fetch(a[0])", "a"), one(ID2, "ml.fetch(b[0])", "b")]);
    assert.equal(groups(w).length, 1);
    assert.deepEqual(valuesIn(w), ["a = [1]", "b = [1]"]);
    assert.deepEqual(badges(w, ".pause-values").map((b) => b.textContent), ["1", "2"]);
});

test("find in the code does not count the values", async () => {
    const w = await show("pv11", FCODE, [fetchAsk({ values: [{ name: "zzz", text: "zzz" }] })]);
    const block = w.shadow.querySelector(".r-py-in .code-block");
    block.dispatchEvent(new w.window.KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
    await w.tick();
    const q = block.querySelector(".r-find-q");
    q.value = "zzz"; q.dispatchEvent(new w.window.Event("input", { bubbles: true }));
    await w.flush();
    assert.equal(block.querySelector(".r-find-n").textContent, "No results");
});

// --- the same values on a detached cell's card ---

/** A run whose step 3 detached the cell, with `asks` waiting on the deck. */
async function detachedCard(hash, over = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(agentStep(hash, 3, { seq: 7, localStep: 2, tool: "python_exec", arguments: { code: FCODE }, result: "detached: running as task t1", approval: "sandbox" }));
    await w.dispatch(agentResult(hash, "started it", 3));
    const task = { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: Date.now() - 1000 };
    const a = fetchAsk({ task, expiresAt: Date.now() + 300_000, ...over });
    await w.dispatch({ kind: "agent-task-ask", id: hash, ts: Date.now(), save: true, session: { hash, turn: 0 }, ask: a });
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}

test("the detached card's excerpt draws the values after the call in its first draw, under the facts, excerpt or whole cell", async () => {
    const w = await detachedCard("pv12");
    const card = () => w.shadow.querySelector(".task-ask-card");
    assert.deepEqual(valuesIn(w, ".task-ask-excerpt"), ['urls = ["u0", "u1"]', "i = 1"]);
    assert.equal(groups(w, ".task-ask-excerpt")[0].getAttribute("aria-description"), TIP_TASK);
    assert.ok(card().querySelector(".task-ask-excerpt").compareDocumentPosition(card().querySelector(".ask-facts, .ask-cmd")) & 2, "the facts stand above the code, as the tip says");
    card().querySelector(".task-ask-excerpt-toggle").click();
    await w.tick();
    assert.deepEqual(valuesIn(w, ".task-ask-excerpt"), ['urls = ["u0", "u1"]', "i = 1"]);
});

test("the detached card draws hostile values as text, and none without a site", async () => {
    const w = await detachedCard("pv13", { values: HOSTILE });
    sameNodeLoose(w.shadow.querySelector(".pause-values img"), null);
    assert.equal(valuesIn(w, ".task-ask-excerpt")[1], "b = x⟨U+202E⟩y⟨U+200B⟩⟨U+000A⟩z");
    const none = await detachedCard("pv14", { site: undefined });
    assert.equal(none.shadow.querySelectorAll(".pause-values").length, 0);
});
