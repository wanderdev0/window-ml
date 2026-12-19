// sidebar-view-embed.test.js — the `| view:` embed as the panel draws it, through the reducer and the built sidebar:
// the view drawn with each copied value marked, the caption and the template's own text unmarked, and each fallback
// drawing the output as it draws without the cast, with its line (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a
// compiled view"). The resolver's own rows are in view-embed.test.mjs.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, openRun } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const HASH = "c0ffee12";
const OUT = "abcdef5";
const TPL = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}><Link href={h.url}>{h.name}</Link> from {h.price}</Li>)}</List>";
const VALUE = { hotels: [{ name: "Ambra", price: 89, url: "https://example.com/a" }, { name: "Borgo", price: 120, url: "https://example.com/b" }] };

/** The record the run host writes for a compile at `seq`. */
async function record(seq, template = TPL, n = 0) {
    const { viewId } = await import("../src/view/view-id.ts");
    const handle = `@tool:${OUT}`;
    return { view: viewId({ runHash: HASH, seq, n }, template, handle), template, handle, n };
}

/** A run: the fetch at seq 1 whose result is `value`, a compile at seq 2 carrying `views`, and the answer. */
async function viewRun(answer, { value = JSON.stringify(VALUE), views, hash = HASH } = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "hotels"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, tool: "fetch_url", token: OUT, result: value }));
    await w.dispatch(agentStep(hash, 2, { seq: 2, tool: "compile_view", arguments: { template: TPL, tokens: [`@tool:${OUT}`] }, result: "compiled", ...(views ? { views } : {}) }));
    await w.dispatch(agentResult(hash, answer, 2));
    await w.flush();
    await openRun(w);
    return w;
}

const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);

// --- the view drawn, and each fallback with its line ---

test("a recorded view draws in the answer: copied values marked, the template's own words and the caption unmarked, and the frame line", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    const w = await viewRun(`The hotels:\n\n![✓ copied: the hotels](@tool:${OUT} | view:${id})\n`, { views: [r] });
    const a = answerEl(w);
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn, `the view is drawn: ${a.innerHTML.slice(0, 400)}`);
    assert.deepEqual([...drawn.querySelectorAll(".view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
    assert.deepEqual([...drawn.querySelectorAll("a.view-link")].map((e) => e.getAttribute("href")), ["https://example.com/a", "https://example.com/b"]);
    // " from " is the template's own text: drawn, never marked.
    assert.match(drawn.textContent, /Ambra from 89/);
    assert.ok(![...drawn.querySelectorAll(".view-v")].some((e) => /from/.test(e.textContent)));
    assert.equal(drawn.querySelector(".view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
    // The caption, written to look like the mark, is the model's text: outside the view, and carries no mark.
    const caption = [...a.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent === "✓ copied: the hotels");
    assert.ok(caption, "the caption is drawn as text");
    assert.ok(!caption.closest(".view-drawn") && !caption.classList.contains("view-v"));
});

test("A HUB RUNTIME'S SESSION, keyed `runtime:hash`, draws its embed: the view is found under the run's own hash", async () => {
    // A client reducing several runtimes (the chat page) keys a session `runtime:hash` and the session's `hash` is that
    // key (debug-reducer.ts, "WHICH SESSION"). The worker minted the view from the bare hash, so the drawn answer must
    // find it under the part after the LAST ":". The sidebar world takes no runtime argument; a session whose event
    // hash is the key gives the same `run.hash`, which is all the embed reads.
    const r = await record(2);
    const id = r.view.slice(6);
    const w = await viewRun(`![the hotels](@tool:${OUT} | view:${id})`, { views: [r], hash: `rt-7a3f:${HASH}` });
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn"), `the view is drawn: ${a.innerHTML.slice(0, 400)}`);
    assert.ok(!a.querySelector(".view-fallback"));
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
});

test("an id no step recorded draws the output as it draws without the cast, with the not-in-session line", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    // The step's result names the view, but it carries no record: a step saved before the record existed reads the same.
    const w = await viewRun(`![the hotels](@tool:${OUT} | view:${id})`);
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".view-fallback").textContent, `view @view:${id} is not in this session, shown as plain output`);
    assert.match(a.textContent, /Ambra/, "the output itself is still drawn");
});

test("a later output that does not fit, and a saved copy that is not one JSON value, draw the output whole with their line", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    let w = await viewRun(`![h](@tool:${OUT} | view:${id})`, { views: [r], value: JSON.stringify({ hotels: [{ name: "Corte", price: 1 }] }) });
    assert.match(answerEl(w).querySelector(".view-fallback").textContent, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/);
    assert.ok(!answerEl(w).querySelector(".view-v"));
    w = await viewRun(`![h](@tool:${OUT} | view:${id})`, { views: [r], value: `${JSON.stringify(VALUE).slice(0, 40)}` });
    assert.match(answerEl(w).querySelector(".view-fallback").textContent, /saved copy is not one whole JSON value/);
});

test("past VIEW_EMBEDS_PER_ANSWER, each further embed draws as plain output with the cap's line", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-embed.ts");
    const n = VIEW_EMBEDS_PER_ANSWER + 2;
    const w = await viewRun(Array.from({ length: n }, (_, i) => `![h${i}](@tool:${OUT} | view:${id})`).join("\n\n"), { views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER);
    const lines = [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.equal(lines.length, 2);
    for (const l of lines) assert.match(l, /^this answer embeds more than \d+ views, so view @view:[0-9a-f]{7} is shown as plain output$/);
});

test("a page's step event carrying a record draws nothing as a view: the page path drops the field", async () => {
    // The reducer keeps what the worker sent; what a page sends reaches it only through the admission strip
    // (event-admission.ts, both paths), whose own row is in view-embed.test.mjs. Here: the reducer with the field
    // stripped, as the page path leaves it, draws the fallback.
    const { withoutPageCuts } = await import("../src/event-admission.ts");
    const r = await record(2);
    const id = r.view.slice(6);
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(HASH, "hotels"));
    await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(withoutPageCuts(agentStep(HASH, 2, { seq: 2, tool: "exec", result: "ok", views: [r] })));
    await w.dispatch(agentResult(HASH, `![h](@tool:${OUT} | view:${id})`, 2));
    await w.flush();
    await openRun(w);
    assert.ok(!answerEl(w).querySelector(".view-drawn"));
    assert.match(answerEl(w).querySelector(".view-fallback").textContent, /is not in this session/);
});

// --- upgrade: a session saved with the record ---

test("UPGRADE: a saved session holding an exec step's record and an answer embedding it (fixture) draws the view", async () => {
    const { events } = require("./fixtures/view-record-session.json");
    const w = await loadSidebarWorld();
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    await openRun(w);
    const drawn = answerEl(w).querySelector(".view-drawn");
    assert.ok(drawn, answerEl(w).innerHTML.slice(0, 400));
    assert.deepEqual([...drawn.querySelectorAll(".view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
});
