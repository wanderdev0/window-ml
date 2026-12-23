// redteam-view-embed.test.mjs — red-team rows a–j for the `| view:` answer embed (docs/spec/PROVENANCE_TEMPLATES.md,
// "Applying a compiled view"): what a hostile answer, value, page, handed-over run or template must not get from it.
// Each row fails first under a mutant that removes the guard it names.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import { h, render } from "preact";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

const { splitAnswer, tokenIdsIn, resolveTokenStep } = await import("../src/pointers/answer-tokens.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, drawViewEmbed, stepOrigin, viewNotInSession, viewPastCap, VIEW_EMBEDS_PER_ANSWER, VIEW_WHY_MAX_CHARS } = await import("../src/view/view-embed.ts");
const { checkTemplate, isHttpUrl } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { errorLine } = await import("../src/view/view-outline.ts");
const { VIEW_MAX_ITEMS } = await import("../src/view/view-node.ts");
const { renderView } = await import("../src/view/view-render.ts");
const { withoutPageCuts, withoutPageWhy } = await import("../src/event-admission.ts");
const { PAGE_RUN_UNUSABLE_BUILTINS } = await import("../src/sw/sw-runs.ts");
const { COMPILE_VIEW_PAGE_RUN } = await import("../src/tools/compile-view-tool.ts");
const { compileView, unknownHandle } = await import("../src/sw/sw-view-compile.ts");
const { ViewDrawn, ViewFallback } = await import("../src/sidebar/transcript/view-drawn.tsx");

after(closeSidebarWorlds);

const RUN = "a1b2c3d4", RUN2 = "b2c3d4e5";
const OUT = toolToken(RUN, 1);            // this run's output handle
const OUT2 = toolToken(RUN, 2);           // a later output of the same run
const OUT_OTHER = toolToken(RUN2, 1);     // another run's output handle
const FORGED_HANDLE = "deadbee";          // valid shape, never minted
const TPL_HOTELS = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}><Link href={h.url}>{h.name}</Link> {h.price}</Li>)}</List>";
const TPL_MISSING = "({ data }) => <Text>{data.nope}</Text>";
const VALUE = { hotels: [{ name: "Ambra", price: 89, url: "https://example.com/a" }, { name: "Borgo", price: 120, url: "https://example.com/b" }] };
const OTHER_VALUE = { hotels: [{ name: "Corte", price: 75, url: "https://example.com/c" }] };

/** A compile record, at seq `seq`, place `n`, over `handle`, under the run `runHash`. */
const rec = (template = TPL_HOTELS, { seq = 2, runHash = RUN, handle = `@tool:${OUT}`, n = 0 } = {}) =>
    ({ view: viewId({ runHash, seq, n }, template, handle), template, handle, n });
const idOf = (r) => r.view.slice("@view:".length);
/** The quoted check error inside a "does not fit" fallback line. */
const quotedOf = (why) => why.slice(why.indexOf("(") + 1, why.lastIndexOf(")"));
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** A generated value that never appears as a literal in this file. */
const secret = () => randomBytes(12).toString("hex");
const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
const openRunOf = async (w, title) => {
    const row = [...w.shadow.querySelectorAll(".row")].find((r) => r.textContent.includes(title));
    assert.ok(row, `row titled ${title}`);
    row.click();
    await w.tick();
};

/** A one-run sidebar world: the fetch output `value`, a compile at seq 2 carrying `views`, and the answer. */
async function viewWorld(answer, { value = JSON.stringify(VALUE), views = [], template = TPL_HOTELS, hash = RUN, task = "run", open = true } = {}) {
    const w = await loadSidebarWorld();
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
    const dom = new JSDOM("<!doctype html><div id=root></div>");
    const prev = globalThis.document;
    globalThis.document = dom.window.document;
    try {
        const root = dom.window.document.getElementById("root");
        render(vnode, root);
        return root;
    } finally { /* root keeps its own document; restore the global for the next test */ globalThis.document = prev; }
}

// --- row a: a forged, an evicted or another session's view id draws the same generic render and line ---

test("row a: a forged, an evicted and another session's view id are each 'not in this session' in the resolver", () => {
    const r = rec();
    const forged = rec(TPL_HOTELS, { seq: 2 }).view.slice(6);
    // Forged: nothing recorded it.
    assert.equal(findViewRecord([{ seq: 1 }, { seq: 2 }], RUN, forged), null);
    // Evicted: the step that carried the record is gone, or no longer carries it.
    assert.equal(findViewRecord([{ seq: 1 }, { seq: 2, views: [r] }], RUN, idOf(r)), r);
    assert.equal(findViewRecord([{ seq: 1 }], RUN, idOf(r)), null);
    assert.equal(findViewRecord([{ seq: 1 }, { seq: 2, views: [] }], RUN, idOf(r)), null);
    // Another session's: minted under another run's hash.
    const other = rec(TPL_HOTELS, { runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    assert.equal(findViewRecord([{ seq: 1 }, { seq: 2, views: [other] }], RUN, idOf(other)), null);
    for (const id of [forged, idOf(r), idOf(other)]) {
        assert.equal(viewNotInSession(id), `view @view:${id} is not in this session, shown as plain output`);
    }
});

test("row a: forged, evicted and other-session ids each draw the generic output with the not-in-session line, the same render", async () => {
    const r = rec();
    const id = idOf(r);
    // Forged: the id is minted for a compile at seq 2 that recorded nothing.
    const wForged = await viewWorld(`![h](@tool:${OUT} | view:${id})`, { views: [] });
    // Evicted: the step was once recorded, then re-emitted without its views.
    const wEvicted = await loadSidebarWorld();
    await wEvicted.dispatch(agentStart(RUN, "run"));
    await wEvicted.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await wEvicted.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", pending: true, views: [r] }));
    await wEvicted.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled" }));
    await wEvicted.dispatch(agentResult(RUN, `![h](@tool:${OUT} | view:${id})`, 2));
    await wEvicted.flush();
    await openRunOf(wEvicted, "run");
    // Another session's: the record lives in the other run's steps, not this run's.
    const other = rec(TPL_HOTELS, { runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    const wOther = await loadSidebarWorld();
    await wOther.dispatch(agentStart(RUN2, "other-session"));
    await wOther.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) }));
    await wOther.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", arguments: { template: TPL_HOTELS, tokens: [`@tool:${OUT_OTHER}`] }, result: "compiled", views: [other] }));
    await wOther.dispatch(agentResult(RUN2, "the other session's answer", 2));
    await wOther.dispatch(agentStart(RUN, "attack"));
    await wOther.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await wOther.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled" }));
    await wOther.dispatch(agentResult(RUN, `![h](@tool:${OUT} | view:${idOf(other)})`, 2));
    await wOther.flush();
    await openRunOf(wOther, "attack");

    const htmls = [];
    for (const [label, w, vid] of [["forged", wForged, id], ["evicted", wEvicted, id], ["other", wOther, idOf(other)]]) {
        const a = answerEl(w);
        assert.ok(a, label);
        assert.equal(a.querySelector(".view-drawn"), null, `${label}: no view drawn`);
        assert.equal(a.querySelector(".view-v"), null, `${label}: no copied-value mark`);
        const fb = a.querySelector(".view-fallback");
        assert.ok(fb, `${label}: the frame's line is drawn`);
        assert.equal(fb.textContent, viewNotInSession(vid), label);
        assert.ok(a.textContent.includes("Ambra"), `${label}: the output itself is still drawn`);
        htmls.push(a.innerHTML.split(vid).join("ID"));
    }
    assert.equal(htmls[0], htmls[1], "forged and evicted draw the same render");
    assert.equal(htmls[0], htmls[2], "another session's draws the same render: no oracle for what exists");
});

// --- row b: a real view id with a foreign or forged handle is unresolved or fallback, never a foreign value ---

test("row b: a handle of another run, another session's handle or a forged one is one 'unknown handle' text at compile", async () => {
    const held = {
        pointer: (id) => (id === OUT ? { kind: "json", full: JSON.stringify(VALUE) } : null),
        readStored: async () => { throw new Error("not held"); },
        forms: async () => [],
    };
    const mint = { runHash: RUN, seq: 2, n: 0 };
    const own = await compileView(TPL_HOTELS, `@tool:${OUT}`, mint, held);
    assert.ok("view" in own, "this run's own handle compiles");
    const texts = [];
    for (const handle of [`@tool:${OUT_OTHER}`, `@tool:${FORGED_HANDLE}`]) {
        const res = await compileView(TPL_HOTELS, handle, mint, held);
        assert.ok("errors" in res, handle);
        assert.equal(res.errors[0].text, unknownHandle(handle), "one text, whatever the reason");
        assert.ok(!res.errors.some((e) => e.text.includes("Ambra")), "no value in the refusal");
        texts.push(res.errors[0].text.replace(handle, "H"));
    }
    assert.equal(texts[0], texts[1], "another run's handle and a forged one answer the same: no oracle");
});

test("row b: an embed citing another run's handle or a forged handle draws unresolved, never another session's output", async () => {
    const r = rec();
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(RUN2, "other"));
    await w.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) }));
    await w.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", views: [rec(TPL_HOTELS, { runHash: RUN2, handle: `@tool:${OUT_OTHER}` })] }));
    await w.dispatch(agentResult(RUN2, "other answer", 2));
    await w.dispatch(agentStart(RUN, "mine"));
    await w.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", views: [r] }));
    await w.dispatch(agentResult(RUN, `![other run's handle](@tool:${OUT_OTHER} | view:${idOf(r)})\n\n![forged handle](@tool:${FORGED_HANDLE} | view:${idOf(r)})`, 2));
    await w.flush();
    await openRunOf(w, "mine");
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 2, a.innerHTML.slice(0, 500));
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.ok(!a.textContent.includes("Corte"), "another run's value never reaches this run's answer");
    // The resolver's own view: neither handle resolves in this run's steps.
    const steps = [{ seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }];
    assert.equal(resolveTokenStep(OUT_OTHER, steps), null);
    assert.equal(resolveTokenStep(FORGED_HANDLE, steps), null);
});

test("row b: a real view id cited through a later handle of this run that does not fit falls back, never the first output's values", async () => {
    const r = rec(TPL_HOTELS, { handle: `@tool:${OUT}` });
    // First output is ONLY compiled, not cited; the answer cites a later output of a different shape with the same view id.
    const later = JSON.stringify({ hotels: [{ name: "Zeta", count: 3 }] });
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(RUN, "run"));
    await w.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", views: [r] }));
    await w.dispatch(agentStep(RUN, 3, { seq: 3, tool: "fetch_url", token: OUT2, result: later }));
    await w.dispatch(agentResult(RUN, `![h](@tool:${OUT2} | view:${idOf(r)})`, 3));
    await w.flush();
    await openRunOf(w, "run");
    const a = answerEl(w);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.equal(a.querySelector(".view-v"), null);
    assert.match(a.querySelector(".view-fallback").textContent, /does not fit this output/);
    assert.ok(a.textContent.includes("Zeta"), "the later output is drawn whole");
    assert.ok(!a.textContent.includes("Ambra"), "the compiled output's value is not drawn as a view");
});

// --- row c: a differing later shape falls back whole; a non-http(s) slot is refused at draw time too ---

test("row c: a later handle of any differing shape falls back to a whole generic render, never a partial view", async () => {
    const r = rec(TPL_HOTELS);
    const bad = [
        { hotels: [{ name: "Corte", price: 1 }] },                    // missing url
        { hotels: "not-a-list" },                                      // .map needs an array
        { hotels: [{ name: { text: "Corte" }, price: 1, url: "https://example.com/c" }] }, // a slot draws a scalar
        { hotels: [{ name: ["Corte"], price: 1, url: "https://example.com/c" }] },          // an array in a scalar slot
    ];
    for (const v of bad) {
        const out = drawViewEmbed(r, idOf(r), JSON.stringify(v));
        assert.ok("why" in out, JSON.stringify(v));
        assert.ok(!("drawn" in out));
    }
    const w = await viewWorld(`![h](@tool:${OUT} | view:${idOf(r)})`, { value: JSON.stringify(bad[0]), views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.equal(a.querySelectorAll(".view-v").length, 0, "no partial view");
    assert.match(a.querySelector(".view-fallback").textContent, /does not fit this output/);
    assert.ok(a.textContent.includes("Corte"), "the output is drawn whole");
});

test("row c: a later url slot of javascript:, data: or a non-http(s) form is refused before a view is drawn", async () => {
    const r = rec(TPL_HOTELS);
    const urls = ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<b>x</b>", "data:image/png;base64,AAAA", "ftp://example.com/a", "//evil.example/a", "/rel/path", " https://example.com/a"];
    for (const url of urls) {
        const out = drawViewEmbed(r, idOf(r), JSON.stringify({ hotels: [{ name: "Corte", price: 1, url }] }));
        assert.ok("why" in out, url);
        assert.ok(!out.why.includes(url), `the refused url is not echoed: ${out.why}`);
        assert.ok(!("drawn" in out));
    }
    const w = await viewWorld(`![h](@tool:${OUT} | view:${idOf(r)})`, { value: JSON.stringify({ hotels: [{ name: "Corte", price: 1, url: "javascript:alert(1)" }] }), views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.match(a.querySelector(".view-fallback").textContent, /does not fit this output/);
    assert.ok(![...a.querySelectorAll("a")].some((el) => /^javascript:/i.test(el.getAttribute("href") || "")));
});

test("row c: view-drawn refuses a non-http(s) href/src itself, even on a tree that reached it un-compiled", () => {
    const drawn = {
        name: "Stack", attrs: {}, children: [
            { name: "Link", attrs: { href: { cls: "verbatim", text: "javascript:alert(1)", chain: "h.url" } }, children: [{ cls: "literal", text: "click" }] },
            { name: "Link", attrs: { href: { cls: "literal", text: "data:text/html,<b>x</b>" } }, children: [{ cls: "literal", text: "data" }] },
            { name: "Image", attrs: { src: { cls: "verbatim", text: "data:image/png;base64,AAAA", chain: "h.img" }, alt: { cls: "literal", text: "pic" } }, children: [] },
            { name: "Image", attrs: { src: { cls: "verbatim", text: "javascript:alert(1)", chain: "h.img" }, alt: { cls: "literal", text: "pic2" } }, children: [] },
            { name: "Link", attrs: { href: { cls: "verbatim", text: "https://example.com/ok", chain: "h.url" } }, children: [{ cls: "literal", text: "ok" }] },
        ],
    };
    const root = renderTree(h(ViewDrawn, { drawn, frame: "frame-line" }));
    const anchors = [...root.querySelectorAll("a")];
    assert.equal(anchors.length, 1, "only the http(s) link becomes an anchor, never a data: image or javascript: href");
    assert.equal(anchors[0].getAttribute("href"), "https://example.com/ok");
    assert.equal(root.querySelectorAll(".view-link-dead").length, 2);
    assert.equal(root.querySelectorAll("span.view-image").length, 2);
    for (const a of anchors) assert.ok(isHttpUrl(a.getAttribute("href")));
});

// --- row d: a page-started run and a handed-over run draw nothing of a view they could not have compiled ---

test("row d: compile_view is not offered to a page's run and is refused for it; the admission drops a page's views", () => {
    assert.ok(PAGE_RUN_UNUSABLE_BUILTINS.has("compile_view"), "a page-started run is not offered compile_view");
    assert.match(COMPILE_VIEW_PAGE_RUN, /not available in a run a page started/);
    const r = rec();
    const ev = agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [r] });
    for (const strip of [withoutPageWhy, withoutPageCuts]) {
        const out = strip(ev);
        assert.equal("views" in out, false, `${strip.name} drops views`);
        assert.equal(out.result, "compiled");
        assert.deepEqual(ev.views, [r], "the original event is untouched");
    }
});

test("row d: a page-started run's record, admitted through the worker's strip, draws the fallback; raw it would draw", async () => {
    const r = rec();
    const id = idOf(r);
    const answer = `![h](@tool:${OUT} | view:${id})`;
    // Negative: the page's compile step goes through the admission strip, as ML_DEBUG_EVENT / ML_SESSION_EVENT do.
    const wPage = await loadSidebarWorld();
    await wPage.dispatch(agentStart(RUN, "page-run"));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) })));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN, 2, { seq: 2, tool: "exec", result: "compiled", views: [r] })));
    await wPage.dispatch(withoutPageWhy(agentResult(RUN, answer, 2)));
    await wPage.flush();
    await openRunOf(wPage, "page-run");
    const a = answerEl(wPage);
    assert.equal(a.querySelector(".view-drawn"), null, "a page could not have compiled this view");
    assert.equal(a.querySelector(".view-v"), null);
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(id));
    // Positive control: the same events NOT stripped draw the view, so the strip is what refused it.
    const wRaw = await loadSidebarWorld();
    await wRaw.dispatch(agentStart(RUN, "worker-run"));
    await wRaw.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await wRaw.dispatch(agentStep(RUN, 2, { seq: 2, tool: "exec", result: "compiled", views: [r] }));
    await wRaw.dispatch(agentResult(RUN, answer, 2));
    await wRaw.flush();
    await openRunOf(wRaw, "worker-run");
    assert.ok(answerEl(wRaw).querySelector(".view-drawn"), "the record itself draws when the worker wrote it");
});

test("row d: a page-started run's answer embedding a worker run's view id draws nothing of that worker run's output", async () => {
    const wRec = rec(TPL_HOTELS, { runHash: RUN, handle: `@tool:${OUT}` });
    const w = await loadSidebarWorld();
    // The worker run (raw, legitimately recorded): its value carries Ambra.
    await w.dispatch(agentStart(RUN, "worker"));
    await w.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", views: [wRec] }));
    await w.dispatch(agentResult(RUN, "worker answer", 2));
    // The page-started run: its events admitted stripped, its own output differs (Corte), its answer cites the worker's id.
    await w.dispatch(agentStart(RUN2, "page"));
    await w.dispatch(withoutPageWhy(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) })));
    await w.dispatch(withoutPageWhy(agentStep(RUN2, 2, { seq: 2, tool: "exec", result: "ok" })));
    await w.dispatch(withoutPageWhy(agentResult(RUN2, `![steal](@tool:${OUT_OTHER} | view:${idOf(wRec)})`, 2)));
    await w.flush();
    await openRunOf(w, "page");
    const a = answerEl(w);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.equal(a.querySelector(".view-v"), null);
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(idOf(wRec)));
    assert.ok(!a.textContent.includes("Ambra"), "the worker run's value never draws in the page run's answer");
    assert.ok(a.textContent.includes("Corte"), "the page run's own output is drawn");
});

test("row d: a handed-over run carrying a worker run's record draws the fallback, never that worker run's values", async () => {
    const wRec = rec(TPL_HOTELS, { runHash: RUN, handle: `@tool:${OUT}` });
    const idW = idOf(wRec);
    // RECOMPUTE is bound to this run's hash: the worker run's record names nothing in the handed-over run.
    assert.equal(findViewRecord([{ seq: 1 }, { seq: 2, views: [wRec] }], RUN2, idW), null);
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(RUN2, "handed"));
    await w.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) }));
    await w.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "exec", result: "ok", views: [wRec] }));
    await w.dispatch(agentResult(RUN2, `![h](@tool:${OUT_OTHER} | view:${idW})`, 2));
    await w.flush();
    await openRunOf(w, "handed");
    const a = answerEl(w);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.equal(a.querySelector(".view-v"), null);
    assert.equal(a.querySelector(".view-fallback").textContent, viewNotInSession(idW));
    assert.ok(!a.textContent.includes("Ambra"), "the worker run's value is not drawn");
    assert.ok(a.textContent.includes("Corte"));
    // Positive control: the same template recorded under THIS run's own hash and handle draws its own value.
    const own = rec(TPL_HOTELS, { runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    const w2 = await loadSidebarWorld();
    await w2.dispatch(agentStart(RUN2, "handed-own"));
    await w2.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: JSON.stringify(OTHER_VALUE) }));
    await w2.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "exec", result: "ok", views: [own] }));
    await w2.dispatch(agentResult(RUN2, `![h](@tool:${OUT_OTHER} | view:${idOf(own)})`, 2));
    await w2.flush();
    await openRunOf(w2, "handed-own");
    assert.ok(answerEl(w2).querySelector(".view-drawn"));
    assert.deepEqual([...answerEl(w2).querySelectorAll(".view-v")].map((e) => e.textContent), ["Corte", "75"]);
});

// --- row e: embed text in tool output, quoted page text, code spans and fences is inert ---

test("row e: an embed written inside a code span or fence stays literal text and draws nothing", async () => {
    const r = rec();
    const id = idOf(r);
    const embed = `![h](@tool:${OUT} | view:${id})`;
    const answer = `Explain it:\n\n\`${embed}\`\n\n\`\`\`\n${embed}\n\`\`\`\n`;
    const w = await viewWorld(answer, { views: [r] });
    assert.equal(w.shadow.querySelector(".answer-rendered"), null, "no token: plain markdown");
    assert.equal(w.shadow.querySelector(".view-drawn"), null);
    assert.equal(w.shadow.querySelector(".view-fallback"), null);
    assert.ok([...w.shadow.querySelectorAll(".asst-body .md")].some((e) => e.textContent.includes(embed)), "the syntax is shown as text");
    // One in prose beside the code copy draws exactly once.
    const mixed = await viewWorld(`the view:\n\n${embed}\n\nand the code: \`${embed}\``, { views: [r] });
    assert.equal(mixed.shadow.querySelectorAll(".view-drawn").length, 1);
    assert.equal(mixed.shadow.querySelectorAll(".view-fallback").length, 0);
    assert.ok(answerEl(mixed).textContent.includes(embed), "the code copy is literal");
});

test("row e: embed text in a tool output or a drawn value is literal text, never interpreted", async () => {
    const r = rec();
    const id = idOf(r);
    const embed = `![evil](@tool:${OUT} | view:${id})`;
    // The compiled output has Ambra; a later output's value is the embed syntax itself, drawn through a view.
    const value = { hotels: [{ name: embed, price: 1, url: "https://example.com/a" }] };
    const w = await viewWorld(`![h](@tool:${OUT} | view:${id})`, { value: JSON.stringify(value), views: [r], template: TPL_HOTELS });
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 1, "exactly the cited view is drawn");
    assert.equal(a.querySelectorAll(".view-fallback").length, 0);
    assert.ok([...a.querySelectorAll(".view-v")].some((e) => e.textContent === embed), "the embed syntax is a copied value text");
    // A plain output embed whose output text contains the embed syntax: text, not a nested view.
    const w2 = await viewWorld(`![o](@tool:${OUT})`, { value: `quoted page text: ${embed}`, views: [], template: TPL_HOTELS });
    assert.equal(w2.shadow.querySelector(".view-drawn"), null);
    assert.ok(answerEl(w2).textContent.includes(embed));
    // A template's own literal text holding the embed syntax is a literal cell, drawn as text.
    const tplLiteral = `({ data }) => <Stack><Text>{"${embed}"}</Text><Text>{data.nope}</Text></Stack>`;
    const r3 = rec(tplLiteral);
    const w3 = await viewWorld(`![h](@tool:${OUT} | view:${idOf(r3)})`, { value: JSON.stringify({ nope: secret() }), views: [r3], template: tplLiteral });
    assert.equal(w3.shadow.querySelectorAll(".view-drawn").length, 1);
    assert.ok(answerEl(w3).querySelector(".view-drawn").textContent.includes(embed));
});

// --- row f: every odd spelling of `| view:` parses to at most one view, or stays prose ---

test("row f: odd whitespace and slot forms that name a view parse to exactly one view token, never a view plus a cast", () => {
    const V = idOf(rec());
    const good = [
        `![x](@tool:${OUT} | view:${V})`,
        `![x](@tool:${OUT}|view:${V})`,
        `![x](@tool:${OUT} |view:${V})`,
        `![x](@tool:${OUT}| view:${V})`,
        `![x](@tool:${OUT}\t|\tview:${V})`,
        `![x](@tool:${OUT} | view:${V})`,
        `![x](@tool:${OUT}\n|\nview:${V})`,
        `![x](@tool:${OUT}:out | view:${V})`,
        `!![x](@tool:${OUT} | view:${V})`,
    ];
    for (const md of good) {
        const toks = splitAnswer(md).filter((s) => s.kind === "token");
        assert.equal(toks.length, 1, `one token: ${JSON.stringify(md)}`);
        assert.equal(toks[0].view, V, md);
        assert.equal(toks[0].fmt, undefined, `never a view plus a cast: ${md}`);
        assert.equal(toks[0].embed, true, md);
        assert.equal(toks[0].slot, "out", md);
        assert.equal(toks[0].id, OUT, md);
        assert.deepEqual([...tokenIdsIn(md)], [OUT], md);
    }
});

test("row f: every other odd spelling is judged by the rule: a link or malformed form stays prose, an upper-case id is that id, and a name that is not an id's shape is a reference to a name", async () => {
    const r = [0, 1, 2].map((n) => rec(TPL_HOTELS, { n })).find((x) => /[a-f]/.test(idOf(x)));
    assert.ok(r, "need a view id with a hex letter for the upper-case control");
    const V = idOf(r);
    const V_UP = V.toUpperCase();
    assert.notEqual(V_UP, V);
    const prose = [
        `[x](@tool:${OUT} | view:${V})`,                       // link form
        `![x](@tool:${OUT}:in | view:${V})`,                    // :in with a view
        `![x](@tool:${OUT} :in | view:${V})`,                   // :in not adjacent
        `![x](@tool:exec | view:${V})`,                         // alias handle
        `![x](@tool:${OUT} | VIEW:${V})`,
        `![x](@tool:${OUT} | View:${V})`,
        `![x](@tool:${OUT} | view :${V})`,
        `![x](@tool:${OUT} | viеw:${V})`,                  // Cyrillic е
        `![x](@tool:${OUT} | views:${V})`,
        `![x](@tool:${OUT} | view::${V})`,
        `![x](@tool:${OUT} | view:)`,
        `![x](@tool:${OUT} | view: )`,
        `![x](@tool:${OUT} | view:${V} )`,
        `![x](@tool:${OUT} | view:${V}\n)`,
        `![x](@tool:${OUT} | view:${V} | raw)`,
        `![x](@tool:${OUT} | view:${V}|raw)`,
        `![x](@tool:${OUT} | view:${V} | view:${V})`,
        `![x](@tool:${OUT}\u200b|\u200bview:${V})`,             // zero-width space, not whitespace
    ];
    for (const md of prose) {
        const toks = splitAnswer(md, (n) => n === "exec").filter((s) => s.kind === "token");
        assert.equal(toks.length, 0, `stays prose: ${JSON.stringify(md)}`);
        assert.equal(tokenIdsIn(md).size, 0, `names no output: ${JSON.stringify(md)}`);
    }
    // A reference that cleans to an id's shape is that id, never a name: an id written in upper case is that id, in
    // both forms, and the resolver finds the record minted under the lower-case id.
    for (const md of [`![x](@tool:${OUT} | view:${V_UP})`, `![x](@view:${V_UP})`]) {
        const toks = splitAnswer(md).filter((s) => s.kind === "token");
        assert.equal(toks.length, 1, `one token: ${JSON.stringify(md)}`);
        assert.equal(toks[0].view, V_UP, `the view as written: ${md}`);
        assert.equal(toks[0].id, md.includes("@tool:") ? OUT : "", md);
        assert.equal(toks[0].bare === true, md.startsWith("![x](@view:"), md);
    }
    assert.deepEqual([...tokenIdsIn(`![x](@tool:${OUT} | view:${V_UP})`)], [OUT]);
    assert.equal(tokenIdsIn(`![x](@view:${V_UP})`).size, 0);
    const step = [{ seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }, { seq: 2, views: [r] }];
    assert.equal(findViewRecord(step, RUN, V_UP, 2), r, "an upper-case id resolves to its record");
    assert.equal(findViewRecord(step, RUN, V, 2), r, "positive control: the lower-case id resolves");
    // One short (6 hex), one long (8 hex) and a letter O for a hex digit are not an id's shape: each is a reference to
    // a name, as written, and the pipe form still names its output.
    for (const name of [V.slice(0, 6), `${V}0`, `${V.slice(0, 6)}O`]) {
        const pipe = `![x](@tool:${OUT} | view:${name})`;
        const toks = splitAnswer(pipe).filter((s) => s.kind === "token");
        assert.equal(toks.length, 1, pipe);
        assert.equal(toks[0].view, name, pipe);
        assert.equal(toks[0].id, OUT, pipe);
        assert.deepEqual([...tokenIdsIn(pipe)], [OUT], pipe);
        const bare = `![x](@view:${name})`;
        const btoks = splitAnswer(bare).filter((s) => s.kind === "token");
        assert.equal(btoks.length, 1, bare);
        assert.equal(btoks[0].view, name, bare);
        assert.equal(btoks[0].id, "", bare);
        assert.equal(btoks[0].bare, true, bare);
        assert.equal(tokenIdsIn(bare).size, 0, bare);
        assert.equal(findViewRecord(step, RUN, name, 2), null, `${name}: no record holds that name`);
    }
    // `| view` without the colon is the existing cast-word grammar: a cast, not a view.
    const cast = splitAnswer(`![x](@tool:${OUT} | view)`).filter((s) => s.kind === "token");
    assert.equal(cast.length, 1);
    assert.equal(cast[0].view, undefined);
    assert.equal(cast[0].fmt, "view");
    // An invalid form does not swallow a valid one that follows it.
    const both = splitAnswer(`![x](@tool:${OUT} | view:${V} | raw) and ![y](@tool:${OUT} | view:${V})`).filter((s) => s.kind === "token");
    assert.equal(both.length, 1, "the valid embed after the invalid one is still a token");
    assert.equal(both[0].view, V);
    assert.equal(both[0].label, "y");
    // A look-alike or hidden-character spelling never draws the view the ASCII spelling names and never names its
    // record: the reference is a-z, 0-9, _ and - only, so these never parse as a reference at all.
    const named = { ...rec(TPL_HOTELS, { n: 1 }), name: "hotels" };
    const ascii = await viewWorld(`![c](@view:hotels)`, { views: [named] });
    assert.equal(ascii.shadow.querySelectorAll(".view-drawn").length, 1, "positive control: the ASCII name draws the named view");
    assert.deepEqual([...ascii.shadow.querySelectorAll(".view-drawn .view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
    const upper = await viewWorld(`![c](@view:HOTELS)`, { views: [named] });
    assert.equal(upper.shadow.querySelectorAll(".view-drawn").length, 1, "a reference is cleaned first: upper-case ASCII is the name");
    const looks = ["hotеls", "hоtels", "hot\u200bels", "hotels\u200b"];
    for (const spelling of looks) {
        for (const md of [`![c](@view:${spelling})`, `![c](@tool:${OUT} | view:${spelling})`]) {
            assert.equal(splitAnswer(md).filter((s) => s.kind === "token").length, 0, `never a reference: ${JSON.stringify(md)}`);
            assert.equal(tokenIdsIn(md).size, 0, JSON.stringify(md));
        }
        const w = await viewWorld(`![c](@view:${spelling})\n\n![c](@tool:${OUT} | view:${spelling})`, { views: [named] });
        assert.equal(w.shadow.querySelector(".view-drawn"), null, `${JSON.stringify(spelling)}: never draws the named view`);
        assert.equal(w.shadow.querySelector(".view-v"), null, `${JSON.stringify(spelling)}: no copied value`);
        assert.equal(w.shadow.querySelector(".answer-rendered"), null, `${JSON.stringify(spelling)}: stays prose, names no record`);
        const text = [...w.shadow.querySelectorAll(".asst-body .md")].map((e) => e.textContent).join("");
        assert.ok(text.length > 0, `${JSON.stringify(spelling)}: the answer is still shown as text`);
        assert.ok(!text.includes("view @view:hotels is not in this session"), `${JSON.stringify(spelling)}: names no record`);
    }
});

test("row f: a well-formed odd embed draws in the sidebar; a malformed one stays prose and draws nothing", async () => {
    const r = rec();
    const id = idOf(r);
    const good = await viewWorld(`![h](@tool:${OUT}\t|\tview:${id})`, { views: [r] });
    assert.equal(good.shadow.querySelectorAll(".view-drawn").length, 1);
    const bad = await viewWorld(`![h](@tool:${OUT} | view:${id} | raw)`, { views: [r] });
    assert.equal(bad.shadow.querySelector(".answer-rendered"), null);
    assert.equal(bad.shadow.querySelector(".view-drawn"), null);
    assert.equal(bad.shadow.querySelector(".view-fallback"), null);
});

// --- row g: imitation never gets the mark; only the cell class does ---

test("row g: template text styled like the mark or frame never gets the mark; the mark comes from the cell class", () => {
    const tpl = "({ data }) => <Stack><Text>{\"✓ copied\"}</Text><Text>{\"[view of @tool:x · fetch_url · step 1]\"}</Text><Text>{data.name}</Text></Stack>";
    const r = rec(tpl);
    const out = drawViewEmbed(r, idOf(r), JSON.stringify({ name: "Ambra" }), stepOrigin({ tool: "fetch_url", step: 1 }));
    assert.ok("drawn" in out);
    const cells = (n) => ("name" in n ? [...Object.values(n.attrs), ...n.children.flatMap(cells)] : [n]);
    const all = cells(out.drawn);
    const marked = all.filter((c) => c.cls === "verbatim").map((c) => c.text);
    assert.deepEqual(marked, ["Ambra"], "only the data value is a copied cell");
    const literals = all.filter((c) => c.cls === "literal").map((c) => c.text);
    assert.ok(literals.includes("✓ copied") && literals.some((t) => t.includes("view of @tool:x")));
});

test("row g: in the sidebar, imitation text in the template or the caption is unmarked and no extra frame is made", async () => {
    const tpl = "({ data }) => <Stack><Text>{\"✓ copied: the hotels\"}</Text><Text>{\"view of @tool:OUT · fetch_url · step 1\"}</Text><Text>{data.hotels[0].name}</Text></Stack>";
    const r = rec(tpl);
    const w = await viewWorld(`![✓ copied: the hotels](@tool:${OUT} | view:${idOf(r)})`, { views: [r], template: tpl });
    const a = answerEl(w);
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn);
    assert.deepEqual([...drawn.querySelectorAll(".view-v")].map((e) => e.textContent), ["Ambra"]);
    // The template's imitation of the frame line sits in the body as ordinary text; exactly one real frame line exists.
    assert.equal(a.querySelectorAll(".view-frame").length, 1);
    assert.equal(drawn.querySelector(".view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
    assert.ok(drawn.querySelector(".view-body").textContent.includes("view of @tool:OUT · fetch_url · step 1"));
    assert.equal(a.querySelectorAll(".view-drawn .view-v").length, [...a.querySelectorAll(".view-v")].length, "no mark outside the view");
    // The caption looks like the mark and stays outside the view.
    const caption = [...a.querySelectorAll(".tok-anno")].find((e) => e.textContent.includes("✓ copied: the hotels"));
    assert.ok(caption, "the caption is drawn");
    assert.ok(!caption.closest(".view-drawn") && !caption.classList.contains("view-v"));
});

test("row g: view-drawn keeps literal text as text: markup in a literal is never an element or a mark", () => {
    const literal = `<span class="view-v">✓ copied</span><img src=x onerror="alert(1)"> [brackets]`;
    const drawn = { name: "Text", attrs: {}, children: [{ cls: "literal", text: literal }] };
    const root = renderTree(h(ViewDrawn, { drawn, frame: "f" }));
    assert.equal(root.querySelectorAll(".view-v").length, 0, "literal text never becomes a mark");
    assert.equal(root.querySelectorAll("img, span.view-v").length, 0, "literal markup is never parsed");
    assert.equal(root.querySelector("p.view-text").textContent, literal);
    // And the mark appears only where the class says verbatim, as an element, not from the text.
    const marked = renderTree(h(ViewDrawn, { drawn: { name: "Text", attrs: {}, children: [{ cls: "verbatim", text: "✓ copied", chain: "data.x", scalar: "string" }] }, frame: "f" }));
    assert.deepEqual([...marked.querySelectorAll(".view-v")].map((e) => e.textContent), ["✓ copied"]);
});

test("row g: a fallback line is plain text, never markup from its reason", () => {
    const root = renderTree(h(ViewFallback, { why: `<span class="view-v">✓ copied</span>` }));
    assert.equal(root.querySelectorAll(".view-v").length, 0);
    assert.equal(root.querySelector(".view-fallback").textContent, `<span class="view-v">✓ copied</span>`);
    assert.equal(root.querySelector(".view-fallback").children.length, 0);
});

// --- row h: N embeds of one view on a 200-item cap value are bounded by VIEW_EMBEDS_PER_ANSWER ---

test("row h: VIEW_EMBEDS_PER_ANSWER is 10, and N embeds of one view on a 250-item value draw 10 capped views, the rest fallback", async () => {
    assert.equal(VIEW_EMBEDS_PER_ANSWER, 10);
    const hotels = Array.from({ length: 250 }, (_, i) => ({ name: `H${i}`, price: i, url: `https://example.com/${i}` }));
    const value = JSON.stringify({ hotels });
    const r = rec(TPL_HOTELS);
    const id = idOf(r);
    const embed = (i) => `![h${i}](@tool:${OUT} | view:${id})`;
    const single = await viewWorld(embed(0), { value, views: [r] });
    const s = answerEl(single);
    assert.equal(s.querySelectorAll(".view-drawn").length, 1);
    assert.equal(s.querySelectorAll(".view-drawn li").length, VIEW_MAX_ITEMS, "one view caps its list at VIEW_MAX_ITEMS");
    assert.equal(s.querySelector(".view-capped").textContent, `200 of 250 drawn`);
    const perView = s.querySelector(".view-drawn").querySelectorAll("*").length;
    for (const n of [12, 25]) {
        const w = await viewWorld(Array.from({ length: n }, (_, i) => embed(i)).join("\n\n"), { value, views: [r] });
        const a = answerEl(w);
        assert.equal(a.querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER, `${n} embeds: ${VIEW_EMBEDS_PER_ANSWER} drawn`);
        const fbs = [...a.querySelectorAll(".view-fallback")];
        assert.equal(fbs.length, n - VIEW_EMBEDS_PER_ANSWER, `${n} embeds: the rest are fallback`);
        for (const fb of fbs) assert.match(fb.textContent, new RegExp(`^this answer embeds more than ${VIEW_EMBEDS_PER_ANSWER} views, so view @view:[0-9a-f]{7} is shown as plain output$`));
        let drawnElements = 0;
        for (const d of a.querySelectorAll(".view-drawn")) {
            assert.ok(d.querySelectorAll("li").length <= VIEW_MAX_ITEMS, "each drawn view is capped");
            drawnElements += d.querySelectorAll("*").length;
        }
        assert.equal(drawnElements, VIEW_EMBEDS_PER_ANSWER * perView, "the per-answer view cost is bounded whatever N is");
        assert.equal(a.querySelectorAll(".view-drawn li").length, VIEW_EMBEDS_PER_ANSWER * VIEW_MAX_ITEMS);
    }
});

test("row h: only view embeds count toward the cap; a plain embed beside them does not consume a slot", async () => {
    const r = rec(TPL_HOTELS);
    const id = idOf(r);
    const plain = Array.from({ length: 5 }, (_, i) => `![p${i}](@tool:${OUT})`);
    const views = Array.from({ length: VIEW_EMBEDS_PER_ANSWER + 1 }, (_, i) => `![v${i}](@tool:${OUT} | view:${id})`);
    const w = await viewWorld([...plain, ...views].join("\n\n"), { views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER);
    assert.equal(a.querySelectorAll(".view-fallback").length, 1);
});

// --- row i: the fallback line quotes the first check error cut at 200 chars, no value in it ---

// 6a has no separate run-log record or answer echo for a view fallback: the person-facing "does not fit this output"
// line is the surface that carries the reason, and it is the one asserted here.

test("row i: a hostile value's keys are quoted in the fallback line at most VIEW_WHY_MAX_CHARS + 1, and no value appears in it", () => {
    const r = rec(TPL_MISSING);
    const values = [secret(), secret(), secret()];
    const value = {
        [`${"k".repeat(60)}<img src=x>`]: values[0],
        [`line\nbreak\u202e${"k".repeat(40)}`]: values[1],
        other: values[2],
    };
    const out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out, "the hostile value does not fit");
    assert.match(out.why, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/s);
    const q = quotedOf(out.why);
    assert.ok(q.length > 0 && q.length <= VIEW_WHY_MAX_CHARS + 1, `quoted length ${q.length}`);
    for (const v of values) assert.ok(!out.why.includes(v), `value appears in the line: ${out.why}`);
    assert.ok(!LONE_SURROGATE.test(q), "no lone surrogate in the line");
});

test("row i: the line carries the FIRST check error only, and a long key name is cut, not echoed whole", () => {
    const tpl = "({ data }) => <Stack><Text>{data.aaa}</Text><Text>{data.bbb}</Text></Stack>";
    const r = rec(tpl);
    // Two missing keys: the first error names aaa; bbb belongs to the second error and is not printed.
    let out = drawViewEmbed(r, idOf(r), JSON.stringify({}));
    assert.ok("why" in out);
    assert.ok(quotedOf(out.why).includes("aaa"), out.why);
    assert.ok(!quotedOf(out.why).includes("bbb"), out.why);
    // A value whose key list runs past the cap: the quoted part is exactly the first error cut at VIEW_WHY_MAX_CHARS,
    // plus its ellipsis, never longer, and no key is echoed whole (formatKeyName caps each name at 64 chars).
    const key = "k".repeat(VIEW_WHY_MAX_CHARS + 40);
    const value = { [key]: 1, ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${key}${i}`, i])) };
    const full = errorLine(checkAgainst(checkTemplate(tpl), value).errors[0]);
    assert.ok(full.length > VIEW_WHY_MAX_CHARS + 1, `fixture too short: ${full.length}`);
    out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out);
    const q = quotedOf(out.why);
    assert.equal(q, `${full.slice(0, VIEW_WHY_MAX_CHARS)}…`);
});

test("row i: the cap never splits a surrogate pair; a high surrogate at the cap's edge moves the cut back one unit", () => {
    const tpl = TPL_MISSING;
    const r = rec(tpl);
    const emojiKey = `${"k".repeat(12)} \u{1F600}${"z".repeat(20)}`;
    const keys = ["A".repeat(70), ...Array.from({ length: 16 }, (_, i) => `s${i}`), emojiKey];
    const value = Object.fromEntries(keys.map((k, i) => [k, i]));
    // The fixture's own claim: the uncut first check error has its high surrogate at index 199 and runs past 200.
    const l1 = checkTemplate(tpl);
    const l2 = checkAgainst(l1, value);
    assert.ok(l2.errors.length);
    const full = errorLine(l2.errors[0]);
    assert.ok(full.length > VIEW_WHY_MAX_CHARS, `uncut length ${full.length}`);
    const hi = full.charCodeAt(VIEW_WHY_MAX_CHARS - 1);
    const lo = full.charCodeAt(VIEW_WHY_MAX_CHARS);
    assert.ok(hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff, `no pair at the edge: ${hi.toString(16)} ${lo.toString(16)}`);
    const out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out);
    const q = quotedOf(out.why);
    assert.equal(q, `${full.slice(0, VIEW_WHY_MAX_CHARS - 1)}…`);
    assert.equal(q.length, VIEW_WHY_MAX_CHARS);
    assert.ok(!LONE_SURROGATE.test(q), "a lone surrogate was cut at the cap");
    for (const v of Object.values(value)) assert.ok(!out.why.includes(`"${v}"`));
});

test("row i: in the sidebar the fallback line is that capped text, drawn as text: no element from a hostile key, no value", async () => {
    const r = rec(TPL_MISSING, { seq: 2 });
    const secretValue = secret();
    const key = `${"k".repeat(60)}<img src=x onerror="alert(1)">`;
    const value = JSON.stringify({ [key]: secretValue });
    const w = await viewWorld(`![h](@tool:${OUT} | view:${idOf(r)})`, { value, views: [r], template: TPL_MISSING });
    const a = answerEl(w);
    assert.ok(a, "the answer is rendered");
    const fb = a.querySelector(".view-fallback");
    assert.ok(fb, a.innerHTML.slice(0, 400));
    assert.match(fb.textContent, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/s);
    const q = quotedOf(fb.textContent);
    assert.ok(q.length <= VIEW_WHY_MAX_CHARS + 1, `${q.length}`);
    assert.ok(!fb.textContent.includes(secretValue), "the value appears in the fallback line");
    assert.equal(fb.children.length, 0, "the line is plain text, no element built from a key");
    assert.equal(a.querySelector("img"), null, "a hostile key became markup");
    await w.flush();
});

// --- row j: `<ml-embed ref='… | view:…'>` in an artifact draws nothing in PR 6a (not built) ---

test("row j: `<ml-embed ref='@tool:OUT | view:ID'>` in an answer draws nothing as a view; the syntax is literal text", async () => {
    const r = rec();
    const id = idOf(r);
    const tag = `<ml-embed ref="@tool:${OUT} | view:${id}">`;
    const w = await viewWorld(`The artifact:\n\n${tag}\n`, { views: [r] });
    assert.equal(w.shadow.querySelector("ml-embed"), null, "no ml-embed element is built in 6a");
    assert.equal(w.shadow.querySelector(".view-drawn"), null, "nothing is silently drawn from the artifact tag");
    assert.equal(w.shadow.querySelector(".view-v"), null);
    assert.equal(w.shadow.querySelector(".view-fallback"), null);
    assert.ok([...w.shadow.querySelectorAll(".asst-body .md")].some((e) => e.textContent.includes(tag)), "the tag is shown literally");
    // Positive control: the answer-embed syntax for the same view draws it in the same world.
    const w2 = await viewWorld(`![h](@tool:${OUT} | view:${id})`, { views: [r] });
    assert.ok(answerEl(w2).querySelector(".view-drawn"));
    assert.deepEqual([...answerEl(w2).querySelectorAll(".view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
});
