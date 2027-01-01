// pin-glide.test.mjs — the transcript follows its bottom with a short glide for a small growth and a jump for a large
// one (src/chat/pin-glide.ts), retargets mid-glide, and stops when the reader takes over.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { pinGlide, glides, easeOut, GLIDE_MS, keepsFollow, watchOpen } = await import("../src/chat/pin-glide.ts");
const { JSDOM } = await import("jsdom");

/** A scroller of `height` px whose content is `content` px, with a frame clock the test advances by hand. */
function world({ content = 1000, height = 400, reduced = false, still = false } = {}) {
    let t = 0, queued = null;
    // A real scroller clamps scrollTop to the end, which a jump relies on.
    let top = content - height;
    const el = { get scrollTop() { return top; }, set scrollTop(v) { top = Math.min(Math.max(0, v), content - height); }, clientHeight: height, get scrollHeight() { return content; }, grow(px) { content += px; } };
    const pin = pinGlide(el, { now: () => t, raf: (f) => { queued = f; return 1; }, caf: () => { queued = null; }, reduced: () => reduced, still: () => still });
    const frame = (ms = 16) => { t += ms; const f = queued; queued = null; f?.(t); };
    const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop;
    return { el, pin, frame, gap, pending: () => !!queued };
}

// --- glide or jump ---

test("a small growth is followed by a glide that ends exactly at the bottom", () => {
    const w = world();
    w.el.grow(26); w.pin.follow();
    assert.equal(w.gap(), 26, "nothing moves until the first frame");
    w.frame();
    assert.ok(w.gap() > 0 && w.gap() < 26, "part of the way after one frame");
    for (let i = 0; i < 12; i++) w.frame();
    assert.equal(w.gap(), 0);
    assert.equal(w.pending(), false, "and then it stops asking for frames");
});

test("a large growth, reduced motion, or a view that must hold still, jumps to the bottom at once", () => {
    const big = world(); big.el.grow(300); big.pin.follow();
    assert.equal(big.gap(), 0);
    const waits = world({ still: true }); waits.el.grow(26); waits.pin.follow();
    assert.equal(waits.gap(), 0);
    const calm = world({ reduced: true }); calm.el.grow(26); calm.pin.follow();
    assert.equal(calm.gap(), 0);
    assert.deepEqual([glides(200, 400), glides(201, 400), glides(0, 400)], [true, false, false]);
});

test("content growing mid-glide is followed from where the glide is, never backwards", () => {
    const w = world();
    w.el.grow(26); w.pin.follow(); w.frame(); w.frame();
    const before = w.el.scrollTop;
    w.el.grow(26); w.pin.follow(); w.frame();
    assert.ok(w.el.scrollTop >= before);
    for (let i = 0; i < 12; i++) w.frame();
    assert.equal(w.gap(), 0);
});

test("stop() leaves the scroller where the reader took it", () => {
    const w = world();
    w.el.grow(26); w.pin.follow(); w.frame();
    w.pin.stop();
    const at = w.el.scrollTop;
    w.frame(); w.frame();
    assert.equal(w.el.scrollTop, at);
});

test("stop() says whether a glide was in flight, which is what a press then owes the follow", () => {
    const w = world();
    assert.equal(w.pin.stop(), false);
    w.el.grow(26); w.pin.follow(); w.frame();
    assert.equal(w.pin.stop(), true);
    assert.equal(w.pin.stop(), false);
});

test("the easing starts fast and lands exactly", () => {
    assert.equal(easeOut(0), 0);
    assert.equal(easeOut(1), 1);
    assert.equal(easeOut(2), 1);
    assert.ok(easeOut(16 / GLIDE_MS) > 16 / GLIDE_MS, "ahead of linear after the first frame");
});

test("a glide gives way to anything else that scrolls the pane, rather than dragging it back down", () => {
    const w = world({ content: 2000 });
    w.el.grow(26); w.pin.follow(); w.frame();
    w.el.scrollTop = 100;   // a citation jumps up the transcript
    for (let i = 0; i < 12; i++) w.frame();
    assert.equal(w.el.scrollTop, 100);
    assert.equal(w.pending(), false);
});

// --- which gestures keep the follow ---

/** A minimal element tree: `closest` answers from the classes along its parent chain, as the DOM's does. */
const el = (cls, parent = null) => ({ parent, closest(sel) { const want = sel.split(",").map((x) => x.trim().replace(/^\./, "").split(".")); for (let n = this; n; n = n.parent) if (want.some((w) => w.every((c) => (n.cls || "").split(" ").includes(c)))) return n; return null; }, cls });

test("a tap on the running step or on an approval card's button keeps the follow; a tap anywhere else does not", () => {
    const pending = el("astep pending"), card = el("astep-approve", el("astep done"));
    assert.equal(keepsFollow(el("tok", pending)), true, "inside a running step");
    assert.equal(keepsFollow(el("appr-btn", card)), true, "an approval card's button, which is not inside a running step");
    assert.equal(keepsFollow(el("tok", el("astep done"))), false, "a finished step: someone reading an earlier call");
    assert.equal(keepsFollow(null), false);
    assert.equal(keepsFollow(undefined), false);
});

test("the answer is read at the gesture: it names what the target WAS, which a node taken out of the page can no longer say", () => {
    const card = el("astep-approve");
    const button = el("appr-btn", card);
    const atGesture = keepsFollow(button);
    card.parent = null; button.parent = null;                    // answering took the card out of the page
    assert.equal(atGesture, true);
    assert.equal(keepsFollow(button), false, "asked afterwards, the detached button is inside nothing: this is what stopped the follow");
});

// --- did a press open something ---

/** Press `#t` in `html`, apply `activate`, and say whether the press opened something (null: nothing to ask). */
function pressed(html, activate = () => {}) {
    const doc = new JSDOM(html).window.document;
    const target = doc.querySelector("#t"), ask = watchOpen(target);
    activate(doc, target);
    return ask ? ask() : null;
}
const click = (_, t) => t.click();
const flip = (to) => (doc) => doc.querySelector("[aria-expanded]").setAttribute("aria-expanded", to);

test("a control that says closed before and open after opened something; closing, or not changing, did not", () => {
    const head = (was) => `<button aria-expanded="${was}"><span id="t">exec</span></button>`;
    assert.equal(pressed(head(false), flip("true")), true);
    assert.equal(pressed(head(true), flip("false")), false);
    assert.equal(pressed(head(false)), false);
});

test("a summary is asked of its details; a folded control replaced by what it opened counts as opened", () => {
    const details = (open) => `<details${open}><summary id="t">sources</summary>x</details>`;
    assert.equal(pressed(details(""), (d) => { d.querySelector("details").open = true; }), true);
    assert.equal(pressed(details(" open"), (d) => { d.querySelector("details").open = false; }), false);
    assert.equal(pressed('<span id="t" aria-expanded="false">@tool</span>', (_, t) => t.remove()), true);
    assert.equal(pressed('<button id="t" aria-expanded="true">fold</button>', (_, t) => t.remove()), false);
    assert.equal(pressed('<div id="t" data-discloses>a folded reply</div>', click), true);
    assert.equal(pressed('<div id="t" data-discloses>a folded reply</div>'), false, "released off it: no click, nothing opened");
    // The two in a JSON tree: "show N more" rows, which says no state, and a long text's "show all N chars", which does.
    assert.equal(pressed('<button id="t" class="jt-more" data-discloses>show 100 more of 150</button>', click), true);
    const all = (was) => `<button id="t" class="jt-more" aria-expanded="${was}">show all 900 chars</button>`;
    assert.equal(pressed(all(false), flip("true")), true);
    assert.equal(pressed(all(true), flip("false")), false);
});

test("a link, plain text and a control of a popup open nothing", () => {
    assert.equal(pressed('<p><a id="t" href="#">fares</a></p>'), null);
    assert.equal(pressed('<p id="t">fares</p>'), null);
    assert.equal(pressed('<button id="t" aria-haspopup="dialog" aria-expanded="false">more</button>', flip("true")), null);
    assert.equal(watchOpen(null), null);
});

// --- each control that opens something in the transcript says so, on the real component ---

/** Draw `component` in a document and answer `open(selector)`: press the control there, click it, and say what `watchOpen` answers. */
async function drawn(module, name, props) {
    const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    await import("./stub-css.mjs");
    const { h, render } = createRequire(import.meta.url)("preact");
    const component = (await import(`../src/sidebar/transcript/${module}`))[name];
    const root = dom.window.document.body;
    const redraw = () => new Promise((r) => setTimeout(r, 20));
    render(h(component, props), root);
    await redraw();
    return {
        async press(selector) {
            const target = root.querySelector(selector);
            assert.ok(target, `${name} draws ${selector}`);
            const ask = watchOpen(target);
            target.click();
            await redraw();
            return ask ? ask() : null;
        },
        done: () => render(null, root),
    };
}

const TOOL = { name: "exec", description: "Run JavaScript", parameters: { type: "object", properties: {} } };
const LONG = "The first line of what the model said.\n\nAnd a second paragraph, which the one-line preview leaves out.";
// [what, module, component, props, the presses in order: [selector, what `watchOpen` answers, or nothing where
// the press only gets the component to where the case starts]]
for (const [what, module, name, props, presses] of [
    ["a thought's head", "agent-detail.tsx", "ThoughtBlock", { thought: "Compare both legs." }, [[".athinking .who", true], [".athinking .who", false]]],
    ["a turn's prose toggle", "agent-detail.tsx", "TurnProse", { text: LONG }, [[".prose-tri .tri", false], [".prose-tri .tri", true]]],
    ["a turn's folded prose", "agent-detail.tsx", "TurnProse", { text: LONG }, [[".prose-tri"], [".asst-collapsed", true]]],
    ["a tool definition's head", "agent-detail.tsx", "ToolDefCard", { t: TOOL }, [[".tooldef-name", true], [".tooldef-name", false]]],
    ["a run's options head", "agent-detail.tsx", "AgentOptionsBlock", { s: { model: "fake", agentConfig: { maxSteps: 30, tools: [TOOL], system: "s" } } }, [[".block-label", true], [".block-label", false]]],
    ["a reply's options head", "reply.tsx", "OptionsBlock", { s: { config: { model: "fake" } } }, [[".block-label", true], [".block-label", false]]],
    ["a table's show and hide", "render-panel.tsx", "PyDfTable", { columns: ["leg"], rows: [["out"]] }, [['[aria-label="Hide the table"]', false], ['[aria-label="Show the table"]', true]]],
    ['"Explain this"', "summaries.tsx", "CodeExplain", { hash: "f0110521", seq: 1, lang: "js", code: "1" }, [[".step-explain-btn", true]]],
]) test(`${what} is found, and answers what its click did`, async () => {
    const t = await drawn(module, name, props);
    for (const [selector, opened] of presses) {
        const answer = await t.press(selector);
        if (opened !== undefined) assert.equal(answer, opened, `${selector} answers ${opened}`);
    }
    t.done();
});
