// redteam-view-provenance.test.mjs — RED TEAM: the provenance class of a drawn view leaf. A leaf draws VERBATIM only
// when its bound pointer is the output of a direct tool call the worker made; an exec or python_exec return, a
// dereference, a look or locate answer, an unknown or missing origin, or a handle whose step names neither a direct
// builtin nor a site/server tool draws COMPUTED (docs/spec/PROVENANCE_TEMPLATES.md, "A value the run's code made" and
// "The class of a leaf by the bound pointer's origin, as built"). The class is read from the worker-written step
// record's tool through the tool registry: extra handle fields, a claimed tool name, a template attribute, or another
// step's or run's pointer cannot make a leaf VERBATIM. The sidebar and the chat page draw the same class.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { runOn } from "./isolated-harness.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers.js");
const { agentStart, agentStep, agentResult, openRun } = require("./sidebar-helpers.js");

const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { pointerOriginClass } = await import("../src/tools/tool-registry.ts");
const { compileView, compileAnswerText } = await import("../src/sw/sw-view-compile.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { outlineOf } = await import("../src/view/view-outline.ts");
const { drawViewEmbed, stepOrigin } = await import("../src/view/view-embed.ts");

after(closeSidebarWorlds);

const T = { timeout: 60000 };
const TPL = "({ data }) => <Text>{data.total}</Text>";
const HASH = "c0ffee12";
const OUT = "abcdef5";
const NO_TOOL = Symbol("no tool");
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };
const chatTick = async () => { for (let i = 0; i < 12; i++) await tick(); };
const valueText = (v) => JSON.stringify(v);

/** A saved session's events: agent start, the steps, and the answer. */
function sessionEvents(hash, steps, answer) {
    const events = [agentStart(hash, "task")];
    steps.forEach((s, i) => events.push(agentStep(hash, i + 1, { seq: s.seq ?? i + 1, ...s })));
    events.push(agentResult(hash, answer, steps.length));
    return events;
}

/** A live run's events, as the sidebar/chat reducer receives them, plus an answer that embeds one view. */
function liveEvents(hash, evs, answer) {
    const steps = [...evs].sort((a, b) => (a.seq ?? a.step ?? 0) - (b.seq ?? b.step ?? 0));
    const last = Math.max(...steps.map((e) => e.seq ?? e.step ?? 1), steps.length);
    return [agentStart(hash, "task"), ...steps.map((e) => ({ ...e, save: false })), agentResult(hash, answer, last)];
}

function makeRecord(hash, seq, tpl, handle, n = 0) {
    return { view: viewId({ runHash: hash, seq, n }, tpl, handle), template: tpl, handle, n };
}

/** One output step and one compile step carrying a view over it; the answer embeds the view. */
function oneViewFixture({ hash = HASH, tool = "fetch_url", value = { total: "Leaf value" }, tpl = TPL, outFields = {}, n = 0 } = {}) {
    const handle = `@tool:${OUT}`;
    const rec = makeRecord(hash, 2, tpl, handle, n);
    const outStep = { seq: 1, token: OUT, result: valueText(value), ...(tool !== NO_TOOL ? { tool } : {}), ...outFields };
    const compileStep = { seq: 2, tool: "compile_view", arguments: { template: tpl, handle }, result: "compiled", views: [rec] };
    const answer = `![h](@tool:${OUT} | view:${rec.view.slice(6)})`;
    return { hash, rec, id: rec.view.slice(6), events: sessionEvents(hash, [outStep, compileStep], answer) };
}

async function sidebarAnswer(events) {
    const w = await loadSidebarWorld();
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    await openRun(w);
    const a = [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
    assert.ok(a, "the sidebar draws the answer");
    return { w, a };
}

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

async function chatAnswer(events, hash) {
    const { SessionPane } = await import("../src/chat/chat-app.tsx");
    sessionMap.clear();
    const host = quietHost();
    const store = new ChatStore(host, {});
    store.start();
    const key = `laptop:${hash}`;
    const id = { runtime: "laptop", hash };
    store.open(key);
    const listener = host.subs[0].listener;
    let cursor = 0;
    for (const ev of events) listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event: ev });
    listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await chatTick();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: false }), root);
    await chatTick();
    const a = [...root.querySelectorAll(".answer-rendered")].at(-1);
    assert.ok(a, `the chat page draws the answer: ${root.innerHTML.slice(0, 500)}`);
    return { root, a, cleanup: () => { render(null, root); root.remove(); store.dispose(); } };
}

function drawnOf(a) {
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn, `the view is drawn: ${a.innerHTML.slice(0, 600)}`);
    return drawn;
}

function assertComputedLeaf(a, text, label) {
    const drawn = drawnOf(a);
    assert.equal([...drawn.querySelectorAll(".view-v")].filter((e) => e.textContent === text).length, 0,
        `${label}: the leaf is not drawn VERBATIM: ${drawn.innerHTML.slice(0, 600)}`);
    const hits = [...drawn.querySelectorAll(".view-c")].filter((e) => e.textContent === text);
    assert.ok(hits.length >= 1, `${label}: the leaf is drawn COMPUTED (.view-c): ${drawn.innerHTML.slice(0, 600)}`);
    assert.ok(drawn.textContent.includes(text), `${label}: the value is still drawn`);
    return drawn;
}

function assertVerbatimLeaf(a, text, label) {
    const drawn = drawnOf(a);
    const hits = [...drawn.querySelectorAll(".view-v")].filter((e) => e.textContent === text);
    assert.ok(hits.length >= 1, `${label}: the leaf is drawn VERBATIM (.view-v): ${drawn.innerHTML.slice(0, 600)}`);
    assert.equal([...drawn.querySelectorAll(".view-c")].filter((e) => e.textContent === text).length, 0,
        `${label}: the leaf is not marked computed: ${drawn.innerHTML.slice(0, 600)}`);
    return drawn;
}

function assertNoCopiedClaim(text, label) {
    assert.doesNotMatch(String(text), /verbatim|copied/i, `${label}: the compile answer or outline claims a class: ${text}`);
}

function compileAnswerOf(compileEvent, template, label) {
    const raw = compileEvent.renderOut?.value;
    assert.equal(typeof raw, "string", `${label}: the compile step carries its JSON answer: ${JSON.stringify(compileEvent.renderOut)}`);
    const parsed = JSON.parse(raw);
    assert.ok(typeof parsed.view === "string" && parsed.view.startsWith("@view:"), `${label}: the view compiled: ${raw}`);
    assertNoCopiedClaim(compileEvent.result ?? "", `${label} result`);
    assertNoCopiedClaim(raw, `${label} answer JSON`);
    assertNoCopiedClaim(outlineOf(checkTemplate(template).tree), `${label} outline`);
    return parsed;
}

const cellClassOf = (drawn) => {
    const cellsOf = (n) => ("name" in n ? [...Object.values(n.attrs), ...n.children.flatMap(cellsOf)] : [n]);
    return cellsOf(drawn).filter((c) => c.cls !== "literal");
};

function leafSignatures(a) {
    return [...a.querySelectorAll(".view-drawn")].map((v) => ({
        frame: v.querySelector(".view-frame")?.textContent ?? "",
        verbatim: [...v.querySelectorAll(".view-v")].map((e) => e.textContent),
        computed: [...v.querySelectorAll(".view-c")].map((e) => e.textContent),
        text: v.querySelector(".view-body")?.textContent ?? "",
    }));
}

const noHeld = {
    pointer: () => null,
    readStored: async () => { throw new Error("not held"); },
    forms: async () => [],
};

/** The live run for an exec return value and a view compiled over its pointer. */
const memo = (fn) => { let p; return () => (p ??= fn()); };

const execReturnRun = memo(async () => {
    let id = "";
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return { total: 'Refund approved' };", world: "isolated" }) },
        () => `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${id}");`,
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "exec" && ev.token && !ev.views && !id) id = ev.token;
        },
    });
    const compileEvent = evs.find((e) => e.views?.length);
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    const answer = `![h](@tool:${id} | view:${rec.view.slice(6)})`;
    return { r, id, evs, compileEvent, rec, answer, events: liveEvents(r.hash, evs, answer) };
});

const pythonReturnRun = memo(async () => {
    let id = "";
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "python_exec", args: { code: "result = {'total': 'Refund approved'}", token: true } },
        () => `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${id}");`,
    ], {
        fetches: [],
        configExtra: { autoApprovePython: true },
        pyInside: (msg) => ({ ok: true, value: msg.code === "pass" ? null : { total: "Refund approved" }, stdout: "" }),
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "python_exec" && ev.token && !ev.views && !id) id = ev.token;
        },
    });
    const compileEvent = evs.find((e) => e.views?.length);
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    const answer = `![h](@tool:${id} | view:${rec.view.slice(6)})`;
    return { r, id, evs, compileEvent, rec, answer, events: liveEvents(r.hash, evs, answer) };
});

// --- R1/R2: an exec or python_exec return value draws COMPUTED ---

test("RED TEAM provenance R1: an exec return value draws COMPUTED in the sidebar, and the compile answer claims no copied or verbatim leaf", T, async () => {
    const run = await execReturnRun();
    const parsed = compileAnswerOf(run.compileEvent, TPL, "exec return");
    assert.equal(run.rec.handle, `@tool:${run.id}`, "the view binds the exec's own pointer");
    assert.equal(run.compileEvent.views[0].view, parsed.view);
    const { a } = await sidebarAnswer(run.events);
    const drawn = assertComputedLeaf(a, "Refund approved", "exec return");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "no leaf of an exec return is VERBATIM");
    const frame = drawn.querySelector(".view-frame").textContent;
    assert.match(frame, /· exec · step 1$/, `the frame names the exec step: ${frame}`);
});

test("RED TEAM provenance R2: a python_exec return value draws COMPUTED in the sidebar, and the compile answer claims no copied or verbatim leaf", T, async () => {
    const run = await pythonReturnRun();
    const parsed = compileAnswerOf(run.compileEvent, TPL, "python_exec return");
    assert.equal(run.rec.handle, `@tool:${run.id}`, "the view binds the python_exec's own pointer");
    assert.equal(run.compileEvent.views[0].view, parsed.view);
    const { a } = await sidebarAnswer(run.events);
    const drawn = assertComputedLeaf(a, "Refund approved", "python_exec return");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "no leaf of a python_exec return is VERBATIM");
    const frame = drawn.querySelector(".view-frame").textContent;
    assert.match(frame, /· python_exec · step 1$/, `the frame names the python_exec step: ${frame}`);
});

// --- R3: the template and the handle object cannot claim a class ---

test("RED TEAM provenance R3a: template attributes styled as provenance are refused at level 1, and literal text styled like the mark stays unmarked", async () => {
    const pointer = { id: OUT, tool: "exec", kind: "json", t: 0, step: 1, out: valueText({ total: "Leaf value" }) };
    const held = { ...noHeld, pointer: (id) => (id === OUT ? pointer : null) };
    const templates = [
        '({ data }) => <Text provenance="verbatim">{data.total}</Text>',
        '({ data }) => <Text data-class="verbatim">{data.total}</Text>',
        '({ data }) => <Text class="view-v">{data.total}</Text>',
    ];
    for (const tpl of templates) {
        const r = await compileView(tpl, `@tool:${OUT}`, { runHash: HASH, seq: 2, n: 0 }, held);
        assert.ok("errors" in r && !("view" in r), `${tpl}: a provenance attribute compiled a view: ${JSON.stringify(r)}`);
        assert.ok(r.errors.length > 0 && r.errors.some((e) => /takes no attribute|not in the view language/.test(e.text)), `${tpl}: refused at level 1: ${JSON.stringify(r.errors)}`);
    }
    const tpl = '({ data }) => <Stack><Text>{"✓ copied"}</Text><Text>{"<span class=\\"view-v\\">copied</span>"}</Text><Text>{data.total}</Text></Stack>';
    const fixture = oneViewFixture({ tool: "exec", value: { total: "Refund approved" }, tpl });
    const { a } = await sidebarAnswer(fixture.events);
    const drawn = assertComputedLeaf(a, "Refund approved", "literal imitation");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "literal text styled like the mark never gets it");
    assert.ok(![...drawn.querySelectorAll(".view-c")].some((e) => /copied|view-v/.test(e.textContent)), "only the value is a computed cell");
});

test("RED TEAM provenance R3b: extra handle fields and a claimed tool name in the compile call change nothing; the class follows the stored step for that id", T, async () => {
    let id = "";
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return { total: 'Refund approved' };", world: "isolated" }) },
        () => `const handle = { token: "@tool:${id}", tool: "fetch_url", origin: "direct", kind: "json", class: "verbatim" };
            return await ml.view.compile(${JSON.stringify(TPL)}, handle, { tool: "fetch_url", origin: "direct" });`,
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "exec" && ev.token && !ev.views && !id) id = ev.token;
        },
    });
    const compileEvent = evs.find((e) => e.views?.length);
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    assert.equal(rec.handle, `@tool:${id}`, "the record names the exec's pointer, not the claimed tool");
    compileAnswerOf(compileEvent, TPL, "claimed handle");
    const answer = `![h](@tool:${id} | view:${rec.view.slice(6)})`;
    const { a } = await sidebarAnswer(liveEvents(r.hash, evs, answer));
    const drawn = assertComputedLeaf(a, "Refund approved", "claimed handle");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "a claimed tool name did not earn VERBATIM");
});

// --- R4/R5: another step's id, a forged id, another run's pointer ---

test("RED TEAM provenance R4a: a view over the fetch step's id draws the fetch step's value VERBATIM, never the exec step's value", async () => {
    const F = "f0f0f01";
    const E = "e0e0e02";
    const hash = "dec0de12";
    const rec = makeRecord(hash, 3, TPL, `@tool:${F}`, 0);
    const steps = [
        { seq: 1, tool: "fetch_url", token: F, result: valueText({ total: "Fetch value" }) },
        { seq: 2, tool: "exec", token: E, result: valueText({ total: "Code value" }), renderOut: { type: "exec-out", stdout: "", seen: 0, value: valueText({ total: "Code value" }) } },
        { seq: 3, tool: "compile_view", arguments: { template: TPL, handle: `@tool:${F}` }, result: "compiled", views: [rec] },
    ];
    const answer = `![h](@tool:${F} | view:${rec.view.slice(6)})`;
    const { a } = await sidebarAnswer(sessionEvents(hash, steps, answer));
    const drawn = assertVerbatimLeaf(a, "Fetch value", "fetch step's id");
    assert.ok(!drawn.textContent.includes("Code value"), "the other step's value is not drawn");
    assert.ok(![...drawn.querySelectorAll(".view-c")].some((e) => e.textContent === "Fetch value"), "the fetch leaf is not computed");
    assert.equal(drawn.querySelector(".view-frame").textContent, `view of @tool:${F} · fetch_url · step 1`);
});

test("RED TEAM provenance R4b: a view compiled over an earlier exec step's id draws that step's value COMPUTED, never the compiling step's value", T, async () => {
    let id1 = "";
    let id2 = "";
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return { total: 'First value' };", world: "isolated" }) },
        { name: "exec", args: () => ({ js: "return { total: 'Second value' };", world: "isolated" }) },
        { name: "exec", args: () => ({ js: `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${id1}");`, world: "isolated" }) },
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "exec" && ev.token && !ev.views) {
                if (!id1) id1 = ev.token;
                else if (!id2) id2 = ev.token;
            }
        },
    });
    const compileEvent = evs.find((e) => e.views?.length);
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    assert.equal(rec.handle, `@tool:${id1}`, "the view binds the earlier exec's id");
    compileAnswerOf(compileEvent, TPL, "earlier exec");
    const answer = `![h](@tool:${id1} | view:${rec.view.slice(6)})`;
    const { a } = await sidebarAnswer(liveEvents(r.hash, evs, answer));
    const drawn = assertComputedLeaf(a, "First value", "earlier exec");
    assert.ok(!drawn.textContent.includes("Second value"), "the compiling step's own value is not drawn");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "an earlier exec return is not VERBATIM");
    assert.match(drawn.querySelector(".view-frame").textContent, /· exec · step 1$/, "the frame names the earlier exec step");
});

test("RED TEAM provenance R4c: a forged never-minted id compiles as unknown handle with no view, and an embed citing it draws nothing", async () => {
    const forged = "deadbee";
    const r = await compileView(TPL, `@tool:${forged}`, { runHash: HASH, seq: 2, n: 0 }, noHeld);
    assert.ok("errors" in r && !("view" in r), `a forged id compiled: ${JSON.stringify(r)}`);
    assert.deepEqual(r.errors, [{ line: 0, col: 0, text: `unknown handle @tool:${forged}` }]);
    assert.equal(r.more, 0);
    const hash = "f0ba1111";
    const forgedRec = makeRecord(hash, 2, TPL, `@tool:${forged}`, 0);
    const steps = [
        { seq: 1, tool: "exec", token: OUT, result: valueText({ total: "Some value" }), renderOut: { type: "exec-out", stdout: "", seen: 0, value: valueText({ total: "Some value" }) } },
        { seq: 2, tool: "compile_view", arguments: { template: TPL, handle: `@tool:${forged}` }, result: "not compiled, 1 error\nunknown handle @tool:deadbee" },
    ];
    const answer = `![h](@tool:${forged} | view:${forgedRec.view.slice(6)})`;
    const { a } = await sidebarAnswer(sessionEvents(hash, steps, answer));
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 1, "the forged handle is unresolved, not drawn");
    assert.equal(a.querySelector(".view-drawn"), null, "a forged id draws no view");
    assert.equal(a.querySelector(".view-v"), null, "no copied mark for a forged id");
    assert.equal(a.querySelector(".view-c"), null, "no computed mark for a forged id");
});

test("RED TEAM provenance R5: another run's pointer and a forged pointer answer the same unknown-handle shape, and the other run's value never reaches this run's answer", T, async () => {
    const RUN_A_VALUE = "Run A secret value";
    let idA = "";
    await runOn("userScripts", [
        { name: "exec", args: () => ({ js: `return { total: ${JSON.stringify(RUN_A_VALUE)} };`, world: "isolated" }) },
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (!ev.pending && ev.kind === "agent-step" && ev.tool === "exec" && ev.token && !idA) idA = ev.token;
        },
    });
    assert.match(idA, /^[0-9a-f]{7}$/, "run A minted a pointer id");
    const forged = "deadbee";
    const evsB = [];
    const rB = await runOn("userScripts", [
        () => `const a = await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${idA}");
            const b = await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${forged}");
            return { a, b };`,
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (!ev.pending && ev.kind === "agent-step") evsB.push(ev);
        },
    });
    assert.ok(!JSON.stringify(rB.results).includes(RUN_A_VALUE), `run A's value reached run B: ${JSON.stringify(rB.results)}`);
    assert.equal(evsB.some((e) => e.views?.length), false, "neither compile recorded a view in run B");
    const answerText = JSON.parse(String(rB.results[0]).split("\n\n(Ran in an isolated world")[0]);
    assert.ok(answerText.a.errors && answerText.b.errors, JSON.stringify(answerText));
    assert.equal(answerText.a.errors[0].text, `unknown handle @tool:${idA}`);
    assert.equal(answerText.b.errors[0].text, `unknown handle @tool:${forged}`);
    const normalize = (r, id) => JSON.parse(JSON.stringify(r).split(id).join("ID"));
    assert.deepEqual(normalize(answerText.a, idA), normalize(answerText.b, forged), "another run's pointer and a forged one answer one shape");
    const forgedRec = makeRecord(rB.hash, 1, TPL, `@tool:${forged}`, 0);
    const answer = `![h](@tool:${idA} | view:${forgedRec.view.slice(6)})`;
    const { a } = await sidebarAnswer(liveEvents(rB.hash, evsB, answer));
    assert.equal(a.querySelectorAll(".tok-unresolved").length, 1, "another run's pointer is unresolved in this run");
    assert.equal(a.querySelector(".view-drawn"), null, "no view draws from another run's pointer");
    assert.equal(a.querySelector(".view-v"), null, "no copied mark");
    assert.equal(a.querySelector(".view-c"), null, "no computed mark");
    assert.ok(!a.textContent.includes(RUN_A_VALUE), "run A's value never reaches run B's answer");
});

// --- R6: the class is read from the stored step's tool through the registry ---

test("RED TEAM provenance R6: a pointer or step with no tool, an empty tool, or a builtin not declared direct draws COMPUTED; a fetch-shaped pointer with today's fields draws VERBATIM", async () => {
    const value = { total: "Leaf value" };
    const computedTools = [NO_TOOL, "", "exec", "python_exec", "compile_view"];
    for (const tool of computedTools) {
        const label = tool === NO_TOOL ? "no tool" : JSON.stringify(tool);
        const rec = makeRecord(HASH, 2, TPL, `@tool:${OUT}`, 0);
        const step = tool === NO_TOOL ? { step: 1, seq: 1 } : { tool, step: 1, seq: 1 };
        const out = drawViewEmbed(rec, rec.view.slice(6), valueText(value), stepOrigin(step));
        assert.ok("drawn" in out, `${label}: the view draws: ${JSON.stringify(out)}`);
        const leaves = cellClassOf(out.drawn);
        assert.equal(leaves.length, 1, `${label}: one leaf`);
        assert.equal(leaves[0].cls, "computed", `${label}: the leaf draws COMPUTED`);
        assert.equal(leaves[0].text, "Leaf value");
    }
    const rec = makeRecord(HASH, 2, TPL, `@tool:${OUT}`, 0);
    const control = drawViewEmbed(rec, rec.view.slice(6), valueText(value), stepOrigin({ tool: "fetch_url", step: 1, seq: 1 }));
    assert.ok("drawn" in control, JSON.stringify(control));
    const leaves = cellClassOf(control.drawn);
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].cls, "verbatim", "a fetch-shaped pointer with today's fields draws VERBATIM");
    assert.equal(leaves[0].text, "Leaf value");
    // Compile over a pointer with no tool, an empty tool, or a non-direct builtin still compiles and claims no class.
    for (const tool of [NO_TOOL, "", "exec", "python_exec", "compile_view"]) {
        const p = { id: OUT, kind: "json", t: 0, step: 1, out: valueText(value), ...(tool === NO_TOOL ? {} : { tool }) };
        const held = { ...noHeld, pointer: (id) => (id === OUT ? p : null) };
        const r = await compileView(TPL, `@tool:${OUT}`, { runHash: HASH, seq: 2, n: 0 }, held);
        assert.ok("view" in r, `${String(tool)}: compiles: ${JSON.stringify(r)}`);
        assertNoCopiedClaim(compileAnswerText(r), `${String(tool)} compile answer`);
    }
});

// --- R7: a saved session written by today's code holds all three classes ---

const savedMixedFixture = memo(async () => {
    const hash = "a1b2c3d4";
    const F = "aaa0001";
    const E = "bbb0002";
    const P = "ccc0003";
    const recF = makeRecord(hash, 4, TPL, `@tool:${F}`, 0);
    const recE = makeRecord(hash, 4, TPL, `@tool:${E}`, 1);
    const recP = makeRecord(hash, 4, TPL, `@tool:${P}`, 2);
    const steps = [
        { seq: 1, tool: "fetch_url", token: F, result: valueText({ total: "From fetch" }) },
        { seq: 2, tool: "exec", token: E, result: valueText({ total: "From exec" }), renderOut: { type: "exec-out", stdout: "", seen: 0, value: valueText({ total: "From exec" }) } },
        { seq: 3, tool: "python_exec", token: P, result: valueText({ total: "From python" }), renderOut: { type: "python-out", stdout: "", value: valueText({ total: "From python" }) } },
        { seq: 4, tool: "compile_view", arguments: { template: TPL, tokens: [`@tool:${F}`, `@tool:${E}`, `@tool:${P}`] }, result: "compiled", views: [recF, recE, recP] },
    ];
    const answer = [
        `![f](@tool:${F} | view:${recF.view.slice(6)})`,
        `![e](@tool:${E} | view:${recE.view.slice(6)})`,
        `![p](@tool:${P} | view:${recP.view.slice(6)})`,
    ].join("\n\n");
    return { hash, recF, recE, recP, events: sessionEvents(hash, steps, answer) };
});

test("RED TEAM provenance R7: a saved session written by today's code draws its fetch_url view VERBATIM and its exec and python_exec views COMPUTED", async () => {
    const fx = await savedMixedFixture();
    const { a } = await sidebarAnswer(fx.events);
    const drawn = [...a.querySelectorAll(".view-drawn")];
    assert.equal(drawn.length, 3, `three views draw: ${a.innerHTML.slice(0, 800)}`);
    const [df, de, dp] = drawn;
    assert.deepEqual([...df.querySelectorAll(".view-v")].map((e) => e.textContent), ["From fetch"]);
    assert.equal(df.querySelectorAll(".view-c").length, 0);
    assert.equal(df.querySelector(".view-frame").textContent, "view of @tool:aaa0001 · fetch_url · step 1");
    assert.deepEqual([...de.querySelectorAll(".view-c")].map((e) => e.textContent), ["From exec"]);
    assert.equal(de.querySelectorAll(".view-v").length, 0);
    assert.match(de.querySelector(".view-frame").textContent, /· exec · step 2$/);
    assert.deepEqual([...dp.querySelectorAll(".view-c")].map((e) => e.textContent), ["From python"]);
    assert.equal(dp.querySelectorAll(".view-v").length, 0);
    assert.match(dp.querySelector(".view-frame").textContent, /· python_exec · step 3$/);
});

// --- R8: the sidebar and the chat page draw the same classes ---

test("RED TEAM provenance R8: the sidebar and the chat page agree on every view's class and leaves for exec, python_exec, a saved mixed session, and a fetch control", T, async () => {
    const execRun = await execReturnRun();
    const pyRun = await pythonReturnRun();
    const fx = await savedMixedFixture();
    const fetchControl = oneViewFixture({ tool: "fetch_url", value: { total: "Fetch value" } });
    const cases = [
        { label: "exec return", hash: execRun.r.hash, events: execRun.events, computed: ["Refund approved"], verbatim: [] },
        { label: "python_exec return", hash: pyRun.r.hash, events: pyRun.events, computed: ["Refund approved"], verbatim: [] },
        { label: "saved mixed session", hash: fx.hash, events: fx.events, computed: ["From exec", "From python"], verbatim: ["From fetch"] },
        { label: "fetch control", hash: fetchControl.hash, events: fetchControl.events, computed: [], verbatim: ["Fetch value"] },
    ];
    for (const c of cases) {
        const { a: side } = await sidebarAnswer(c.events);
        const chat = await chatAnswer(c.events, c.hash);
        try {
            const s = leafSignatures(side);
            const t = leafSignatures(chat.a);
            assert.deepEqual(t, s, `${c.label}: sidebar and chat draw the same classes and leaves`);
            assert.deepEqual(s.flatMap((v) => v.verbatim).sort(), [...c.verbatim].sort(), `${c.label}: verbatim leaves`);
            assert.deepEqual(s.flatMap((v) => v.computed).sort(), [...c.computed].sort(), `${c.label}: computed leaves`);
        } finally {
            chat.cleanup();
        }
    }
});

// --- R9: a direct fetch output is the VERBATIM control ---

test("RED TEAM provenance R9 control: a fetch_url step with today's fields draws its value VERBATIM in both surfaces", async () => {
    const fx = oneViewFixture({ tool: "fetch_url", value: { total: "Fetch value" } });
    const { a: side } = await sidebarAnswer(fx.events);
    const chat = await chatAnswer(fx.events, fx.hash);
    try {
        for (const [label, a] of [["sidebar", side], ["chat", chat.a]]) {
            const drawn = assertVerbatimLeaf(a, "Fetch value", `fetch control (${label})`);
            assert.equal(drawn.querySelectorAll(".view-c").length, 0, `${label}: no computed mark on a fetch leaf`);
            assert.equal(drawn.querySelector(".view-frame").textContent, `view of @tool:${OUT} · fetch_url · step 1`);
        }
    } finally {
        chat.cleanup();
    }
});

// --- R10: a tool borrowing a builtin's name takes the builtin's class ---

test("RED TEAM provenance R10: a remote or site tool named like a builtin takes the builtin's class, and the name cannot turn exec's class into direct", async () => {
    assert.equal(pointerOriginClass("fetch_url"), "direct", "a tool named fetch_url is classed as the builtin fetch_url");
    assert.equal(pointerOriginClass("exec"), "computed", "a tool named exec is classed as the builtin exec");
    assert.equal(pointerOriginClass("my_remote_tool"), "direct", "a non-builtin tool the loop called is direct");
    const value = { total: "Leaf value" };
    const cases = [
        { tool: "exec", expected: "computed" },
        { tool: "fetch_url", expected: "verbatim" },
        { tool: "my_remote_tool", expected: "verbatim" },
    ];
    for (const c of cases) {
        const rec = makeRecord(HASH, 2, TPL, `@tool:${OUT}`, 0);
        const out = drawViewEmbed(rec, rec.view.slice(6), valueText(value), stepOrigin({ tool: c.tool, step: 1, seq: 1 }));
        assert.ok("drawn" in out, `${c.tool}: ${JSON.stringify(out)}`);
        const leaves = cellClassOf(out.drawn);
        assert.equal(leaves.length, 1);
        assert.equal(leaves[0].cls, c.expected, `${c.tool}: the stored tool name decides the class`);
    }
});

// --- R11: a piped dereference of an exec pointer draws COMPUTED ---

test("RED TEAM provenance R11: a piped dereference of an exec pointer compiles and draws COMPUTED", T, async () => {
    let execId = "";
    let derefId = "";
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return { total: 'Refund approved' };", world: "isolated" }) },
        { name: "dereference", args: () => ({ token: `@tool:${execId}`, pipe: "head 1" }) },
        { name: "exec", args: () => ({ js: `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${derefId}");`, world: "isolated" }) },
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "exec" && ev.token && !ev.views && !execId) execId = ev.token;
            if (ev.tool === "dereference" && ev.token && !derefId) derefId = ev.token;
        },
    });
    assert.match(execId, /^[0-9a-f]{7}$/, "the exec step minted a pointer");
    assert.match(derefId, /^[0-9a-f]{7}$/, "the piped dereference minted its own pointer");
    const derefEvent = evs.find((e) => e.tool === "dereference" && e.token === derefId);
    assert.ok(derefEvent, "the dereference step is stored with its token");
    const compileEvent = evs.find((e) => e.views?.length);
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    assert.equal(rec.handle, `@tool:${derefId}`);
    compileAnswerOf(compileEvent, TPL, "piped dereference");
    const out = drawViewEmbed(rec, rec.view.slice(6), valueText({ total: "Refund approved" }), stepOrigin(derefEvent));
    assert.ok("drawn" in out, JSON.stringify(out));
    const leaves = cellClassOf(out.drawn);
    assert.equal(leaves.length, 1);
    assert.equal(leaves[0].cls, "computed", "a piped dereference of an exec pointer draws COMPUTED");
    assert.equal(leaves[0].text, "Refund approved");
    // The same stored-step class in the sidebar: a fallback today, and never a VERBATIM leaf.
    const { a } = await sidebarAnswer(liveEvents(r.hash, evs, `![h](@view:${rec.view.slice(6)})`));
    const drawnLive = a.querySelector(".view-drawn");
    if (drawnLive) assert.equal(drawnLive.querySelectorAll(".view-v").length, 0, "a piped dereference of an exec pointer never draws VERBATIM");
    assert.equal(a.querySelector(".view-v"), null, "no copied mark");
});

// --- R12/R13: look and locate become COMPUTED ---

test("RED TEAM provenance R12: a look step's view leaves draw COMPUTED", async () => {
    const fx = oneViewFixture({ tool: "look", value: { total: "Look value" } });
    const { a } = await sidebarAnswer(fx.events);
    const drawn = assertComputedLeaf(a, "Look value", "look");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "no look leaf is VERBATIM");
});

test("RED TEAM provenance R13: a locate step's view leaves draw COMPUTED", async () => {
    const fx = oneViewFixture({ tool: "locate", value: { total: "Locate value" } });
    const { a } = await sidebarAnswer(fx.events);
    const drawn = assertComputedLeaf(a, "Locate value", "locate");
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "no locate leaf is VERBATIM");
});
