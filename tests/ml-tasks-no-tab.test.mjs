// ml-tasks-no-tab.test.mjs — `ml.tasks` in a run with no tab: which executor has which call, run rather than read off the code.

// The built worker in node:vm, a run started over the session channel with no tab, the offscreen document played: a
// python_exec cell makes its calls over the real wire, and an approved exec runs in the real JS sandbox engine
// (src/js-sandbox/js-cell.ts), whose `ml` calls go to the same worker. What agent_api_docs says of such a run is held to this.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireCall } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell } = await import("../src/js-sandbox/js-cell.ts");
const { ML_API_DOCS } = await import("../src/api-docs.gen.ts");
const { jsonResponse, loadBackground } = createRequire(import.meta.url)("./helpers");

const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const T = { timeout: 30000 };
const engine = await newQuickJSWASMModuleFromVariant(variant);
async function until(done, ms = 8000) { for (const end = Date.now() + ms; Date.now() < end && !done();) await new Promise((r) => setTimeout(r, 2)); return done(); }

/** One stream of a `peek` answer, as the host sends it. */
const peeked = (text) => ({ size: Buffer.byteLength(text), truncated: false, data: { $bytes: Buffer.from(text).toString("base64") } });
/** One tool of the server's, as OpenWebUI lists it. */
const SERVER_TOOLS = [{ id: "srv1", name: "Search", meta: { description: "" }, specs: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
/**
 * Run a no-tab run whose model makes `steps` in order, every card and ask approved.
 * @param steps each `() => ({ name, args })`, read when the model is asked, so a later call can name an earlier task
 * @param cell what each python_exec cell does over its wire: `(call, nth) => …`
 * @param doneDelayMs how long each `ml.sh` program runs
 * @param config settings laid over the harness's own
 * @returns the tools' results in order, the scripts the sandbox was given, the approvals given (`s…` a step's card, `a…` an ask from
 *   inside one), and the bodies sent to the server's tool
 */
async function noTabRun(steps, cell, { doneDelayMs = 60, config = {} } = {}) {
    const host = fakeNativeHost({ done: () => ({ out: "built\n", err: "", code: 0 }), doneDelayMs, peek: true, peekAnswer: () => ({ stdout: peeked("line 1\n"), stderr: peeked("") }) });
    const left = [...steps], ran = [], sent = [], cards = new Set();
    let results = [], cells = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", shellEnabled: true, shellRoots: ["/w/proj"], ...config },
        onNative: host.onNative,
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (c.url.endsWith("/api/v1/tools/")) return jsonResponse(SERVER_TOOLS);
            if (c.url.endsWith("/tools/id/srv1/execute")) { sent.push(c.body); return jsonResponse({ result: "R" }); }
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            results = (c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
            const step = left.shift()?.();
            return jsonResponse({ choices: [{ message: step ? { content: null, tool_calls: [{ id: `c${left.length}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } : { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            await cell((name, ...args) => wireCall(bg, msg.wire, name, args), cells++);
            return { ok: true, value: "cell ran", stdout: "" };
        },
    });
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_END_RUN") return undefined;
        if (msg?.type !== "JS_RUN") return send(msg, ...rest);
        ran.push(msg.script);
        const ml = async (json) => { const q = JSON.parse(json); return JSON.stringify(await bg.send({ type: "ML_CALL", client: msg.wire.client, run: msg.run, seq: q.seq, call: q.call, args: q.args }, OFFSCREEN)); };
        return JSON.parse(JSON.stringify(await runCell(engine, msg.script, { ml })));
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "agent.start", runtime: "local", task: "watch the build", maxSteps: 20, target: { kind: "detached" } } });
    const started = () => port.messages.find((m) => m.type === "result" && m.id === 1)?.result;
    assert.ok(await until(started), "agent.start is answered");
    assert.equal(started().ok, true, JSON.stringify(started()));
    const hash = started().data.session.hash;
    port.send({ type: "events", sub: 1, hash });
    let id = 100;
    const approve = (key, more) => { if (!cards.has(key)) { cards.add(key); port.send({ type: "cmd", id: ++id, command: { type: "approval.answer", session: { runtime: "local", hash }, decision: "approve", ...more } }); } };
    const watch = setInterval(() => {
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            if (ev?.awaitingApproval) approve(`s${ev.seq}`, { seq: ev.seq });
            for (const a of ev?.asks ?? []) approve(`a${a.id}`, { seq: ev.seq, ask: a.id });
        }
    }, 2);
    try {
        assert.ok(await until(() => !left.length && !bg.context.__mlRunStateForTest().controllers.includes(hash), 20000), `the run ends; results: ${JSON.stringify(results)}`);
    } finally { clearInterval(watch); }
    return { results, ran, cards: [...cards], sent };
}
const py = () => ({ name: "python_exec", args: { code: "ml.tasks.wait(id)" } });
const exec = (js) => ({ name: "exec", args: { js } });

// --- who has which call when there is no tab ---

test("no tab: a read-only script's tail is served by the survey, and never enters the sandbox", T, async () => {
    let id;
    const r = await noTabRun([py, () => exec(`const t = await ml.tasks.tail("${id}"); return [t.id, t.status, t.text].join("|")`)],
        async (call) => { id = (await call("sh.run", ["ls"], { expectMs: 1 })).error?.task; }, { doneDelayMs: 3000 });
    assert.ok(id, "the call detached");
    assert.ok(r.results[1].includes(`${id}|running|`), r.results[1]);
    assert.match(r.results[1], /^line 1$/m);
    assert.deepEqual(r.ran, []);
});

test("no tab: an approved script's wait and cancel read the wire's Absent sentence, in the sandbox's own engine", T, async () => {
    for (const name of ["wait", "cancel"]) {
        const r = await noTabRun([() => exec(`await ml.tasks.${name}("t1a2b3c"); return "reached"`)], () => {});
        assert.equal(r.ran.length, 1, "it ran in the sandbox");
        assert.match(r.results[0], new RegExp(`Absent: ml\\.tasks\\.${name} is not available here: this code has ml\\.`));
        assert.ok(!/reached|ml\.tasks\.(?!wait|cancel)|, ml\.tasks/.test(r.results[0]), r.results[0]);
    }
});

test("no tab: a Python cell's wait and cancel both work", T, async () => {
    const got = {};
    await noTabRun([py, py], async (call, nth) => {
        const id = (await call("sh.run", ["ls"], { expectMs: 1 })).error?.task;
        assert.ok(id, "the call detached");
        got[nth ? "cancel" : "wait"] = await call(nth ? "tasks.cancel" : "tasks.wait", id);
    }, { doneDelayMs: 1500 });
    assert.equal(got.wait.value?.status, "done", JSON.stringify(got));
    assert.match(got.wait.value.text, /built/);
    assert.equal(got.cancel.error, undefined, JSON.stringify(got));
    assert.equal(typeof got.cancel.value.cancelled, "boolean");
});

// --- ml.dynamicTools in an exec, when there is no tab ---

test("no tab: an exec that names ml.dynamicTools answers the same with the switch on and off, and no call of the member asks", T, async () => {
    const run = (functionSurface) => noTabRun([() => exec(`return await ml.dynamicTools.srv1.search({ q: "x" })`)], () => {}, { config: { functionSurface, commanderServerTools: ["srv1"] } });
    const on = await run(true), off = await run(false);
    assert.equal(on.results.length, 1);
    assert.deepEqual(on.results, off.results);
    assert.deepEqual(on.ran, off.ran);
    assert.deepEqual(on.cards.map((c) => c[0]), off.cards.map((c) => c[0]));
    assert.ok(!on.cards.some((c) => c.startsWith("a")), JSON.stringify(on.cards));
    assert.deepEqual([...on.sent, ...off.sent], []);
    assert.match(on.results[0], /^Error/);
});

test("the reference says which of the calls such a run has", () => {
    assert.ok(ML_API_DOCS.replace(/\n\s*\* +/g, " ").includes("In a run with no tab, JavaScript has only `tail`, in a read-only script; `wait` and `cancel` are Python's or the `task` tool's there."));
});
