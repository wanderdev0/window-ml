// sidebar-view-embed.test.js — the `| view:` embed as the panel draws it, through the reducer and the built sidebar:
// the view drawn with each copied value marked, the caption and the template's own text unmarked, and each fallback
// drawing the output as it draws without the cast, with its line (docs/spec/PROVENANCE_TEMPLATES.md, "Applying a
// compiled view"). The resolver's own rows are in view-embed.test.mjs.

const { test, after } = require("node:test");
const assert = require("node:assert");
const { sameNodeLoose } = require("./same-node.mjs");
const { closeSidebarWorlds, loadSidebarWorld, loadPageWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, agentSay, openRun, hoverTip } = require("./sidebar-helpers");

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

/** A cited JSON value opens as a tree, folded past its first rows; flip it to its text, which holds every member. */
const asText = async (w, a) => { [...a.querySelectorAll("button.code-tool")].find((b) => b.textContent === "text").click(); await w.tick(); };

test("an id no step recorded draws the output as it draws without the cast, with the not-in-session line", async () => {
    const r = await record(2);
    const id = r.view.slice(6);
    // The step's result names the view, but it carries no record: a step saved before the record existed reads the same.
    const w = await viewRun(`![the hotels](@tool:${OUT} | view:${id})`);
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".view-fallback").textContent, `view @view:${id} is not in this session, shown as plain output`);
    await asText(w, a);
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

test("`| view:@view:<id>`, the id copied whole from the compile's answer, draws the view and leaves no raw reference in the text", async () => {
    const r = await record(2);
    const w = await viewRun(`![the hotels](@tool:${OUT} | view:${r.view})`, { views: [r] });
    const a = answerEl(w);
    assert.equal(a.querySelectorAll(".view-drawn").length, 1);
    sameNodeLoose(a.querySelector(".view-fallback"), null);
    assert.ok(!a.textContent.includes("| view:"), "the reference is drawn, not printed");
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
    await asText(w, a);
    assert.match(a.textContent, /Hotel A/, "the output is drawn as itself");
    // Positive control: the same step with a short whole result draws the view.
    const ok = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, { tool: "fetch_url", result: JSON.stringify(VALUE) }, [r]);
    assert.ok(answerEl(ok).querySelector(".view-drawn"));
});

// --- a fetched JSON body: the view draws against the body the worker wrote on the step, not the "Fetched" result ---

/** The real fetch_url tool over a stubbed ml.fetch answering `value` as JSON, with a keep that returns a key: its ToolResult. */
async function fetchedStep(value) {
    const url = "https://data.example/hotels.json";
    const body = JSON.stringify(value, null, 2);
    const world = loadPageWorld({ config: { model: "m" }, onRuntimeMessage: (m) => m.type === "FETCH_URL" ? { data: { url, status: 200, ok: true, type: "json", text: body, json: value, schema: "{ hotels: { name: string; price: number; url: string }[] }" } } : undefined });
    world.ml._keepText = async () => "vk1";
    const tr = await world.ml.fetchTool().run({ url });
    assert.equal(typeof tr, "object", "a kept body answers a ToolResult");
    return { tr, body, url };
}
const fetchFields = (tr) => ({ tool: "fetch_url", result: tr.content, textValue: tr.textValue, textKind: tr.textKind, ...(tr.viewCopy !== undefined ? { viewCopy: tr.viewCopy } : {}), ...(tr.viewCopyChars !== undefined ? { viewCopyChars: tr.viewCopyChars } : {}) });

test("END TO END: the real fetch_url over a JSON body writes viewCopy and textKind json; a view over that step draws, its leaves VERBATIM", async () => {
    const { tr, body } = await fetchedStep(VALUE);
    assert.equal(tr.viewCopy, body);
    assert.equal(tr.textKind, "json");
    assert.equal(tr.viewCopyChars, undefined);
    assert.match(tr.content, /^Fetched https:\/\/data\.example\/hotels\.json — HTTP 200, type: json\./, "the result opens with the head the view cannot parse");
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, fetchFields(tr), [r]);
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn"), `drawn, not the fallback: ${a.innerHTML.slice(0, 400)}`);
    assert.ok(!a.querySelector(".view-fallback"));
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-v")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
    assert.equal(a.querySelectorAll(".view-drawn .view-c").length, 0, "fetch_url is a direct tool: nothing computed");
});

test("a JSON body over 600 characters, whose result carries the JSON schema line, still draws from viewCopy; one past UI_OUT_CAP carries its length and draws the too-large line", async () => {
    const { viewSavedCopy } = await import("../src/sidebar/transcript/answer-render.tsx");
    const { viewTooLargeToDraw } = await import("../src/view/view-embed.ts");
    const { UI_OUT_CAP } = await import("../src/contract/contract-chat.ts");
    const big = await fetchedStep(LONG);
    assert.ok(big.body.length > 600 && big.body.length <= UI_OUT_CAP);
    assert.match(big.tr.content, /JSON schema: /, "the result carries the shape line");
    assert.equal(viewSavedCopy({ step: 1, ...fetchFields(big.tr) }), big.body, "the copy a view draws against is the body, not the result");
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, fetchFields(big.tr), [r]);
    assert.equal(answerEl(w).querySelectorAll(".view-drawn .view-v").length, 24, "12 hotels, a name and a price each: " + answerEl(w).innerHTML.slice(0, 400));
    // Past the cap: the length, no copy.
    const huge = { hotels: Array.from({ length: 400 }, (_, i) => ({ name: `Hotel ${i}`, price: i, url: `https://example.com/h${i}` })) };
    const past = await fetchedStep(huge);
    assert.ok(past.body.length > UI_OUT_CAP);
    assert.equal(past.tr.viewCopy, undefined);
    assert.equal(past.tr.viewCopyChars, past.body.length);
    assert.equal(past.tr.textKind, "json");
    const w2 = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, fetchFields(past.tr), [r]);
    const a = answerEl(w2);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".view-fallback").textContent, viewTooLargeToDraw(r.view.slice(6), past.body.length));
    assert.match(a.querySelector(".view-fallback").textContent, /^this output is \d{2},\d{3} characters, too large to draw here, so view @view:[0-9a-f]{7} is shown as plain output$/);
});

test("UPGRADE: a fetch_url step saved before viewCopy (fixture: the Fetched head, no viewCopy, no viewCopyChars) still renders, with today's saved-copy line", async () => {
    const fixture = { tool: "fetch_url", result: `Fetched https://data.example/hotels.json — HTTP 200, type: json.\n\n${JSON.stringify(VALUE, null, 2)}` };
    const r = await record(2);
    const w = await stepRun(`![h](@tool:${OUT} | view:${r.view.slice(6)})`, fixture, [r]);
    const a = answerEl(w);
    assert.ok(!a.querySelector(".view-drawn"));
    assert.equal(a.querySelector(".view-fallback").textContent, `this output's saved copy is not one whole JSON value, so view ${r.view} is shown as plain output`);
    assert.match(a.textContent, /Ambra/, "the output is still drawn as itself");
});

// --- a piped dereference: the view draws against the reduction its minted pointer holds, not the header-prefixed result ---

/** The loop's own dereference over a python_exec output holding `value`, piped as `pipe` (or not): every step it emitted. */
async function derefSteps(value, pipe) {
    const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
    const { TokenStore } = await import("../src/pointers/token-pipe.ts");
    const tools = ["python_exec", "dereference"].map((name) => ({ name, description: "", parameters: { type: "object", properties: {} } }));
    const turns = [
        { content: "", tool_calls: [{ id: "c1", name: "python_exec", arguments: { code: "df", token: true } }] },
        { content: "", tool_calls: [{ id: "c2", name: "dereference", arguments: { token: "python_exec", ...(pipe ? { pipe } : {}) } }] },
    ];
    const emitted = [];
    let i = 0;
    await runAgentLoop("t", { tools, maxSteps: () => 6, toolTokens: true, runHash: HASH, tokenStore: new TokenStore() }, {
        callModel: async () => turns[i++] || { content: "done", tool_calls: [] },
        runTool: async (name) => name === "python_exec" ? { result: JSON.stringify(value) } : { result: "" },
        autoApprove: () => null,
        emit: (ev) => emitted.push(ev),
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
    });
    return emitted.filter((e) => e.tool === "dereference" && !e.pending);
}

test("a PIPED dereference over a JSON pointer emits viewCopy, the reduction without its header, and a view over it draws with its leaves COMPUTED; an unpiped one emits none", async () => {
    const piped = (await derefSteps(VALUE, ".hotels")).at(-1);
    assert.ok(piped, "the loop emitted the dereference step");
    assert.match(piped.result, /^@tool:[0-9a-f]{7} \(/, "the result opens with the header");
    assert.equal(typeof piped.viewCopy, "string");
    assert.deepEqual(JSON.parse(piped.viewCopy), VALUE.hotels, "the reduction");
    assert.ok(!piped.viewCopy.startsWith("@tool:"), "no header in the copy");
    assert.equal(piped.viewCopyChars, undefined);
    assert.ok(piped.token, "the reduction minted a pointer");
    const unpiped = (await derefSteps(VALUE)).at(-1);
    assert.ok(unpiped);
    assert.equal(unpiped.viewCopy, undefined, "no reduction, no copy");
    assert.equal("viewCopy" in unpiped, false);
    // Draw: a view compiled over the minted pointer.
    const { viewId } = await import("../src/view/view-id.ts");
    const tpl = "({ data }) => <List>{data.map(h => <Li key={h.name}>{h.name} {h.price}</Li>)}</List>";
    const handle = `@tool:${piped.token}`;
    const rec = { view: viewId({ runHash: HASH, seq: 3, n: 0 }, tpl, handle), template: tpl, handle, n: 0 };
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(HASH, "hotels"));
    await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "dereference", token: piped.token, result: piped.result, viewCopy: piped.viewCopy }));
    await w.dispatch(agentStep(HASH, 2, { seq: 3, tool: "compile_view", result: "compiled", views: [rec] }));
    await w.dispatch(agentResult(HASH, `![h](@tool:${piped.token} | view:${rec.view.slice(6)})`, 3));
    await w.flush();
    await openRun(w);
    const a = answerEl(w);
    assert.ok(a.querySelector(".view-drawn"), `drawn, not the fallback: ${a.innerHTML.slice(0, 400)}`);
    assert.deepEqual([...a.querySelectorAll(".view-drawn .view-c")].map((e) => e.textContent), ["Ambra", "89", "Borgo", "120"]);
    assert.equal(a.querySelectorAll(".view-drawn .view-v").length, 0, "dereference is computed: nothing copied");
});

// --- the bare form `![caption](@view:<id>)`: this run's record, over the output it names ---

test("OWN VIEW: `view:<name>` and `@tool:<view id>` draw this run's view, counted with the answer's others; one with no such view is not drawn", async () => {
    const r = { ...await record(2), name: "hotels" };
    const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
    const w = await viewRun(`![a](view:hotels)\n\n![b](@tool:${r.view.slice(6)})\n\n![c](view:other)`, { views: [r] });
    assert.deepEqual([...answerEl(w).querySelectorAll(".view-drawn")].map((d) => d.querySelector(".view-frame").textContent), Array(2).fill(`view of @tool:${OUT} · fetch_url · step 1`));
    const many = await viewRun(Array(VIEW_EMBEDS_PER_ANSWER + 1).fill("![a](view:hotels)").join("\n\n"), { views: [r] });
    assert.equal(answerEl(many).querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER);
    assert.equal(answerEl(many).querySelectorAll(".view-fallback").length, 1);
});

test("OWN VIEW: the Result block under an answer draws both spellings too", async () => {
    const r = { ...await record(2), name: "hotels" };
    for (const ref of ["view:hotels", `@tool:${r.view.slice(6)}`]) {
        const w = await loadSidebarWorld();
        await w.dispatch(agentStart(HASH, "hotels"));
        await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
        await w.dispatch(agentStep(HASH, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [r] }));
        await w.dispatch({ ...agentResult(HASH, "Done.", 2), answer: `![the hotels](${ref})` });
        await w.flush();
        await openRun(w);
        assert.equal(w.shadow.querySelectorAll(".card-result .view-drawn").length, 1, ref);
    }
});

test("OWN VIEW: an answer that arrived before the view was compiled keeps `view:<name>` as written", async () => {
    const r = { ...await record(2), name: "hotels" }, said = "![a](view:hotels)";
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(HASH, "hotels"));
    await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(agentResult(HASH, `Early: ${said}`, 1));
    await w.dispatch(agentSay(HASH, "again", undefined, Date.now() + 200));
    await w.dispatch(agentStep(HASH, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [r] }));
    await w.dispatch({ ...agentResult(HASH, `Late: ${said}`, 2), ts: Date.now() + 300 });
    await w.flush();
    await openRun(w);
    const replies = [...w.shadow.querySelectorAll(".msg.asst")];
    const early = replies.find((m) => m.textContent.includes("Early:")), late = replies.find((m) => m.textContent.includes("Late:"));
    assert.ok(early && late, "control: both answers are drawn");
    assert.equal(late.querySelectorAll(".view-drawn").length, 1, "control: the later answer draws the view");
    assert.ok(early.textContent.includes(said), early.textContent);
});

test("OWN VIEW: while a reply streams `view:<name>` is shown as written, and the settled reply draws the view", async () => {
    const r = { ...await record(2), name: "hotels" }, said = "![a](view:hotels)";
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(HASH, "hotels"));
    await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE) }));
    await w.dispatch(agentStep(HASH, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [r] }));
    await w.dispatch({ kind: "agent-stream", id: HASH, ts: Date.now(), save: false, session: { hash: HASH, turn: 1 }, step: 3, localStep: 3, content: `Here:\n\n${said}\n\nand more` });
    await w.flush();
    await openRun(w);
    const live = [...w.shadow.querySelectorAll(".msg.asst.streaming")].at(-1);
    assert.ok(live, "control: the reply is streaming");
    assert.ok(live.textContent.includes(said), live.textContent);
    sameNodeLoose(live.querySelector(".view-drawn, img, a"), null);
    await w.dispatch(agentResult(HASH, said, 3));
    await w.flush();
    assert.equal(answerEl(w).querySelectorAll(".view-drawn").length, 1);
});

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
    sameNodeLoose(answerEl(w), undefined);
    assert.ok(!w.shadow.querySelector(".view-drawn") && !w.shadow.querySelector(".view-fallback"));
    const code = [...w.shadow.querySelectorAll("code")].find((e) => e.textContent === `![c](@view:${v})`);
    assert.ok(code, "the code span keeps its text");
});

test("`| view:<id>` and `| view:@view:<id>` count as one kind toward VIEW_EMBEDS_PER_ANSWER", async () => {
    const r = await record(2);
    const { VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-node.ts");
    const forms = Array.from({ length: VIEW_EMBEDS_PER_ANSWER + 2 }, (_, i) => `![h${i}](@tool:${OUT} | view:${i % 2 ? r.view : r.view.slice(6)})`);
    const a = answerEl(await viewRun(forms.join("\n\n"), { views: [r] }));
    assert.equal(a.querySelectorAll(".view-drawn").length, VIEW_EMBEDS_PER_ANSWER);
    const lines = [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.deepEqual(lines, Array(2).fill(`this answer embeds more than ${VIEW_EMBEDS_PER_ANSWER} views, so view ${r.view} is shown as plain output`));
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
        sameNodeLoose(t.pre, null, `${tool}: no source block`);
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

// --- a table output ---

test("a view over a table output draws from the step's own table, cell by cell, with the source's row count, and not from its text", async () => {
    const tpl = "({ data }) => <List>{data.rows.map(r => <Li>no. {r.sku} <Text>has {r.units}</Text><Row><Text>row {r.sku}</Text></Row><Stack><Text>stack {r.units}</Text></Stack></Li>)}</List>";
    const r = await record(2, tpl);
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(HASH, "stock"));
    await w.dispatch(agentStep(HASH, 1, { seq: 1, tool: "fetch_url", token: OUT, result: "sku,units\nA1,3", renderOut: { type: "table", columns: ["sku", "units"], rows: [["A1", 3], ["B2", 5]], rowCount: 5000 } }));
    await w.dispatch(agentStep(HASH, 2, { seq: 2, tool: "compile_view", arguments: { template: tpl, tokens: [`@tool:${OUT}`] }, result: "compiled", views: [r] }));
    await w.dispatch(agentResult(HASH, `![stock](@tool:${OUT} | view:${r.view.slice(6)})`, 2));
    await w.flush();
    await openRun(w);
    const drawn = answerEl(w).querySelector(".view-drawn");
    assert.ok(drawn, answerEl(w).innerHTML.slice(0, 400));
    // Each child kind an <Li> holds keeps the mark on the value and leaves the template's own words unmarked.
    assert.deepEqual([...drawn.querySelectorAll("li .view-v")].map((e) => e.textContent), ["A1", "3", "A1", "3", "B2", "5", "B2", "5"]);
    const first = drawn.querySelector("li");
    assert.match(first.textContent, /no\. A1 *has 3row A1stack 3/);
    assert.ok(![...drawn.querySelectorAll(".view-v")].some((e) => /no\.|has|row|stack/.test(e.textContent)));
    assert.match(drawn.textContent, /2 of 5000/);
});
