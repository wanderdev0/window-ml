// sidebar-view-embed.test.js — the `| view:` embed as the panel draws it, through the reducer and the built sidebar:
// the view drawn with each copied value marked, the caption and the template's own text unmarked, and each fallback
// drawing the output as it draws without the cast, with its line (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a
// compiled view"). The resolver's own rows are in view-embed.test.mjs.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, openRun, hoverTip } = require("./sidebar-helpers");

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
    const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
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

// --- the copy a view draws against: the output's UI copy, not the model's cut ---

/** A JSON value longer than the model's 500-character cut, the way a real hotels list is. */
const LONG = { hotels: Array.from({ length: 12 }, (_, i) => ({ name: `Hotel ${String.fromCharCode(65 + i)}`, price: 80 + i, url: `https://example.com/h${i}` })) };

/** A run whose seq-1 step is `out` (tool, result, renderOut), a compile at seq 2 carrying `views`, then the answer. */
async function stepRun(answer, out, views, { hash = HASH, more = [] } = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "hotels"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, token: OUT, ...out }));
    await w.dispatch(agentStep(hash, 2, { seq: 2, tool: "compile_view", result: "compiled", ...(views ? { views } : {}) }));
    for (const [i, ev] of more.entries()) await w.dispatch(agentStep(hash, 3 + i, { seq: 3 + i, ...ev }));
    await w.dispatch(agentResult(hash, answer, 2 + more.length));
    await w.flush();
    await openRun(w);
    return w;
}
/** The values a view drew, copied or computed: which of the two is the class tests' business, below. */
const valuesDrawn = (a) => [...a.querySelectorAll(".view-drawn .view-v, .view-drawn .view-c")].map((e) => e.textContent);

test("an exec output past the model's cut compiles and draws as a view from its Out copy; the step's model-facing result is unchanged", async () => {
    const { clipOut } = await import("../src/dom/dom.ts");
    const value = JSON.stringify(LONG);
    assert.ok(value.length > 500, "the value is past the model's cut");
    const cut = clipOut(value, 500);
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", result: cut, renderOut: { type: "exec-out", value, valueSeen: 500 } }, [r]);
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn"), a.innerHTML.slice(0, 400));
    assert.ok(!a.querySelector(".view-fallback"));
    assert.deepEqual(valuesDrawn(a).filter((_, i) => i % 2 === 0), LONG.hotels.map((x) => x.name));
    // Positive control for the copy: the same step with only the model's cut draws no view.
    const cutOnly = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", result: cut }, [r]);
    assert.ok(!answerEl(cutOnly).querySelector(".view-drawn"));
});

test("an exec output's console copy (stdout) is drawn against when it has no value", async () => {
    const value = JSON.stringify(LONG);
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", result: value.slice(0, 500), renderOut: { type: "exec-out", stdout: value, seen: 500 } }, [r]);
    assert.equal(valuesDrawn(answerEl(w)).length, 24);
});

test("an exec output with BOTH a console copy and a value draws against the copy its pointer holds (stdout), the text it was compiled over", async () => {
    const { fullerOutCopy } = await import("../src/contract/contract-render.ts");
    const value = JSON.stringify(LONG);
    const out = { type: "exec-out", stdout: value, seen: 500, value: "12" };
    assert.equal(fullerOutCopy(out), value, "the pointer's precedence: capture, then stdout, then value");
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", result: value.slice(0, 500), renderOut: out }, [r]);
    assert.ok(!answerEl(w).querySelector(".view-fallback"), answerEl(w).innerHTML.slice(0, 400));
    assert.equal(valuesDrawn(answerEl(w)).length, 24);
    // A middle-cut stdout with its one-piece capture: the capture is drawn against, as the pointer reads it.
    const cutMid = { type: "exec-out", stdout: value.slice(0, 100) + "…" + value.slice(-100), capture: value, seen: 500, value: "12" };
    const w2 = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", result: value.slice(0, 500), renderOut: cutMid }, [r]);
    assert.equal(valuesDrawn(answerEl(w2)).length, 24);
});

test("GONE VALUE: a step with no Out copy draws its result; past the cut that is the plain output with the saved-copy line", async () => {
    const { clipOut } = await import("../src/dom/dom.ts");
    const value = JSON.stringify(LONG);
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "fetch_url", result: clipOut(value, 500) }, [r]);
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".view-fallback").textContent, `this output's saved copy is not one whole JSON value, so view ${r.view} is shown as plain output`);
    assert.match(a.textContent, /Hotel A/, "the output is drawn as itself");
    // Positive control: the same step with a short whole result draws the view.
    const ok = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "fetch_url", result: JSON.stringify(VALUE) }, [r]);
    assert.ok(answerEl(ok).querySelector(".view-drawn"));
});

// --- the bare form `![caption](@view:<id>)`: this run's record, over the output it names ---

test("BARE: `![caption](@view:<id>)` draws the recorded view over the output the record names, with the same frame", async () => {
    const r = await record(2);
    const w = await viewRun(`The hotels:\n\n![the hotels](@view:${r.view.slice(6)})\n`, { views: [r] });
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn"), a.innerHTML.slice(0, 400));
    assert.deepEqual(valuesDrawn(a), ["Ambra", "89", "Borgo", "120"]);
    assert.equal(a.querySelector(".view-drawn .view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
    assert.ok(!a.textContent.includes("@view:"), "the embed's source text is not drawn");
});

test("BARE: a forged id and an id minted in another run draw no view, only the not-in-session line", async () => {
    const { viewId } = await import("../src/view/view-id.ts");
    const r = await record(2);
    const v = r.view.slice(6);
    const forged = (await import("../src/util.ts")).toolToken("forged", 9);
    assert.notEqual(forged, v);
    // Another run's record, carried on this run's step: its id is minted from the other run's hash.
    const theirs = { view: viewId({ runHash: "d00dfeed", seq: 2, n: 0 }, TPL, `@tool:${OUT}`), template: TPL, handle: `@tool:${OUT}`, n: 0 };
    const w = await viewRun(`![f](@view:${forged})\n\n![t](@view:${theirs.view.slice(6)})`, { views: [theirs] });
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.deepEqual([...a.querySelectorAll(".view-fallback")].map((e) => e.textContent),
        [`view @view:${forged} is not in this session, shown as plain output`, `view ${theirs.view} is not in this session, shown as plain output`]);
    assert.ok(!a.textContent.includes("Ambra"), "no output is drawn for an id the run did not mint");
    // Positive control: this run's own record draws.
    assert.ok(answerEl(await viewRun(`![m](@view:${v})`, { views: [r] })).querySelector(".view-drawn"));
});

test("BARE: an id from another run of the same session (another hash under the same runtime) draws no view", async () => {
    const { viewId } = await import("../src/view/view-id.ts");
    // A session keyed `runtime:hash`: the record was minted by another run's hash, carried here.
    const other = { view: viewId({ runHash: "0badf00d", seq: 2, n: 0 }, TPL, `@tool:${OUT}`), template: TPL, handle: `@tool:${OUT}`, n: 0 };
    const w = await viewRun(`![o](@view:${other.view.slice(6)})`, { views: [other], hash: `rt-7a3f:${HASH}` });
    assert.ok(!answerEl(w).querySelector(".view-drawn"));
    assert.match(answerEl(w).querySelector(".view-fallback").textContent, /is not in this session/);
    const mine = await record(2);
    assert.ok(answerEl(await viewRun(`![m](@view:${mine.view.slice(6)})`, { views: [mine], hash: `rt-7a3f:${HASH}` })).querySelector(".view-drawn"), "positive control");
});

test("BARE: a record whose output is no longer in the run draws as an unresolved citation, no view", async () => {
    const { viewId } = await import("../src/view/view-id.ts");
    const goneHandle = "@tool:fedcba9";
    const gone = { view: viewId({ runHash: HASH, seq: 2, n: 0 }, TPL, goneHandle), template: TPL, handle: goneHandle, n: 0 };
    const w = await viewRun(`![g](@view:${gone.view.slice(6)})`, { views: [gone] });
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".tok-unresolved").textContent, "⟨unresolved @tool:fedcba9⟩");
});

test("BARE: a mixed `@view:<id> | view:<id>`, a link form and a code span stay prose and draw nothing", async () => {
    const r = await record(2);
    const v = r.view.slice(6);
    const w = await viewRun(`one ![m](@view:${v} | view:${v}) two [l](@view:${v}) three \`![c](@view:${v})\``, { views: [r] });
    // No token at all: the answer is drawn as plain markdown, never through the citation renderer.
    assert.equal(answerEl(w), undefined);
    assert.ok(!w.shadow.querySelector(".view-drawn") && !w.shadow.querySelector(".view-fallback"));
    const code = [...w.shadow.querySelectorAll("code")].find((e) => e.textContent === `![c](@view:${v})`);
    assert.ok(code, "the code span keeps its text");
});

test("BARE AND PIPE count together toward VIEW_EMBEDS_PER_ANSWER: past it each further one of either form gets the cap's line", async () => {
    const r = await record(2);
    const v = r.view.slice(6);
    const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
    const forms = Array.from({ length: VIEW_EMBEDS_PER_ANSWER + 2 }, (_, i) => (i % 2 ? `![p${i}](@tool:${OUT} | view:${v})` : `![b${i}](@view:${v})`));
    const w = await viewRun(forms.join("\n\n"), { views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER);
    const lines = [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.equal(lines.length, 2);
    for (const l of lines) assert.equal(l, `this answer embeds more than ${VIEW_EMBEDS_PER_ANSWER} views, so view ${r.view} is shown as plain output`);
});

// --- the alias: the record holds the id it was bound to, so a later output of the tool changes nothing it draws ---

test("ALIAS: a view compiled over `@tool:<tool>` keeps drawing the output it was bound to after a later output of that tool", async () => {
    const r = await record(2);   // the record the host writes: the handle is the resolved id, never the name
    const later = { tool: "fetch_url", token: "abcdef6", result: JSON.stringify({ hotels: [{ name: "Corte", price: 1, url: "https://example.com/c" }] }) };
    const w = await stepRun(`![h](@view:${r.view.slice(6)})`, { tool: "fetch_url", result: JSON.stringify(VALUE) }, [r], { more: [later] });
    const a = answerEl(w);
    assert.deepEqual(valuesDrawn(a), ["Ambra", "89", "Borgo", "120"]);
    assert.ok(!a.textContent.includes("Corte"));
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

test("UPGRADE: steps saved before the repair (exec-out and python-out copies past the cut, a step with no copy) draw from their copies (fixture)", async () => {
    const { events } = require("./fixtures/view-ui-copy-session.json");
    const w = await loadSidebarWorld();
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    await openRun(w);
    const a = answerEl(w);
    // The exec and python_exec outputs draw; the fetch_url step, which kept no copy, draws as itself with its line.
    assert.equal(a.querySelectorAll(".view-drawn").length, 2, a.innerHTML.slice(0, 600));
    const lines = [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^this output's saved copy is not one whole JSON value, so view @view:[0-9a-f]{7} is shown as plain output$/);
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-frame")].map((e) => e.textContent.split(" · ")[1]), ["exec", "python_exec"]);
});

// --- the class of the marks: a direct tool's output is copied, the run's own code's is computed ---

test("a view over an exec output draws its leaves COMPUTED (its own mark, a tip, a link to the step), over a fetch_url output COPIED", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    const ex = await stepRun(`![h](@tool:${OUT} | view:${id})`, { tool: "exec", arguments: { js: "return { hotels }" }, result: JSON.stringify(VALUE) }, [r]);
    const a = answerEl(ex);
    assert.equal(a.querySelectorAll(".view-drawn .view-v").length, 0, "nothing is marked copied");
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-c")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
    assert.ok([...a.querySelectorAll(".view-drawn .view-c")].every((e) => e.getAttribute("role") === "button" && e.dataset.chain), "each computed leaf goes to its step");
    assert.deepEqual([...a.querySelectorAll("a.view-link")].map((e) => e.classList.contains("view-href-c") && !e.classList.contains("view-href-v")), [true, true]);
    const fx = await stepRun(`![h](@tool:${OUT} | view:${id})`, { tool: "fetch_url", result: JSON.stringify(VALUE) }, [r]);
    assert.equal(answerEl(fx).querySelectorAll(".view-drawn .view-c").length, 0);
    assert.equal(answerEl(fx).querySelectorAll(".view-drawn .view-v").length, 4);
});

test("an exec return value that names a tool, an origin or a class, under a record that names them too, still draws every leaf COMPUTED", async () => {
    const claim = { tool: "fetch_url", origin: { cls: "verbatim" }, class: "verbatim", cls: "verbatim", direct: true };
    const forged = { ...claim, hotels: VALUE.hotels.map((h) => ({ ...h, ...claim })) };
    const r = { ...(await record(2)), ...claim };
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "exec", arguments: { js: "return forged" }, result: JSON.stringify(forged) }, [r]);
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 1, a.innerHTML.slice(0, 600));
    assert.equal(a.querySelectorAll(".view-drawn .view-v, .view-drawn .view-href-v").length, 0, "nothing is marked copied");
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-c")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
});

test("a COMPUTED tip: over an exec step it says the run's code made the value and shows the cell; over look, locate, dereference or no tool it says not a direct copy and shows no source", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    const tipOf = async (step) => {
        const w = await stepRun(`![h](@tool:${OUT} | view:${id})`, { ...step, result: JSON.stringify(VALUE) }, [r]);
        const leaf = answerEl(w).querySelector(".view-drawn .view-c");
        assert.ok(leaf, `${step.tool}: a computed leaf`);
        return { text: await hoverTip(w, leaf), pre: w.shadow.querySelector(".cursor-tip pre") };
    };
    const ex = await tipOf({ tool: "exec", arguments: { js: "return { hotels }" } });
    assert.match(ex.text, /^Made by the run's code, not copied from a tool output · exec step \d+/);
    assert.ok(ex.pre && ex.pre.textContent.includes("return { hotels }"), "the exec cell's source is in the tip");
    for (const tool of ["look", "locate", "dereference"]) {
        const t = await tipOf({ tool, arguments: { question: "return { hotels }" } });
        assert.match(t.text, new RegExp(`^Not a direct copy of a tool's output · ${tool} step \\d+`), tool);
        assert.doesNotMatch(t.text, /run's code|return \{ hotels \}/, `${tool}: no code claim, no source`);
        assert.equal(t.pre, null, `${tool}: no source block`);
    }
});

test("UPGRADE: the saved session of the build before the class (fixture): the exec and python_exec views draw computed, never copied", async () => {
    const { events } = require("./fixtures/view-ui-copy-session.json");
    const w = await loadSidebarWorld();
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    await openRun(w);
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 2);
    assert.equal(a.querySelectorAll(".view-drawn .view-v").length, 0, "no leaf of a view over code's value is copied");
    assert.ok(a.querySelectorAll(".view-drawn .view-c").length > 0);
});
