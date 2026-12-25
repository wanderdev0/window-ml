// redteam-view-names.test.mjs — red-team rows A–G for a view's name (docs/spec/PROVENANCE_TEMPLATES.md, "A view's
// name", #2665 feat/view-names): what another session, a hostile page, a reused name, a scrub-changed name and a
// refusal must not get. Each row fails first under a mutant that removes the guard it names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const { h, render } = createRequire(import.meta.url)("preact");
const { runOn } = await import("./isolated-harness.mjs");
const { cleanViewName, viewNameOf, isViewRef, VIEW_NAME_MAX, VIEW_NAME_IS_ID, VIEW_NAME_EMPTY, VIEW_NAME_NOT_KEPT } = await import("../src/view/view-name.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, viewNotInSession } = await import("../src/view/view-embed.ts");
const { splitAnswer, tokenIdsIn } = await import("../src/pointers/answer-tokens.ts");
const { isTokenShape, isTokenValid } = await import("../src/pointers/token-id.ts");
const { toolToken } = await import("../src/util.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { compileView, compileAnswerText, viewRecordOf } = await import("../src/sw/sw-view-compile.ts");
const { ISO_REFUSED, ISO_VIEW_TEMPLATE_MAX } = await import("../src/sw/iso-channel.ts");
const { withoutPageCuts } = await import("../src/event-admission.ts");
const { AgentRunView } = await import("../src/sidebar/transcript/agent-detail.tsx");

const T = { timeout: 60000 };
const RUN = "a1b2c3d4", RUN2 = "b2c3d4e5";
const DATA = "https://data.example/v.json";
const TPL_A = "({ data }) => <Text>{data.a}</Text>", TPL_B = "({ data }) => <Text>{data.b}</Text>";
const LRM = String.fromCharCode(0x200e), RLO = String.fromCharCode(0x202e), ZWSP = String.fromCharCode(0x200b);
// A page text holding markup, direction and control characters, zero-width, and a Cyrillic look-alike of "hotels".
const EVIL = `](@view:x) **b** <b>ho${LRM}t${RLO}els${ZWSP} hоtels`;
const VALUE = { a: "ALPHA", b: "BETA", evil: EVIL, look: "hоtels", cyr: "отель" };
const OUT = toolToken(RUN, 1), OUT2 = toolToken(RUN, 4), OUT_OTHER = toolToken(RUN2, 1);
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200e\u200f\u202a-\u202e]/;
const idOf = (r) => r.view.slice("@view:".length);
/** A compile record: at `seq` and place `n`, over `handle`, under the run `run`, with the kept `name` when given. */
const rec = (seq, template, name, run = RUN, handle = `@tool:${OUT}`, n = 0) =>
    ({ view: viewId({ runHash: run, seq, n }, template, handle), template, handle, n, ...(name ? { name } : {}) });

/** A session with the shapes the sidebar stores. */
const session = ({ hash = RUN, steps, answers = [], resumes }) => ({
    hash, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 9, status: "done", task: "t", turns: [],
    config: { system: "s", tools: [], model: "m", think: false, schema: false, toolIds: [], maxTokens: 1, save: false },
    steps, says: [], answers, summary: answers.at(-1)?.text ?? "", ...(resumes ? { resumes } : {}),
});
const fetchStep = (step, token, value) => ({ step, seq: step, tool: "fetch_url", token, result: JSON.stringify(value), viewCopy: JSON.stringify(value) });
const compileStep = (step, run, views) => ({ step, seq: step, tool: "compile_view", token: toolToken(run, step), result: "compiled", views });

/** Render a session's answers and read what each drew: its copied values with a fallback line, or its fallback lines. */
async function renderSession(s) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(AgentRunView, { s }), root);
    await new Promise((r) => setTimeout(r, 0));
    const out = [...root.querySelectorAll(".answer-rendered")].map((a) => ({
        drawn: [...a.querySelectorAll(".view-drawn .view-v, .view-fallback")].map((e) => e.textContent).join("|"),
        fallbacks: [...a.querySelectorAll(".view-fallback")].map((e) => e.textContent),
        drawnCount: a.querySelectorAll(".view-drawn").length,
        valueCount: a.querySelectorAll(".view-v").length,
        text: a.textContent,
        html: a.innerHTML,
    }));
    render(null, root);
    root.remove();
    return out;
}

/** Compile through the tool or through a cell's `ml.view.compile`: `[template, name, js?][]`, one step each. */
async function compiles(path, how, list, value = VALUE, opts = {}) {
    const steps = [];
    const r = await runOn(how, list.map(([tpl, name, js]) => (path === "tool"
        ? { name: "compile_view", args: (id) => ({ template: tpl, tokens: [`@tool:${id}`], ...(name === undefined ? {} : { name }) }) }
        : { name: "exec", args: (id) => ({ js: js ? js(tpl, id) : `return JSON.stringify(await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}"${name === undefined ? "" : `, { name: ${JSON.stringify(name)} }`}))` }) })), {
        fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: JSON.stringify(value) }, types: { [DATA]: "application/json" },
        onBg: opts.onBg, onStep: (_bg, e) => { if ((e.tool === "exec" || e.tool === "compile_view") && e.result !== undefined) steps.push(e); },
    });
    return { results: r.results.map((t) => String(t).split("\n\n(Ran in an isolated world")[0]), steps, hash: r.hash };
}
const count = (text, needle) => text.split(needle).length - 1;

// --- row A: a name resolves only within its own session ---

test("A. a name resolves only within its own session: the same session's earlier run resolves, another session's same-named view is its own, and a record from another session or run host resolves nothing", T, async () => {
    const rHotels = rec(2, TPL_A, "hotels");
    // Positive control: a view named in an earlier run of the SAME session (the session is picked up again, its steps
    // continue) resolves in a later run's message, bare and by id.
    const s = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), compileStep(2, RUN, [rHotels]), fetchStep(3, OUT2, { a: "GAMMA" })],
        answers: [
            { text: "![one](@view:hotels)", ts: 4, atStep: 2, status: "ok" },
            { text: `![two](@view:hotels)\n\n![three](@view:${idOf(rHotels)})`, ts: 8, atStep: 3, status: "ok" },
        ],
        resumes: [{ id: "r1", ts: 5, afterMs: 0, dropped: [] }],
    });
    assert.deepEqual((await renderSession(s)).map((x) => x.drawn), ["ALPHA", "ALPHA|ALPHA"], "the same session's earlier view resolves in its later run");
    assert.equal(findViewRecord(s.steps, RUN, "hotels"), rHotels);
    // Another session with its own view of the same name: the name means its own view, never this session's.
    const rOther = rec(2, TPL_B, "hotels", RUN2, `@tool:${OUT_OTHER}`);
    const sOther = session({
        hash: RUN2,
        steps: [fetchStep(1, OUT_OTHER, { b: "BETA" }), compileStep(2, RUN2, [rOther])],
        answers: [{ text: "![own](@view:hotels)", ts: 4, atStep: 2, status: "ok" }],
    });
    assert.deepEqual((await renderSession(sOther)).map((x) => x.drawn), ["BETA"], "another session's name draws its own view");
    assert.equal(findViewRecord(sOther.steps, RUN2, "hotels"), rOther);
    // Another session holding this session's steps: the name and the id both find nothing (the record does not mint
    // under the other session's hash).
    assert.equal(findViewRecord(s.steps, RUN2, "hotels"), null, "the resolver finds no record under another session's hash");
    assert.equal(findViewRecord(s.steps, RUN2, idOf(rHotels)), null);
    const sCarried = session({
        hash: RUN2,
        steps: s.steps,
        answers: [{ text: `![n](@view:hotels)\n\n![i](@view:${idOf(rHotels)})`, ts: 4, atStep: 3, status: "ok" }],
    });
    const [carried] = await renderSession(sCarried);
    assert.deepEqual(carried.fallbacks, [viewNotInSession("hotels"), viewNotInSession(idOf(rHotels))], "another session draws the generic lines, the id's rule for the id");
    assert.equal(carried.drawnCount, 0);
    assert.ok(!carried.text.includes("ALPHA") && !carried.text.includes("GAMMA"), "no value of the other session");
    // A run host other than the worker's: the page's admission strips views from any event a page could send, so a step
    // carrying a named record only through a page-supplied event holds none.
    const pageStep = withoutPageCuts({ ...compileStep(2, RUN, [rHotels]) });
    assert.equal("views" in pageStep, false, "views are stripped from a page's event");
    const sPage = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), pageStep],
        answers: [{ text: "![p](@view:hotels)", ts: 4, atStep: 2, status: "ok" }],
    });
    const [page] = await renderSession(sPage);
    assert.deepEqual(page.fallbacks, [viewNotInSession("hotels")]);
    assert.equal(page.drawnCount, 0);
    assert.ok(!page.text.includes("ALPHA"));
});

// --- row B: no name can shadow an id ---

test("B. no name can shadow an id: names that clean to seven hex are refused as VIEW_NAME_IS_ID on both compile paths, while whitespace inside seven hex is a name; an upper-case id still resolves by id", T, async () => {
    let r;
    for (let i = 0; i < 16 && !r; i++) { const c = rec(2, TPL_A, undefined, RUN, `@tool:${OUT}`, i); if (/[a-f]/.test(idOf(c))) r = c; }
    assert.ok(r, "control: a minted id with a hex letter was found within 16 places");
    const V = idOf(r), V_UP = V.toUpperCase();
    assert.notEqual(V_UP, V);
    assert.equal(isTokenValid(V), true, "control: the minted id is valid");
    // Cleaned, each of these is seven hex: an id's form, never a name, whatever the check character.
    const toId = [V, V_UP, "dead.bee", "**deadbee**", `dead${LRM}bee`, " deadbee ", "--deadbee--", "DEADBEE"];
    for (const raw of toId) {
        assert.deepEqual(viewNameOf(raw), { error: VIEW_NAME_IS_ID }, JSON.stringify(raw));
        assert.equal(isTokenShape(cleanViewName(raw)), true, `${JSON.stringify(raw)} cleans to an id's shape`);
    }
    assert.deepEqual(viewNameOf(1234567), { error: VIEW_NAME_IS_ID });
    // Whitespace inside seven hex becomes "-", so it is a NAME, not an id's form.
    for (const [raw, name] of [["dead bee", "dead-bee"], ["de adbee", "de-adbee"], [`${V.slice(0, 3)} ${V.slice(3)}`, `${V.slice(0, 3)}-${V.slice(3)}`], ["\tdead\nbee ", "dead-bee"]]) {
        assert.deepEqual(viewNameOf(raw), { name }, JSON.stringify(raw));
        assert.equal(isViewRef(name), true, `${name} is a name reference`);
        assert.equal(isTokenShape(name), false, `${name} is not an id's shape`);
    }
    // Tool path: every id-shaped name is refused, quotes none of its spellings, and records no view; the spaced ones
    // are kept as names.
    {
        const { results, steps, hash } = await compiles("tool", "userScripts", [...toId.map((n) => [TPL_A, n]), [TPL_A, "dead bee"]]);
        for (const [i, raw] of toId.entries()) {
            assert.equal(results[i].split("\n")[0], "not compiled, 1 error", raw);
            assert.ok(results[i].includes(VIEW_NAME_IS_ID), raw);
            for (const s of [raw, cleanViewName(raw), V, V_UP]) assert.ok(!results[i].includes(s), `${JSON.stringify(raw)}: the refusal quotes ${JSON.stringify(s)}`);
            assert.equal(steps[i].views, undefined, `${JSON.stringify(raw)}: no record`);
        }
        const spaced = steps[toId.length];
        assert.equal(spaced.views[0].name, "dead-bee", "spaces inside seven hex give a name");
        assert.equal(spaced.views[0].view, viewId({ runHash: hash, seq: spaced.seq, n: spaced.views[0].n }, spaced.views[0].template, spaced.views[0].handle), "the id is not minted from the name");
    }
    // Function path (ml.view.compile in a cell): the same refusals, the number 1234567 included, and the spaced name kept.
    {
        const numJs = (tpl, id) => `return JSON.stringify(await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", { name: 1234567 }))`;
        const { results, steps, hash } = await compiles("function", "userScripts", [...toId.map((n) => [TPL_A, n]), [TPL_A, 1234567, numJs], [TPL_A, `${V.slice(0, 3)} ${V.slice(3)}`]]);
        for (const [i, raw] of toId.entries()) {
            const got = JSON.parse(results[i]);
            assert.deepEqual(got.errors?.map((e) => e.text), [VIEW_NAME_IS_ID], raw);
            assert.equal("view" in got, false, raw);
            for (const s of [raw, cleanViewName(raw), V, V_UP]) assert.ok(!results[i].includes(s), `${JSON.stringify(raw)}: the refusal quotes ${JSON.stringify(s)}`);
            assert.equal(steps[i].views, undefined, `${JSON.stringify(raw)}: no record`);
        }
        const num = JSON.parse(results[toId.length]);
        assert.deepEqual(num.errors?.map((e) => e.text), [VIEW_NAME_IS_ID]);
        assert.ok(!results[toId.length].includes("1234567"));
        assert.equal(steps[toId.length].views, undefined);
        const kept = steps[toId.length + 1];
        assert.equal(kept.views[0].name, `${V.slice(0, 3)}-${V.slice(3)}`, "spaces inside seven hex give a name");
        assert.equal(kept.views[0].view, viewId({ runHash: hash, seq: kept.seq, n: kept.views[0].n }, kept.views[0].template, kept.views[0].handle));
    }
    // Control: an embed of the real seven-hex id in upper case resolves that view by id, and a name of the same text
    // finds nothing in a record that carries no such name.
    assert.equal(findViewRecord([{ step: 2, seq: 2, views: [r] }], RUN, V_UP, 2), r, "an upper-case id resolves to its record");
    assert.equal(findViewRecord([{ step: 2, seq: 2, views: [r] }], RUN, "dead-bee", 2), null, "a name finds no record named nothing");
    const sUp = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), compileStep(2, RUN, [r])],
        answers: [{ text: `![up](@view:${V_UP})`, ts: 4, atStep: 2, status: "ok" }],
    });
    assert.deepEqual((await renderSession(sUp)).map((x) => x.drawn), ["ALPHA"]);
});

// --- row C: a reused name never changes what an earlier message draws ---

test("C. a later view under a reused name does not change what an earlier message draws: each message keeps its own view live, after a reload and in both exports", async () => {
    const r1 = rec(2, TPL_A, "hotels");
    const r2 = rec(4, TPL_B, "hotels", RUN, `@tool:${OUT2}`);
    const s = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), compileStep(2, RUN, [r1]), fetchStep(3, OUT2, { b: "BETA" }), compileStep(4, RUN, [r2])],
        answers: [
            { text: "![first](@view:hotels)", ts: 4, atStep: 2, status: "ok" },
            { text: "![second](@view:hotels)", ts: 8, atStep: 4, status: "ok" },
        ],
    });
    assert.deepEqual((await renderSession(s)).map((x) => x.drawn), ["ALPHA", "BETA"], "live: each message draws the view its name meant then");
    assert.deepEqual((await renderSession(JSON.parse(JSON.stringify(s)))).map((x) => x.drawn), ["ALPHA", "BETA"], "after a reload");
    // The JSON export carries both records, one name, distinct ids, each on its own step.
    const j = JSON.parse(JSON.stringify(sessionToJson(s))).session;
    const named = j.steps.filter((x) => x.views && x.views.length);
    assert.deepEqual(named.map((x) => x.views[0].name), ["hotels", "hotels"]);
    assert.notEqual(named[0].views[0].view, named[1].views[0].view);
    assert.equal(named[0].views[0].view, r1.view);
    assert.equal(named[1].views[0].view, r2.view);
    // The Markdown export resolves each message by its own atStep: with one answer, that answer's output appears one
    // more time than the other's; with both, each appears equally.
    const mdBoth = serializeSession(s).md;
    const mdFirst = serializeSession({ ...s, answers: [s.answers[0]] }).md;
    const mdSecond = serializeSession({ ...s, answers: [s.answers[1]] }).md;
    assert.ok(!mdBoth.includes(viewNotInSession("hotels")), "both names resolve in the export");
    assert.ok(count(mdBoth, "ALPHA") === count(mdBoth, "BETA") && count(mdBoth, "ALPHA") >= 1, "both messages export their own output");
    assert.ok(count(mdFirst, "ALPHA") > count(mdFirst, "BETA"), "the first message alone resolves to the first view");
    assert.ok(count(mdSecond, "BETA") > count(mdSecond, "ALPHA"), "the second message alone resolves to the second view");
    // A message written before the second compile still draws the first view, never the later one.
    const early = { ...s, answers: [{ ...s.answers[1], atStep: 2 }] };
    assert.deepEqual((await renderSession(early)).map((x) => x.drawn), ["ALPHA"]);
});

// --- row D: a name from page text keeps only a name's characters and is text only ---

test("D. a name computed from page text keeps only a name's characters and is drawn as text only; a getter never runs, and a name past the channel's bound is refused, not cut", T, async () => {
    const cleanEvil = cleanViewName(EVIL);
    const cleanLook = cleanViewName(VALUE.look);
    assert.ok(/^[a-z0-9_-]{1,60}$/.test(cleanEvil), cleanEvil);
    assert.equal(isViewRef(cleanEvil), true, "the cleaned value is a name reference");
    assert.notEqual(cleanLook, "hotels", "the Cyrillic look-alike does not clean to the ASCII name");
    const call = (arg) => (tpl, id) => `const v = await ml.dereference("@tool:${id}"); let ran = 0; const page = JSON.parse(String(v)); const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", ${arg}); return JSON.stringify({ ran, name: r.name, note: r.note, errors: r.errors?.map((e) => e.text), view: r.view });`;
    const HUGEMAX = 10 * 1024 * 1024;
    const hugeJs = (tpl, id) => `try { const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", { name: "a".repeat(${HUGEMAX}) }); return JSON.stringify({ name: r.name }); } catch (e) { return JSON.stringify({ error: String(e.message || e) }); }`;
    const capJs = (tpl, id) => `const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", { name: "hotels" + " ".repeat(${ISO_VIEW_TEMPLATE_MAX - 6}) }); return JSON.stringify({ name: r.name });`;
    const { results, steps } = await compiles("function", "userScripts", [
        [TPL_A, "", call("{ name: page.evil }")],
        [TPL_A, "", call("{ name: page.look }")],
        [TPL_A, "", call("{ name: page.cyr }")],
        [TPL_A, "", call("{ get name() { ran++; return 'x'; } }")],
        [TPL_A, "", call("{ name: { toString() { ran++; return 'x'; } } }")],
        [TPL_A, "", hugeJs],
        [TPL_A, "", capJs],
    ]);
    const got = results.map((r) => JSON.parse(r));
    assert.equal(got[0].name, cleanEvil, "markup, controls, direction and zero-width characters are dropped, and the look-alike with them");
    assert.equal(got[0].ran, 0);
    assert.equal(steps[0].views[0].name, cleanEvil);
    assert.match(steps[0].views[0].name, /^[a-z0-9_-]+$/);
    assert.ok(steps[0].views[0].name.length <= VIEW_NAME_MAX);
    assert.ok(!CTRL.test(results[0]), "the compile answer carries no direction or control character");
    assert.ok(!results[0].includes("<b>") && !results[0].includes("**") && !results[0].includes("@view:x"), "the compile answer carries no markup of the written text");
    assert.equal(got[1].name, cleanLook, "the look-alike keeps only its ASCII letters");
    assert.notEqual(got[1].name, "hotels");
    assert.equal(steps[1].views[0].name, cleanLook);
    assert.deepEqual(got[2].errors, [VIEW_NAME_EMPTY], "Cyrillic alone has none of a name's characters");
    assert.equal(steps[2].views, undefined);
    assert.deepEqual([got[3].ran, got[3].name], [0, undefined], "a getter on the options object never runs");
    assert.deepEqual([got[4].ran, got[4].errors], [0, [VIEW_NAME_EMPTY]], "a toString never runs");
    assert.deepEqual(got[3].errors, [VIEW_NAME_EMPTY], "a getter without a value is read as no string, never invoked: the unnamed call is refused, not compiled");
    assert.equal("view" in got[3], false);
    assert.equal(steps[3].views, undefined);
    assert.equal(steps[4].views, undefined);
    // 10 MB name: refused at the channel as the fixed sentence (a counted bound, no wall clock), not cut to 60 and kept.
    assert.ok(got[5].error?.includes(ISO_REFUSED.malformed), results[5].slice(0, 200));
    assert.ok(results[5].length < 2000, `the answer is a fixed sentence, not the name: ${results[5].length} chars`);
    assert.equal(steps[5].views, undefined, "a refused name records no view");
    assert.equal(got[6].name, "hotels", "control: a name at the channel's cap crosses whole and cleans to hotels");
    assert.equal(steps[6].views[0].name, "hotels");
});

// --- row E: a name no view holds draws no view and names no output ---

test("E. a reference to a name no view holds draws no view and names no output: the bare form draws the line and no value, the pipe form draws its output plain beside it, and an unrecorded or another run's name draws nothing", async () => {
    const s = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" })],
        answers: [
            { text: "![bare](@view:ghost)\n\n![short](@view:abc123)", ts: 3, atStep: 1, status: "ok" },
            { text: `![pipe](@tool:${OUT} | view:ghost)`, ts: 4, atStep: 1, status: "ok" },
        ],
    });
    const [bare, pipe] = await renderSession(s);
    assert.deepEqual(bare.fallbacks, [viewNotInSession("ghost"), viewNotInSession("abc123")]);
    assert.equal(bare.drawnCount, 0);
    assert.equal(bare.valueCount, 0);
    assert.ok(!bare.text.includes("ALPHA"), "a bare name draws no output value");
    assert.equal(splitAnswer("![bare](@view:ghost)").filter((x) => x.kind === "token").length, 1);
    assert.equal(tokenIdsIn("![bare](@view:ghost)").size, 0, "a bare name names no tool id");
    assert.deepEqual(pipe.fallbacks, [viewNotInSession("ghost")]);
    assert.equal(pipe.drawnCount, 0);
    assert.equal(pipe.valueCount, 0);
    assert.ok(pipe.text.includes("ALPHA"), "the pipe form draws its output plain beside the line");
    // A name held only by another run: the resolver finds nothing, and the sidebar draws the line with no value.
    const rOther = rec(2, TPL_A, "hotels", RUN2, `@tool:${OUT_OTHER}`);
    assert.equal(findViewRecord([{ step: 2, seq: 2, views: [rOther] }], RUN, "hotels", 2), null, "another run's record is not this session's");
    const sOther = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), { ...compileStep(2, RUN, [rOther]) }],
        answers: [{ text: "![x](@view:hotels)", ts: 3, atStep: 2, status: "ok" }],
    });
    const [other] = await renderSession(sOther);
    assert.deepEqual(other.fallbacks, [viewNotInSession("hotels")], "a carried record minted under another run resolves nothing");
    assert.equal(other.drawnCount, 0);
    assert.ok(!other.text.includes("ALPHA"));
    // A view whose name the scrub changed is unrecorded: its step holds no record, so the name draws the line, no view.
    const sUnrecorded = session({
        steps: [fetchStep(1, OUT, { a: "ALPHA" }), { step: 2, seq: 2, tool: "compile_view", token: toolToken(RUN, 2), result: "compiled" }],
        answers: [{ text: "![x](@view:hotels)\n\n![y](@tool:OUT | view:hotels)".replace("OUT", OUT), ts: 3, atStep: 2, status: "ok" }],
    });
    const [unrecorded] = await renderSession(sUnrecorded);
    assert.deepEqual(unrecorded.fallbacks, [viewNotInSession("hotels"), viewNotInSession("hotels")]);
    assert.equal(unrecorded.drawnCount, 0);
    assert.equal(unrecorded.valueCount, 0);
});

// --- row F: a name the secret scrub would change is not kept, and the view is unrecorded ---

/** Made-up registered values, each with the name a call writes: the first three are altered by cleaning into text the
 *  registry no longer knows; the last is a registered value only once cleaned. */
const HELD = [
    ["its case", "Orchid-Lantern-4471", "Orchid-Lantern-4471"],
    ["a dropped character", "orchid.meridian.4471", "orchid.meridian.4471"],
    ["the cut", `quartz-${"lantern-meridian-".repeat(4)}4471`, `quartz-${"lantern-meridian-".repeat(4)}4471`],
    ["past what the cleaning reads", "orchid-lantern-meridian-4471", `${" ".repeat(4078)}orchid-lantern-meridian-4471`],
    ["registered as cleaned", "velvet-harbor-4471", "Velvet Harbor 4471"],
];

test("F. a name the secret scrub would change, written or cleaned, is not kept and its view is unrecorded on both paths; a scrub missing or unable to read the secrets says the same fixed line", T, async () => {
    for (const [path, how] of [["tool", "userScripts"], ["function", "userScripts"], ["function", "cdp"]]) {
        const js = (written) => (tpl, id) => `const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", { name: ${JSON.stringify(written.slice(0, 5))} + ${JSON.stringify(written.slice(5))} }); return JSON.stringify({ named: "name" in r, note: r.note, compiled: !!r.view, all: r });`;
        const reg = HELD.map(([, value], k) => ({ name: `R${k}`, value }));
        const { results, steps, hash } = await compiles(path, how, [...HELD.map(([, , written]) => [TPL_A, written, js(written)]), [TPL_A, "plain", js("plain")]], VALUE,
            { onBg: (bg) => bg.setLocal({ ml_secret_registry: reg }) });
        // The call's own arguments are a stated limit (they stay as the model wrote them); the exports below carry none.
        const s = session({ hash, steps: steps.map(({ arguments: _a, renderIn: _r, ...st }) => ({ ...st, arguments: {} })) });
        const exports = [JSON.stringify(sessionToJson(s)), serializeSession(s).md];
        for (const [i, [why, , written]] of HELD.entries()) {
            const clean = cleanViewName(written);
            assert.ok(clean.length > 0, why);
            if (path === "tool") {
                assert.match(results[i], /^compiled @view:/, `${why}: the view still compiles`);
                assert.doesNotMatch(results[i], /^name /m, `${why}: no name line`);
                assert.equal(results[i].split("\n")[1], VIEW_NAME_NOT_KEPT, `${why}: the fixed line`);
            } else {
                const got = JSON.parse(results[i]);
                assert.equal(got.named, false, `${why}: no name field`);
                assert.equal(got.note, VIEW_NAME_NOT_KEPT, `${why}: the fixed line`);
                assert.equal(got.compiled, true, `${why}: the view still compiles`);
            }
            for (const form of [clean, written]) assert.ok(!results[i].includes(form), `${why}: the answer carries no form of the name`);
            assert.equal(steps[i].views, undefined, `${why}: the record`);
            for (const e of exports) {
                for (const form of [clean, written, HELD[i][1]]) assert.ok(!e.includes(form), `${why}: an export carries ${JSON.stringify(form)}`);
            }
            const { arguments: _a, renderIn: _r, ...other } = steps[i];
            const otherJson = JSON.stringify(other);
            for (const form of [clean, written, HELD[i][1]]) assert.ok(!otherJson.includes(form), `${why}: a step field other than arguments/renderIn carries ${JSON.stringify(form)}`);
        }
        const good = steps[HELD.length];
        assert.equal(good.views[0].name, "plain", "positive control: a name with no registered value is kept");
        assert.ok(!results[HELD.length].includes(VIEW_NAME_NOT_KEPT), "and its answer has no such line");
        // No view is drawn by a name the compile did not keep: an answer embedding the cleaned name draws the line.
        const sDraw = session({
            steps: steps.map(({ arguments: _a, renderIn: _r, ...st }) => ({ ...st, arguments: {} })),
            answers: [{ text: `![x](@view:${cleanViewName(HELD[0][2])})`, ts: 9, atStep: 99, status: "ok" }],
        });
        const [drawn] = await renderSession(sDraw);
        assert.equal(drawn.drawnCount, 0, `${path} on ${how}: no view drawn by the unkept name`);
        assert.deepEqual(drawn.fallbacks, [viewNotInSession(cleanViewName(HELD[0][2]))]);
    }
    // The scrub missing, or one that cannot read the secrets: the same fixed line, no name kept, the view unrecorded.
    const value = { id: OUT, kind: "json", tool: "fetch_url", out: JSON.stringify({ a: "ALPHA" }) };
    const base = { pointer: () => value, readStored: async () => { throw new Error("nothing stored"); }, forms: async () => [] };
    const at = (scrub) => compileView(TPL_A, `@tool:${OUT}`, { runHash: RUN, seq: 1, n: 0 }, { ...base, ...(scrub ? { scrub } : {}) }, "hotels");
    const ok = await at(async () => ({ changed: false }));
    assert.equal(ok.name, "hotels", "positive control");
    const unreadable = async () => ({ changed: true, failed: true });
    for (const [label, r] of [["missing scrub", await at()], ["unreadable scrub", await at(unreadable)]]) {
        assert.ok(r.view, label);
        assert.equal("name" in r, false, label);
        assert.equal(r.note, VIEW_NAME_NOT_KEPT, label);
        assert.equal(compileAnswerText(r).split("\n")[1], VIEW_NAME_NOT_KEPT, label);
        // viewRecordOf requires a scrub (calling it without one throws, it does not answer null), so an unchanged scrub is
        // passed: the record is still refused because the compile kept no name.
        assert.equal(await viewRecordOf(r, TPL_A, `@tool:${OUT}`, 0, async () => ({ changed: false }), "hotels"), null, `${label}: the view is unrecorded`);
    }
    // An unreadable scrub also leaves a plain template unrecorded (fail closed).
    const plainNoScrub = await compileView(TPL_A, `@tool:${OUT}`, { runHash: RUN, seq: 1, n: 0 }, base);
    assert.ok(plainNoScrub.view);
    assert.equal(await viewRecordOf(plainNoScrub, TPL_A, `@tool:${OUT}`, 0, unreadable), null, "an unreadable scrub records no view");
});

// --- row G: refusals never quote the name ---

test("G. refusals never quote the name: VIEW_NAME_IS_ID and VIEW_NAME_EMPTY on both paths carry neither the written nor the cleaned spelling of a hostile name", T, async () => {
    let r;
    for (let i = 0; i < 16 && !r; i++) { const c = rec(2, TPL_A, undefined, RUN, `@tool:${OUT}`, i); if (/[a-f]/.test(idOf(c))) r = c; }
    assert.ok(r, "control: a minted id with a hex letter was found within 16 places");
    const V = idOf(r), V_UP = V.toUpperCase();
    const cases = [
        { why: "id's form in markup", written: `**${V_UP}**`, clean: V, want: VIEW_NAME_IS_ID },
        { why: "id's form with direction characters", written: `[${V}]${LRM}${RLO}`, clean: V, want: VIEW_NAME_IS_ID },
        { why: "empty after markup and Cyrillic", written: "**](@) <>** отель", clean: "", want: VIEW_NAME_EMPTY },
        { why: "empty after a long hostile string", written: `${"<>[]**".repeat(120)}отель`, clean: "", want: VIEW_NAME_EMPTY },
    ];
    for (const c of cases) {
        assert.equal(cleanViewName(c.written), c.clean, c.why);
        assert.deepEqual(viewNameOf(c.written), { error: c.want }, c.why);
    }
    for (const [path, how] of [["tool", "userScripts"], ["function", "userScripts"]]) {
        const { results, steps } = await compiles(path, how, cases.map(({ written }) => [TPL_A, written]));
        for (const [i, c] of cases.entries()) {
            const res = results[i];
            if (path === "tool") {
                assert.equal(res.split("\n")[0], "not compiled, 1 error", c.why);
                assert.ok(res.includes(c.want), c.why);
                assert.equal(res.split("\n").length, 2, `${c.why}: one error line and nothing else`);
            } else {
                const got = JSON.parse(res);
                assert.deepEqual(got.errors?.map((e) => e.text), [c.want], c.why);
                assert.equal(got.more, 0, c.why);
            }
            assert.ok(res.length < 400, `${c.why}: a fixed sentence, not the name (${res.length} chars)`);
            const quoted = [c.written, c.clean, V, V_UP, ...["отель", "<b>", "**", "@view:x", "@"].filter((x) => c.written.includes(x))].filter((x) => x.length >= 2);
            for (const s of quoted) assert.ok(!res.includes(s), `${c.why}: the refusal on ${path} quotes ${JSON.stringify(s)}`);
            assert.equal(steps[i].views, undefined, `${c.why}: no record`);
        }
    }
});
