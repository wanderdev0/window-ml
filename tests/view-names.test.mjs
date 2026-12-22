// view-names.test.mjs — a view's name (docs/spec/PROVENANCE_TEMPLATES.md, "A view's name"): what is kept of one, the two
// refusals, the same record from compile_view and from ml.view.compile, which spellings an answer may write, and which
// view a name means in each message, live, after a reload and in both exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const { h, render } = createRequire(import.meta.url)("preact");
const { runOn } = await import("./isolated-harness.mjs");
const { cleanViewName, viewNameOf, isViewRef, VIEW_NAME_MAX, VIEW_NAME_IS_ID, VIEW_NAME_EMPTY } = await import("../src/view/view-name.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, viewNotInSession } = await import("../src/view/view-embed.ts");
const { splitAnswer, answerWithoutShown } = await import("../src/pointers/answer-tokens.ts");
const { isTokenValid } = await import("../src/pointers/token-id.ts");
const { toolToken } = await import("../src/util.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { compileViewTool } = await import("../src/tools/compile-view-tool.ts");
const { TOOL_DETAILS } = await import("../src/tools/tool-details.ts");
const { AgentRunView } = await import("../src/sidebar/transcript/agent-detail.tsx");

const T = { timeout: 60000 };
const RUN = "a1b2c3d4";
const LRM = String.fromCharCode(0x200e), RLO = String.fromCharCode(0x202e), NUL = String.fromCharCode(0);

// --- what is kept of a name, and what is refused ---

/** A written name, and what the compile answers: the kept name, none, or the refusal. */
const NAMES = [
    ["hotel-list", { name: "hotel-list" }],
    ["Hotel list", { name: "hotel-list" }],
    ["  Hotel\n\t list  ", { name: "hotel-list" }],
    ["HOTEL_LIST2", { name: "hotel_list2" }],
    [`ho${LRM}tel${RLO}${NUL}s`, { name: "hotels" }],
    ["](@tool:x) **b** <b>", { name: "toolx-b-b" }],
    ["--hotels--", { name: "hotels" }],
    ["a".repeat(80), { name: "a".repeat(VIEW_NAME_MAX) }],
    [`${"a".repeat(VIEW_NAME_MAX - 1)} b`, { name: "a".repeat(VIEW_NAME_MAX - 1) }],
    [7, { name: "7" }],
    ["abc123", { name: "abc123" }],
    [undefined, {}], [null, {}], ["", {}], ["  ", {}],
    ["deadbee", { error: VIEW_NAME_IS_ID }], ["DEADBEE", { error: VIEW_NAME_IS_ID }], [" dead\u200ebee ", { error: VIEW_NAME_IS_ID }], [1234567, { error: VIEW_NAME_IS_ID }],
    ["ホテル", { error: VIEW_NAME_EMPTY }], ["---", { error: VIEW_NAME_EMPTY }], [false, { error: VIEW_NAME_EMPTY }], [{ name: "x" }, { error: VIEW_NAME_EMPTY }],
];

test("a name is a-z, 0-9, _ and -: lower-cased, spaces to -, the rest dropped, cut to the cap, trimmed; an id's form in either case and a name with none of them are refused", () => {
    for (const [raw, want] of NAMES) assert.deepEqual(viewNameOf(raw), want, JSON.stringify(raw));
    for (const [raw, want] of NAMES) if (want.name) assert.equal(cleanViewName(want.name), want.name, `cleaning ${JSON.stringify(raw)} twice changes nothing`);
});

test("no model-read string about names has two spaces in a row, and each example is what the compile answers", () => {
    const param = compileViewTool((t) => t).parameters.properties.name.description;
    for (const s of [VIEW_NAME_IS_ID, VIEW_NAME_EMPTY, param, TOOL_DETAILS.compile_view]) assert.doesNotMatch(s, / {2}/);
    for (const s of [param, TOOL_DETAILS.compile_view]) assert.match(s, /hotel-list/);
    assert.deepEqual(viewNameOf("hotel-list"), { name: "hotel-list" });
});

// --- one record from both paths, in a whole run ---

const DATA = "https://data.example/v.json";
const TPL_A = "({ data }) => <Text>{data.a}</Text>", TPL_B = "({ data }) => <Text>{data.b}</Text>";
/** Compile through the tool or through a cell's code: `[template, name][]`, one step each; the answers and the steps. */
async function compiles(path, how, list, value = { a: "ALPHA", b: "BETA", evil: "](@view:x) DEADBEE" }) {
    const steps = [];
    const r = await runOn(how, list.map(([tpl, name, js]) => (path === "tool"
        ? { name: "compile_view", args: (id) => ({ template: tpl, tokens: [`@tool:${id}`], ...(name === undefined ? {} : { name }) }) }
        : { name: "exec", args: (id) => ({ js: js ? js(tpl, id) : `return JSON.stringify(await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}"${name === undefined ? "" : `, { name: ${JSON.stringify(name)} }`}))` }) })), {
        fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: JSON.stringify(value) }, types: { [DATA]: "application/json" },
        onStep: (_bg, e) => { if ((e.tool === "exec" || e.tool === "compile_view") && e.result !== undefined) steps.push(e); },
    });
    return { results: r.results.map((t) => t.split("\n\n(Ran in an isolated world")[0]), steps, hash: r.hash };
}

for (const [path, how] of [["tool", "userScripts"], ["function", "userScripts"], ["function", "cdp"]]) {
    test(`${path} on ${how}: the record carries the cleaned name beside an id minted without it, the answer shows the spelling, and a call with no name is as before`, T, async () => {
        const { results, steps, hash } = await compiles(path, how, [[TPL_A, "Hotel list"], [TPL_B, "HOTEL  LIST"], [TPL_A, undefined]]);
        assert.equal(steps.length, 3);
        for (const [i, s] of steps.entries()) {
            const [rec] = s.views;
            assert.equal(rec.view, viewId({ runHash: hash, seq: s.seq, n: rec.n }, rec.template, rec.handle), "the id is not minted from the name");
            assert.equal(rec.name, i < 2 ? "hotel-list" : undefined);
            assert.equal("name" in rec, i < 2);
            if (path === "tool") {
                const lines = results[i].split("\n");
                assert.equal(lines[0], `compiled ${rec.view} for ${rec.handle}`);
                if (i < 2) assert.equal(lines[1], "name hotel-list, embed it with ![caption](@view:hotel-list)");
                assert.match(lines[i < 2 ? 2 : 1], /^requires /);
            } else assert.equal(JSON.parse(results[i]).name, i < 2 ? "hotel-list" : undefined);
        }
        // Two names that clean alike are one name: the later view is the one it means.
        assert.equal(findViewRecord(steps, hash, "hotel-list").view, steps[1].views[0].view);
        assert.equal(findViewRecord(steps, hash, steps[0].views[0].view.slice(6)).view, steps[0].views[0].view, "the first view's id still names it");
    });

    test(`${path} on ${how}: a refused name is the compile's one error, quotes nothing, and records no view`, T, async () => {
        const { results, steps } = await compiles(path, how, [[TPL_A, "DEADBEE"], [TPL_A, "ホテル"], ["not a template", "DEADBEE"]]);
        const want = [VIEW_NAME_IS_ID, VIEW_NAME_EMPTY, VIEW_NAME_IS_ID];
        for (const [i, r] of results.entries()) {
            if (path === "tool") assert.equal(r.split("\n").length, 2, r); else assert.deepEqual(JSON.parse(r), { errors: [{ line: 0, col: 0, text: want[i] }], more: 0 });
            assert.ok(r.includes(want[i]), r);
            assert.doesNotMatch(r, /deadbee|ホテル/i);
            assert.equal(steps[i].views, undefined);
        }
    });
}

test("a name a cell builds from page text keeps only a name's characters; a getter never runs, and no value but text is a name", T, async () => {
    const call = (arg) => (tpl, id) => `const v = await ml.dereference("@tool:${id}"); let ran = 0; const page = JSON.parse(String(v)).evil; const r = await ml.view.compile(${JSON.stringify(tpl)}, "@tool:${id}", ${arg}); return JSON.stringify({ ran, name: r.name, errors: r.errors?.map((e) => e.text) })`;
    const { results, steps } = await compiles("function", "userScripts", [
        [TPL_A, "", call("{ name: page }")],
        [TPL_A, "", call("{ name: page.slice(-7) }")],
        [TPL_A, "", call("{ get name() { ran++; return 'x'; } }")],
        [TPL_A, "", call("{ name: { toString() { ran++; return 'x'; } } }")],
        [TPL_A, "", call("'hotels'")],
    ]);
    const got = results.map((r) => JSON.parse(r));
    assert.deepEqual(got, [{ ran: 0, name: "viewx-deadbee" }, { ran: 0, errors: [VIEW_NAME_IS_ID] }, { ran: 0, errors: [VIEW_NAME_EMPTY] }, { ran: 0, errors: [VIEW_NAME_EMPTY] }, { ran: 0 }]);
    assert.equal(steps[0].views[0].name, "viewx-deadbee");
});

// --- the grammar: a name where an id may stand ---

test("an embed may write a name in both forms, in any case; the link form, code, spaces, a slot and an id with a wrong check character stay prose", () => {
    const H = toolToken(RUN, 1);
    for (const [md, view] of [["![c](@view:hotel-list)", "hotel-list"], ["![c](@view:Hotel_List)", "Hotel_List"], [`![c](@tool:${H} | view:hotel-list)`, "hotel-list"], ["![c](@view:abc123)", "abc123"]]) {
        const [seg] = splitAnswer(md);
        assert.equal(seg.kind, "token", md);
        assert.equal(seg.view, view);
        assert.equal(answerWithoutShown(md, "", () => null), md, "written back as it was");
    }
    let bad = "abcdef0"; while (isTokenValid(bad)) bad = `abcdef${(parseInt(bad[6], 16) + 1).toString(16)}`;
    for (const md of ["[c](@view:hotel-list)", "`![c](@view:hotel-list)`", "![c](@view:hotel list)", "![c](@view:hotel-list:out)", "![c](@view:hotel-list | raw)", `![c](@view:${bad})`, "![c](@view:DEADBEE)", "![c](@view:---)", `![c](@tool:${H} | view:${bad})`, `![c](@tool:exec | view:hotel-list)`, "[![c](@view:hotel-list)](https://a.example)"])
        assert.ok(splitAnswer(md, () => true).every((s) => s.kind === "prose"), `stays prose: ${md}`);
    assert.equal(isViewRef("hotel-list"), true);
});

test("an id written in upper case is that id on both embed forms: a token, and the record it finds is the id's, never a name's", () => {
    const H = toolToken(RUN, 1);
    // A template whose view's id holds a letter, so that upper case is another spelling.
    let r; for (let i = 0; !r || !/[a-f]/.test(r.view.slice(6)); i++) r = rec(2, `({ data }) => <Text>{data.a} ${i}</Text>`);
    const id = r.view.slice(6), up = id.toUpperCase();
    assert.notEqual(up, id);
    for (const md of [`![c](@view:${up})`, `![c](@tool:${H} | view:${up})`]) {
        const [seg] = splitAnswer(md);
        assert.equal(seg.kind, "token", md);
        assert.equal(findViewRecord([{ step: 2, seq: 2, views: [r] }], RUN, seg.view), r, md);
    }
    assert.equal(findViewRecord([{ step: 2, seq: 2, views: [{ ...rec(2, TPL_A), name: id }] }], RUN, up), null, "a record that names itself by the id's text");
});

// --- which view a name means, in each message ---

const OUT = toolToken(RUN, 1);
const VALUE = { a: "ALPHA", b: "BETA" };
const rec = (seq, template, name, run = RUN) => ({ view: viewId({ runHash: run, seq, n: 0 }, template, `@tool:${OUT}`), template, handle: `@tool:${OUT}`, n: 0, ...(name ? { name } : {}) });
const ECHO = "compiled @view:x for @tool:y\nname hotels, embed it with ![caption](@view:hotels)";
/** A session: a fetch, a view named `hotels` over `a`, an answer, then the same name over `b` and, when `second`, a second answer. */
const session = (second = true) => ({
    hash: RUN, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 9, status: second ? "done" : "pending", task: "t", turns: [],
    config: { system: "s", tools: [], model: "m", think: false, schema: false, toolIds: [], maxTokens: 1, save: false },
    steps: [
        { step: 1, seq: 1, tool: "fetch_url", token: OUT, result: JSON.stringify(VALUE), viewCopy: JSON.stringify(VALUE) },
        { step: 2, seq: 2, tool: "compile_view", token: toolToken(RUN, 2), result: ECHO, views: [rec(2, TPL_A, "hotels")] },
        { step: 3, seq: 3, tool: "compile_view", token: toolToken(RUN, 3), result: ECHO, views: [rec(3, TPL_B, "hotels")] },
    ],
    says: [{ text: "again", ts: 5, atStep: 2 }],
    answers: [{ text: "![first](@view:Hotels)", ts: 4, atStep: 2, status: "ok" }, ...(second ? [{ text: "![second](@view:hotels)", ts: 8, atStep: 3, status: "ok" }] : [])],
    summary: second ? "![second](@view:hotels)" : "![first](@view:Hotels)",
});
/** What each answer of a session draws in the transcript: its copied values, or its fallback line. */
async function drawn(s) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(AgentRunView, { s }), root);
    await new Promise((r) => setTimeout(r, 0));
    const out = [...root.querySelectorAll(".answer-rendered")].map((a) => [...a.querySelectorAll(".view-drawn .view-v, .view-fallback")].map((e) => e.textContent).join("|"));
    render(null, root); root.remove();
    return out;
}

test("a name used again: the earlier message keeps its view and the later one draws the new, live, after a reload, and while the follow-up still runs", async () => {
    assert.deepEqual(await drawn(session()), ["ALPHA", "BETA"]);
    assert.deepEqual(await drawn(JSON.parse(JSON.stringify(session()))), ["ALPHA", "BETA"], "read back from storage");
    assert.deepEqual(await drawn(session(false)), ["ALPHA"], "the follow-up has compiled under the name and has not answered");
});

test("both exports carry the echo line and each record's name, and the Markdown export resolves a name by the message it is in", () => {
    const s = session();
    const j = JSON.parse(JSON.stringify(sessionToJson(s))).session;
    assert.deepEqual(j.steps.filter((x) => x.views).map((x) => [x.result, x.views[0].name]), [[ECHO, "hotels"], [ECHO, "hotels"]]);
    const { md } = serializeSession(s);
    assert.equal(md.split("name hotels, embed it with ![caption](@view:hotels)").length - 1, 2, "the model's own text, twice");
    assert.ok(md.includes("![first](@view:Hotels)"), "the raw answer stays as written");
    assert.doesNotMatch(md, /is not in this session/);
    // Bound to the message: a name first used AFTER an answer means nothing in it.
    const early = { ...s, answers: [{ ...s.answers[0], atStep: 1 }, s.answers[1]] };
    assert.equal(serializeSession(early).md.split(viewNotInSession("Hotels")).length - 1, 1);
});

test("a name resolves in its own session only, through the id check: another run's record, a record whose id it does not mint, and a name no view has find nothing", () => {
    const own = session().steps;
    assert.equal(findViewRecord(own, RUN, "HOTELS").view, own[2].views[0].view, "an upper-case reference resolves");
    assert.equal(findViewRecord(own, "deadbeef", "hotels"), null, "the same steps under another session's hash");
    assert.equal(findViewRecord([{ step: 1, seq: 1, views: [{ ...rec(1, TPL_A, "hotels"), template: TPL_B }] }], RUN, "hotels"), null, "a record that does not mint its id");
    assert.equal(findViewRecord(own, RUN, "hotel"), null, "no fuzzy match");
    assert.equal(findViewRecord([{ step: 1, seq: 1, views: [{ ...rec(1, TPL_A), name: "deadbee" }] }], RUN, "deadbee"), null, "an id's form is never looked up as a name");
    assert.equal(findViewRecord([{ step: 1, seq: 1, views: [{ ...rec(1, TPL_A), name: { toString: () => "hotels" } }] }], RUN, "hotels"), null, "a record's name that is no text");
});

// --- the upgrade: a record saved before names ---

test("UPGRADE: a record with no name draws by its id as it did, and no name finds it", async () => {
    const s = session();
    const r = rec(2, TPL_A);
    s.steps[1].views = [r]; s.steps.length = 2;
    s.answers = [{ text: `![x](@view:${r.view.slice(6)})\n\n![y](@view:hotels)\n\n![z](@view:undefined)`, ts: 4, atStep: 2, status: "ok" }];
    assert.deepEqual(await drawn(s), [`ALPHA|${viewNotInSession("hotels")}|${viewNotInSession("undefined")}`]);
    assert.equal("name" in JSON.parse(JSON.stringify(sessionToJson(s))).session.steps[1].views[0], false);
});
