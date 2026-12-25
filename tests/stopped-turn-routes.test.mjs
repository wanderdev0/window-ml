// stopped-turn-routes.test.mjs — a call does not start once its turn is stopped, on every route a call takes to the page.
//
// The rule (docs/spec/ASYNC_CALLS.md): the turn's abort is read in the same synchronous step as the send. Each row lands
// the person's Stop in an await between the call's dispatch and that send, and asserts nothing was sent. The worker's own
// routes (python_exec, an isolated exec, fetch_url, ml.sh) are in revoke-ends-tasks.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireCall, wireRun, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";
import { builtinTools } from "../src/tools/tool-registry.ts";

const { aimAnswer, loadBackground, jsonResponse } = createRequire(import.meta.url)("./helpers");
const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));   // out of the vm's realm
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = new URL(SITE.url).origin;
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const LISTS = { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } };
// The Stop is not waited for (its answer may wait for the held call): the held call goes on after this.
const STOP_LANDS_MS = 150;
/** How many timer rounds a counted absence waits after the Stop; its control shows the send comes in far fewer. */
const ROUNDS = 100;
const SCRIPT = "document.title = 'set'; return 'ran'";
const INPUT = /^Input\./;

/** A page answer that is the call itself, not its preview, its precheck, a survey, a geometry read or the turn's finish. */
const isCall = (m) => m?.type === "RUN_TOOL_IN_PAGE" && !!m.payload?.name && !["renderOnly", "precheck", "readonlyTry", "geometry", "finish", "pageRead"].some((k) => m.payload[k]);

/**
 * A person's run whose model makes one call, with an optional Stop.
 * @param call the model's call
 * @param o `at(where, detail)`: whether the Stop lands at this await ("document": the read of the tab's document right
 *   before the send; "answer": the page's answer to the call; "command": a debugger command; "hide": a click's hide;
 *   "geometry": the page's answer to one of the worker's questions; "state": the read of a sleeping tab's state; "attach": the debugger's attach; "later": the model's second request; "permission": a read of the debugger's permission, whose detail is its stack; "read": the document read before a cell's page table is
 *   asked for; "frame": any read of the tab's document, whose detail is the stack it is made from; "select": the page's
 *   answer to an `answer` call's selector);
 *   "tab": a read of the tab, whose detail is its stack;
 *   `config`: settings of the extension; `answer`: what the page answers the call with; `debug(method)`: what a debugger command answers; `table`: a page
 *   table the python_exec cell reads; `during(bg)`: runs while the page holds its answer to the call; `extra`: more options of the harness;
 *   `asleep`: the browser discards the tab while the call is out, until it is reloaded;
 *   `detached`: the python_exec cell detaches, and answers once the person's Stop of its turn has landed (`stop: false`: with no Stop);
 *   `count`: a RegExp over `method expression`; the run is over once {@link ROUNDS} timer rounds have passed since `at`
 *   landed, and `counted` is the round each matching command (or `attach`, `shot`, `rects begin`, `rects end`) came in; `hold: true`: `at` lands with no Stop
 */
async function runCall(call, o = {}) {
    let hash, bg, hit = false, resumed = false;
    const commands = [], sent = [], questions = [], tables = [], documents = [], selected = [];
    let reading = false, reloads = 0, shots = 0, release, round = 0, attaches = 0;
    const counted = [], note = (what) => { if (resumed && o.count?.test(what)) counted.push(round); };
    const released = new Promise((r) => { release = r; });
    const pass = async (where, detail) => {
        if (hit || !o.at?.(where, detail)) return;
        hit = true;
        if (!o.hold) void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...EXT });
        await sleep(STOP_LANDS_MS);
        resumed = true;
        if (o.count) void (async () => { while (round < ROUNDS) { await sleep(0); round++; } })();
    };
    const cell = async (wire, b, msg) => {
        if (o.detached) { void b.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN }); await released; return; }
        if (!o.table) return;
        reading = true;
        await wireCall(b, wire, "table", [o.table]).finally(() => { reading = false; });
    };
    const r = await wireRun(cell, {
        ...o.extra,
        calls: [call], openTabs: [SITE], local: LISTS, configExtra: { autoApproveReadonly: false, ...o.config }, stopped: () => resumed && !o.hold,
        onEvent: (e) => { hash ??= e?.id; },
        beforeModel: async (n, b) => {
            if (n === 1 && o.detached) { if (o.detached.stop !== false) await pass("later"); release(); }
            if (n !== 0) return;
            bg = b;
            const dbg = b.context.chrome.debugger, attach = dbg.attach;
            const perms = b.context.chrome.permissions, contains = perms.contains;
            perms.contains = async (...a) => { if (a[0]?.permissions?.includes("debugger")) await pass("permission", String(new Error().stack)); return contains.apply(perms, a); };
            dbg.attach = async (...a) => { attaches++; note("attach"); await pass("attach"); return attach.apply(dbg, a); };
            const nav = b.context.chrome.webNavigation, getFrame = nav.getFrame;
            nav.getFrame = (...a) => (/againIfHandedOver/.test(String(new Error().stack)) ? pass("document") : reading ? pass("read") : pass("frame", String(new Error().stack))).then(() => getFrame.apply(nav, a));
            const tabs = b.context.chrome.tabs, send = tabs.sendMessage, get = tabs.get, reload = tabs.reload;
            const visible = tabs.captureVisibleTab;
            tabs.captureVisibleTab = async (...a) => { shots++; note("shot"); return visible.apply(tabs, a); };
            tabs.get = async (...a) => { await pass("tab", String(new Error().stack)); return get.apply(tabs, a); };
            if (o.asleep) {
                tabs.get = async (...a) => { const t = await get.apply(tabs, a); if (!sent.length || reloads) return t; await pass("state"); return { ...t, discarded: true, status: "unloaded" }; };
                tabs.reload = async (...a) => { reloads++; return reload.apply(tabs, a); };
            }
            tabs.sendMessage = async (...a) => { if (a[1]?.type === "CLICK_HIDE" && a[1].hidden) await pass("hide"); if (a[1]?.type === "SHOT_RECTS") note(`rects ${a[1].watch}`); return send.apply(tabs, a); };
        },
        onDebuggerCommand: async (method, params) => {
            commands.push([method, params]);
            note(`${method} ${params?.expression ?? ""}`);
            if (method === "Page.captureScreenshot") shots++;
            await pass("command", method);
            return aimAnswer(method, params, { x: 10, y: 20 }) ?? o.debug?.(method);
        },
        pageAnswer: async (msg) => {
            const { geometry, pageRead, answerSelect } = msg.payload ?? {};
            if (geometry) { questions.push(geometry.op); await pass("geometry"); return { result: "", geometry: { seq: geometry.seq, reply: GEOMETRY[geometry.op] ?? null } }; }
            if (answerSelect) { selected.push(answerSelect.selector); await pass("select"); return { result: "", answerSelection: { count: 1, preview: "h1", media: [{ image: "", kind: "element" }] } }; }
            if (pageRead?.kind === "document") { documents.push(pageRead.kind); return { result: "", pageRead: { document: { url: SITE.url, html: "<h1>north</h1>" } } }; }
            if (pageRead) { tables.push(pageRead.src); return { result: "", pageRead: { table: TABLE } }; }
            if (!isCall(msg)) return { result: "" };
            sent.push(msg.payload.name);
            if (o.asleep && !reloads) return new Promise(() => {});   // its document is gone: no answer comes
            await o.during?.(bg);
            await pass("answer");
            return o.answer ?? { result: "ran" };
        },
    });
    if (o.asleep) for (const t0 = Date.now(); !reloads && !resumed && Date.now() - t0 < 10000;) await sleep(20);
    if (o.count) while (resumed && round < ROUNDS) await sleep(0);
    else await sleep(300);
    try {
        return { ...r, sent, commands, questions, tables, documents, selected, reloads, shots, attaches, counted, landed: hit && resumed, inputs: commands.filter(([m]) => INPUT.test(m)).map(([m]) => m), evals: commands.filter(([m, p]) => m === "Runtime.evaluate" && String(p?.expression).includes(SCRIPT)).length };
    } finally { await r.bg.context.__mlCancelAllRunsForTest(); }
}

/** An honest page's answers: a viewport with one field, and a table. */
const GEOMETRY = { mint: { token: "@pt:0000abcd" }, view: { w: 1024, h: 768, dpr: 1, sx: 0, sy: 0 }, target: { rect: { left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 } }, legend: { controls: [], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0 }, crossesText: false };
const TABLE = { label: "t", data: { kind: "rows", columns: ["region"], rows: [["north"]] } };

/** The backend's word that the model reads images. */
const SEES = { respond: (c) => (c.url.endsWith("/api/show") ? new Response(JSON.stringify({ capabilities: ["completion", "tools", "vision"], model_info: {} }), { status: 200, headers: { "content-type": "application/json" } }) : undefined) };

const EXEC = { name: "exec", args: { js: SCRIPT } };
const CLICK = { name: "click", args: { selector: "#cv" } };
const TYPE = { name: "type", args: { selector: "@focus", text: "hi" } };
const TYPE_AT = { name: "type", args: { selector: "#cv", text: "hi" } };

// --- controls: with no Stop, each route sends ---

test("control: with no Stop, a page's answer leads to the debugger's click, type and evaluate", T, async () => {
    assert.ok((await runCall(CLICK, { answer: { cdpClick: { x: 10, y: 20 } } })).inputs.includes("Input.dispatchMouseEvent"));
    assert.ok((await runCall(TYPE, { answer: { cdpType: { text: "hi" } } })).inputs.includes("Input.dispatchKeyEvent"));
    assert.ok((await runCall(EXEC, { answer: { result: "blocked", cdpExec: { source: SCRIPT } } })).evals > 0);
});

// --- the send to the page: every tool the page runs ---

// Read from the registry, so a page tool added there is held to the rule with no edit here; its arguments go in ARGS if it needs any.
const SEL = { selector: "h1" };
const ARGS = { exec: EXEC.args, click: CLICK.args, type: TYPE.args, navigate: { url: `${ORIGIN}/next` }, findByText: { text: "north" }, describeElement: SEL, ancestors: SEL, countMatches: SEL, sampleText: SEL, wait: { ms: 1 } };
/** Page tools the agent loop answers itself (agent-loop.ts, the `meta` capability): they have no send to hold. */
const LOOP_ANSWERS = ["chat_metadata"];
test("a page tool the loop answers itself is never sent to the page", T, async () => {
    for (const name of LOOP_ANSWERS) assert.deepEqual((await runCall({ name, args: {} })).sent, []);
});
for (const { name } of builtinTools().filter((d) => d.realm === "page" && !LOOP_ANSWERS.includes(d.name))) {
    test(`Stop between a ${name} call's dispatch and its send: nothing is sent to the page`, T, async () => {
        const call = { name, args: ARGS[name] ?? {} };
        assert.deepEqual((await runCall(call)).sent, [name], "control: with no Stop it is sent");
        const run = await runCall(call, { at: (w) => w === "document" });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.deepEqual(run.sent, []);
    });
}

// --- the debugger: a click, a type and a strict page's exec ---

const DEBUGGER = [
    ["click", CLICK, { cdpClick: { x: 10, y: 20 } }, [["while the page answers", "answer"], ["while the extension's UI hides", "hide"]]],
    ["type", TYPE, { cdpType: { text: "hi" } }, [["while the page answers", "answer"]]],
    ["type at a point", TYPE_AT, { cdpType: { x: 10, y: 20, text: "hi" } }, [["while the page answers", "answer"], ["while the extension's UI hides for the focusing click", "hide"]]],
];
for (const [what, call, answer, moments] of DEBUGGER) for (const [when, at] of moments) {
    test(`Stop ${when}, before a debugger ${what}: no input is dispatched`, T, async () => {
        const run = await runCall(call, { answer, at: (w) => w === at });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.deepEqual(run.inputs, []);
    });
}
test("Stop between a debugger type's focusing click and its keys: no key is dispatched", T, async () => {
    let clicks = 0;
    const run = await runCall(TYPE_AT, { answer: { cdpType: { x: 10, y: 20, text: "hi" } }, at: (w, m) => w === "command" && m === "Input.dispatchMouseEvent" && ++clicks === 3 });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.ok(!run.inputs.includes("Input.dispatchKeyEvent"));
});
/** The input events sent, as `type key` / `type`, and those whose press has no release after it. */
const events = (run) => run.commands.filter(([m]) => INPUT.test(m)).map(([, p]) => (p.key === undefined ? p.type : `${p.type} ${p.key}`));
const PRESS = { mousePressed: "mouseReleased", keyDown: "keyUp", rawKeyDown: "keyUp" };
const unreleased = (list) => list.filter((e, i) => { const [t, k] = e.split(" "); return PRESS[t] && !list.slice(i + 1).includes(k === undefined ? PRESS[t] : `${PRESS[t]} ${k}`); });
test("Stop in the middle of a debugger type: each key pressed is released, and no further character is sent", T, async () => {
    const answer = { cdpType: { text: "hi" } };
    const whole = events(await runCall(TYPE, { answer }));
    assert.deepEqual(whole.map((e) => e.split(" ")[1]).filter((k, i, l) => k !== l[i - 1]), ["h", "i"], "control: with no Stop both characters are sent");
    const run = await runCall(TYPE, { answer, at: (w, m) => w === "command" && m === "Input.dispatchKeyEvent" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(unreleased(events(run)), []);
    assert.deepEqual(events(run), whole.filter((e) => e.endsWith(" h")));
});
for (const [when, nth] of [["at a debugger type's press of Shift", 1], ["in the middle of a debugger type's held Shift", 2]]) test(`Stop ${when}: what was pressed is released, and nothing follows`, T, async () => {
    const answer = { cdpType: { text: "AB" } };
    let keys = 0;
    const run = await runCall({ name: "type", args: { selector: "@focus", text: "AB" } }, { answer, at: (w, m) => w === "command" && m === "Input.dispatchKeyEvent" && ++keys === nth });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(unreleased(events(run)), []);
    assert.ok(events(run).includes("keyUp Shift"), `control: Shift was pressed (${events(run)})`);
    assert.equal(events(run).filter((e) => e.endsWith(" B")).length, 0, String(events(run)));
});
for (const [when, nth, sent] of [["at a debugger click's move", 1, ["mouseMoved"]], ["at a debugger click's press", 2, ["mouseMoved", "mousePressed", "mouseReleased"]]]) {
    test(`Stop ${when}: ${nth === 1 ? "nothing is pressed" : "the press is released"}`, T, async () => {
        let n = 0;
        const run = await runCall(CLICK, { answer: { cdpClick: { x: 10, y: 20 } }, at: (w, m) => w === "command" && m === "Input.dispatchMouseEvent" && ++n === nth });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.deepEqual(events(run), sent);
    });
}
for (const [when, at] of [["while the page answers", (w) => w === "answer"], ["while the page's main world is looked up", (w, m) => w === "command" && m === "Page.getFrameTree"]]) {
    test(`Stop ${when}, before a debugger exec: the script is not evaluated`, T, async () => {
        const run = await runCall(EXEC, { answer: { result: "blocked", cdpExec: { source: SCRIPT } }, at });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.equal(run.evals, 0);
    });
}

// --- the debugger's setup: no attach after a Stop, and no evaluate after a setup it landed in ---

/** An exec that runs in the extension's own world, through the debugger. */
const ISOLATED = { name: "exec", args: { js: "return ml.current ? 'ran' : 'none'" } };
const worldPage = (method) => ({ "Page.getFrameTree": { frameTree: { frame: { id: "top" } } }, "Page.createIsolatedWorld": { executionContextId: 5 } })[method];
for (const method of ["Runtime.enable", "Page.getFrameTree", "Page.createIsolatedWorld"]) {
    test(`Stop at ${method}, during an isolated exec's setup: the script is not evaluated`, T, async () => {
        const o = { debug: worldPage, count: /^Runtime\.evaluate .*__mlIsoStarted/s, at: (w, m) => w === "command" && m === method };
        const whole = await runCall(ISOLATED, { ...o, hold: true });
        assert.ok(whole.counted[0] < ROUNDS / 4, `control: held there with no Stop, it is evaluated soon after (${whole.counted})`);
        const run = await runCall(ISOLATED, o);
        assert.ok(run.landed, "control: the Stop landed there");
        assert.deepEqual(run.counted, []);
    });
}
for (const [what, call, o] of [
    ["a click", CLICK, { answer: { cdpClick: { x: 10, y: 20 } } }], ["a type", TYPE, { answer: { cdpType: { text: "hi" } } }],
    ["a strict page's exec", EXEC, { answer: { result: "blocked", cdpExec: { source: SCRIPT } } }], ["an isolated exec", ISOLATED, { debug: worldPage }],
    ["a describe inside a sealed shadow root", { name: "describeElement", args: { selector: "#host >>> button" } }, { answer: { result: "sealed", cdpShadowResolve: { selector: "#host >>> button" } } }],
    ["a look", { name: "look", args: { selector: "h1" } }, { extra: SEES }],
    ["a rendered fetch's own tab", { name: "fetch_url", args: { url: "https://data.example/report", credentials: true, rendered: true } }, {}],
]) test(`Stop right before the debugger attaches for ${what}: it is not attached`, T, async () => {
    const all = { ...o, count: /^attach$/, at: (w, stack) => w === "permission" && stack.includes("ensureDebuggerAttached") };
    const whole = await runCall(call, { ...all, hold: true });
    assert.ok(whole.counted[0] < ROUNDS / 4, `control: held there with no Stop, it attaches soon after (${whole.counted})`);
    const run = await runCall(call, all);
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(run.attaches, 0);
});

// --- a sealed shadow root: the resolve, then the click ---

const SEALED = "#host >>> button";
/** A debugger over a page with one match inside one sealed root. */
const sealedPage = (method) => ({
    "DOM.getDocument": { root: { nodeId: 1 } }, "DOM.querySelectorAll": { nodeIds: [2] },
    "DOM.describeNode": { node: { attributes: [], children: [], shadowRoots: [{ nodeId: 3, backendNodeId: 3 }] } },
    "Page.getFrameTree": { frameTree: { frame: { id: "top" } } }, "Page.createIsolatedWorld": { executionContextId: 5 },
    "DOM.resolveNode": { object: { objectId: "o1" } }, "Runtime.callFunctionOn": { result: { value: { line: "<button>", cx: 10, cy: 20 } } },
})[method];
const resolves = (run) => run.commands.filter(([m]) => m.startsWith("DOM.")).length;

for (const [when, at, resolved] of [["while the page answers", (w) => w === "answer", 0], ["while the debugger resolves the selector", (w, m) => w === "command" && m === "Runtime.callFunctionOn"]]) {
    test(`Stop ${when}, before a click inside a sealed shadow root: no input is dispatched`, T, async () => {
        const o = { answer: { cdpShadowClick: { selector: SEALED, index: 0 } }, debug: sealedPage }, call = { name: "click", args: { selector: SEALED } };
        assert.ok((await runCall(call, o)).inputs.includes("Input.dispatchMouseEvent"), "control: with no Stop it clicks");
        const run = await runCall(call, { ...o, at });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.deepEqual(run.inputs, []);
        if (resolved !== undefined) assert.equal(resolves(run), resolved, "nor is the selector resolved");
    });
}
test("Stop while the page answers, before a describe inside a sealed shadow root: the selector is not resolved", T, async () => {
    const o = { answer: { result: "sealed", cdpShadowResolve: { selector: SEALED } }, debug: sealedPage }, call = { name: "describeElement", args: { selector: SEALED } };
    assert.ok(resolves(await runCall(call, o)) > 0, "control: with no Stop it resolves");
    const run = await runCall(call, { ...o, at: (w) => w === "answer" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(resolves(run), 0);
});
test("Stop at the first command of a describe inside a sealed shadow root: no further lookup, and nothing is run on the node", T, async () => {
    const o = { answer: { result: "sealed", cdpShadowResolve: { selector: SEALED } }, debug: sealedPage }, call = { name: "describeElement", args: { selector: SEALED } };
    const calledOn = (run) => run.commands.filter(([m]) => m === "Runtime.callFunctionOn").length;
    assert.ok(calledOn(await runCall(call, o)) > 0, "control: with no Stop the node is described");
    const run = await runCall(call, { ...o, at: (w, m) => w === "command" && m === "DOM.getDocument" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(resolves(run), 1);
    assert.equal(calledOn(run), 0);
});

test("Stop while the extension's UI hides, before a click inside a sealed shadow root: no input is dispatched", T, async () => {
    const o = { answer: { cdpShadowClick: { selector: SEALED, index: 0 } }, debug: sealedPage }, call = { name: "click", args: { selector: SEALED } };
    assert.ok((await runCall(call, o)).inputs.includes("Input.dispatchMouseEvent"), "control: with no Stop it clicks");
    const run = await runCall(call, { ...o, at: (w) => w === "hide" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(run.inputs, []);
});
test("Stop while the page answers, before a type inside a sealed shadow root: the selector is not resolved", T, async () => {
    const o = { answer: { cdpType: { text: "hi", selector: SEALED, index: 0 } }, debug: sealedPage }, call = { name: "type", args: { selector: SEALED, text: "hi" } };
    const whole = await runCall(call, o);
    assert.ok(resolves(whole) > 0 && whole.inputs.includes("Input.dispatchKeyEvent"), "control: with no Stop it resolves and types");
    const run = await runCall(call, { ...o, at: (w) => w === "answer" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(resolves(run), 0);
    assert.deepEqual(run.inputs, []);
});

// --- a page's own resolve inside a sealed root: no message asks for one ---

test("a page's own resolve inside a sealed shadow root gets nothing with no run, while a run is live and after its Stop", T, async () => {
    const got = {}, control = {};
    const send = async (bg, type) => {
        const before = bg.debuggerCalls.length;
        const { kept, answered } = bg.sendKept({ type, payload: { selector: SEALED } }, { tab: { ...SITE }, url: SITE.url, origin: ORIGIN, frameId: 0, documentId: "doc-7" });
        for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
        return { kept: !!kept, data: kept ? (await answered)?.data : undefined, commands: bg.debuggerCalls.length - before };
    };
    const ask = async (bg, state) => { got[state] = await send(bg, "CDP_SHADOW_RESOLVE"); control[state] = await send(bg, "GET_MODEL"); };
    const alone = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai" }, siteGate: true, openTabs: [SITE], local: LISTS, onFetch: () => jsonResponse({}), onDebuggerCommand: async (m) => sealedPage(m) });
    await ask(alone, "none");
    const live = await runCall({ name: "describeElement", args: SEL }, { debug: sealedPage, during: (bg) => ask(bg, "live") });
    assert.deepEqual(live.sent, ["describeElement"], "control: the run was live");
    const stopped = await runCall({ name: "describeElement", args: SEL }, { debug: sealedPage, at: (w) => w === "answer" });
    assert.ok(stopped.landed, "control: the run was stopped");
    await ask(stopped.bg, "stopped");
    const nothing = { kept: false, data: undefined, commands: 0 };
    assert.deepEqual(got, { none: nothing, live: nothing, stopped: nothing });
    const answered = { kept: true, data: "default-model", commands: 0 };
    assert.deepEqual(control, { none: answered, live: answered, stopped: answered }, "control: a message a page can send is kept and answered, sent the same way");
});

// --- what the worker asks the page for a call it runs itself ---

/** Whether the tab's document is being read from inside this function of the worker. */
const readIn = (fn) => (w, stack) => w === "frame" && stack.includes(fn);
/** `[title, call, what the page does and where the Stop lands, the list of what the page was asked, how many of it may be asked]` */
const ASKED = [
    ["Stop between a verify's questions: the page is asked no more", { name: "click", args: { selector: "h1", verify: true } },
        { answer: { result: "Clicked h1.", verifyRequest: { kind: "area", center: { x: 100, y: 25 } } }, extra: SEES, at: (w) => w === "geometry" }, "questions", 1],
    ["Stop between an answer's selector and its send: the page is not asked for the element", { name: "answer", args: { selector: "h1" } },
        { extra: { answer: true }, at: (w) => w === "frame" }, "selected", 0],
    ["Stop while the page answers an answer's selector: no picture of the element is asked for", { name: "answer", args: { selector: "h1" } },
        { extra: { answer: true }, at: (w) => w === "select" }, "questions", 0],
    ["Stop between a python_exec's image and its first question: the page is not asked", { name: "python_exec", args: { code: "print(1)", image: "h1" } },
        { extra: SEES, at: readIn("workerPythonImage") }, "questions", 0],
    ["Stop between a python_exec's cast and its mint: the page mints no token", { name: "python_exec", args: { code: "return [10, 5]", cast: "pt" } },
        { extra: { pyAnswer: () => ({ ok: true, value: [10, 5], stdout: "" }) }, at: readIn("workerMint") }, "questions", 0],
    ["Stop between a fetch of the page the run is on and its send: the page is not asked for its document", { name: "fetch_url", args: { url: SITE.url, credentials: true, rendered: true } },
        { at: (w) => w === "frame" }, "documents", 0],
];
for (const [title, call, { at, ...o }, list, asked] of ASKED) test(title, T, async () => {
    const whole = await runCall(call, o);
    assert.ok(whole[list].length > asked, `control: with no Stop the page is asked (${whole[list]}; ${whole.toolResults})`);
    const run = await runCall(call, { ...o, at });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(run[list].length, asked, `${run[list]}`);
});

test("Stop between two of a look's questions: the page is asked no more", T, async () => {
    const respond = (c) => (c.url.endsWith("/api/show") ? new Response(JSON.stringify({ capabilities: ["completion", "tools", "vision"], model_info: {} }), { status: 200, headers: { "content-type": "application/json" } }) : undefined);
    const call = { name: "look", args: { selector: "h1" } }, extra = { respond };
    const whole = await runCall(call, { extra });
    assert.ok(whole.questions.length > 1, `control: with no Stop it asks more than once (${whole.questions}; ${whole.toolResults})`);
    const run = await runCall(call, { extra, at: (w) => w === "geometry" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(run.questions.length, 1);
});
test("Stop between a cell's ml.table and its send: the page is not asked for the table", T, async () => {
    const call = { name: "python_exec", args: { code: "print(ml.table('table#t'))" } }, o = { table: "table#t" };
    assert.deepEqual((await runCall(call, o)).tables, ["table#t"], "control: with no Stop it is asked");
    const run = await runCall(call, { ...o, at: (w) => w === "read" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(run.tables, []);
});

// --- a look's picture ---

for (const [when, at] of [["before the extension's UI is asked where it is", readIn("workerShot")], ["while the debugger attaches for the picture", (w) => w === "attach"]]) {
    test(`Stop ${when}: a look takes no picture`, T, async () => {
        const call = { name: "look", args: { selector: "h1" } };
        assert.ok((await runCall(call, { extra: SEES })).shots > 0, "control: with no Stop a picture is taken");
        const run = await runCall(call, { extra: SEES, at });
        assert.ok(run.landed, "control: the Stop landed there");
        assert.equal(run.shots, 0, "neither the debugger's nor the browser's own");
    });
}

for (const [title, count, o] of [
    ["Stop while the browser says whether the tab is showing, with the debugger off: a look takes no picture", /^shot$/, { config: { cdp: false }, at: (w, stack) => w === "tab" && stack.includes("captureOwnTab") }],
    ["Stop before the extension's UI is asked where it is: a look does not ask", /^rects begin$/, { at: readIn("workerShot") }],
]) test(title, T, async () => {
    const call = { name: "look", args: { selector: "h1" } }, all = { ...o, extra: SEES, count };
    const whole = await runCall(call, { ...all, hold: true });
    assert.ok(whole.counted[0] < ROUNDS / 4, `control: held there with no Stop, it comes soon after (${whole.counted})`);
    const run = await runCall(call, all);
    assert.ok(run.landed, "control: the Stop landed there");
    assert.deepEqual(run.counted, []);
});

// --- a tab the browser discarded ---

test("Stop while a sleeping tab's state is read: the tab is not reloaded for the call", T, async () => {
    const call = { name: "countMatches", args: SEL };
    assert.equal((await runCall(call, { asleep: true })).reloads, 1, "control: with no Stop it is reloaded");
    const run = await runCall(call, { asleep: true, at: (w) => w === "state" });
    assert.ok(run.landed, "control: the Stop landed there");
    assert.equal(run.reloads, 0);
});

// --- a detached cell's late result: its task's, which a Stop of the turn does not end ---

test("a detached cell's cast that settles after its turn was stopped still has its token minted", T, async () => {
    const call = { name: "python_exec", args: { code: "return [10, 5]", cast: "pt", expect_ms: 30 } };
    const extra = { pyAnswer: () => ({ ok: true, value: [10, 5], stdout: "" }) };
    assert.deepEqual((await runCall(call, { extra, detached: { stop: false } })).questions, ["mint"], "control: with no Stop it is minted");
    const run = await runCall(call, { extra, detached: {}, at: (w) => w === "later" });
    assert.ok(run.landed, "control: the Stop landed while the cell was out");
    assert.match(String(run.asked[1]?.at(-1)?.content), /t[0-9a-f]{6}/, "control: the call had answered with its task");
    assert.deepEqual(run.questions, ["mint"]);
});
