// A call Stop landed on while it ran (docs/dev/architecture.md, "Client-side cancel"): its step says so, keeps the lines it
// had printed, masked over the whole text, and shows them apart from what the model was given: panel, group and exports.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stubbed before the imports below

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

after(closeSidebarWorlds);
const SENTENCE = "The run was stopped while this call ran; its result was not waited for.";
const HEADING = "Printed before Stop (not given to the model)";
const STOPPED = "Error: the user cancelled the run while this call was running, so its result was not waited for; it may not have stopped. Stop here and wait for their next instructions — do not retry this call.";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = async (until, n = 400) => { for (let i = 0; i < n && !until(); i++) await wait(5); };

globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), apiKey: "sk-config-key-0123456789" }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const L = await import("../src/agent/agent-loop.ts");
const S = await import("../src/sw/sw-scrub.ts");
const R = await import("../src/sw/sw-secret-registry.ts");
const X = await import("../src/sidebar/export/export.ts");
const J = await import("../src/sidebar/export/export-json.ts");
const { gapNote } = await import("../src/agent/output-clip.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const K = await import("../src/session/result-key.ts");

// --- the loop: what the stopped call's own event carries ---

/** A run of one tool call that prints `chunks`, then is stopped and never answers. */
async function stopped({ chunks = [], keepOutput, atStop, turns, late, stream = true, tool = "slow", opts = {} } = {}) {
    const ctl = new AbortController(), emits = [], messages = [];
    let n = 0, finish;
    const deps = {
        callModel: async () => (turns ?? [{ content: "", tool_calls: [{ id: "c1", name: tool, arguments: {} }] }])[n++] || { content: "done" },
        runTool: (name, args, onStream) => {
            for (const c of chunks) Array.isArray(c) ? onStream?.(...c) : onStream?.(c);
            setTimeout(async () => { await atStop?.(); ctl.abort(); }, 5);
            return new Promise((r) => { finish = r; });
        },
        approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => { m.push({ role: "tool", tool_call_id: call.id, content: result }); messages.push([call.id, result]); },
        emit: (ev) => emits.push(ev),
        ...(keepOutput ? { keepOutput } : {}),
    };
    const out = await L.runAgentLoop("x", { tools: [{ name: tool }], stream, signal: ctl.signal, ...opts }, deps);
    if (late) { finish({ result: "a real answer" }); await wait(20); }
    return { out, emits, messages, done: emits.filter((e) => e.tool && !e.pending && e.result != null) };
}

test("a stopped call's end says so and keeps what it printed, and the model is told only that it was stopped", async () => {
    const { done, messages, out } = await stopped({ chunks: ["SLEEP START\n", "row 1\n"], late: true });
    assert.equal(done.length, 1, "one end: the real answer that came later is dropped");
    assert.equal(done[0].stoppedMidCall, true);
    assert.equal(done[0].streamOutput, "SLEEP START\nrow 1\n");
    assert.equal(done[0].result, STOPPED);
    assert.deepEqual(messages, [["c1", STOPPED]]);
    assert.ok(!JSON.stringify(out.transcript).includes("SLEEP START"), "the transcript the model's side keeps has no printed line");
});

test("a stopped call that printed nothing, or a run that does not stream, is marked and has no lines", async () => {
    for (const o of [{}, { chunks: ["x\n"], stream: false }]) {
        const { done } = await stopped(o);
        assert.equal(done[0].stoppedMidCall, true);
        assert.equal("streamOutput" in done[0], false);
    }
});

test("no lines are kept when the mask answers nothing or throws, and the mark stays", async () => {
    for (const keepOutput of [async () => undefined, async () => { throw new Error("no"); }]) {
        const { done } = await stopped({ chunks: ["line\n"], keepOutput });
        assert.equal(done[0].stoppedMidCall, true);
        assert.equal("streamOutput" in done[0], false);
    }
});

test("a call that ended by itself carries neither the mark nor a copy of its lines", async () => {
    const emits = [];
    let n = 0;
    await L.runAgentLoop("x", { tools: [{ name: "slow" }], stream: true }, {
        callModel: async () => n++ ? { content: "done" } : { content: "", tool_calls: [{ id: "c1", name: "slow", arguments: {} }] },
        runTool: async (_n, _a, onStream) => { onStream?.("line\n"); return { result: "ok" }; },
        approve: async () => true, autoApprove: () => null, buildMessages: () => [], pushAssistant() {}, pushToolResult() {}, emit: (e) => emits.push(e),
    });
    const end = emits.find((e) => e.tool && e.result === "ok");
    assert.equal("stoppedMidCall" in end, false);
    assert.equal("streamOutput" in end, false);
});

test("a stopped call gets no pointer, and a dereference naming the one it would have had finds nothing", async () => {
    const { toolToken } = await import("../src/util.ts");
    const tokenStore = new TokenStore(), opts = { toolTokens: true, runHash: "abcd1234", tokenStore };
    const { done } = await stopped({ chunks: ["SLEEP START\n"], tool: "python_exec", opts });
    assert.equal(done[0].streamOutput, "SLEEP START\n", "control: the lines are on the step");
    assert.equal(done[0].token, undefined);
    assert.equal(tokenStore.size, 0);
    let n = 0; const answers = [];
    await L.runAgentLoop("y", { tools: [{ name: "dereference" }], ...opts, seqBase: 5 }, {
        callModel: async () => n++ ? { content: "done" } : { content: "", tool_calls: [{ id: "d1", name: "dereference", arguments: { token: `@tool:${toolToken("abcd1234", done[0].seq)}` } }] },
        runTool: async () => ({ result: "not reached" }), approve: async () => true, autoApprove: () => null,
        buildMessages: () => [], pushAssistant() {}, pushToolResult: (_m, _c, r) => answers.push(r), emit() {},
    });
    assert.match(answers[0], /MemoryFault: pointer '@tool:\w+' does not exist/);
    assert.ok(!answers[0].includes("SLEEP START"), answers[0]);
});

// --- the mask over the whole of what was printed ---

const VALUE = "hunter2-dbpass-9f31";
const MARK = "[REDACTED:DB]";
const kept = (chunks, atStop) => stopped({ chunks, atStop, tool: "python_exec", keepOutput: (p) => S.forKeptOutput(p) }).then((r) => r.done[0].streamOutput);
/** No run of 6 characters of the value is in the text. */
const clean = (text) => { for (let i = 0; i + 6 <= VALUE.length; i++) assert.ok(!text.includes(VALUE.slice(i, i + 6)), `a part of the value is kept: ${VALUE.slice(i, i + 6)}`); };

test("a value printed in two pieces, and one registered after it was printed, are masked", async () => {
    R._setRegistryForTest([{ name: "DB", value: VALUE }]);
    assert.equal(await kept([`a ${VALUE.slice(0, 7)}`, `${VALUE.slice(7)} b\n`]), `a ${MARK} b\n`);
    R._setRegistryForTest([]);
    assert.equal(await kept([`a ${VALUE} b\n`], () => R._setRegistryForTest([{ name: "DB", value: VALUE }])), `a ${MARK} b\n`);
    R._setRegistryForTest([]);
});

test("a value half printed when Stop landed is held back", async () => {
    R._setRegistryForTest([{ name: "DB", value: VALUE }]);
    const text = await kept([`row 1\npass ${VALUE.slice(0, 12)}`]);
    assert.match(text, /^row 1\npass /);
    clean(text);
    R._setRegistryForTest([]);
});

test("long output is masked again over the whole text: no part of a value is kept wherever it lies, and the first and last lines stay", async () => {
    R._setRegistryForTest([{ name: "DB", value: VALUE }]);
    // One value every 41 characters, on lines and without any: wherever the text is shortened, a value is near.
    for (const sep of ["\n", ""]) for (const shift of [0, 7, 13, 21, 34]) {
        const body = "s".repeat(shift) + Array.from({ length: 900 }, (_, i) => `${String(i).padStart(4, "0")}=${VALUE}${"y".repeat(17)}${sep}`).join("");
        const text = await kept(["FIRST\n", ...body.match(/[\s\S]{1,701}/g), "\nLAST\n"]);
        assert.match(text, /^FIRST\n/); assert.match(text, /\nLAST\n$/);
        assert.match(text, /dropped here/);
        assert.ok(text.length < 20000, `bounded: ${text.length}`);
        clean(text);
    }
    R._setRegistryForTest([]);
});

/** The kept text with the count in its gap line: what is shown and what is counted together are all that was printed. */
const gap = (text) => { const m = /\n*[^\n]*?(\d+) chars dropped here[^\n]*\n*/.exec(text); return { note: gapNote(Number(m[1])).length, dropped: Number(m[1]) }; };
const wholeOf = (text) => { const g = gap(text); return text.length - g.note + g.dropped; };

test("output over the cap keeps the live view's text and its time marks, and its gap line counts every character left out", async () => {
    for (const registry of [[], [{ name: "DB", value: VALUE }]]) {   // a registered value that was never printed changes nothing
        R._setRegistryForTest(registry);
        for (const lines of [Array.from({ length: 60 }, (_, i) => `${i} ${"z".repeat(3000)}\n`), Array.from({ length: 5000 }, (_, i) => `line ${i}\n`)]) {
            const { done: [step] } = await stopped({ chunks: lines, tool: "python_exec", keepOutput: (p) => S.forKeptOutput(p) });
            assert.match(step.streamOutput, /dropped here/);
            assert.ok(step.streamOutput.endsWith(lines.at(-1)));
            assert.equal(wholeOf(step.streamOutput), lines.join("").length);
            // Marks are kept only beside the text the live view showed.
            assert.ok(step.streamMarks?.length > 1, `${step.streamMarks?.length} marks`);
        }
    }
    R._setRegistryForTest([]);
});

test("output a little over the cap keeps the start and the latest lines of what was printed, cut where the live view cut them", async () => {
    // guards: with nothing missing between the two parts, the tail keeps its whole share of the cap
    R._setRegistryForTest([{ name: "DB", value: VALUE }]);
    for (const over of [1, 500, 3000, 6500]) {
        const text = Array.from({ length: 3000 }, (_, i) => `row ${i}\n`).join("").slice(0, 11999 + over) + "\n";   // ends a line: an end that could begin a secret is held back
        const { done: [step], emits } = await stopped({ chunks: [text], tool: "python_exec", keepOutput: (p) => S.forKeptOutput(p) });
        assert.equal(step.streamOutput, emits.find((e) => e.streamOutput != null && !e.result).streamOutput, `${over} over`);
        assert.ok(step.streamOutput.length > 11900, `${over} over: ${step.streamOutput.length} kept`);
        assert.equal(wholeOf(step.streamOutput), text.length);
    }
    // The config's own key in both kept parts, clear of both cuts (one across a cut would move it): the same cuts, and
    // the key masked on the step, since the live view masks registered values only.
    const key = "sk-config-key-0123456789", rows = Array.from({ length: 1500 }, (_, i) => `row ${i}\n`);
    rows.splice(3, 0, `key ${key}\n`); rows.splice(-3, 0, `key ${key}\n`);
    const { done: [step], emits } = await stopped({ chunks: [rows.join("")], tool: "python_exec", keepOutput: (p) => S.forKeptOutput(p) });
    const view = emits.find((e) => e.streamOutput != null && !e.result).streamOutput;
    assert.equal(view.split(key).length, 3, "control: the view holds the key twice");
    assert.match(view, /dropped here/);
    assert.equal(step.streamOutput, view.replaceAll(key, "[API key]"));
    R._setRegistryForTest([]);
});

test("a text the mask changed carries no time marks, whose offsets were the unmasked text's", async () => {
    R._setRegistryForTest([{ name: "DB", value: VALUE }]);
    const marks = async (chunks) => (await stopped({ chunks, tool: "python_exec", keepOutput: (p) => S.forKeptOutput(p) })).done[0];
    const plain = await marks(["one\n", "two\n"]);
    assert.equal(plain.streamMarks.length, 2, "control: an unchanged text keeps them");
    const masked = await marks([`one ${VALUE}\n`, "two\n"]);
    assert.equal(masked.streamOutput, `one ${MARK}\ntwo\n`);
    assert.deepEqual(masked.streamMarks, []);
    R._setRegistryForTest([]);
});

test("output the fan never received is counted as missing, and so are the characters just after it, where a cut value's end could be", async () => {
    const gapOf = (text) => Number(/(\d+) chars dropped here/.exec(text)?.[1]);
    const long = await kept(["FIRST\n", "x".repeat(13000) + "\n", [`cut line\n${"row\n".repeat(2000)}LAST\n`, undefined, 50000]]);
    assert.match(long, /^FIRST\n/); assert.match(long, /\nrow\nLAST\n$/);
    assert.ok(gapOf(long) >= 56000, `${gapOf(long)}`);
    assert.equal(wholeOf(long), 6 + 13001 + 50000 + 9 + 8000 + 5);
    const short = await kept(["FIRST\n", "x".repeat(40000) + "\n", ["cut line\nLAST\n", undefined, 50000]]);
    assert.match(short, /^FIRST\n/); assert.ok(!short.includes("LAST"));
    assert.ok(gapOf(short) >= 50000 + 14, `${gapOf(short)}`);
});

// --- the worker: what still leaves it after Stop ---

const SITE = "https://site.example/page";
/** A worker-hosted run of two clicks; `onCard` answers a card. Returns what the panel was sent. */
async function workerRun({ approve }) {
    let n = 0, hung = 0, cards = 0, release;
    const seen = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" },
        openTabs: [{ id: 3, windowId: 1, active: true, url: SITE, title: "Site" }],
        onFetch: (call) => !call.url.includes("/chat/completions") ? jsonResponse({ data: [{ id: "default-model" }] })
            : ++n === 1 ? jsonResponse({ choices: [{ message: { content: "", tool_calls: ["a", "b"].map((s, i) => ({ id: `c${i + 1}`, type: "function", function: { name: "click", arguments: `{"selector":"#${s}"}` } })) } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] }),
        onTabMessage: (_t, msg) => {
            if (msg?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg?.type === "ML_DEBUG_TO_PAGE") {
                seen.push(msg.event);
                if (msg.event?.awaitingApproval) {
                    cards++;
                    if (approve) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, { tab: { id: 3, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 });
                }
            }
            if (msg?.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.renderOnly || msg.payload?.readonlyTry || msg.payload?.precheck || msg.payload?.finish) return {};
            hung++;
            return new Promise((r) => { release = r; });
        },
    });
    bg.commit?.(3, { documentId: "doc-3", url: SITE });
    const { hash } = await bg.context.__mlStartUserRunForTest(3, { task: "go", surface: "hud", maxSteps: 5 }, { keep: true });
    await settle(() => approve ? hung > 0 : cards > 0);
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { url: "chrome-extension://test/popup.html" });
    await settle(() => seen.some((e) => e.kind === "agent-result"));
    release?.({ result: "a real answer" });
    await wait(60);
    const steps = seen.filter((e) => e.kind === "agent-step" && e.tool);
    return { steps, ends: steps.filter((e) => !e.pending) };
}

test("the worker sends one end for the call Stop landed on, none for the call that never started, and drops the late answer", async () => {
    const { steps, ends } = await workerRun({ approve: true });
    assert.equal(ends.length, 1, JSON.stringify(ends.map((e) => [e.seq, e.result])));
    assert.equal(ends[0].stoppedMidCall, true);
    assert.equal(ends[0].result, STOPPED);
    assert.equal(new Set(steps.map((e) => e.seq)).size, 1, "nothing about the second call");
});

test("a call still waiting for its card when Stop landed ends as cancelled, without the mark", async () => {
    const { ends } = await workerRun({ approve: false });
    assert.equal(ends.length, 1);
    assert.equal(ends[0].approval, "cancelled");
    assert.equal("stoppedMidCall" in ends[0], false);
});

test("a stopped or cancelled end does not reset the turn's result, so the second copy of it is still known as a copy", () => {
    assert.equal(K.resetsResultKey({ kind: "agent-step", tool: "exec", stoppedMidCall: true }), false);
    assert.equal(K.resetsResultKey({ kind: "agent-step", tool: "exec", approval: "cancelled" }), false);
    assert.equal(K.resetsResultKey({ kind: "agent-step", tool: "exec", approval: "user" }), true);
});

// --- the panel ---

const END = { seq: 1, tool: "python_exec", arguments: { code: "time.sleep(40)" }, result: STOPPED, stoppedMidCall: true, streamOutput: "SLEEP START\n", streamMarks: [], approval: "user" };
/** The panel on one stopped run, its result before or after the call's end. */
async function panel(hash, end, resultFirst = false) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "task"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, tool: "python_exec", pending: true, arguments: END.arguments }));
    await w.dispatch(agentStep(hash, 1, { seq: 1, streamOutput: "SLEEP START\n" }));
    const result = { ...agentResult(hash, "", 1), cancelled: true };
    if (resultFirst) await w.dispatch(result);
    if (end) await w.dispatch(agentStep(hash, 1, end));
    if (!resultFirst) await w.dispatch(result);
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const step = (w) => w.shadow.querySelector(".astep.tool");

test("the step is amber, says stopped while folded, and opens on the printed lines and the sentence, in either order of arrival", async () => {
    for (const first of [false, true]) {
        const w = await panel(`stop${first}`, END, first);
        assert.ok(step(w).querySelector(".astep-head .dot.warn"), step(w).querySelector(".astep-head").innerHTML);
        assert.match(step(w).querySelector(".astep-head").textContent, /stopped/);
        assert.doesNotMatch(step(w).textContent, /no output|never finished/);
        if (!step(w).querySelector(".stopped-call")) { step(w).querySelector(".astep-head").click(); await w.tick(); }
        const text = step(w).textContent;
        assert.ok(text.includes(HEADING) && text.includes("SLEEP START") && text.includes(SENTENCE), text);
        assert.ok(!text.includes("the user cancelled the run while"), "what the model read is the raw view's");
    }
});

test("a stopped call that printed nothing shows the sentence and no heading", async () => {
    const { streamOutput, streamMarks, ...bare } = END;
    const w = await panel("bare", bare);
    if (!step(w).querySelector(".stopped-call")) { step(w).querySelector(".astep-head").click(); await w.tick(); }
    assert.ok(step(w).textContent.includes(SENTENCE));
    assert.ok(!step(w).textContent.includes(HEADING));
});

test("UPGRADE: a stopped step stored before the mark existed is drawn as it was, with no claim that it was stopped", async () => {
    const w = await panel("old", null);
    assert.doesNotMatch(step(w).textContent, /was stopped while|Printed before Stop/);
});

test("the dot's tip says the call may still be running, except for a survey, which did end", async () => {
    const { STOPPED_SURVEY } = await import("../src/agent/cut-call.ts");
    for (const [i, result] of [STOPPED, STOPPED_SURVEY].entries()) {
        const w = await panel(`tip${i}`, { ...END, tool: "exec", arguments: { js: "1" }, result });
        const tip = step(w).querySelector(".dot.warn").parentElement.querySelector(".dot-tip-line").textContent;
        assert.match(tip, /You stopped the run while this call was running\./);
        assert.equal(/may still be running/.test(tip), i === 0, tip);
    }
});

test("a group counts a stopped call apart from its failures", async () => {
    const { streakFacts } = await import("../src/sidebar/transcript/step-streak.tsx");
    const f = streakFacts({ tool: "exec", tools: ["exec"], turns: [{ step: 1, tools: [{ step: 1, tool: "exec", result: "1" }, { step: 1, tool: "exec", result: STOPPED, stoppedMidCall: true }, { step: 1, tool: "exec", result: "Error: x" }] }] });
    assert.deepEqual([f.calls, f.failed, f.stopped], [3, 1, 1]);
});

// --- the exports ---

const session = (st) => ({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [], steps: [{ step: 1, localStep: 1, ...st }] });

test("both exports carry the printed lines apart from what the model read", () => {
    const md = X.serializeSession(session(END)).md;
    const html = X.sessionToHtml(session(END), "run").replace(/<[^>]+>/g, "");
    for (const out of [md, html]) {
        const at = [HEADING, "SLEEP START", SENTENCE, "as the model saw it", "the user cancelled the run while"].map((s) => out.indexOf(s));
        assert.ok(at.every((i) => i >= 0) && at.every((v, i) => !i || v > at[i - 1]), JSON.stringify(at));
    }
    const js = JSON.parse(J.serializeSessionJson(session(END)));
    const found = JSON.stringify(js);
    assert.ok(found.includes('"stoppedMidCall":true') && found.includes('"streamOutput":"SLEEP START\\n"'));
});

test("UPGRADE: an old stored step without the mark exports as it did", () => {
    const { stoppedMidCall, result, ...old } = END;
    const md = X.serializeSession(session(old)).md;
    assert.ok(!md.includes(SENTENCE) && !md.includes(HEADING));
});
