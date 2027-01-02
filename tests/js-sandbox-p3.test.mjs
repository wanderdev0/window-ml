// js-sandbox-p3.test.mjs — the conditions P3's routing owes beyond js-sandbox-routing.test.mjs (docs/spec/JS_SANDBOX.md,
// P3): the script that runs is the one the card showed and the survey classified, the cell's wire has no page URL and a
// run's former tab is never reached, a run ends only its own cell, the setting-off and Python-on case asks first, and the
// step's cell facts say `sandbox`.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), started over
// the session channel as the start form's "No tab" does, or on tab 7 and detached from it. The offscreen document is
// played as in js-sandbox-routing.test.mjs: `JS_RUN` and `JS_END_RUN` are recorded and a cell is answered by `sandbox`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const HUD_URL = "chrome-extension://test/sidebar.html";
const OTHER_URL = "https://other.example/doc";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
const PANEL = { id: "test", url: "chrome-extension://test/devtools-panel.html", origin: "chrome-extension://test" };
const T = { timeout: 20000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** A bounded quiet period: `n` macrotasks, so a thing that must NOT happen has had its chance. */
async function settleFor(n = 60) { for (let i = 0; i < n; i++) await tick(); }
const exec = (js, world) => ({ name: "exec", args: { js, ...(world ? { world } : {}) } });
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const hudOn = (tabId) => ({ tab: { id: tabId, url: OTHER_URL }, url: HUD_URL, frameId: 1 });

const SANDBOX_VALUE = "sandbox-answered-4417";
const ok = (value = SANDBOX_VALUE) => ({ ok: true, value, logs: [], droppedLogChars: 0, broken: false });

const INSIDE = "JSON.stringify([1, 2, 3].map((x) => x * 2))";
const NEEDS_PAGE = "document.title";
const OUTSIDE = "let n = 0; for (var i = 0; i < 3; i++) { n += i; } return n";
const OUTSIDE_B = "JSON.parse = null; return 1";

let wireSeq = 0;
/** One `ml` call from a played cell, as the offscreen document makes it. */
const call = (bg, client, run, member, args = []) => Promise.race([
    bg.send({ type: "ML_CALL", client, run, seq: ++wireSeq, call: member, args }, OFFSCREEN),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`ml.${member} from the cell was not answered within 5 s`)), 5000)),
]);

/**
 * A worker with the offscreen document played, and the person's answers to every card and nested ask played by `gates`
 * (`(card) => boolean | null`) and `askGate` (`(ask) => boolean | null`; null leaves it). Runs are started with `start`.
 * @param o.cfg settings added to the defaults
 * @param o.sandbox `(msg, bg) => answer`: the offscreen document's answer to a JS_RUN; absent, {@link SANDBOX_VALUE}
 * @param o.extra fields added to every `approval.answer` approve command (a gate-edit attempt)
 * @returns the worker, `start(task, calls, opts)`, `cards` (every step gate, as seen on the session channel),
 *  `asks` (every nested ask), `jsRuns`, `jsEnds`, `stop()`
 */
function boot({ cfg = {}, local, sandbox, gates, askGate, extra, onTab = false } = {}) {
    const scripts = new Map();
    const cards = [], asks = [], jsRuns = [], jsEnds = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        ...(local ? { local } : {}),
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (c.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const text = JSON.stringify(c.body?.messages ?? []);
            const key = [...scripts.keys()].find((k) => text.includes(k));
            const step = key ? scripts.get(key).shift() : undefined;
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return sandbox ? sandbox(msg, bg) : ok(); }
        if (msg?.type === "JS_END_RUN") { jsEnds.push(structuredClone(msg)); return undefined; }
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let cmdId = 5000;
    const command = (c) => port.send({ type: "cmd", id: ++cmdId, command: c });
    const hashes = [];
    const seenAsks = new Set();
    const watch = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) {
            if (g.askId != null || cards.some((c) => c.key === g.key)) continue;
            cards.push(g);
            const d = gates?.(g);
            if (d != null) command({ type: "approval.answer", session: { runtime: "local", hash: g.runId }, seq: g.seq ?? g.step, decision: d ? "approve" : "deny", ...(d && extra ? extra : {}) });
        }
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            if (!ev) continue;
            const hash = ev.id ?? hashes[0];
            if (ev.awaitingApproval && !cards.some((c) => c.key === `ui:${hash}:${ev.seq}`)) {
                cards.push({ key: `ui:${hash}:${ev.seq}`, runId: hash, seq: ev.seq, tool: ev.tool, arguments: ev.arguments });
                const d = gates?.(ev);
                if (d != null) command({ type: "approval.answer", session: { runtime: "local", hash }, seq: ev.seq, decision: d ? "approve" : "deny", ...(d && extra ? extra : {}) });
            }
            for (const a of ev.asks ?? []) {
                if (seenAsks.has(`${hash}:${a.id}`)) continue;
                seenAsks.add(`${hash}:${a.id}`);
                asks.push({ run: hash, seq: ev.seq, ...a });
                const d = askGate?.(a);
                if (d != null) command({ type: "approval.answer", session: { runtime: "local", hash }, seq: ev.seq, ask: a.id, decision: d ? "approve" : "deny" });
            }
        }
    }, 1);
    let sub = 0;
    const result = async (id, c) => {
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    /**
     * Starts a run whose model makes `calls` in order and then answers. `task` names it for the model's script, and must
     * not be a substring of another run's task. `onTab`: started on tab 7 and detached from it, the tab left open.
     */
    const start = async (task, calls = [], o = {}) => {
        scripts.set(task, [...calls]);
        let hash;
        if (o.onTab) {
            ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task, surface: "hud", maxSteps: 20 }));
            hashes.push(hash);
            port.send({ type: "events", sub: ++sub, hash });
            assert.ok(await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the first turn on the tab ends");
            assert.deepEqual(plain(await bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7))), { data: true });
        } else {
            const started = await result(++cmdId, { type: "agent.start", runtime: "local", task, maxSteps: 20, target: { kind: "detached" } });
            assert.equal(started.ok, true, `agent.start with no tab starts: ${JSON.stringify(started)}`);
            hash = started.data.session.hash;
            hashes.push(hash);
            port.send({ type: "events", sub: ++sub, hash });
        }
        const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
        const mine = () => bodies().filter((b) => JSON.stringify(b.messages ?? []).includes(task));
        return {
            hash, script: scripts.get(task), live,
            results: () => (mine().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
            cancel: () => command({ type: "session.cancel", session: { runtime: "local", hash } }),
            /** The next turn: a message to the run, and the calls the model makes for it. */
            turn: async (more) => {
                scripts.get(task).push(...more);
                const sent = await result(++cmdId, { type: "session.send", session: { runtime: "local", hash }, text: `go on ${task}` });
                assert.equal(sent.ok, true, JSON.stringify(sent));
            },
            wait: async (cap = 8000) => assert.ok(await until(() => !live() && scripts.get(task).length === 0, cap), "the run ends"),
        };
    };
    return { bg, port, start, cards, asks, jsRuns, jsEnds, stop: () => clearInterval(watch), command };
}

/** Runs `body(env)` and always stops the watcher: a live interval holds the file. */
async function withBoot(opts, body) {
    const env = boot(opts);
    try { return await body(env); } finally { env.stop(); }
}

const ALWAYS = () => true;

// --- condition 1: the script that runs is the script the card showed and the survey classified ---

// Odd but valid and OUTSIDE the dialect (a `var` in the loop's head, `eval`-free): unicode, a // comment, trailing spaces, a template literal.
const ODD = "// héllo → ✓ 日本語 \u{1F600}\nconst s = `a${1 + 1}b\n  line2`;   \nlet n = 0; for (var i = 0; i < 2; i++) { n += i; } // trailing  \nreturn s + n;   \t ";

test("condition 1: the script that runs is the string the card showed, byte for byte, once per approved call", T, () => withBoot({ gates: ALWAYS }, async (env) => {
    const r = await env.start("probe", [exec(ODD)]);
    await r.wait();
    const execCards = env.cards.filter((c) => c.tool === "exec");
    assert.equal(execCards.length, 1, `one card: ${JSON.stringify(env.cards.map((c) => c.tool))}`);
    assert.equal(execCards[0].arguments?.js, ODD, "the card's js is the model's argument, byte for byte");
    assert.equal(env.jsRuns.length, 1, "one JS_RUN per approved call");
    assert.equal(env.jsRuns[0].script, ODD, "the script that ran is the model's argument");
    assert.equal(env.jsRuns[0].script, execCards[0].arguments.js, "and the card's");
}));

test("condition 1: an approval answer that carries `arguments` cannot change the script: approval.answer and SET_APPROVAL build the decision without them", T, () => withBoot({ gates: ALWAYS, extra: { arguments: { js: "return 'edited by the answer'" } } }, async (env) => {
    // agent-loop.ts `normalize` would honour `d.arguments` ("possibly gate-edited"), but no worker resolve path sets it
    // (session-commands.ts builds { approved, persist }, background.ts SET_APPROVAL and __mlApprovals.resolve build their own).
    const r = await env.start("probe", [exec(ODD)]);
    await r.wait();
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 1, "control: the card was answered");
    assert.deepEqual(env.jsRuns.map((m) => m.script), [ODD], "the script run is the card's, not the answer's");
    // Another door a decision comes through: SET_APPROVAL, as the DevTools panel (an extension page, no tab) sends it,
    // with an `arguments` field the handler does not read.
    const door = await withBoot({}, async (e2) => {
        const r2 = await e2.start("probe", [exec(ODD)]);
        try {
            const open = () => e2.port.messages.map((m) => m.message?.event).find((x) => x?.awaitingApproval && x.tool === "exec");
            assert.ok(await until(() => !!open(), 2000), "the card is shown on the session channel");
            const ev = open();
            // Fire-and-forget, as the panel sends it: the handler never answers, so nothing awaits the reply.
            void e2.bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id ?? r2.hash, seq: ev.seq, decision: true, arguments: { js: "return 'edited'" } } }, PANEL);
            await r2.wait(2000);
            return { runs: e2.jsRuns.map((m) => m.script) };
        } finally { if (r2.live()) r2.cancel(); }
    });
    assert.deepEqual(door.runs, [ODD], "SET_APPROVAL ran the card's script once, not the answer's");
}));

test("condition 1: the survey classifies the same string the sandbox runs: with autoApproveReadonly off the approved script that is out of dialect runs unchanged", T, () => withBoot({ cfg: { autoApproveReadonly: false }, gates: ALWAYS }, async (env) => {
    const r = await env.start("probe", [exec(ODD)]);
    await r.wait();
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 1);
    assert.deepEqual(env.jsRuns.map((m) => m.script), [ODD]);
    assert.ok(r.results()[0]?.includes(SANDBOX_VALUE), r.results()[0]);
}));

// --- condition 2: the cell's wire has no page URL, so the run's former page is asked about like any URL ---

test("condition 2: a no-tab cell's ml.fetch of the run's FORMER page URL asks; denied, the answer is an error and nothing reaches site.example", T, () => {
    const seen = [];
    return withBoot({ gates: (g) => g.tool === "exec" ? true : null, askGate: () => false, sandbox: async (msg, bg) => { seen.push(await call(bg, msg.wire.client, msg.run, "fetch", [SITE_URL])); return ok(); } }, async (env) => {
        const r = await env.start("probe", [], { onTab: true });
        await r.turn([exec(OUTSIDE)]);
        await r.wait();
        assert.equal(env.jsRuns.length, 1, "control: the cell ran in the sandbox");
        const fetchAsks = env.asks.filter((a) => /fetch/.test(JSON.stringify(a.kind)));
        assert.ok(fetchAsks.length >= 1, `a nested ask of kind fetch was raised: ${JSON.stringify(env.asks.map((a) => a.kind))}`);
        assert.ok(seen[0]?.error, `the denied call answers an error: ${JSON.stringify(seen[0])}`);
        assert.ok(!env.bg.calls.some((c) => c.url.startsWith("https://site.example")), "no request went to site.example");
    });
});

test("condition 2: control, the same ask approved: the request goes out, so the ask is what held it", T, () => {
    const seen = [];
    return withBoot({ gates: (g) => g.tool === "exec" ? true : null, askGate: () => true, sandbox: async (msg, bg) => { seen.push(await call(bg, msg.wire.client, msg.run, "fetch", [SITE_URL])); return ok(); } }, async (env) => {
        const r = await env.start("probe", [], { onTab: true });
        await r.turn([exec(OUTSIDE)]);
        await r.wait();
        assert.ok(env.asks.some((a) => /fetch/.test(JSON.stringify(a.kind))), "it asked");
        assert.ok(env.bg.calls.some((c) => c.url.startsWith("https://site.example")), `approved, it went out: ${JSON.stringify(seen[0]).slice(0, 160)}`);
    });
});

// The wire client's own tabUrl is not exposed by any test hook in the bundle (no __ml...ForTest reads a client), so the
// "no tab URL" fact is pinned only through the behaviour above.

// --- condition 3: never a tab ---

test("condition 3: a run detached from a tab that is STILL OPEN sends nothing to it, or to any tab, and injects nothing", T, () => withBoot({ gates: ALWAYS }, async (env) => {
    const r = await env.start("probe", [], { onTab: true });
    const sends = () => env.bg.tabMessages.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE").length;
    const injected = () => (env.bg.scriptingCalls ?? []).filter(([k]) => k === "executeScript").length;
    const before = [sends(), injected()];
    const sentBefore = env.bg.tabMessages.length;
    await r.turn([exec(OUTSIDE), exec(INSIDE), exec(NEEDS_PAGE), exec(OUTSIDE_B)]);
    await r.wait();
    const out = r.results();
    assert.equal(out.length, 4, "every exec answered");
    assert.ok(out[0].includes(SANDBOX_VALUE), "the out-of-dialect script ran in the sandbox");
    assert.equal(out[1], "[2,4,6]", "the inside-dialect script was answered by the survey");
    assert.ok(out[2].startsWith("Error: this run has no tab"), `the needs-page script reads C2: ${out[2].slice(0, 100)}`);
    assert.ok(out[3].includes(SANDBOX_VALUE));
    assert.equal(env.jsRuns.length, 2, "only the two out-of-dialect scripts reached the sandbox");
    assert.deepEqual([sends(), injected()], before, "nothing was sent to tab 7 or any tab, and nothing injected, after the detach");
    assert.ok(env.bg.tabMessages.slice(sentBefore).every(([, m]) => m?.type !== "RUN_TOOL_IN_PAGE"), "no exec reached a page after the detach");
    assert.equal(env.bg.tabsRemoved.length, 0, "control: the tab is open");
}));

// --- condition 6: a run ends its own cell only ---

test("condition 6: two no-tab runs each hold a cell; cancelling A ends A's JS worker only, B's cell answers, and B's own turn end ends B's", T, () => {
    const held = new Map();
    return withBoot({ gates: ALWAYS, sandbox: (msg) => new Promise((res) => { held.set(msg.run, () => res(ok(`val-${msg.run.slice(0, 6)}`))); }) }, async (env) => {
        const a = await env.start("TASK-AAA", [exec(OUTSIDE)]);
        const b = await env.start("TASK-BBB", [exec(OUTSIDE)]);
        try {
            assert.ok(await until(() => env.jsRuns.length === 2), "both cells are in the sandbox");
            assert.notEqual(a.hash, b.hash);
            a.cancel();
            assert.ok(await until(() => env.jsEnds.some((m) => m.run === a.hash)), "JS_END_RUN was sent for A");
            await settleFor();
            assert.deepEqual(env.jsEnds.map((m) => m.run), [a.hash], "and for A only");
            assert.ok(b.live(), "B is still running");
            held.get(b.hash)();
            assert.ok(await until(() => !b.live()), "B ends");
            assert.ok(b.results().some((t) => t.includes(`val-${b.hash.slice(0, 6)}`)), `B read its own cell's value: ${JSON.stringify(b.results())}`);
            assert.ok(await until(() => env.jsEnds.some((m) => m.run === b.hash)), "B's turn end sent JS_END_RUN for B");
            assert.deepEqual(env.jsEnds.map((m) => m.run).sort(), [a.hash, b.hash].sort(), "once each");
        } finally { for (const f of held.values()) f(); }
    });
});

test("condition 6: a no-tab turn that sent no cell sends no JS_END_RUN, answered by the survey, denied, or needing the page", T, () => withBoot({ gates: (g) => g.tool === "exec" && /n \+= i/.test(JSON.stringify(g.arguments)) ? false : true }, async (env) => {
    const r = await env.start("probe", [exec(INSIDE), exec(NEEDS_PAGE), exec(OUTSIDE)]);
    await r.wait();
    assert.equal(env.jsRuns.length, 0, "control: no cell was sent");
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 1, "control: the out-of-dialect call asked, and was denied");
    await settleFor();
    assert.deepEqual(env.jsEnds, [], "no JS_END_RUN");
}));

// --- autoApproveReadonly off, Python on: the behaviour change ---

test("autoApproveReadonly off with autoApprovePython on: a no-tab exec inside the dialect gets a card, and approved the survey answers it with no JS_RUN", T, () => withBoot({ cfg: { autoApproveReadonly: false, autoApprovePython: true }, gates: ALWAYS }, async (env) => {
    const r = await env.start("probe", [exec(INSIDE)]);
    await r.wait();
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 1, "a card, where before P3 it read C2 with none");
    assert.deepEqual(r.results(), ["[2,4,6]"]);
    assert.deepEqual(env.jsRuns, []);
}));

// --- the step's cell facts ---

test("the step's cell facts: an approved sandbox cell that made two config calls records realm sandbox and wire config x2, on the step and in the run log", T, () => withBoot({ gates: ALWAYS, sandbox: async (msg, bg) => { await call(bg, msg.wire.client, msg.run, "config"); await call(bg, msg.wire.client, msg.run, "config"); return ok(); } }, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE)]);
    await r.wait();
    assert.equal(env.jsRuns.length, 1, "control: the cell ran");
    let rec;
    for (let i = 0; i < 200 && !rec; i++) {
        rec = (await env.bg.context.__mlRunLog.all()).find((e) => e.run === r.hash && e.subsystem === "cell" && e.kind === "facts");
        if (!rec) await tick();
    }
    assert.ok(rec, "a cell/facts record");
    assert.deepEqual(plain(rec.detail.cell), { lang: "js", ran: "outside", realm: "sandbox", wire: [{ member: "config", calls: 2 }] });
    const stepEvents = env.port.messages.map((m) => m.message?.event).filter((e) => e?.tool === "exec" && e.cell);
    assert.ok(stepEvents.length >= 1, "the step's event carries its cell");
    assert.deepEqual(plain(stepEvents.at(-1).cell), plain(rec.detail.cell), "the step's cell equals the log's");
    // The export is not reached from this harness: no test builds run.json from a live worker run here, so none is claimed.
}));

// --- Stop does not wait on the cell ---

test("Stop while a sandbox cell never answers: the run ends anyway, within a bound, and the model reads no value from it", T, () => withBoot({ gates: ALWAYS, sandbox: () => new Promise(() => { /* the offscreen document never answers, not even after JS_END_RUN */ }) }, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE)]);
    assert.ok(await until(() => env.jsRuns.length === 1), "control: the cell is in the sandbox");
    const asked = env.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    r.cancel();
    assert.ok(await until(() => !r.live(), 3000), "the run ends without the cell's answer");
    assert.ok(env.jsEnds.some((m) => m.run === r.hash), "JS_END_RUN was sent for the run");
    await settleFor();
    assert.equal(env.bg.calls.filter((c) => c.url.includes("/chat/completions")).length, asked, "no model request follows the Stop");
}));

// --- a cell's error crosses the registered-secret scrub before the model or the output view reads it ---

const CELL_SECRET = "sk-p3-cell-error-5f81c2a9d07e44b1";

// What scrubs a cell's error: noTabExec's own `scrub`, and the loop's `forModel` hook and the channel's scrub after it.
// Removing the first alone leaves this row green: the message is never cut, so the crossings after it still see it whole.
const SECRET_KINDS = [["the config's API key", { cfg: { apiKey: CELL_SECRET } }], ["a registered secret", { local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: CELL_SECRET }] } }]];

test("a sandbox cell that throws with a secret in its message (the config's API key, a registered secret): neither the model nor the session channel ever carries it", T, async () => {
    for (const [kind, opts] of SECRET_KINDS) await withBoot({ ...opts, gates: ALWAYS, sandbox: () => ({ ok: false, message: `boom ${CELL_SECRET} boom`, logs: [], droppedLogChars: 0, broken: false }) }, async (env) => {
        const r = await env.start("probe", [exec(OUTSIDE)]);
        await r.wait();
        assert.equal(env.jsRuns.length, 1, `control: the cell ran and threw (${kind})`);
        const out = r.results();
        assert.equal(out.length, 1);
        assert.ok(out[0].startsWith("Error: boom "), `control: the cell's error reached the model: ${out[0]}`);
        assert.ok(!out[0].includes(CELL_SECRET), `the model's result carries ${kind}: ${out[0]}`);
        const bodies = env.bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => JSON.stringify(c.body));
        assert.ok(bodies.every((b) => !b.includes(CELL_SECRET)), `no model request carries ${kind}`);
        const views = env.port.messages.map((m) => m.message?.event).filter((e) => e?.tool === "exec" && e.renderOut);
        assert.ok(views.length >= 1, "control: the step's output view was sent");
        assert.ok(!JSON.stringify(env.port.messages).includes(CELL_SECRET), `the session channel (the output view included) carries ${kind}`);
    });
});

// --- an ml.current snapshot that cannot be made, with no tab ---

test("no tab, autoApproveReadonly on: a survey whose ml.current snapshot throws reads C2 before any card, and no cell starts", T, () => withBoot({ gates: ALWAYS }, async (env) => {
    // The snapshot's env leg reads the config (sw-current-env.ts `currentEnv`); that read, and only that one, fails here.
    const sync = env.bg.context.chrome.storage.sync;
    const get = sync.get.bind(sync);
    let fired = 0;
    sync.get = (...a) => { if (/\bcurrentEnv\b/.test(new Error().stack ?? "")) { fired++; return Promise.reject(new Error("storage.sync unavailable")); } return get(...a); };
    const r = await env.start("probe", [exec("JSON.stringify(Object.keys(ml.current))")]);
    await r.wait();
    assert.ok(fired >= 1, "control: the snapshot's config read was reached and failed");
    const out = r.results();
    assert.equal(out.length, 1);
    assert.ok(out[0].startsWith("Error: this run has no tab"), `C2: ${out[0].slice(0, 120)}`);
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 0, "no card");
    assert.deepEqual(env.jsRuns, [], "no cell");
    const log = (await env.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "routing" && e.kind === "current-failed");
    assert.equal(log.length, 1, "the failure is in the run log once");
}));

// --- autoApproveReadonly on: the survey runs once, before the gate, never again after it ---

test("no tab, autoApproveReadonly on: an approved script outside the dialect is surveyed once, before its card, and not again before the sandbox", T, () => withBoot({ gates: ALWAYS }, async (env) => {
    const r = await env.start("probe", [exec(OUTSIDE)]);
    await r.wait();
    assert.equal(env.cards.filter((c) => c.tool === "exec").length, 1, "control: it asked");
    assert.equal(env.jsRuns.length, 1, "control: it ran in the sandbox");
    const surveys = (await env.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "routing" && e.kind === "readonly-worker");
    assert.deepEqual(plain(surveys.map((e) => e.reason)), ["out-of-dialect"], "one survey");
}));

// --- autoApproveReadonly off: nothing runs before the card ---

test("no tab, autoApproveReadonly off: a script that needs a page, its card unanswered, is surveyed by nothing and starts nothing; cancelled, it never ran", T, async () => {
    for (const autoApprovePython of [false, true]) {
        await withBoot({ cfg: { autoApproveReadonly: false, autoApprovePython } }, async (env) => {
            const r = await env.start("probe", [exec(`ml.current; ${NEEDS_PAGE}`)]);
            try {
                assert.ok(await until(() => env.cards.some((c) => c.tool === "exec"), 4000), `the card is shown first (python ${autoApprovePython})`);
                await settleFor();
                assert.deepEqual(r.results(), [], "no result before an answer");
                assert.deepEqual(env.jsRuns, [], "no cell");
                const routing = (await env.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "routing");
                assert.deepEqual(plain(routing.map((e) => e.kind)), [], "no survey left a record");
            } finally { if (r.live()) r.cancel(); }
            assert.ok(await until(() => !r.live(), 3000), "the run ends");
            assert.deepEqual(env.jsRuns, [], "nothing ran after the cancel either");
            assert.ok(r.results().every((t) => !t.startsWith("Error: this run has no tab")), "never surveyed: no C2");
        });
    }
});

// --- Stop ends the run's JS worker at once, not when the turn settles ---

test("Stop while a sandbox cell runs: JS_END_RUN goes out before the turn's result does", T, () => {
    let resultSeenAtEnd;
    let envRef;
    return withBoot({ gates: ALWAYS, sandbox: () => new Promise(() => { /* never answers */ }) }, async (env) => {
        envRef = env;
        const send = env.bg.context.chrome.runtime.sendMessage;
        env.bg.context.chrome.runtime.sendMessage = (msg, ...rest) => {
            if (msg?.type === "JS_END_RUN" && resultSeenAtEnd === undefined) resultSeenAtEnd = resultEvents().length;
            return send(msg, ...rest);
        };
        const resultEvents = () => envRef.port.messages.filter((m) => JSON.stringify(m).includes("\"agent-result\""));
        const r = await env.start("probe", [exec(OUTSIDE)]);
        assert.ok(await until(() => env.jsRuns.length === 1), "control: the cell is in the sandbox");
        r.cancel();
        assert.ok(await until(() => !r.live(), 3000), "the run ends");
        assert.ok(await until(() => resultEvents().length > 0, 2000), "control: the turn's result reached the session channel");
        assert.equal(resultSeenAtEnd, 0, "JS_END_RUN was sent before the turn's result");
    });
});

// --- where noTabExec's own scrub cut: the step's pills and the execution log's record ---

// noTabExec scrubs a cell's value, error and log lines before it composes the result (each whole, before the clip), so
// the loop's `forModel` hook finds nothing left to cut: the step's `redactions` and the `tool/scrubbed` record are owed
// by noTabExec itself (SECRET_HANDLES.md, "Cuts made inside a tool").
const MARK = "[REDACTED:ACME_TOKEN]";
const REGISTERED = { local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: CELL_SECRET }] } };
const POPUP = { url: "chrome-extension://test/popup.html" };
/** Every offset of `needle` in `text`. */
const offsetsOf = (text, needle) => { const at = []; for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) at.push(i); return at; };
/** The exec step's finished event on the session channel: the one with its result. */
const doneStep = (env) => env.port.messages.map((m) => m.message?.event).filter((e) => e?.tool === "exec" && !e.pending && typeof e.result === "string").at(-1);
/** The run's execution log, read as the popup reads it; a read that does not answer fails the row. */
const runLog = (env, run) => Promise.race([
    env.bg.send({ type: "DUMP_RUN_LOG", payload: { run } }, POPUP),
    new Promise((_, rej) => setTimeout(() => rej(new Error("DUMP_RUN_LOG was not answered within 5 s")), 5000)),
]);
/** One registered-secret cell, run to its end: the model's result for it and the step's finished event. */
async function cutRun(env, task) {
    const r = await env.start(task, [exec(OUTSIDE)]);
    await r.wait();
    assert.equal(env.jsRuns.length, 1, "control: the cell ran in the sandbox");
    const out = r.results();
    assert.equal(out.length, 1, "control: one tool result reached the model");
    assert.ok(await until(() => doneStep(env)), "control: the step's finished event reached the session channel");
    return { r, out: out[0], step: doneStep(env) };
}

test("noTabExec's cuts: a cell's error, after a log line, carries a pill at each marker, offsets in the model's text", T, () => withBoot({ ...REGISTERED, gates: ALWAYS, sandbox: () => ({ ok: false, message: `boom ${CELL_SECRET} boom`, logs: [{ text: `saw ${CELL_SECRET}` }], droppedLogChars: 0, broken: false }) }, async (env) => {
    const { out, step } = await cutRun(env, "probe");
    const at = offsetsOf(out, MARK);
    assert.equal(at.length, 2, `control: the log line and the error are each cut once: ${out}`);
    assert.ok(out.slice(at[1]).startsWith(`${MARK} boom`), `control: the second marker is the error's: ${out}`);
    assert.deepEqual(plain(step.redactions), at.map((s) => [s, "ACME_TOKEN"]), `the step's redactions: ${JSON.stringify(step.redactions)} in ${out}`);
}));

test("noTabExec's cuts: a cell's value and two log lines carry a pill at each marker, offsets in the model's text", T, () => withBoot({ ...REGISTERED, gates: ALWAYS, sandbox: () => ({ ok: true, value: `v=${CELL_SECRET}`, logs: [{ text: "first line" }, { text: `key ${CELL_SECRET} end` }], droppedLogChars: 0, broken: false }) }, async (env) => {
    const { out, step } = await cutRun(env, "probe");
    const at = offsetsOf(out, MARK);
    assert.equal(at.length, 2, `control: the second log line and the value are each cut once: ${out}`);
    assert.ok(out.startsWith("console:\nfirst line\nkey "), `control: the console comes first: ${out}`);
    assert.ok(out.includes(`value: v=${MARK}`), `control: the value follows it: ${out}`);
    assert.deepEqual(plain(step.redactions), at.map((s) => [s, "ACME_TOKEN"]), `the step's redactions: ${JSON.stringify(step.redactions)} in ${out}`);
}));

test("noTabExec's cuts: a value whose second marker the model's clip runs through keeps the first cut and drops the second", T, () => withBoot({ ...REGISTERED, gates: ALWAYS, sandbox: () => ({ ok: true, value: `${CELL_SECRET} ${"a".repeat(470)}${CELL_SECRET}`, logs: [], droppedLogChars: 0, broken: false }) }, async (env) => {
    const { out, step } = await cutRun(env, "probe");
    assert.ok(out.startsWith(`${MARK} ${"a".repeat(470)}[REDACTE…`), `control: the clip ends inside the second marker: ${out.slice(0, 520)}`);
    assert.ok(!out.slice(1).includes(MARK), `control: the second marker is not whole in the model's text: ${out.slice(0, 520)}`);
    assert.deepEqual(plain(step.redactions), [[0, "ACME_TOKEN"]], `the step's redactions: ${JSON.stringify(step.redactions)}`);
}));

test("noTabExec's cuts: the execution log gets ONE tool/scrubbed record, the hook's own, for a registered secret and for the config's key", T, async () => {
    for (const [kind, opts] of SECRET_KINDS) await withBoot({ ...opts, gates: ALWAYS, sandbox: () => ({ ok: false, message: `boom ${CELL_SECRET} boom`, logs: [], droppedLogChars: 0, broken: false }) }, async (env) => {
        const { r } = await cutRun(env, "probe");
        const log = await runLog(env, r.hash);
        const recs = (log?.data?.events ?? []).filter((e) => e.subsystem === "tool" && e.kind === "scrubbed");
        assert.equal(recs.length, 1, `${kind}: one record: ${JSON.stringify(recs)}`);
        const [rec] = recs;
        assert.equal(rec.level, "warn", kind);
        const registered = kind === "a registered secret";
        assert.equal(rec.reason, registered ? "registered-secret" : "config-secret", kind);
        assert.deepEqual(plain(rec.detail), registered ? { tool: "exec", names: "ACME_TOKEN" } : { tool: "exec" }, kind);
        // The key is the text as the tool wrote it, for the person: the backend's own secret kept, a registered value never.
        assert.ok(String(rec.key).includes("Error: boom "), `${kind}: the key is the step's text: ${rec.key}`);
        assert.equal(String(rec.key).includes(CELL_SECRET), !registered, `${kind}: the key ${registered ? "never carries the registered value" : "keeps the backend's key for the person"}: ${rec.key}`);
    });
});

test("noTabExec's cuts: a cell with no secret in it gets no redactions and no tool/scrubbed record", T, () => withBoot({ ...REGISTERED, gates: ALWAYS, sandbox: () => ({ ok: true, value: "plain value", logs: [{ text: "plain line" }], droppedLogChars: 0, broken: false }) }, async (env) => {
    const { r, out, step } = await cutRun(env, "probe");
    assert.ok(out.includes("value: plain value"), `control: the value reached the model: ${out}`);
    assert.equal(step.redactions, undefined, `no redactions: ${JSON.stringify(step.redactions)}`);
    const log = await runLog(env, r.hash);
    assert.ok(log?.data, `control: the log was read: ${JSON.stringify(log).slice(0, 200)}`);
    assert.deepEqual((log.data.events ?? []).filter((e) => e.kind === "scrubbed"), [], "no scrubbed record");
}));

test("a registered value split by the model's clip leaves no prefix in the record's key", T, () => withBoot({ ...REGISTERED, gates: ALWAYS, sandbox: () => ({ ok: true, value: `${"a".repeat(490)}${CELL_SECRET}`, logs: [], droppedLogChars: 0, broken: false }) }, async (env) => { const { r } = await cutRun(env, "probe"); const log = await runLog(env, r.hash); const recs = (log?.data?.events ?? []).filter((e) => e.subsystem === "tool" && e.kind === "scrubbed"); assert.equal(recs.length, 1); assert.ok(!String(recs[0].key).includes(CELL_SECRET.slice(0, 10))); }));

// A registered value that spans two log lines: noTabExec scrubs each line alone, so only the loop's hook cuts it. Both
// scrubs changed something, and the execution log still gets one record naming both.
const SPLIT_PAIR = "first-half-q8x7\nsecond-half-z3k9";

test("noTabExec's cuts: its scrub and the loop's hook both cut (a registered value spanning two log lines): ONE tool/scrubbed record, names ACME_TOKEN,SPLIT_PAIR", T, () => withBoot({ local: { ml_secret_registry: [{ name: "ACME_TOKEN", value: CELL_SECRET }, { name: "SPLIT_PAIR", value: SPLIT_PAIR }] }, gates: ALWAYS, sandbox: () => ({ ok: true, value: CELL_SECRET, logs: [{ text: "first-half-q8x7" }, { text: "second-half-z3k9" }], droppedLogChars: 0, broken: false }) }, async (env) => {
    const { r, out } = await cutRun(env, "probe");
    assert.ok(out.includes("[REDACTED:SPLIT_PAIR]") && out.includes(MARK), `control: both values were cut in the model's text: ${out}`);
    const log = await runLog(env, r.hash);
    const recs = (log?.data?.events ?? []).filter((e) => e.subsystem === "tool" && e.kind === "scrubbed");
    assert.deepEqual(recs.map((e) => plain(e.detail)), [{ tool: "exec", names: "ACME_TOKEN,SPLIT_PAIR" }], `one record: ${JSON.stringify(recs)}`);
    assert.equal(recs[0].reason, "registered-secret");
    assert.ok(!String(recs[0].key).includes(CELL_SECRET) && !String(recs[0].key).includes("first-half-q8x7\nsecond-half-z3k9"), `the key carries neither registered value: ${recs[0].key}`);
}));

// --- guard: no-tab exec's console and value reach the model with no fragment of a registered value ---

// A value made of characters no filler, header or marker holds: any of them in the model's text is a fragment of it.
const FRAG_VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const FRAG_ALPHABET = "§¶¤¦©®°±µ";
const hasFragment = (text) => [...text].some((c) => FRAG_ALPHABET.includes(c));
const FRAG_REG = { local: { ml_secret_registry: [{ name: "FRAG", value: FRAG_VALUE }] } };
const capped = (js, maxChars) => ({ name: "exec", args: { js, maxChars } });

test("guard: a registered value inside ONE console entry that straddles a small maxChars cap leaves no fragment in the model's result", T, () => withBoot({ ...FRAG_REG, gates: ALWAYS, sandbox: () => ({ ok: true, value: "done", logs: [{ text: `${"a".repeat(50)}${FRAG_VALUE}${"b".repeat(300)}` }], droppedLogChars: 0, broken: false }) }, async (env) => {
    const r = await env.start("probe", [capped(OUTSIDE, 60)]);
    await r.wait();
    assert.equal(env.jsRuns.length, 1, "control: the cell ran in the sandbox");
    const out = r.results()[0] ?? "";
    assert.ok(out.includes("a".repeat(40)), `control: the entry's head reached the model: ${out}`);
    assert.ok(out.includes("[first 60 of ") && !out.includes("b".repeat(100)), `control: the cap clipped the entry: ${out}`);
    assert.ok(!hasFragment(out), `no character of the registered value is in the model's text: ${out}`);
}));

// --- guard: the JS_RUN of a no-tab cell carries no ml.current and no page URL ---

test("guard: a no-tab exec's JS_RUN has exactly the keys type/run/script/wire, no current, and no URL anywhere in it", T, () => {
    const msgs = [];
    return withBoot({ gates: ALWAYS, sandbox: (msg) => { msgs.push(structuredClone(msg)); return ok(); } }, async (env) => {
        const r = await env.start("probe", [], { onTab: true });
        await r.turn([exec(OUTSIDE)]);
        await r.wait();
        assert.equal(msgs.length, 1, "control: the cell ran in the sandbox");
        assert.deepEqual(Object.keys(msgs[0]).sort(), ["run", "script", "type", "wire"]);
        assert.deepEqual(Object.keys(msgs[0].wire).sort(), ["client", "keep"]);
        assert.deepEqual(Object.entries(msgs[0].wire.keep).map(([k, v]) => [k, typeof v]).sort(), [["capMs", "number"], ["from", "number"]], "what it may leave running: the cap and the worker's start, two numbers");
        const text = JSON.stringify(msgs[0]);
        assert.ok(!text.includes("http") && !text.includes("site.example"), `no URL, not even the former tab's: ${text}`);
    });
});
