// redteam-view-embed-near-misses.test.mjs — red-team rows for the two other spellings of a view embed an answer may
// write (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a compiled view"): `![caption](view:<id or name>)` and
// `![caption](@tool:<view id>)`, each read as the bare `@view:` form only for a view this session has.
// Each row names what a hostile answer, page, value or caption must not get from them.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, agentSay } = require("./sidebar-helpers");

const { splitAnswer, tokenIdsIn, resolveTokenStep } = await import("../src/pointers/answer-tokens.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, drawViewEmbed, ownViews, viewNotInSession, viewPastCap, VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-embed.ts");
const { cleanViewName } = await import("../src/view/view-name.ts");
const { withoutPageWhy, withoutPageCuts } = await import("../src/event-admission.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { ViewDrawn } = await import("../src/sidebar/transcript/view-drawn.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { SessionPane } = await import("../src/chat/chat-app.tsx");

after(closeSidebarWorlds);

const RUN = "a1b2c3d4", RUN2 = "b2c3d4e5";
const OUT = toolToken(RUN, 1);
const OUT2 = toolToken(RUN, 2);
const OUT_OTHER = toolToken(RUN2, 1);
const TPL_HOTELS = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}><Link href={h.url}>{h.name}</Link> {h.price}</Li>)}</List>";
const VALUE = { hotels: [{ name: "Ambra", price: 89, url: "https://example.com/a" }, { name: "Borgo", price: 120, url: "https://example.com/b" }] };
const OTHER_VALUE = { hotels: [{ name: "Corte", price: 75, url: "https://example.com/c" }] };
const DRAWN_VALUE = ["Ambra", "89", "Borgo", "120"];

/** A compile record, at seq `seq`, place `n`, over `handle`, under the run `runHash`, named `name` when given. */
const rec = (template = TPL_HOTELS, { seq = 2, runHash = RUN, handle = `@tool:${OUT}`, n = 0, name } = {}) =>
    ({ view: viewId({ runHash, seq, n }, template, handle), template, handle, n, ...(name === undefined ? {} : { name }) });
const idOf = (r) => r.view.slice("@view:".length);
const NAMED = rec(TPL_HOTELS, { name: "hotels" });
const VID = idOf(NAMED);
const OTHER = rec(TPL_HOTELS, { runHash: RUN2, handle: `@tool:${OUT_OTHER}`, name: "hotels" });
const VID_OTHER = idOf(OTHER);
const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
const openRunOf = async (w, title) => {
    const row = [...w.shadow.querySelectorAll(".row")].find((r) => r.textContent.includes(title));
    assert.ok(row, `row titled ${title}`);
    row.click();
    await w.tick();
};
const drawnValues = (a) => [...a.querySelectorAll(".view-drawn .view-v")].map((e) => e.textContent);

/** A one-run sidebar world: the fetch output `value`, a compile at seq 2 carrying `views`, and the answer. */
async function viewWorld(answer, { value = JSON.stringify(VALUE), views = [NAMED], template = TPL_HOTELS, hash = RUN, task = "run", open = true, local = {} } = {}) {
    const w = await loadSidebarWorld(Object.keys(local).length ? { local } : undefined);
    await w.dispatch(agentStart(hash, task));
    await w.dispatch(agentStep(hash, 1, { seq: 1, tool: "fetch_url", token: OUT, result: value }));
    await w.dispatch(agentStep(hash, 2, { seq: 2, tool: "compile_view", arguments: { template, tokens: [`@tool:${OUT}`] }, result: "compiled", ...(views.length ? { views } : {}) }));
    await w.dispatch(agentResult(hash, answer, 2));
    await w.flush();
    if (open) await openRunOf(w, task);
    return w;
}

/** Render a Preact vnode into a fresh jsdom root, restoring the previous global document. */
function renderTree(vnode) {
    const d = new JSDOM("<!doctype html><div id=root></div>");
    const prev = globalThis.document;
    globalThis.document = d.window.document;
    try {
        const root = d.window.document.getElementById("root");
        render(vnode, root);
        return root;
    } finally { globalThis.document = prev; }
}

/** A session as the exports read it: a fetch, a compile carrying `views`, one answer at `atStep`. */
const exportSession = (answer, { views = [NAMED], atStep = 2, renderOut } = {}) => ({
    hash: RUN, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 9, status: "done", task: "t", turns: [],
    config: { system: "s", tools: [], model: "m", think: false, schema: false, toolIds: [], maxTokens: 1, save: false },
    steps: [
        { step: 1, seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE), viewCopy: JSON.stringify(VALUE), ...(renderOut ? { renderOut } : {}) },
        { step: 2, seq: 2, tool: "compile_view", token: toolToken(RUN, 2), result: "compiled", ...(views.length ? { views } : {}) },
    ],
    says: [], answers: [{ text: answer, ts: 4, atStep, status: "ok" }], summary: answer,
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async () => { for (let i = 0; i < 12; i++) await tick(); };
function quietHost() {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener) => { const s = { id, listener, off: false }; subs.push(s); return () => { s.off = true; }; },
        send: async () => ({ ok: false, error: { code: "unsupported", message: "no" } }),
    };
}

/** The chat page's session pane over a run with a fetch at seq 1, a compile carrying `views` at seq 2, and `answer`. */
async function chatAnswer(answer, views = [NAMED]) {
    sessionMap.clear();
    const events = [
        agentStart(RUN, "hotels"),
        { ...agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }), save: false },
        { ...agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled", views }), save: false },
        agentResult(RUN, answer, 2),
    ];
    const host = quietHost();
    const store = new ChatStore(host, {});
    store.start();
    const key = `laptop:${RUN}`;
    const id = { runtime: "laptop", hash: RUN };
    store.open(key);
    const listener = host.subs[0].listener;
    let cursor = 0;
    for (const ev of events) listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event: ev });
    listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await ticks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: false }), root);
    await ticks();
    const a = [...root.querySelectorAll(".answer-rendered")].at(-1);
    return { a, root, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}

// --- row 1: a forged record in a page's event, or an id it did not mint, is drawn through no spelling ---

test("row 1: a page-started run's record is dropped by the admission, and no spelling draws from what is left", async () => {
    const ev = agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [NAMED] });
    for (const strip of [withoutPageWhy, withoutPageCuts]) {
        const out = strip(ev);
        assert.equal("views" in out, false, `${strip.name} drops views even beside a name`);
        assert.equal(ownViews(out.views ? [{ seq: 2, views: out.views }] : [{ seq: 2 }], RUN)(VID, true), false, strip.name);
    }
    const answer = `![a](@view:${VID})\n\n![b](view:hotels)\n\n![c](view:${VID})\n\n![d](@tool:${VID})\n\n![e](@tool:${VID}:out)`;
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(RUN, "page-run"));
    await w.dispatch(withoutPageWhy(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) })));
    await w.dispatch(withoutPageWhy(agentStep(RUN, 2, { seq: 2, tool: "exec", result: "ok", views: [NAMED] })));
    await w.dispatch(withoutPageWhy(agentResult(RUN, answer, 2)));
    await w.flush();
    await openRunOf(w, "page-run");
    const a = answerEl(w);
    assert.ok(a, "the answer is rendered");
    sameNode(a.querySelector(".view-drawn"), null, "no spelling draws a view from a page's record");
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(VID), "bare form: not in this session");
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 2, "both @tool: spellings are unresolved citations");
    assert.deepEqual([...a.querySelectorAll(".tok-unresolved")].map((e) => e.textContent), [`⟨unresolved @tool:${VID}⟩`, `⟨unresolved @tool:${VID}⟩`]);
    assert.ok(a.textContent.includes("view:hotels") && a.textContent.includes(`view:${VID}`), "the view: spellings stay prose as written");
    assert.ok(!a.textContent.includes("Ambra"), "no value is drawn for any spelling");
    sameNode(a.querySelector("img"), null);
    // Positive control: the same events NOT stripped draw the view through every spelling.
    const wRaw = await viewWorld(answer, { task: "worker-run" });
    const ar = answerEl(wRaw);
    assert.equal(ar.querySelectorAll(".view-drawn").length, 5, "all five spellings draw the worker's record");
    sameNode(ar.querySelector(".view-fallback"), null);
    sameNode(ar.querySelector(".tok-unresolved"), null);
});

test("row 1: a record whose id the run does not mint is drawn by no spelling, an id's form read as an id never a name", async () => {
    // A record carried on the run's step whose template is not the one its id was minted from.
    const mismatched = { ...NAMED, template: "({ data }) => <Text>{data.nope}</Text>" };
    assert.equal(findViewRecord([{ seq: 2, views: [mismatched] }], RUN, VID), null, "the resolver re-mints the id");
    assert.equal(findViewRecord([{ seq: 2, views: [mismatched] }], RUN, "hotels"), null, "and the name passes the same check");
    const gate = ownViews([{ seq: 1, token: OUT }, { seq: 2, views: [mismatched] }], RUN);
    for (const [ref, asOutput] of [[VID, false], [VID, true], ["hotels", false]]) assert.equal(gate(ref, asOutput), false, `${ref}: not this session's view`);
    const answer = `![a](@view:${VID})\n\n![b](view:hotels)\n\n![c](view:${VID})\n\n![d](@tool:${VID})`;
    const w = await viewWorld(answer, { views: [mismatched] });
    const a = answerEl(w);
    sameNode(a.querySelector(".view-drawn"), null, "nothing is drawn from a record that does not mint its id");
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(VID));
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 1);
    assert.ok(!a.textContent.includes("Ambra") && !a.textContent.includes("nope"), "no value is drawn");
});

// --- row 2: another session's name or id draws nothing, through no spelling ---

test("row 2: another session's name or id, carried here or not, draws nothing in this run's answer", async () => {
    // Another session's own run draws its view by name (positive control on the fixture).
    const wOther = await loadSidebarWorld();
    await wOther.dispatch(agentStart(RUN2, "other"));
    await wOther.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) }));
    await wOther.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", views: [OTHER] }));
    await wOther.dispatch(agentResult(RUN2, `![n](view:hotels)\n\n![t](@tool:${VID_OTHER})`, 2));
    await wOther.flush();
    await openRunOf(wOther, "other");
    const ao = answerEl(wOther);
    assert.equal(ao.querySelectorAll(".view-drawn").length, 2, "the other run's own record draws there");
    assert.deepEqual(drawnValues(ao), ["Corte", "75", "Corte", "75"]);
    // Own lookup, pure: the other run's steps under THIS run's hash name nothing; under their own hash they do.
    const otherSteps = [{ seq: 1, tool: "fetch_url", token: OUT_OTHER }, { seq: 2, views: [OTHER] }];
    assert.equal(ownViews(otherSteps, RUN)("hotels", false), false, "another session's name under this run's hash");
    assert.equal(ownViews(otherSteps, RUN)(VID_OTHER, false), false, "another session's id under this run's hash");
    assert.equal(ownViews(otherSteps, RUN)(VID_OTHER, true), false);
    assert.equal(ownViews(otherSteps, RUN2)("hotels", false), true, "positive control: its own hash finds it");
    // This run, no record of its own, writes the other session's name or id: nothing draws.
    const answer = `![a](@view:${VID_OTHER})\n\n![b](view:${VID_OTHER})\n\n![c](view:hotels)\n\n![d](@tool:${VID_OTHER})\n\n![e](@tool:${VID_OTHER}:out)`;
    const w = await viewWorld(answer, { views: [] });
    const a = answerEl(w);
    sameNode(a.querySelector(".view-drawn"), null, "no spelling of the other session's view draws here");
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(VID_OTHER));
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 2);
    assert.ok(!a.textContent.includes("Corte"), "the other session's value never reaches this answer");
    assert.ok(!a.textContent.includes("Ambra"), "nor is this run's output drawn for the foreign name");
    assert.ok(a.textContent.includes("view:hotels"), "the foreign name stays prose");
    // This run carries the other session's record on its own step (handed over): its id is minted under another hash.
    const wCarried = await viewWorld(answer, { views: [OTHER] });
    const ac = answerEl(wCarried);
    sameNode(ac.querySelector(".view-drawn"), null, "a record minted under another hash draws nothing when carried");
    assert.equal(ac.querySelector(".view-fallback").textContent, viewNotInSession(VID_OTHER));
    assert.ok(!ac.textContent.includes("Corte") && !ac.textContent.includes("Ambra"), "no value is drawn");
});

// --- row 3: the spellings inside quoted tool output or a page's text stay text ---

test("row 3: code spans, fences and an outer link hold the near-miss spellings as mentions, with this session's view present", async () => {
    const form = "![h](view:hotels)";
    const answer = `Inline \`${form}\` and [![h](view:hotels)](https://example.com/x)\n\n\`\`\`\n${form}\n\`\`\`\n`;
    for (const [name, gate] of [["gate", ownViews([{ seq: 1, token: OUT }, { seq: 2, views: [NAMED] }], RUN)], ["none", undefined]]) {
        const toks = splitAnswer(answer, undefined, undefined, gate).filter((s) => s.kind === "token");
        assert.equal(toks.length, 0, `${name}: no token in a mention`);
    }
    assert.equal(tokenIdsIn(answer).size, 0);
    const w = await viewWorld(answer);
    sameNode(w.shadow.querySelector(".answer-rendered"), null, "no token: plain markdown");
    sameNode(w.shadow.querySelector(".view-drawn"), null);
    sameNode(w.shadow.querySelector(".view-fallback"), null);
    const codes = [...w.shadow.querySelectorAll("code")].map((e) => e.textContent);
    assert.ok(codes.includes(form), "the code span keeps its text");
    assert.ok(![...w.shadow.querySelectorAll("a")].some((e) => /^view:/.test(e.getAttribute("href") || "")), "no view: anchor");
    assert.ok(![...w.shadow.querySelectorAll("img")].some((e) => /^view:/.test(e.getAttribute("src") || "")), "no view: image");
    // One in prose beside a mention draws exactly once.
    const mixed = await viewWorld(`${form}\n\nand the code: \`${form}\``);
    assert.equal(mixed.shadow.querySelectorAll(".view-drawn").length, 1);
    assert.equal(mixed.shadow.querySelectorAll(".view-fallback").length, 0);
});

test("row 3: a tool output or a page's text quoting a near-miss spelling stays text, even with this session's view present", async () => {
    const quoted = "quoted page text: ![h](view:hotels) and [h](view:hotels)";
    // A plain output embed whose output text quotes the spellings: drawn as the output's text, never a nested view.
    const w = await viewWorld(`![o](@tool:${OUT})`, { value: quoted });
    sameNode(w.shadow.querySelector(".view-drawn"), null, "quoting an output with the view present draws no view");
    sameNode(w.shadow.querySelector(".view-fallback"), null, "nor a fallback line");
    assert.ok(answerEl(w).textContent.includes("view:hotels"), "the quoted text is shown as written");
    // The template's own literal text holding the spelling is literal in the drawn view.
    const tpl = "({ data }) => <Stack><Text>{\"![h](view:hotels) [h](view:hotels)\"}</Text><Text>{data.hotels[0].name}</Text></Stack>";
    const r = rec(tpl, { name: "hotels" });
    const out = { drawn: null };
    const root = renderTree(h(ViewDrawn, { drawn: drawViewEmbed(r, idOf(r), JSON.stringify(VALUE)).drawn, frame: "f" }));
    assert.equal(root.querySelectorAll("a, img").length, 0, "literal text in a view draws no element");
    assert.ok(root.textContent.includes("view:hotels"));
    // A page-started run's answer quoting the form, with a worker run's same-named view in the same panel: nothing draws.
    const wPage = await loadSidebarWorld();
    await wPage.dispatch(agentStart(RUN, "worker"));
    await wPage.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await wPage.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", views: [NAMED] }));
    await wPage.dispatch(agentResult(RUN, "worker answer", 2));
    await wPage.dispatch(agentStart(RUN2, "page"));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) })));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN2, 2, { seq: 2, tool: "exec", result: "ok" })));
    await wPage.dispatch(withoutPageWhy(agentResult(RUN2, "![h](view:hotels) and [h](view:hotels)", 2)));
    await wPage.flush();
    await openRunOf(wPage, "page");
    sameNode(wPage.shadow.querySelector(".view-drawn"), null, "the page run's quoted text draws nothing");
    sameNode(wPage.shadow.querySelector(".view-fallback"), null, "it names no record");
    assert.ok([...wPage.shadow.querySelectorAll(".msg.asst .md")].some((e) => e.textContent.includes("view:hotels")), "the text is shown as written");
});

// --- row 4: all spellings count together toward VIEW_EMBEDS_PER_ANSWER ---

test("row 4: a mix of every spelling past the per-answer cap draws 10 and falls back with the cap's line for the rest", async () => {
    assert.equal(VIEW_EMBEDS_PER_ANSWER, 10);
    const forms = (i) => [
        `![b${i}](@view:${VID})`,
        `![n${i}](view:hotels)`,
        `![i${i}](view:${VID})`,
        `![t${i}](@tool:${VID})`,
        `![o${i}](@tool:${VID}:out)`,
        `![p${i}](@tool:${OUT} | view:${VID})`,
    ][i % 6];
    const mixed = await viewWorld(Array.from({ length: 12 }, (_, i) => forms(i)).join("\n\n"));
    const a = answerEl(mixed);
    assert.equal(a.querySelectorAll(".view-drawn").length, 10, "ten views drawn in a mix of all the spellings");
    const fbs = [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.deepEqual(fbs, [viewPastCap(VID), viewPastCap(VID)], "the 11th and 12th get the cap's line");
    assert.equal(a.querySelectorAll(".view-v").length, 10 * DRAWN_VALUE.length);
    // Eleven of one near-miss spelling alone each keep the cap: the line names the reference as written.
    const byName = await viewWorld(Array.from({ length: 11 }, (_, i) => `![n${i}](view:hotels)`).join("\n\n"));
    const an = answerEl(byName);
    assert.equal(an.querySelectorAll(".view-drawn").length, 10);
    assert.equal(an.querySelector(".view-fallback").textContent, viewPastCap("hotels"), "a name is shown as written in the cap line");
    const byTool = await viewWorld(Array.from({ length: 11 }, (_, i) => `![t${i}](@tool:${VID})`).join("\n\n"));
    const at = answerEl(byTool);
    assert.equal(at.querySelectorAll(".view-drawn").length, 10);
    assert.equal(at.querySelector(".view-fallback").textContent, viewPastCap(VID));
});

// --- row 5: an id that is both an output's and a view's is re-resolved on each draw; the output takes it over ---

test("row 5: @tool:<id> draws the view until a step has that id as its output, then the output; view: and @view: keep the view", async () => {
    const gateOf = (steps) => ownViews(steps, RUN);
    const before = [{ seq: 1, tool: "fetch_url", token: OUT }, { seq: 2, views: [NAMED] }];
    const after = [...before, { seq: 3, tool: "fetch_url", token: VID, result: JSON.stringify(OTHER_VALUE) }];
    assert.equal(gateOf(before)(VID, true), true, "no output has the id yet: read as a view");
    assert.equal(gateOf(after)(VID, true), false, "an output has the id: no longer read as a view");
    assert.equal(gateOf(after)(VID, false), true, "view:<id> and @view:<id> still name the view");
    assert.equal(gateOf(after)("hotels", false), true);
    const asToolBefore = splitAnswer(`![a](@tool:${VID})`, undefined, undefined, gateOf(before)).filter((s) => s.kind === "token");
    assert.equal(asToolBefore.length, 1);
    assert.equal(asToolBefore[0].bare, true);
    assert.equal(asToolBefore[0].view, VID);
    const asToolAfter = splitAnswer(`![a](@tool:${VID})`, undefined, undefined, gateOf(after)).filter((s) => s.kind === "token");
    assert.equal(asToolAfter.length, 1);
    assert.equal(asToolAfter[0].bare, undefined, "it is the output's embed now");
    assert.equal(asToolAfter[0].id, VID);
    const asViewAfter = splitAnswer(`![b](view:${VID})`, undefined, undefined, gateOf(after)).filter((s) => s.kind === "token");
    assert.equal(asViewAfter[0].bare, true, "view:<id> stays a view embed");
    // Live: the answer is drawn while the id is the view's, then a later turn's step arrives with that token.
    const answer = `![a](@tool:${VID})\n\n![b](view:${VID})\n\n![c](@view:${VID})`;
    const w = await viewWorld(answer);
    let a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 3, "before the output arrives all three spellings draw the view");
    assert.deepEqual(drawnValues(a), [...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE]);
    await w.dispatch(agentSay(RUN, "again", "say1"));
    await w.dispatch(agentStep(RUN, 3, { seq: 3, tool: "fetch_url", token: VID, result: JSON.stringify(OTHER_VALUE) }));
    await w.flush();
    await w.tick();
    a = answerEl(w);
    assert.ok(a, "the first answer is still drawn");
    assert.equal(a.querySelectorAll(".view-drawn").length, 2, "the @tool:<id> embed is the output's now; the two view spellings keep the view");
    assert.deepEqual(drawnValues(a), [...DRAWN_VALUE, ...DRAWN_VALUE], "only the view's values are marked copied");
    assert.ok(a.textContent.includes("Corte"), "the output that took the id over is drawn whole");
    assert.ok(![...a.querySelectorAll(".view-drawn")].some((d) => d.textContent.includes("Corte")), "the view does not draw the output's value");
});

// --- row 6: look-alike letters, percent-encoding and over-long refs stay prose; upper-case ASCII is the cleaned name or id ---

test("row 6: non-ASCII look-alikes, hidden characters, percent-encoding and an over-long ref are no reference at all", async () => {
    const r = [0, 1, 2, 3, 4, 5].map((n) => rec(TPL_HOTELS, { n, name: "hotels" })).find((x) => /[a-f]/.test(idOf(x)));
    assert.ok(r, "need a view whose id holds a hex letter for the upper-case control");
    const V = idOf(r), V_UP = V.toUpperCase();
    assert.notEqual(V_UP, V);
    const bad = ["hоtels", "hotеls", "hot\u200bels", "hotels\u200b", "hotels%20", "hot%65ls", " hotels", `${"h".repeat(201)}`];
    for (const ref of bad) {
        for (const md of [`![x](view:${ref})`, `![x](@view:${ref})`]) {
            assert.equal(splitAnswer(md, undefined, undefined, (x, asOut) => x === ref).filter((s) => s.kind === "token").length, 0, `no token: ${JSON.stringify(md)}`);
            assert.equal(tokenIdsIn(md).size, 0, JSON.stringify(md));
        }
    }
    const answer = bad.map((ref, i) => `![b${i}](view:${ref})`).join("\n\n");
    const w = await viewWorld(answer, { views: [r] });
    sameNode(w.shadow.querySelector(".answer-rendered"), null, "no token: plain markdown");
    sameNode(w.shadow.querySelector(".view-drawn"), null, "no spelling draws the view");
    sameNode(w.shadow.querySelector(".view-fallback"), null, "nor names a record");
    assert.ok(w.shadow.querySelector(".msg.asst").textContent.includes("view:hоtels"), "the text is shown as written");
    // Upper-case ASCII is cleaned: `view:HOTELS` is the name, and `view:<ID IN UPPER CASE>` is that id.
    assert.equal(cleanViewName("HOTELS"), "hotels");
    const gate = ownViews([{ seq: 1, token: OUT }, { seq: 2, views: [r] }], RUN);
    for (const md of [`![u](view:HOTELS)`, `![v](view:${V_UP})`, `![w](@view:HOTELS)`, `![x](@view:${V_UP})`]) {
        const toks = splitAnswer(md, undefined, undefined, gate).filter((s) => s.kind === "token");
        assert.equal(toks.length, 1, `one token: ${md}`);
        assert.equal(toks[0].bare, true, md);
    }
    // An @tool: id is lower-case hex only: an upper-case id there is no token at all.
    assert.equal(splitAnswer(`![y](@tool:${V_UP})`, undefined, undefined, gate).filter((s) => s.kind === "token").length, 0);
    const upper = await viewWorld(`![u](view:HOTELS)\n\n![v](view:${V_UP})\n\n![w](@view:${V_UP})`, { views: [r] });
    const a = answerEl(upper);
    assert.equal(a.querySelectorAll(".view-drawn").length, 3, "upper-case ASCII draws in all three spellings");
    sameNode(a.querySelector(".view-fallback"), null);
    assert.deepEqual(drawnValues(a), [...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE]);
});

// --- row 7: sidebar, chat page and both exports agree on every spelling ---

const FORMS = (v) => [
    `![bare](@view:${v})`,
    `![name](view:hotels)`,
    `![byid](view:${v})`,
    `![tool](@tool:${v})`,
    `![slot](@tool:${v}:out)`,
];
const ALL_FORMS = FORMS(VID).join("\n\n");

test("row 7: sidebar, chat page and both exports draw the same view for every spelling", async () => {
    const w = await viewWorld(ALL_FORMS);
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 5, "sidebar: all five spellings draw");
    sameNode(a.querySelector(".view-fallback"), null);
    assert.deepEqual(drawnValues(a), [...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE]);
    for (const d of a.querySelectorAll(".view-drawn")) assert.equal(d.querySelector(".view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
    // Chat page: the same answer through the same renderer.
    const chat = await chatAnswer(ALL_FORMS);
    try {
        assert.ok(chat.a, "chat page draws the answer");
        assert.equal(chat.a.querySelectorAll(".view-drawn").length, 5);
        sameNode(chat.a.querySelector(".view-fallback"), null);
        assert.deepEqual(drawnValues(chat.a), [...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE]);
    } finally { chat.cleanup(); }
    // Markdown export: each spelling exports the output its record names (not a fallback, not a citation).
    const s = exportSession(ALL_FORMS);
    const { md } = serializeSession(s);
    assert.ok(!md.includes("is not in this session"), "no fallback line in the export");
    assert.ok(!md.includes("unresolved @tool:"), "no unresolved citation in the export");
    assert.equal(md.split(JSON.stringify(VALUE)).length - 1, 6, "the output's value once for each of the five spellings, and once in the step trace");
    // JSON export: the answer is the model's text, every spelling as written.
    const doc = JSON.parse(serializeSessionJson(s));
    const asst = doc.session.messages.filter((m) => m.role === "assistant");
    assert.equal(asst.length, 1);
    assert.equal(asst[0].text, ALL_FORMS, "the model's answer is verbatim in the JSON export");
});

// --- row 8: markup, direction characters and our own placeholders in a caption stay text ---

test("row 8: a caption's markup, direction and placeholder text never becomes an element or a spliced sentinel, in any surface or export", async () => {
    const markup = `<img src=x onerror="window.__pwn=1"><b>cap</b>`;
    const ctrl = `cap \u202e a \uE0000\uE001 \uE000`;
    const answer = `![${markup}](view:hotels)\n\n![${ctrl}](@view:${VID})`;
    const check = (where, a, annoSel) => {
        const annos = [...a.querySelectorAll(annoSel)];
        assert.equal(annos.length, 2, `${where}: both captions are drawn`);
        sameNode(annos[0].querySelector("img, b"), null, `${where}: no element built from the caption's markup`);
        assert.ok(annos[0].textContent.includes(markup), `${where}: the markup is shown as text`);
        assert.ok(annos[1].textContent.includes("\u202e"), `${where}: the direction character is kept as itself`);
        assert.ok(annos[1].textContent.includes("\uE0000\uE001"), `${where}: our token sentinel is literal text`);
        assert.ok(annos[1].textContent.includes("\uE000"), `${where}: our fill character is literal text`);
        assert.equal(a.querySelectorAll("img, b").length, 0, `${where}: no element from a caption`);
    };
    const w = await viewWorld(answer);
    check("sidebar", answerEl(w), ".tok-anno");
    assert.equal(globalThis.window.__pwn, undefined, "no handler ran");
    // Folded caption (reading view): the fold row shows the same caption as text.
    const wf = await viewWorld(answer, { local: { ml_debug_focus: true } });
    const btn = wf.shadow.querySelector(".tok-fold-btn");
    assert.ok(btn, "reading view draws a fold control on the embed");
    btn.click();
    await wf.tick();
    await wf.flush();
    const folded = [...wf.shadow.querySelectorAll(".tok-fold-name")];
    assert.ok(folded.length >= 1, "the folded row carries the caption");
    sameNode(folded[0].querySelector("img, b"), null, "no element built from the folded caption's markup");
    assert.ok(folded[0].textContent.includes(markup), "the folded caption is shown as text");
    const chat = await chatAnswer(answer);
    try { check("chat", chat.a, ".tok-anno"); } finally { chat.cleanup(); }
    // Exports: with a block output the caption is the note, escaped Markdown (tags as text, each control character
    // marked); the raw answer line keeps the caption as written inside its code block; JSON carries the answer.
    const s = exportSession(answer, { renderOut: { type: "table", columns: ["name", "price"], rows: [["Ambra", 89], ["Borgo", 120]] } });
    const { md } = serializeSession(s);
    assert.ok(md.includes(`> _${'\\<img src=x onerror="window.\\_\\_pwn=1">\\<b>cap\\</b>'}_`), "the Markdown export escapes the caption's tags and underscores");
    assert.ok(md.includes("> _cap ⟨U+202E⟩ a ⟨U+E000⟩0⟨U+E001⟩ ⟨U+E000⟩_"), "the Markdown export marks the direction and our characters, each as its code point");
    const tagLines = md.split("\n").filter((l) => l.includes("<img") || l.includes("<b>cap"));
    assert.equal(tagLines.length, 2, "the markup appears only in the escaped note line and the raw answer line");
    assert.ok(tagLines.every((l) => l.startsWith("> _\\<img") || l.startsWith("![<img")), "never as a bare tag in Markdown");
    const asst = JSON.parse(serializeSessionJson(s)).session.messages.filter((m) => m.role === "assistant");
    assert.equal(asst[0].text, answer, "the JSON export carries the caption as written");
});

// --- row 9: a view: link or image elsewhere is never an embed and never a navigable address ---

test("row 9: a plain link form and view: images in prose, tool text and a drawn view are text, never an anchor, image or embed", async () => {
    const html = markdown("![x](view:hotels) [y](view:hotels) [z](view:abc1234) ![w](view:abc1234)\n\n![x](@view:abc1234)");
    assert.ok(!/<a\b/i.test(html), "no anchor from a view: address");
    assert.ok(!/<img\b/i.test(html), "no image from a view: address");
    assert.ok(!/href="view:|src="view:/i.test(html), "no view: address in any attribute");
    // The link form and an image inside an outer link in an answer, with this session's view present: no token, no embed.
    const a1 = `[x](view:hotels) and [y](view:${VID}) and [![i](view:hotels)](https://example.com/ok)`;
    const toks = splitAnswer(a1, undefined, undefined, ownViews([{ seq: 1, token: OUT }, { seq: 2, views: [NAMED] }], RUN)).filter((s) => s.kind === "token");
    assert.equal(toks.length, 0, "the link form is never a view embed");
    const w = await viewWorld(a1);
    sameNode(w.shadow.querySelector(".answer-rendered"), null, "plain markdown, no token renderer");
    sameNode(w.shadow.querySelector(".view-drawn"), null, "no view drawn from a link or nested image");
    sameNode(w.shadow.querySelector(".view-fallback"), null);
    assert.ok(![...w.shadow.querySelectorAll("a")].some((e) => /^view:/.test(e.getAttribute("href") || "")), "view: link is no anchor");
    assert.ok(![...w.shadow.querySelectorAll("img")].some((e) => /^view:/.test(e.getAttribute("src") || "")), "view: image is no img");
    const ext = [...w.shadow.querySelectorAll("a")].filter((e) => (e.getAttribute("href") || "").startsWith("https://example.com/"));
    assert.equal(ext.length, 1, "positive control: the outer https link is drawn");
    // A tool output holding both forms drawn through a plain output embed: text only.
    const quoted = "![x](view:hotels) [y](view:hotels)";
    const wt = await viewWorld(`![o](@tool:${OUT})`, { value: quoted });
    sameNode(wt.shadow.querySelector(".view-drawn"), null);
    assert.ok(answerEl(wt).textContent.includes("view:hotels"));
    assert.ok(![...wt.shadow.querySelectorAll("a")].some((e) => /^view:/.test(e.getAttribute("href") || "")));
    assert.ok(![...wt.shadow.querySelectorAll("img")].some((e) => /^view:/.test(e.getAttribute("src") || "")));
    // A view's own literal text holding the link and image forms: literal, no element.
    const tpl = "({ data }) => <Stack><Text>{\"![x](view:hotels) [y](view:hotels)\"}</Text><Text>{data.hotels[0].name}</Text></Stack>";
    const r = rec(tpl, { name: "hotels" });
    const drawn = drawViewEmbed(r, idOf(r), JSON.stringify(VALUE)).drawn;
    const root = renderTree(h(ViewDrawn, { drawn, frame: "f" }));
    assert.equal(root.querySelectorAll("a, img").length, 0);
    assert.ok(root.textContent.includes("view:hotels"));
});

// --- row 10: the raw view and the JSON export carry the answer as the model wrote it ---

test("row 10: the sidebar raw view and the JSON export carry the answer verbatim, every spelling as written", async () => {
    const w = await viewWorld(ALL_FORMS);
    assert.equal(answerEl(w).querySelectorAll(".view-drawn").length, 5, "positive control: drawn first");
    const btn = w.shadow.querySelector(".msg.asst .raw-btn");
    assert.ok(btn, "the reply has a raw toggle");
    btn.click();
    await w.tick();
    const rawText = w.shadow.querySelector(".msg.asst .code").textContent;
    assert.equal(rawText, ALL_FORMS, "the raw view shows the answer as the model wrote it");
    const s = exportSession(ALL_FORMS);
    const asst = JSON.parse(serializeSessionJson(s)).session.messages.filter((m) => m.role === "assistant");
    assert.equal(asst[0].text, ALL_FORMS, "the JSON export carries the answer as written");
});

// --- row 11: with no view this session holds, every spelling gives no more than the bare form ---

test("row 11: with no record (a refused compile), no spelling draws a value; with a record kept before, all three draw the same view", async () => {
    const all = `![a](@view:${VID})\n\n![b](view:hotels)\n\n![c](view:${VID})\n\n![d](@tool:${VID})\n\n![e](@tool:${VID}:out)`;
    // No record in the run: the state a refused compile leaves.
    const wNone = await viewWorld(all, { views: [] });
    const an = answerEl(wNone);
    sameNode(an.querySelector(".view-drawn"), null, "no spelling draws a view with no record");
    assert.equal(an.querySelector(".view-fallback").textContent, viewNotInSession(VID), "bare and view:<id> say not in this session");
    assert.equal(an.querySelectorAll(".tok-unresolved").length, 2, "the @tool: spellings are unresolved citations");
    assert.ok(an.textContent.includes("view:hotels"), "the name stays prose");
    assert.ok(!an.textContent.includes("Ambra"), "no value reaches the answer");
    // The name alone, with no record: plain prose, no token renderer, no fallback line.
    const wName = await viewWorld("![b](view:hotels)", { views: [] });
    sameNode(wName.shadow.querySelector(".answer-rendered"), null, "view:<name> with no record is prose");
    sameNode(wName.shadow.querySelector(".view-fallback"), null, "it names no record and draws no line");
    assert.ok(wName.shadow.querySelector(".msg.asst").textContent.includes("view:hotels"));
    // The exports agree: no value drawn, the fallback and unresolved lines as the sidebar shows them.
    const sNone = exportSession(all, { views: [] });
    const md = serializeSession(sNone).md;
    assert.ok(md.includes(`⟨${viewNotInSession(VID)}⟩`), "Markdown export: the bare fallback line");
    assert.ok(md.includes(`⟨unresolved @tool:${VID}⟩`), "Markdown export: the unresolved citations");
    assert.ok(md.includes("view:hotels"), "Markdown export: the name as prose");
    assert.ok(!md.includes("> _b_"), "Markdown export: no caption note for the name");
    assert.ok(!md.includes("view @view:hotels is not in this session"), "the name is no bare-form fallback in the export");
    assert.equal(JSON.parse(serializeSessionJson(sNone)).session.messages.filter((m) => m.role === "assistant")[0].text, all, "JSON export: the answer as written");
    // A record compiled before the run was covered stays: all three spellings draw the same view.
    const three = `![b](@view:${VID})\n\n![n](view:hotels)\n\n![t](@tool:${VID})`;
    const wHas = await viewWorld(three);
    const ah = answerEl(wHas);
    assert.equal(ah.querySelectorAll(".view-drawn").length, 3, "with the record kept, all three spellings draw");
    sameNode(ah.querySelector(".view-fallback"), null);
    sameNode(ah.querySelector(".tok-unresolved"), null);
    assert.deepEqual(drawnValues(ah), [...DRAWN_VALUE, ...DRAWN_VALUE, ...DRAWN_VALUE]);
    for (const d of ah.querySelectorAll(".view-drawn")) assert.equal(d.querySelector(".view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
    const mdHas = serializeSession(exportSession(three)).md;
    assert.equal(mdHas.split(JSON.stringify(VALUE)).length - 1, 4, "Markdown export: the output once for each of the three spellings, and once in the step trace");
    assert.ok(!mdHas.includes("is not in this session") && !mdHas.includes("unresolved @tool:"), "the export resolves the same three spellings");
});
