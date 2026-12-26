// msg-links.test.mjs — `[label](msg:-N)`, a link to an earlier answer of the same session (docs/spec/LINKS.md, "Slice 3";
// src/sidebar/transcript/msg-links.ts, the `msg` rule of src/sidebar/format.ts): how markdown() draws the form, how the
// count resolves, what a click does, where the form stays text, and that exports and old replies keep it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css (hljs theme)

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/start" });
const scrolled = [];
const opened = [];
dom.window.Element.prototype.scrollIntoView = function () { scrolled.push(this); };
dom.window.open = (...a) => { opened.push(a); return null; };
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element,
    CustomEvent: dom.window.CustomEvent, MouseEvent: dom.window.MouseEvent,
    getComputedStyle: () => ({ getPropertyValue: () => "", overflowY: "visible", marginBottom: "0" }),
    CSS: { escape: (s) => String(s).replace(/[^\w-]/g, (c) => `\\${c}`) } });
const { h, render } = createRequire(import.meta.url)("preact");

const { markdown, mdInline } = await import("../src/sidebar/format.ts");
const M = await import("../src/sidebar/transcript/msg-links.ts");
const { CRASH_SUMMARY } = await import("../src/agent/crash-summary.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap, rev } = await import("../src/sidebar/store.ts");
const { installServices, services } = await import("../src/sidebar/services.ts");
const { STEP_GONE_EVENT } = await import("../src/sidebar/transcript/step-scroll.ts");
const W = await import("../src/sidebar/transcript/transcript-window.tsx");
const { DetailView } = await import("../src/sidebar/transcript/session-detail.tsx");
const { ReplyBubble } = await import("../src/sidebar/transcript/reply.tsx");

const BASE = services();
/** Poll until `cond` holds (the panel's effects run on a timer in jsdom, so nothing here counts ticks). */
async function until(cond, cap = 3000) { for (const end = Date.now() + cap; !cond();) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 5)); } return true; }
/** Wait for `cond` (expected value or counted signal), yielding timer turns; throws with `what()` after `max` turns. */
async function waitFor(cond, what, max = 4000) {
    for (let i = 0; i < max; i++) {
        if (cond()) return true;
        await new Promise((r) => setTimeout(r, 0));
    }
    if (cond()) return true;
    throw new Error(typeof what === "function" ? what() : what);
}
/** Wait for a scroll to a drawn element matching `pred`; throws with the drawn finals after the counted bound. */
async function scrolledTo(pred, what) {
    await waitFor(() => scrolled.some(pred), () => `scrolledTo timed out: wanted ${what}, got [${scrolled.map((el) => el.getAttribute("data-final")).join(", ")}]`);
}
const yes = () => true;

// --- the form, drawn by markdown() ---

const BTN = /<span role="button" tabindex="0" class="md-link md-msg" data-msg="(\d+)">/;

test("msg:-N is a button with the option, never an anchor", () => {
    const html = markdown("see [the table](msg:-2) there", { msg: yes });
    assert.match(html, /<span role="button" tabindex="0" class="md-link md-msg" data-msg="2">the table<\/span>/);
    assert.doesNotMatch(html, /<a[\s>]|href=/);
});

test("without the option the form stays the text it was written as", () => {
    assert.equal(markdown("see [the table](msg:-2)"), "<p>see [the table](msg:-2)</p>");
    assert.equal(markdown("see [the table](msg:-2)", { addr: () => null }), "<p>see [the table](msg:-2)</p>");
});

test("inside a > quote and inside inline code it stays text, as a window-ml: link does", () => {
    assert.match(markdown("not quoted [x](msg:-1)", { msg: yes }), BTN, "the same form outside a quote is a button");
    assert.doesNotMatch(markdown("> quoted [x](msg:-1)", { msg: yes }), /<button|role="button"/);
    assert.match(markdown("> quoted [x](msg:-1)", { msg: yes }), /\[x\]\(msg:-1\)/);
    const code = markdown("write `[x](msg:-1)` literally", { msg: yes });
    assert.doesNotMatch(code, /<button|role="button"/);
    assert.match(code, /<code>\[x\]\(msg:-1\)<\/code>/);
    assert.doesNotMatch(markdown("```\n[x](msg:-1)\n```", { msg: yes }), /<button|role="button"/);
});

test("only a whole count from 1 to 999 without a leading zero is the form", () => {
    for (const t of ["msg:-0", "msg:-01", "msg:-1000", "msg:1", "msg:-1x", "msg:-", "msg:--1", "msg:-1.5", "msg:- 1",
        "msg:3fa91c2e/-1", "msg:local:3fa91c2e/-1", "MSG:-1", "msg:-1/tab", "msg:-1#x"]) {
        const html = markdown(`a [x](${t}) b`, { msg: yes });
        assert.doesNotMatch(html, /<button|role="button"|<a[\s>]/, t);
        assert.match(html, /\[x\]\(/, `${t} is the text it was written as`);
    }
    for (const n of ["1", "9", "10", "99", "100", "999"]) assert.match(markdown(`[x](msg:-${n})`, { msg: yes }), new RegExp(`data-msg="${n}"`), n);
});

test("an image written in the form stays text", () => {
    assert.doesNotMatch(markdown("![x](msg:-1)", { msg: yes }), /<button|role="button"|<img/);
});

test("a count the surface cannot resolve draws its label as text", () => {
    const html = markdown("see [the table](msg:-5) and [two](msg:-2)", { msg: (n) => n === 2 });
    assert.equal(html, '<p>see the table and <span role="button" tabindex="0" class="md-link md-msg" data-msg="2">two</span></p>');
});

test("the label is escaped, and emphasis in it still works", () => {
    const html = markdown("[<img src=x onerror=alert(1)> **bold** &](msg:-1)", { msg: yes });
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt; <strong>bold<\/strong> &amp;/);
});

test("a link, a window-ml: button or an image inside the label is drawn as text, in the button", () => {
    const addr = () => "Opens somewhere";
    const label = "see [x](https://e.com) and [y](window-ml:settings/extension/models) and ![i](https://e.com/a.png) and `code`";
    const html = markdown(`[${label}](msg:-1)`, { msg: yes, addr });
    const inside = html.match(/<span role="button" tabindex="0" class="md-link md-msg" data-msg="1">([\s\S]*?)<\/span>/);
    assert.ok(inside, html);
    assert.equal(inside[1], "see [x](https://e.com) and [y](window-ml:settings/extension/models) and ![i](https://e.com/a.png) and code");
    assert.equal((html.match(/<button|role="button"/g) || []).length, 1, "no nested button");
    assert.doesNotMatch(html, /<a[\s>]|<img/, "no link, no image");
    // the same label with no resolved count is the same text, not a button
    assert.equal(markdown("[see [x](https://e.com)](msg:-1)", { msg: () => false }), "<p>see [x](https://e.com)</p>");
    // without the option nothing about the label changes: the links in it are drawn as they always were
    assert.match(markdown("[see [x](https://e.com)](msg:-1)"), /<a class="md-link tt" href="https:\/\/e\.com"/);
});

test("the same reply without the option is what an older build draws (the upgrade of every other surface)", () => {
    const withIt = markdown("a [x](msg:-1) b", { msg: yes }), without = markdown("a [x](msg:-1) b");
    assert.notEqual(withIt, without);
    assert.equal(mdInline("a [x](msg:-1) b"), "a [x](msg:-1) b", "an inline surface (a tooltip, a note) never passes it");
});

// --- the count ---

const final = (id) => ({ id, final: true });
const other = (id) => ({ id, final: false });

test("the count: the Nth final message before the linking one, chat turns", () => {
    const items = [final("t1"), final("t2"), final("t3"), final("t4")];
    assert.deepEqual(M.resolveMsgCount(items, 3, 1, false), { kind: "target", id: "t3" });
    assert.deepEqual(M.resolveMsgCount(items, 3, 3, false), { kind: "target", id: "t1" });
    assert.deepEqual(M.resolveMsgCount(items, 4, 1, false), { kind: "target", id: "t4" }, "a message not in the log yet counts back from the end");
});

test("the count: a steer and a turn with no final message count for nothing", () => {
    const items = [final("a1"), other("steer1"), final("a2"), other("failed-turn"), other("steer2"), final("a3"), other("steer3"), final("a4")];
    assert.deepEqual(M.resolveMsgCount(items, 7, 1, false), { kind: "target", id: "a3" });
    assert.deepEqual(M.resolveMsgCount(items, 7, 2, false), { kind: "target", id: "a2" });
    assert.deepEqual(M.resolveMsgCount(items, 7, 3, false), { kind: "target", id: "a1" });
});

test("the count: reaching the start of the log before N final messages is text, a fork included", () => {
    const items = [final("a1"), final("a2"), final("a3")];
    assert.deepEqual(M.resolveMsgCount(items, 1, 2, false), { kind: "text" }, "the log holds only one before it");
    assert.deepEqual(M.resolveMsgCount(items, 0, 1, false), { kind: "text" }, "the first message links to nothing");
    // a fork's log starts at its own first event: what its parent said is not in it
    assert.deepEqual(M.resolveMsgCount([other("fork-task"), final("f1"), final("f2")], 2, 1, false), { kind: "target", id: "f1" });
    assert.deepEqual(M.resolveMsgCount([other("fork-task"), final("f1"), final("f2")], 2, 2, false), { kind: "text" });
    assert.deepEqual(M.resolveMsgCount([], 0, 1, false), { kind: "text" });
});

test("the count: the oldest loaded event is above position 0 and older history can be paged: resolved on click", () => {
    const items = [final("a5"), final("a6")];
    assert.deepEqual(M.resolveMsgCount(items, 2, 2, true), { kind: "target", id: "a5" }, "found in what is loaded: no paging");
    assert.deepEqual(M.resolveMsgCount(items, 2, 3, true), { kind: "on-click" });
    assert.deepEqual(M.resolveMsgCount(items, 2, 3, false), { kind: "text" });
});

test("the count: events after the linking message never change the target", () => {
    const base = [final("a1"), final("a2"), final("a3"), final("a4")];
    const before = M.resolveMsgCount(base, 3, 2, false);
    assert.deepEqual(before, { kind: "target", id: "a2" });
    let items = base;
    for (let i = 0; i < 6; i++) {
        items = [...items, i % 2 ? other(`s${i}`) : final(`later${i}`)];
        assert.deepEqual(M.resolveMsgCount(items, 3, 2, false), before, `after ${i + 1} later events`);
    }
});

// --- what the session's items are ---

const T0 = 1_700_000_000_000;
const chatTurn = (hash, i, reply, ts = T0 + i * 1000) => [
    { kind: "chat", id: `${hash}-${i}`, ts, save: false, session: { hash, turn: i }, request: { model: "m", messages: [{ role: "user", content: `question ${i}` }], images: null }, config: {} },
    ...(reply == null ? [] : [{ kind: "chat-result", id: `${hash}-${i}`, ts: ts + 500, save: false, session: { hash, turn: i }, content: reply, model: "m", sources: null, structured: false, reasoning: null, usage: null }]),
];
const feed = (events) => { for (const e of events) onDebug(e); };
const agentStart = (hash, task = "go") => ({ kind: "agent", id: hash, ts: T0, save: false, session: { hash, turn: 0 }, task, model: "m", maxSteps: 10, config: null });
const agentSay = (hash, text, ts, sayId) => ({ kind: "agent-say", id: hash, ts, save: false, session: { hash, turn: 1 }, text, sayId });
const agentResult = (hash, summary, ts, over = {}) => ({ kind: "agent-result", id: hash, ts, save: false, session: { hash, turn: 1 }, summary, steps: 0, hitCap: false, ...over });
const reset = (...keys) => { for (const k of keys) { sessionMap.delete(k); W.resetWindow(k); } };

test("items: chat turns count once they have a reply; an errored or pending turn does not", () => {
    reset("ci");
    feed([...chatTurn("ci", 1, "one"), ...chatTurn("ci", 2, null), ...chatTurn("ci", 3, "three")]);
    onDebug({ kind: "chat-error", id: "ci-2", ts: T0 + 9, save: false, session: { hash: "ci", turn: 2 }, error: "boom" });
    assert.deepEqual(M.msgItemsOf(sessionMap.get("ci")).map((i) => [i.id, i.final]), [["tci-1", true], ["tci-2", false], ["tci-3", true]]);
});

test("items: an agent's answers count; a steer, a failed, a cancelled, a step-capped and a crash-ended turn do not", () => {
    reset("ai");
    feed([agentStart("ai"), agentResult("ai", "first", T0 + 10),
        agentSay("ai", "steer", T0 + 20, "s1"), agentResult("ai", "", T0 + 30, { error: "model failed" }),
        agentSay("ai", "again", T0 + 40, "s2"), agentResult("ai", "partial", T0 + 50, { cancelled: true }),
        agentSay("ai", "more", T0 + 60, "s3"), agentResult("ai", "capped", T0 + 70, { hitCap: true }),
        agentSay("ai", "on", T0 + 72, "s5"), agentResult("ai", CRASH_SUMMARY, T0 + 75),   // as the worker sends it and as it is stored: no flag
        agentSay("ai", "last", T0 + 80, "s4"), agentResult("ai", "final", T0 + 90)]);
    assert.deepEqual(M.msgItemsOf(sessionMap.get("ai")).map((i) => i.final), [true, false, false, false, false, true]);
    const items = M.msgItemsOf(sessionMap.get("ai"));
    assert.deepEqual(M.resolveMsgCount(items, 5, 1, false), { kind: "target", id: `a${T0 + 10}` }, "the answer one before, over the four that ended nothing");
});

// --- the transcript: a harness over the real reducer and views ---

/** Draw a session's transcript the way the panel does: again on every `rev`. */
function mount(hash) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const draw = () => render(h(DetailView, { hash }), root);
    const off = rev.subscribe(draw);
    return { root, stop() { off(); render(null, root); root.remove(); } };
}
const pulsed = () => scrolled.map((el) => el.getAttribute("data-final"));
const gone = [];
document.addEventListener(STEP_GONE_EVENT, () => gone.push(1));

/** A services seam whose older pages are chat turns `from-1 … 1`, `per` at a time, replayed the way the store does. */
function pagedHost(hash, firstLoaded, per, reply) {
    let from = firstLoaded;
    const state = { more: from > 1, pages: 0 };
    /** Resolve once `n` pages have been loaded; throws after the counted bound naming what was wanted and drawn. */
    state.waitPages = (n) => waitFor(() => state.pages >= n, () => `waitPages timed out: wanted ${n}, got ${state.pages}`);
    installServices({
        ...BASE, earlierMore: () => state.more,
        loadEarlier: async () => {
            state.pages++;
            const lo = Math.max(1, from - per);
            const older = []; for (let i = lo; i < from; i++) older.push(...chatTurn(hash, i, reply(i)));
            const held = [...sessionMap.get(hash).turns];
            from = lo; state.more = from > 1;
            sessionMap.delete(hash);
            feed(older);
            for (const t of held) feed(chatTurn(hash, Number(t.id.split("-")[1]), t.assistant ?? null));
            rev.value++;
            return { more: state.more };
        },
    });
    return state;
}

function chatSession(hash, n, reply, from = 1) {
    reset(hash);
    for (let i = from; i <= n; i++) feed(chatTurn(hash, i, reply(i)));
}

test("click: an answer outside the drawn window is revealed (the window grows), and the transcript scrolls to it", async () => {
    scrolled.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    chatSession("cw", 60, (i) => i === 60 ? "Back to [the fifth](msg:-55)." : `reply ${i}`);
    const m = mount("cw");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")), "the button is drawn: the target is held");
        sameNode(m.root.querySelector('[data-final="cw/tcw-5"]'), null, "turn 5 is outside the drawn window");
        m.root.querySelector("span.md-msg").click();
        assert.ok(await until(() => pulsed().includes("cw/tcw-5")), "the transcript scrolled to turn 5");
        assert.ok(m.root.querySelector('[data-final="cw/tcw-5"]'), "and it is drawn now");
        assert.deepEqual(gone, []);
    } finally { m.stop(); }
});

test("click: a target older than what is loaded is found after paging, through the transcript's own paging", async () => {
    scrolled.length = 0;
    chatSession("cp", 60, (i) => i === 60 ? "See [the oldest](msg:-45)." : `reply ${i}`, 41);
    const host = pagedHost("cp", 41, 20, (i) => `reply ${i}`);
    const m = mount("cp");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")), "drawn: older history can still be paged");
        m.root.querySelector("span.md-msg").click();
        await host.waitPages(2);
        await scrolledTo((el) => el.getAttribute("data-final") === "cp/tcp-15", "cp/tcp-15");
        assert.ok(pulsed().includes("cp/tcp-15"), "turn 15 is the 45th final message back");
        assert.equal(host.pages, 2, "two pages, no more than the paging needed");
    } finally { m.stop(); }
});

test("click: a count that outruns the whole history raises the gone notice, once paging has nothing more", async () => {
    scrolled.length = 0; gone.length = 0;
    chatSession("cg", 60, (i) => i === 60 ? "Far [back](msg:-70)." : `reply ${i}`, 41);
    const host = pagedHost("cg", 41, 20, (i) => `reply ${i}`);
    const m = mount("cg");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")), "drawn while history can still be paged");
        m.root.querySelector("span.md-msg").click();
        await host.waitPages(2);
        await waitFor(() => gone.length > 0, () => "no STEP_GONE_EVENT after the last page");
        assert.equal(gone.length, 1, "STEP_GONE_EVENT");
        assert.deepEqual(scrolled, [], "nothing scrolled");
        await waitFor(() => !m.root.querySelector("span.md-msg"), () => "the link is still a button once nothing more can be paged");
        assert.match(m.root.textContent, /Far back\./);
    } finally { m.stop(); }
});

test("a count that reaches the start of a fully loaded session is text from the first draw", async () => {
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    chatSession("ct", 3, (i) => i === 3 ? "Over [there](msg:-5) and [here](msg:-2)." : `reply ${i}`);
    const m = mount("ct");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")));
        const buttons = [...m.root.querySelectorAll("span.md-msg")];
        assert.equal(buttons.length, 1);
        assert.equal(buttons[0].textContent, "here");
        assert.match(m.root.textContent, /Over there and here\./);
    } finally { m.stop(); }
});

test("click: an agent run's answer links to the answer before the one before it, over a steer and a failed turn", async () => {
    scrolled.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    reset("ac");
    feed([agentStart("ac"), agentResult("ac", "first answer", T0 + 10),
        agentSay("ac", "steer", T0 + 20, "s1"), agentResult("ac", "", T0 + 30, { error: "model failed" }),
        agentSay("ac", "second please", T0 + 40, "s2"), agentResult("ac", "second answer", T0 + 50),
        agentSay("ac", "and now", T0 + 60, "s3"), agentResult("ac", "third, after [the first](msg:-2)", T0 + 70)]);
    const m = mount("ac");
    try {
        assert.ok(await until(() => m.root.querySelector(".msg.asst span.md-msg")));
        m.root.querySelector(".msg.asst span.md-msg").click();
        assert.ok(await until(() => pulsed().includes(`ac/a${T0 + 10}`)), "the first answer, not the failed turn or the steer");
        assert.equal(scrolled.length, 1);
    } finally { m.stop(); }
});

// --- where the form stays text ---

test("a user message, a tool's output and arguments and a page's text draw the form as it was written", async () => {
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    reset("ag");
    const form = "[x](msg:-1)";
    feed([agentStart("ag", `please keep ${form} in the task`), agentResult("ag", "first answer", T0 + 10),
        agentSay("ag", `a steer with ${form}`, T0 + 20, "s1"),
        { kind: "agent-step", id: "ag", ts: T0 + 25, save: false, session: { hash: "ag", turn: 2 }, step: 1, seq: 1, thought: `thinking ${form}`, tool: "read_page",
            arguments: { note: form }, result: `page text ${form}` },
        agentResult("ag", `second answer, back to [the first](msg:-1)`, T0 + 30)]);
    const m = mount("ag");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")));
        assert.equal(m.root.querySelectorAll("span.md-msg").length, 1, "only the answer's own link is a button");
        assert.ok(m.root.querySelector(".msg.asst span.md-msg"));
        assert.ok(m.root.textContent.includes(form) || m.root.textContent.includes("msg:-1"), "the written form is still on screen elsewhere");
    } finally { m.stop(); }
});

test("a reply bubble given no linker draws the form as written, and a click on it does nothing", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(ReplyBubble, { content: "see [x](msg:-1) there", status: "ok", model: "m", profile: null, ts: T0 }), root);
    sameNode(root.querySelector("span.md-msg"), null);
    assert.match(root.textContent, /see \[x\]\(msg:-1\) there/);
    scrolled.length = 0;
    root.querySelector(".md").click();
    assert.deepEqual(scrolled, []);
    render(null, root); root.remove();
});

// The surfaces outside the transcript body that draw reply text today, each given the same reply. These exist:
// the collapsed one-line preview of a reply, the HUD card's answer (AnswerBody without a linker), an agent's thought
// and prose (TurnProse), inline Markdown of a tooltip or note (mdInline), and the search snippet. These do not draw a
// reply: the session list row (title, task, first prompt), a notification (a count only, NOTIFICATIONS.md), the
// background task feed (a task's own summary), the event lane (bars, no text).

test("outside the body: the collapsed preview, the HUD card's answer, an agent's prose and a tooltip keep the form as written", async () => {
    const { collapsedPreview } = await import("../src/sidebar/format.ts");
    const { AnswerBody } = await import("../src/sidebar/transcript/answer-render.tsx");
    const { TurnProse } = await import("../src/sidebar/transcript/agent-detail.tsx");
    const text = "Earlier: [the table](msg:-1) done.";
    assert.match(collapsedPreview(text).text, /\[the table\]\(msg:-1\)/);
    const root = document.createElement("div");
    document.body.appendChild(root);
    try {
        sessionMap.set("hq", { hash: "hq", kind: "agent", steps: [], turns: [], answers: [{ text: "a", ts: 1, atStep: 0, status: "ok" }, { text, ts: 2, atStep: 0, status: "ok" }], status: "ok", createdTs: 1, lastTs: 2, config: {} });
        render(h(AnswerBody, { text, run: sessionMap.get("hq") }), root);
        sameNode(root.querySelector("span.md-msg"), null, "the HUD card");
        assert.match(root.textContent, /\[the table\]\(msg:-1\)/);
        render(h(TurnProse, { text }), root);
        sameNode(root.querySelector("span.md-msg"), null, "an agent's prose");
        assert.match(root.textContent, /\[the table\]\(msg:-1\)/);
        assert.equal(mdInline(text), "Earlier: [the table](msg:-1) done.", "a tooltip or note");
    } finally { render(null, root); root.remove(); sessionMap.delete("hq"); }
});

test("outside the body: a search snippet and a session row's title draw it as written", async () => {
    const { Snippet } = await import("../src/chat/search-page.tsx");
    const { SessionRow } = await import("../src/sidebar/transcript/reply.tsx");
    const root = document.createElement("div");
    document.body.appendChild(root);
    try {
        render(h(Snippet, { text: "before «[x](msg:-1)» after" }), root);
        sameNode(root.querySelector("button, [role=button], a"), null);
        assert.equal(root.textContent, "before [x](msg:-1) after");
        render(h(SessionRow, { s: { hash: "r1", title: "[x](msg:-1)", turns: [], lastTs: T0, createdTs: T0, status: "ok", config: {}, tag: "session" }, profile: null }), root);
        sameNode(root.querySelector(".row-title button, .row-title [role=button], .row-title a"), null);
        assert.match(root.querySelector(".row-title").textContent, /\[x\]\(msg:-1\)/);
    } finally { render(null, root); root.remove(); }
});

// --- a click reaches no URL handling ---

test("a click on a msg button scrolls and nothing else: no navigation, no window.open, no href", async () => {
    scrolled.length = 0; opened.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    chatSession("cu", 3, (i) => i === 3 ? "Back to [one](msg:-2)." : `reply ${i}`);
    const m = mount("cu");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")));
        const btn = m.root.querySelector("span.md-msg");
        assert.equal(btn.hasAttribute("href"), false);
        sameNode(btn.closest("a"), null);
        const at = dom.window.location.href;
        const seen = [];
        document.addEventListener("click", (e) => seen.push(e.defaultPrevented), { once: true });
        for (const init of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
        btn.dispatchEvent(new dom.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
        btn.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 1 }));
        assert.ok(await until(() => scrolled.length >= 4));
        assert.deepEqual(opened, [], "window.open untouched");
        assert.equal(dom.window.location.href, at, "location untouched");
        assert.deepEqual(seen, [true], "the click that reached the document was already handled");
    } finally { m.stop(); }
});

test("with the option absent, clicking the text, with or without a modifier, does nothing", async () => {
    scrolled.length = 0; opened.length = 0;
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(ReplyBubble, { content: "see [x](msg:-1) there", status: "ok", model: "m", profile: null, ts: T0 }), root);
    const md = root.querySelector(".md");
    for (const init of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) md.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    md.dispatchEvent(new dom.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([scrolled.length, opened.length], [0, 0]);
    render(null, root); root.remove();
});

// --- streaming ---

test("mid-run prose: the form in an agent's streaming bubble is a button whose click only scrolls, and the settled prose shows it as text", async () => {
    scrolled.length = 0; opened.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null, stillLive: () => true });
    reset("ap");
    const session = { hash: "ap", turn: 1 }, prose = "As in [the first](msg:-1), looking again.";
    feed([agentStart("ap"), agentResult("ap", "first answer", T0 + 10), agentSay("ap", "again", T0 + 20, "s1"),
        { kind: "agent-stream", id: "ap", ts: T0 + 30, save: false, session, step: 1, content: prose }]);
    const m = mount("ap");
    try {
        assert.ok(await until(() => m.root.querySelector(".msg.streaming span.md-msg")), "a button while the step streams");
        const btn = m.root.querySelector(".msg.streaming span.md-msg");
        assert.equal(btn.hasAttribute("href") || !!btn.closest("a"), false);
        const at = dom.window.location.href;
        for (const init of [{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
        btn.dispatchEvent(new dom.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
        assert.ok(await until(() => scrolled.filter((el) => el.hasAttribute("data-final")).length >= 4), "each click scrolls");
        assert.deepEqual([...new Set(pulsed().filter(Boolean))], [`ap/a${T0 + 10}`], "to the first answer");
        assert.deepEqual(opened, [], "window.open untouched");
        assert.equal(dom.window.location.href, at, "location untouched");
        feed([{ kind: "agent-step", id: "ap", ts: T0 + 40, save: false, session, step: 1, seq: 1, thought: prose, tool: "read_page", arguments: {}, result: "ok" }]);
        assert.ok(await until(() => m.root.querySelector(".aturn-prose")), "the step settled");
        assert.match(m.root.querySelector(".aturn-prose").textContent, /\[the first\]\(msg:-1\)/);
        sameNode(m.root.querySelector("span.md-msg"), null, "and nothing draws it as a link");
    } finally { m.stop(); }
});

test("an answer streamed as an `answer` call: the form in its live bubble is a button that scrolls to the answer it counts back to", async () => {
    scrolled.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null, stillLive: () => true });
    reset("ac");
    const args = JSON.stringify({ text: "As in [the first](msg:-1), done." });
    feed([agentStart("ac"), agentResult("ac", "first answer", T0 + 10), agentSay("ac", "again", T0 + 20, "s1"),
        { kind: "agent-stream", id: "ac", ts: T0 + 30, save: false, session: { hash: "ac", turn: 1 }, step: 1, calls: [{ index: 0, name: "answer", args, chars: args.length, fragments: 1 }] }]);
    const m = mount("ac");
    try {
        assert.ok(await until(() => m.root.querySelector(".live-answer span.md-msg")), "a button in the live answer");
        m.root.querySelector(".live-answer span.md-msg").click();
        assert.ok(await until(() => pulsed().includes(`ac/a${T0 + 10}`)), "and it scrolls to the first answer");
    } finally { m.stop(); }
});

test("a reply fed token by token is text until its closing parenthesis, then a button whose target never changes", async () => {
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    reset("cs");
    for (let i = 1; i <= 3; i++) feed(chatTurn("cs", i, `reply ${i}`));
    const id = "cs-4";
    feed(chatTurn("cs", 4, null));
    const m = mount("cs");
    const full = "As said in [the second](msg:-2), yes.";
    const lastReply = () => [...m.root.querySelectorAll(".msg.asst")].at(-1);
    const targetNow = () => { const r = M.msgResolve({ key: "cs", self: "tcs-4" }, 2); return r.kind === "target" ? r.id : r.kind; };
    try {
        const states = [];
        for (let k = 1; k <= full.length; k++) {
            onDebug({ kind: "chat-stream", id, ts: T0 + 5000 + k, save: false, session: { hash: "cs", turn: 4 }, content: full.slice(0, k) });
            const closed = full.slice(0, k).endsWith("(msg:-2)");
            if (closed) break;
            assert.ok(await until(() => lastReply()?.textContent.trim().length > 0), `drawn at ${k}`);
            states.push(lastReply().querySelectorAll("span.md-msg").length);
        }
        assert.ok(states.length > 20 && states.every((n) => n === 0), "text through every state up to the `)`");
        assert.ok(await until(() => m.root.querySelector("span.md-msg")), "the button when `)` lands");
        const during = targetNow();
        assert.equal(during, "tcs-2");
        onDebug({ kind: "chat-result", id, ts: T0 + 9000, save: false, session: { hash: "cs", turn: 4 }, content: full, model: "m", sources: null, structured: false, reasoning: null, usage: null });
        assert.ok(await until(() => m.root.querySelector("span.md-msg")?.textContent === "the second"));
        assert.equal(targetNow(), during, "settled");
        feed([...chatTurn("cs", 5, "later"), ...chatTurn("cs", 6, "later still")]);
        assert.equal(targetNow(), during, "after more events");
        scrolled.length = 0;
        m.root.querySelector("span.md-msg").click();
        assert.ok(await until(() => pulsed().includes("cs/tcs-2")));
    } finally { m.stop(); }
});

// --- exports ---

test("the Markdown and JSON exports keep [label](msg:-N) byte for byte, a chat and an agent run", async () => {
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
    const form = "Back to [the first *one*](msg:-2) and [x](msg:-999).";
    chatSession("ce", 3, (i) => i === 3 ? form : `reply ${i}`);
    feed([agentStart("ae"), agentResult("ae", "one", T0 + 10), agentSay("ae", "more", T0 + 20, "s"), agentResult("ae", form, T0 + 30)]);
    for (const k of ["ce", "ae"]) {
        const s = sessionMap.get(k);
        assert.ok(serializeSession(s).md.includes(form), `${k} markdown`);
        const json = serializeSessionJson(s);
        assert.ok(json.includes(form), `${k} json`);
        assert.ok(JSON.stringify(JSON.parse(json)).includes(JSON.stringify(form).slice(1, -1)), `${k} json parses back to it`);
    }
});

// --- the upgrade ---

test("upgrade: a reply stored before this build, holding msg:-2, draws as a link to the second answer back", async () => {
    scrolled.length = 0;
    installServices({ ...BASE, earlierMore: () => false, loadEarlier: null });
    // the events an older build wrote for this chat: nothing in them says the reply was ever drawn as anything
    const stored = [...chatTurn("cx", 1, "Paris."), ...chatTurn("cx", 2, "Berlin."), ...chatTurn("cx", 3, "As I said, [Paris](msg:-2) first.")];
    reset("cx");
    feed(stored);
    const m = mount("cx");
    try {
        assert.ok(await until(() => m.root.querySelector("span.md-msg")));
        assert.equal(m.root.querySelector("span.md-msg").textContent, "Paris");
        m.root.querySelector("span.md-msg").click();
        assert.ok(await until(() => pulsed().includes("cx/tcx-1")), "the second answer back is turn 1");
    } finally { m.stop(); }
});
