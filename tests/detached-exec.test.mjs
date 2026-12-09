// detached-exec.test.mjs — `exec` in a run with NO tab (tier 1, docs/spec/TABLESS_RUN.md): the run is offered `exec`, a
// read-only script is answered by the worker's survey with no `document`, and every other script is refused with a text
// that names only what the run has. No exec of such a run reaches a tab, a card or an isolated world, under any
// routing outcome or setting.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), started
// over the session channel as the start form's "No tab" does, the model played by `script`, one reply per model call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { SETTING_TEXT } from "../src/setting-text.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 60000 };
const SHELL_ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** An exec call of `js`, with `world` when given. */
const exec = (js, world) => ({ name: "exec", args: { js, ...(world ? { world } : {}) } });

/**
 * A run with no tab, its model calling `calls` in order and then answering "done". `cfg` is added to the settings;
 * `host` is a fake process host (tests/fake-native-host.mjs), which with {@link SHELL_ON} offers the run `ml.sh`.
 * `onTab`: start on tab 7 instead, for a run whose tab then closes. Each `chrome.tabs.get` with an id below 0 (which helpers.js
 * throws on synchronously, as Chrome does) is kept in `negativeGets`.
 * @returns the worker, the run's hash, `script` (calls still to make), `results()` (what the model read back for each
 *  tool call, in order), `bodies()`, `tabSends()` (every message sent to a tab other than the debug stream),
 *  `injected()` (every scripting.executeScript), `cards()` (every approval the run asked for), `port`, `live()`
 */
async function run({ calls = [], cfg = {}, host, onTab = false } = {}) {
    const script = [...calls];
    const cards = [];
    const negativeGets = [];
    let bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        ...(host ? { onNative: host.onNative } : {}),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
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
    // helpers.js's tabs.get throws for an id below 0, as Chrome does; each such call is also kept here.
    const tabsGet = bg.context.chrome.tabs.get;
    bg.context.chrome.tabs.get = (id, ...rest) => {
        if (!(Number.isInteger(id) && id >= 0)) negativeGets.push(new Error(`tabs.get(${id})`).stack.split("\n").slice(2, 4).join(" | "));
        return tabsGet(id, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let hash;
    if (onTab) ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 20 }, { keep: true }));
    else {
        port.send({ type: "cmd", id: 900, command: { type: "agent.start", runtime: "local", task: "probe", maxSteps: 20, target: { kind: "detached" } } });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 900)), "agent.start is answered");
        const answer = port.messages.find((m) => m.type === "result" && m.id === 900).result;
        assert.equal(answer.ok, true, `agent.start with no tab starts: ${JSON.stringify(answer)}`);
        hash = answer.data.session.hash;
    }
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    // A card is an approval the run asked for: recorded as it appears, and never answered, so a card holds the run.
    const watch = setInterval(() => { for (const g of bg.context.__mlApprovals.list()) if (!cards.some((c) => c.key === g.key)) cards.push(g); }, 1);
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    const r = {
        bg, hash, script, bodies, port, live, cards, negativeGets,
        results: () => (bodies().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
        tabSends: () => bg.tabMessages.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE"),
        injected: () => (bg.scriptingCalls ?? []).filter(([k]) => k === "executeScript"),
        stop: () => clearInterval(watch),
    };
    if (!onTab) { await until(() => script.length === 0 && !live(), 20000); r.stop(); }
    return r;
}

/** Every awaitingApproval event the session channel carried for the run: a card on any surface. */
const cardEvents = (r) => r.port.messages.filter((m) => m.type === "stream" && m.message?.type === "event" && m.message.event?.awaitingApproval);

/** Asserts that nothing of the run reached a tab, an isolated world or the person. */
function reachedNothing(r, what) {
    assert.deepEqual(r.tabSends().map(([t, m]) => `${t}:${m.type}`), [], `${what}: nothing was sent to a tab`);
    assert.equal(r.injected().length, 0, `${what}: no script was injected into any world`);
    assert.deepEqual(r.cards.map((c) => c.key), [], `${what}: no approval was asked`);
    assert.equal(cardEvents(r).length, 0, `${what}: no card was shown`);
    for (const t of r.results()) assert.doesNotMatch(t, /ran on the tab/, `${what}: a tab answered`);
}

// The routing outcomes of an exec, each as a script: answered in the worker, needing the page, outside the dialect,
// changing the page, asking for a world by name, and reading the run's own context.
const OUTCOMES = {
    answered: exec("JSON.stringify([1, 2, 3].map((x) => x * 2))"),
    namesDocument: exec("document.title"),
    readsPage: exec("document.querySelectorAll('a').length"),
    outsideDialect: exec("let n = 0; for (let i = 0; i < 3; i++) { n += i; } n"),
    notReadonly: exec("JSON.parse = null"),
    mutates: exec("document.body.remove()"),
    worldPage: exec("1 + 1", "page"),
    worldIsolated: exec("1 + 1", "isolated"),
    readsCurrent: exec("JSON.stringify(ml.current.env)"),
    notAString: { name: "exec", args: { js: 5 } },
};

// What the model reads, as move-run's src/sw/no-tab.ts builds it (`NoTabExecOffer` = { sh, python }).
const SETTING = SETTING_TEXT.autoApproveReadonly.name;
const reach = (sh) => (sh ? "the run's own context, its pointers and `ml.sh`" : "the run's own context and its pointers");
/** C1: the clause a run with no tab is told, at its start and in the tab-closed note. */
const C1 = (sh) => ` \`exec\` runs a read-only script with no \`document\`: ${reach(sh)}.`;
/** C2: a script that needs the page, names a world, is held, or throws on its way. */
const C2 = (sh, py = true) => `Error: this run has no tab, so a script here has no \`document\` or page. \`exec\` runs a read-only script of ${reach(sh)}${py ? "; use `python_exec` for anything else" : ""}. The person can bring this session to a tab.`;
const C3_HEAD = "Error: with no tab, `exec` runs only a read-only script, and this one is not: ";
/** C3: a script outside the dialect, with the dialect's reason. */
const C3 = (reason, py = true) => `${C3_HEAD}${reason}.${py ? " Use `python_exec` for anything else." : ""}`;
/** C4: autoApproveReadonly off. */
const C4 = (py = true) => `Error: with no tab, \`exec\` runs only read-only scripts, and "${SETTING}" is off in Settings, so none can run.${py ? " Use `python_exec`." : ""}`;

/** The routing log lines of the run, as [kind, reason]. */
const routing = async (r) => (await r.bg.context.__mlRunLog.all()).filter((e) => e.run === r.hash && e.subsystem === "routing").map((e) => [e.kind, e.reason]);

/** Scripts that reach no page and are not read-only, with the reason the dialect gives each. */
const NOT_READONLY = [
    ["JSON.parse = null", "can only assign to an object or array you built — never a DOM node, a page object, or the environment"],
    ["Math.max = 1; 1", "can only assign to an object or array you built — never a DOM node, a page object, or the environment"],
    ["eval('1')", "'eval' is not available"],
    ["new Function('return 1')()", "new Function() is not allowed — only pure builtins (Set, Map, Array, Date, RegExp, …)"],
];

// --- a run with no tab is offered exec, and no exec of it reaches a tab, a world or a card ---

for (const autoApproveReadonly of [true, false]) {
    test(`autoApproveReadonly ${autoApproveReadonly ? "on" : "off"}: a run with no tab is offered exec, and none of its exec calls reaches a tab, an injected world or a card, whatever the routing`, T, async () => {
        const calls = Object.values(OUTCOMES);
        const r = await run({ calls, cfg: { autoApproveReadonly } });
        assert.ok(r.bodies()[0].tools.some((t) => t.function?.name === "exec"), "exec is in the tool list");
        assert.equal(r.results().length, calls.length, `every call was answered: ${JSON.stringify(r.results())}`);
        reachedNothing(r, `autoApproveReadonly ${autoApproveReadonly}`);
    });
}

test("with ml.sh offered too, a detached exec reaches no tab or world: a script that started a program and then names the page stops there", T, async () => {
    const host = fakeNativeHost({ done: () => ({ out: "ok\n", err: "", code: 0 }) });
    const r = await run({ host, cfg: SHELL_ON, calls: [...Object.values(OUTCOMES), exec("(async () => { await ml.sh.run(['ls']); return document.title; })()")] });
    reachedNothing(r, "ml.sh offered");
    assert.equal(host.names().filter((n) => n === "start").length, 1, "the program in the stopped script started once, on no other leg");
});

// --- the sentinel is never handed to chrome.tabs.get outside the exec route that answers its throw ---

test("a turn of a run with no tab starts without calling chrome.tabs.get(-1), which Chrome refuses synchronously (nav-arrival.ts judgeTurnStart, fixed by #2311)", T, async () => {
    // Chrome validates tabs.get's argument before any promise exists, so `Promise.resolve(chrome.tabs.get(-1)).catch()`
    // does not catch it: the throw rejects the arrival judge's turn-start promise, which nothing awaits.
    const r = await run({ calls: [{ name: "agent_api_docs", args: {} }] });
    assert.deepEqual(r.negativeGets, [], "tabs.get was handed the no-tab sentinel");
});

// --- every outcome of the survey with no tab, and the text the model reads for it ---

test("answered: a read-only script with no document comes back with its value, and the log says the survey answered it", T, async () => {
    const r = await run({ calls: [OUTCOMES.answered] });
    assert.match(r.results()[0], /\[2,4,6\]/, r.results()[0]);
    assert.deepEqual((await routing(r)).filter(([k]) => k === "readonly-worker"), [["readonly-worker", "no-page-reads"]]);
    reachedNothing(r, "answered");
});

test("needs-page and the page's world refused, in a run offered ml.sh and python_exec: C2 naming both, word for word", T, async () => {
    const r = await run({ host: fakeNativeHost(), cfg: SHELL_ON, calls: [OUTCOMES.namesDocument, OUTCOMES.readsPage, OUTCOMES.mutates, OUTCOMES.worldPage] });
    assert.deepEqual(r.results(), Array(4).fill(C2(true)));
    reachedNothing(r, "C2 with ml.sh");
});

test("needs-page and the page's world refused, in a run NOT offered ml.sh: C2 without `ml.sh`, word for word", T, async () => {
    const r = await run({ calls: [OUTCOMES.namesDocument, OUTCOMES.readsPage, OUTCOMES.mutates, OUTCOMES.worldPage] });
    assert.deepEqual(r.results(), Array(4).fill(C2(false)));
    reachedNothing(r, "C2 without ml.sh");
});

// Since #2311 the exec route reads the run's tab with `tabNow`, which answers null for the no-tab id without asking, so
// a world asked by name, or the default world set to isolated, no longer throws: "threw" is not reachable with no tab,
// and is pinned on the pure answer row below with "held". These two rows hold what those routes give now.
test("the default world set to isolated: an exec with no world that reads the page is answered with C2, and nothing throws", T, async () => {
    const r = await run({ cfg: { execDefaultWorld: "isolated" }, calls: [OUTCOMES.readsPage, OUTCOMES.answered] });
    assert.deepEqual(r.results().map((t, i) => (i === 1 ? /\[2,4,6\]/.test(t) : t)), [C2(false), true], "the page read refused; a read-only script still answered in the worker");
    assert.ok(!(await routing(r)).some(([k]) => k === "no-tab-exec-threw"), `no throw on the route: ${JSON.stringify(await routing(r))}`);
    reachedNothing(r, "default world isolated");
});

test("a world asked by name: the page's world is refused with C2, an isolated one is the worker's survey, which answers; nothing throws", T, async () => {
    // With no tab the route reads url "" (tabNow gives null): `world: "page"` is a world the run cannot have and is
    // refused; `world: "isolated"` is not, and the worker's survey, which has no page at all, answers it.
    const r = await run({ calls: [OUTCOMES.worldIsolated, OUTCOMES.worldPage] });
    assert.deepEqual(r.results(), ["2", C2(false)]);
    assert.ok(!(await routing(r)).some(([k]) => k === "no-tab-exec-threw"), `no throw on the route: ${JSON.stringify(await routing(r))}`);
    reachedNothing(r, "world by name");
});

// Held is not reachable with no tab: a declined arrival with no page to go back to clears the hold before the run goes to
// no tab (sw-run-host.ts `backOrNoTab`, clearArrival), and a run with no tab has no arrival to judge. Every outcome's
// answer, held included, is pinned on the one function the run host answers through.
test("every outcome of a no-tab survey maps to its answer: answered as is, out-of-dialect to C3, and needs-page, world refused, held, threw and declined to C2", async () => {
    const nt = await import("../src/sw/no-tab.ts");
    for (const sh of [true, false]) for (const python of [true, false]) {
        const o = { sh, python };
        const answered = { result: "[2,4,6]", renderIn: "in" };
        assert.equal(nt.noTabExecAnswer({ kind: "answered", result: answered }, o), answered, "the survey's own answer, as it is");
        assert.deepEqual(nt.noTabExecAnswer({ kind: "out-of-dialect", reason: "the reason" }, o), { result: C3("the reason", python) });
        for (const kind of ["needs-page", "world-refused", "held", "threw", "declined"]) assert.deepEqual(nt.noTabExecAnswer({ kind }, o), { result: C2(sh, python) }, kind);
    }
});

test("out-of-dialect and not read-only (with no page reach): C3 with the dialect's own reason; arguments the survey refuses read C3 with theirs", T, async () => {
    const r = await run({ calls: [OUTCOMES.outsideDialect, OUTCOMES.notAString, { name: "exec", args: { js: "1", maxChars: 10_000_000 } }, ...NOT_READONLY.map(([js]) => exec(js))] });
    const [loop, notString, cap, ...others] = r.results();
    assert.deepEqual(others, NOT_READONLY.map(([, reason]) => C3(reason)), "scripts that reach no page and are not read-only");
    assert.ok(loop.startsWith(C3_HEAD) && loop.endsWith(". Use `python_exec` for anything else."), loop);
    assert.equal(loop, C3("expected `of` in a for-loop"), "the dialect's own reason, its trailing stop dropped");
    assert.equal(notString, C3("\"js\" must be a string"));
    assert.equal(cap, C3("a raised output cap (`maxChars`) is the person's to grant"));
    reachedNothing(r, "C3");
});

test("autoApproveReadonly off: every exec of a run with no tab reads C4, which quotes the setting as Settings names it", T, async () => {
    assert.equal(SETTING, "Auto-approve read-only exec calls");
    const r = await run({ cfg: { autoApproveReadonly: false }, calls: [OUTCOMES.answered, OUTCOMES.namesDocument, OUTCOMES.worldIsolated, OUTCOMES.outsideDialect] });
    assert.deepEqual(r.results(), Array(4).fill(C4()));
    reachedNothing(r, "C4");
});

test("ml.current.env of a run with no tab: page is null and every exec route is \"refused\"; page.url and page?.url read undefined without a throw", T, async () => {
    const r = await run({ calls: [exec("JSON.stringify({ page: ml.current.env.page, exec: ml.current.env.exec })"), exec("JSON.stringify([String(ml.current.env.page.url), String(ml.current.env.page?.url)])")] });
    const [env, url] = r.results();
    const m = /(\{"page".*\})/.exec(env);
    assert.ok(m, `the env came back: ${env}`);
    assert.deepEqual(JSON.parse(m[1]), { page: null, exec: { readsNeither: "refused", readsCurrent: "refused", readsPointer: "refused" } });
    assert.match(url, /\["undefined","undefined"\]/, `the survey's forgiving read, no throw: ${url}`);
});

// --- the texts with no python_exec: no person's run lacks it, so they are read from the functions ---

test("each no-tab exec text drops what names python_exec when the run lacks it, and names ml.sh only when offered", async () => {
    const nt = await import("../src/sw/no-tab.ts");
    for (const sh of [true, false]) for (const python of [true, false]) {
        const o = { sh, python };
        assert.equal(nt.noTabExecClause(o), C1(sh));
        assert.equal(nt.noTabExecNoPage(o), C2(sh, python));
        assert.equal(nt.noTabExecOutside("the reason", o), C3("the reason", python));
        assert.equal(nt.noTabExecOff(o), C4(python));
        for (const t of [nt.noTabExecClause(o), nt.noTabExecNoPage(o), nt.noTabExecOutside("r", o), nt.noTabExecOff(o)]) {
            assert.equal(t.includes("ml.sh"), sh && !t.startsWith("Error: with no tab"), `ml.sh named only when offered: ${t}`);
            assert.equal(t.includes("python_exec"), python && t.startsWith("Error"), `python_exec named only when the run has it: ${t}`);
        }
    }
});

test("C3's reason is folded, loses its trailing stop, and is cut to NO_TAB_REASON_MAX with an ellipsis", async () => {
    const nt = await import("../src/sw/no-tab.ts");
    const o = { sh: false, python: true };
    assert.equal(nt.noTabExecOutside("not  in\n the dialect.", o), C3("not in the dialect"));
    const long = nt.noTabExecOutside("x".repeat(nt.NO_TAB_REASON_MAX + 50), o);
    const reason = long.slice(C3_HEAD.length, long.indexOf(". Use"));
    assert.equal(reason.length, nt.NO_TAB_REASON_MAX, reason);
    assert.ok(reason.endsWith("…"), reason);
});

// --- what the run is told at its start, and when its tab closes ---

/** Everything the model was sent, as one string. */
const sent = (r) => JSON.stringify(r.bodies().map((b) => b.messages));
const has = (r, text) => sent(r).includes(JSON.stringify(text).slice(1, -1));

test("a run started with no tab is told C1 after the no-tab context: with ml.sh when offered, without it when not, and nothing with the setting off", T, async () => {
    const shell = await run({ host: fakeNativeHost(), cfg: SHELL_ON });
    assert.ok(has(shell, `The person can bring this session to a tab.${C1(true)}`), "C1 with ml.sh, right after the no-tab context");
    const plain = await run({});
    assert.ok(has(plain, `The person can bring this session to a tab.${C1(false)}`), "C1 without ml.sh");
    assert.doesNotMatch(sent(plain), /ml\.sh/, "no ml.sh for a run not offered it");
    const off = await run({ cfg: { autoApproveReadonly: false } });
    assert.ok(!has(off, C1(false)) && !has(off, C1(true)), "no clause with the setting off");
    assert.match(sent(off), /This run has no tab/, "the no-tab context itself is still there");
});

/**
 * A run on tab 7 kept past its worker, then a NEW worker over its store with tab 7 gone (an eviction), the session
 * resumed there with no tab and sent "go on": the way a run is given the resumed-with-no-tab note (sw-sessions.ts
 * `resumeDetached`). The note's clause follows what the run was offered at its start (`p.shell`, `p.autoApproveReadonly`).
 * @returns the text of the new worker's first model request
 */
async function resumedNote(cfg) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const first = loadBackground({ indexedDB, config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }], onNative: fakeNativeHost().onNative,
        onFetch: async (call) => (call.url.endsWith("/api/models") ? jsonResponse({ data: [{ id: "m" }] }) : call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})),
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? {} : undefined) });
    first.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await first.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 }, { keep: true });
    assert.ok(await until(() => !first.context.__mlRunStateForTest().controllers.includes(hash)), "the first turn settles");
    await until(() => false, 300);
    const local = structuredClone(first.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    const bg = loadBackground({ indexedDB, local, config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        onFetch: async (call) => (call.url.endsWith("/api/models") ? jsonResponse({ data: [{ id: "m" }] }) : call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})) });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let ids = 700;
    const command = async (c) => {
        const id = ++ids;
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    assert.ok(await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m.update).includes(hash))), "the saved session is listed by the new worker");
    const res = await command({ type: "session.resume", session: { runtime: "local", hash }, target: { kind: "detached" } });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal((await command({ type: "session.send", session: { runtime: "local", hash }, text: "go on" })).ok, true);
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    assert.ok(await until(() => bodies().length >= 1 && !bg.context.__mlRunStateForTest().controllers.includes(hash)), "the resumed turn ends");
    return JSON.stringify(bodies()[0].messages);
}

test("a run resumed with no tab reads C1 in its no-tab note: after \"the others work.\", naming ml.sh when it was offered, and nothing with the setting off", T, async () => {
    const note = (read) => JSON.parse(`"${read.match(/\[this session was resumed with no tab:[^\]]*\]/)?.[0] ?? ""}"`);
    assert.ok(note(await resumedNote(SHELL_ON)).includes(`the others work.${C1(true)}`), "the clause, naming ml.sh");
    const plain = note(await resumedNote({}));
    assert.ok(plain.includes(`the others work.${C1(false)}`), `the clause without ml.sh: ${plain}`);
    const off = note(await resumedNote({ autoApproveReadonly: false }));
    assert.ok(off.startsWith("[this session was resumed with no tab"), `control: the note is there: ${off}`);
    assert.ok(!off.includes("`exec`"), `no clause with the setting off: ${off}`);
});
